//! Token capture (V2.15, contract "Tokens" in `docs/TASKS-v2.md`). Numbers only: no prompt,
//! reply or tool text is ever kept.
//!
//! Claude Code: hooks never parse transcripts. `Stop`, `SubagentStop` and `SessionEnd` append
//! the transcript's path to `transcripts.jsonl`; `teseo sync` reads each transcript from where
//! it stopped last time, counts every assistant message once by `message.id` (Claude Code
//! writes one line per content block, each repeating the usage), and queues one row per
//! (session, agent, model, read). The transcript format is not a stable API, so lines it can't
//! read are skipped.
//!
//! Codex: `PostModelRequest` carries the request's `token_usage`, and the hook queues one row.
//!
//! Rows wait in `tokens.jsonl`, move to `tokens.outbox.jsonl` on sync, and upload after events.
//! Ids are deterministic for transcript reads (UUID v5) and made once at hook time for Codex, so
//! a retried upload writes nothing new.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::event::AgentEvent;
use crate::link::NAMESPACE;
use crate::queue::{self, Paths};

/// The internal event kind of a Codex `PostModelRequest`: it becomes a token row, never an event.
pub const MODEL_REQUEST: &str = "model_request";

/// Transcripts untouched this long are forgotten once fully read.
const FORGET_AFTER: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// One `token_usage` row. `repo_key` stays on this machine: it lets sync drop rows of hidden
/// projects, and the upload's column list leaves it out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TokenRow {
    pub id: Uuid,
    /// `claude-code` or `codex`.
    pub tool: String,
    pub session_id: String,
    /// Null for the main agent.
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub machine_id: Option<Uuid>,
    /// When the last counted request finished.
    pub occurred_at: String,
    pub requests: u64,
    /// Input not read from or written to the cache, as Anthropic counts it.
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_key: Option<String>,
}

/// The columns uploaded to `token_usage`.
pub const COLUMNS: &str = "id,tool,session_id,agent_id,model,machine_id,occurred_at,requests,\
                           input_tokens,output_tokens,cache_read_tokens,cache_write_tokens";

/// A transcript a hook pointed at.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptRef {
    pub session_id: String,
    #[serde(default)]
    pub agent_id: Option<String>,
    pub path: String,
    #[serde(default)]
    pub repo_key: Option<String>,
    #[serde(default)]
    pub machine_id: Option<Uuid>,
}

/// The transcript a Claude Code hook names: the session's on `Stop` and `SessionEnd`, the
/// subagent's own on `SubagentStop`. `event` is the hook's event, already past the ignore list.
pub fn transcript_ref(input: &Value, event: &AgentEvent) -> Option<TranscriptRef> {
    let (field, agent_id) = match event.kind.as_str() {
        "agent_stopped" | "session_end" if event.agent_id.is_none() => ("transcript_path", None),
        "subagent_stopped" => ("agent_transcript_path", event.agent_id.clone()),
        _ => return None,
    };
    let path = input.get(field)?.as_str()?;
    (Path::new(path).is_absolute() && path.ends_with(".jsonl")).then(|| TranscriptRef {
        session_id: event.session_id.clone(),
        agent_id,
        path: path.to_owned(),
        repo_key: event.repo_key.clone(),
        machine_id: event.machine_id,
    })
}

/// A Codex `PostModelRequest` as a token row, or `None` without usage. OpenAI's `input_tokens`
/// includes cached input, so the row's input is the uncached part.
pub fn codex_row(input: &Value, event: &AgentEvent) -> Option<TokenRow> {
    let usage = input.get("token_usage")?.as_object()?;
    let count = |field: &str| {
        usage
            .get(field)
            .and_then(Value::as_i64)
            .map_or(0, |n| u64::try_from(n).unwrap_or(0))
    };
    let cached = count("cached_input_tokens");
    Some(TokenRow {
        id: Uuid::new_v4(),
        tool: "codex".into(),
        session_id: event.session_id.clone(),
        agent_id: event.agent_id.clone(),
        model: event.model.clone(),
        machine_id: event.machine_id,
        occurred_at: event.occurred_at.clone(),
        requests: 1,
        input_tokens: count("input_tokens").saturating_sub(cached),
        output_tokens: count("output_tokens"),
        cache_read_tokens: cached,
        cache_write_tokens: count("cache_write_input_tokens"),
        repo_key: event.repo_key.clone(),
    })
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
struct Offset {
    /// Bytes already read.
    offset: u64,
    /// The last message counted, so one split across two reads isn't counted twice.
    #[serde(default)]
    last_message_id: Option<String>,
}

/// One message's usage; repeated lines of a message keep the largest value of each count.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Usage {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

impl Usage {
    fn max(self, other: Usage) -> Usage {
        Usage {
            input: self.input.max(other.input),
            output: self.output.max(other.output),
            cache_read: self.cache_read.max(other.cache_read),
            cache_write: self.cache_write.max(other.cache_write),
        }
    }
}

/// What one read of a transcript found: rows by model, where the next read starts, and the
/// last message seen.
#[derive(Debug, PartialEq)]
struct TranscriptRead {
    rows: Vec<TokenRow>,
    next: Offset,
}

/// Counts the complete lines of `text` (read from byte `start`). Pure, for tests.
fn count(text: &str, start: u64, previous: &Offset, transcript: &TranscriptRef) -> TranscriptRead {
    // Only whole lines: the last one may still be being written.
    let end = text.rfind('\n').map_or(0, |i| i + 1);
    let mut order: Vec<String> = Vec::new();
    let mut messages: BTreeMap<String, (String, Usage, String)> = BTreeMap::new();
    for line in text[..end].lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let Some(message) = value.get("message") else {
            continue;
        };
        let (Some(id), Some(model)) = (
            message.get("id").and_then(Value::as_str),
            message.get("model").and_then(Value::as_str),
        ) else {
            continue;
        };
        // Claude Code's own placeholder messages (errors, interruptions) cost nothing.
        if model.starts_with('<') || previous.last_message_id.as_deref() == Some(id) {
            continue;
        }
        let Some(usage) = message.get("usage") else {
            continue;
        };
        let field = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
        let usage = Usage {
            input: field("input_tokens"),
            output: field("output_tokens"),
            cache_read: field("cache_read_input_tokens"),
            cache_write: field("cache_creation_input_tokens"),
        };
        let at = value
            .get("timestamp")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        match messages.get_mut(id) {
            Some(entry) => {
                entry.1 = entry.1.max(usage);
                if at > entry.2 {
                    entry.2 = at;
                }
            }
            None => {
                order.push(id.to_owned());
                messages.insert(id.to_owned(), (model.to_owned(), usage, at));
            }
        }
    }

    let mut by_model: BTreeMap<String, (u64, Usage, String)> = BTreeMap::new();
    for (model, usage, at) in messages.values() {
        let entry = by_model.entry(model.clone()).or_default();
        entry.0 += 1;
        entry.1.input += usage.input;
        entry.1.output += usage.output;
        entry.1.cache_read += usage.cache_read;
        entry.1.cache_write += usage.cache_write;
        if *at > entry.2 {
            entry.2.clone_from(at);
        }
    }
    let agent = transcript.agent_id.as_deref().unwrap_or("main");
    let rows = by_model
        .into_iter()
        .filter(|(_, (_, _, at))| !at.is_empty())
        .map(|(model, (requests, usage, at))| TokenRow {
            id: Uuid::new_v5(
                &NAMESPACE,
                format!("tokens:{}:{agent}:{model}:{start}", transcript.session_id).as_bytes(),
            ),
            tool: "claude-code".into(),
            session_id: transcript.session_id.clone(),
            agent_id: transcript.agent_id.clone(),
            model: Some(model),
            machine_id: transcript.machine_id,
            occurred_at: at,
            requests,
            input_tokens: usage.input,
            output_tokens: usage.output,
            cache_read_tokens: usage.cache_read,
            cache_write_tokens: usage.cache_write,
            repo_key: transcript.repo_key.clone(),
        })
        .collect();
    TranscriptRead {
        rows,
        next: Offset {
            offset: start + end as u64,
            last_message_id: order.last().cloned().or(previous.last_message_id.clone()),
        },
    }
}

/// Reads every recorded transcript from its saved offset, queues the token rows, and saves
/// the new offsets. Returns how many rows it queued. A transcript that can't be read is
/// skipped this time.
pub fn read_transcripts(paths: &Paths, now: SystemTime) -> Result<usize> {
    // The hooks append under the file's lock; hold it while reading and pruning the list.
    let list = match OpenOptions::new()
        .read(true)
        .write(true)
        .open(&paths.transcripts)
    {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(0),
        Err(err) => {
            return Err(err).with_context(|| format!("opening {}", paths.transcripts.display()));
        }
    };
    list.lock()
        .with_context(|| format!("locking {}", paths.transcripts.display()))?;
    let (refs, _) = queue::read_lines::<TranscriptRef>(&paths.transcripts)?;
    // The latest line per path wins (it has the newest repo and machine).
    let mut transcripts: BTreeMap<String, TranscriptRef> = BTreeMap::new();
    for transcript in refs {
        transcripts.insert(transcript.path.clone(), transcript);
    }
    let mut offsets = load_offsets(&paths.transcript_offsets);

    let mut rows = Vec::new();
    let mut keep = Vec::new();
    for transcript in transcripts.values() {
        let previous = offsets.get(&transcript.path).cloned().unwrap_or_default();
        let Ok(mut file) = File::open(&transcript.path) else {
            // Gone (deleted or cleaned up): forget it.
            offsets.remove(&transcript.path);
            continue;
        };
        let metadata = file.metadata().ok();
        let len = metadata.as_ref().map_or(0, |m| m.len());
        // A file shorter than what was read was replaced: start again.
        let start = if len < previous.offset {
            0
        } else {
            previous.offset
        };
        let previous = if start == 0 {
            Offset::default()
        } else {
            previous
        };
        let mut bytes = Vec::new();
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_to_end(&mut bytes).is_err() {
            keep.push(transcript.clone());
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let read = count(&text, start, &previous, transcript);
        rows.extend(read.rows);
        let done = read.next.offset >= len;
        offsets.insert(transcript.path.clone(), read.next);
        let stale = metadata
            .and_then(|m| m.modified().ok())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > FORGET_AFTER);
        if done && stale {
            offsets.remove(&transcript.path);
        } else {
            keep.push(transcript.clone());
        }
    }

    // Rows first, then offsets: a crash in between reads the same lines again next time,
    // with the same ids, which the upload ignores.
    for row in &rows {
        queue::append_line(&paths.token_queue, row)?;
    }
    save_offsets(&paths.transcript_offsets, &offsets)?;
    rewrite_locked(&paths.transcripts, &keep)?;
    drop(list);
    Ok(rows.len())
}

/// Rewrites the transcript list in place (its lock is held by the caller, so no rename).
fn rewrite_locked(path: &Path, refs: &[TranscriptRef]) -> Result<()> {
    let mut text = String::new();
    for transcript in refs {
        text.push_str(&serde_json::to_string(transcript)?);
        text.push('\n');
    }
    fs::write(path, text).with_context(|| format!("writing {}", path.display()))
}

fn load_offsets(path: &Path) -> BTreeMap<String, Offset> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_offsets(path: &Path, offsets: &BTreeMap<String, Offset>) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(offsets)?)
        .with_context(|| format!("writing {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))
}

/// Sends one batch of token rows; `Ok` means the server stored (or already had) every row.
pub trait TokenUploader {
    fn upload(&mut self, batch: &[TokenRow]) -> Result<()>;
}

#[derive(Debug, Default, PartialEq)]
pub struct TokenReport {
    pub uploaded: usize,
    pub remaining: usize,
    /// Rows of hidden projects, dropped before upload.
    pub dropped_hidden: usize,
}

const BATCH_SIZE: usize = 500;

/// Moves queued rows to the token outbox, drops rows of hidden projects, and uploads the rest
/// batch by batch, rewriting the outbox after each acknowledged batch.
pub fn upload(
    paths: &Paths,
    hidden_keys: &HashSet<String>,
    uploader: &mut impl TokenUploader,
) -> Result<TokenReport> {
    queue::move_lines(&paths.token_queue, &paths.token_outbox)?;
    let (rows, invalid) = queue::read_lines::<TokenRow>(&paths.token_outbox)?;
    let total = rows.len();
    let rows: Vec<TokenRow> = rows
        .into_iter()
        .filter(|r| r.repo_key.as_ref().is_none_or(|k| !hidden_keys.contains(k)))
        .collect();
    let mut report = TokenReport {
        dropped_hidden: total - rows.len(),
        remaining: rows.len(),
        ..TokenReport::default()
    };
    if report.dropped_hidden > 0 || invalid > 0 {
        queue::write_lines(&paths.token_outbox, &rows)?;
    }
    let mut rest = rows.as_slice();
    while !rest.is_empty() {
        let (batch, after) = rest.split_at(rest.len().min(BATCH_SIZE));
        uploader.upload(batch)?;
        rest = after;
        queue::write_lines(&paths.token_outbox, rest)?;
        report.uploaded += batch.len();
        report.remaining = rest.len();
    }
    Ok(report)
}

/// Whether there is token work for a sync: rows waiting, or transcripts to read.
pub fn pending(paths: &Paths) -> bool {
    [&paths.token_queue, &paths.token_outbox, &paths.transcripts]
        .iter()
        .any(|p| fs::metadata(p).is_ok_and(|m| m.len() > 0))
}

/// The repo keys token rows waiting for upload came from.
pub fn queued_repo_keys(paths: &Paths) -> HashSet<String> {
    [&paths.token_queue, &paths.token_outbox]
        .iter()
        .flat_map(|p| queue::read_lines::<TokenRow>(p).map_or_else(|_| Vec::new(), |(r, _)| r))
        .filter_map(|r| r.repo_key)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue::tests::event;
    use serde_json::json;

    fn transcript(text: &str) -> String {
        format!("{}/fixtures/claude-code/{text}", env!("CARGO_MANIFEST_DIR"))
    }

    fn reference(path: &str, agent: Option<&str>) -> TranscriptRef {
        TranscriptRef {
            session_id: "s1".into(),
            agent_id: agent.map(Into::into),
            path: path.into(),
            repo_key: Some("github.com/stevenyepes/teseo".into()),
            machine_id: None,
        }
    }

    #[test]
    fn counts_each_message_once_and_skips_what_it_cant_read() {
        let text = fs::read_to_string(transcript("transcript.jsonl")).unwrap();
        let read = count(&text, 0, &Offset::default(), &reference("/t.jsonl", None));
        // Two Opus messages (one written as three block lines), one Haiku message; the
        // synthetic error message, a user line and a broken line are skipped.
        assert_eq!(read.rows.len(), 2);
        let opus = read
            .rows
            .iter()
            .find(|r| r.model.as_deref() == Some("claude-opus-5-5"))
            .unwrap();
        assert_eq!(opus.requests, 2);
        assert_eq!(opus.input_tokens, 3 + 5);
        assert_eq!(opus.output_tokens, 412 + 88);
        assert_eq!(opus.cache_read_tokens, 20_120 + 21_004);
        assert_eq!(opus.cache_write_tokens, 1_800 + 610);
        assert_eq!(opus.occurred_at, "2026-12-14T10:00:21.000Z");
        assert_eq!(opus.tool, "claude-code");
        assert_eq!(opus.agent_id, None);
        let haiku = read
            .rows
            .iter()
            .find(|r| r.model.as_deref() == Some("claude-haiku-5-5"))
            .unwrap();
        assert_eq!((haiku.requests, haiku.output_tokens), (1, 40));
        assert_eq!(read.next.offset, text.len() as u64);
        assert_eq!(read.next.last_message_id.as_deref(), Some("msg_03"));
        // Ids are deterministic per session, agent, model and start offset.
        assert_eq!(
            opus.id,
            Uuid::new_v5(&NAMESPACE, b"tokens:s1:main:claude-opus-5-5:0")
        );
        let again = count(&text, 0, &Offset::default(), &reference("/t.jsonl", None));
        assert_eq!(again, read);
        // Nothing in a row is text from the transcript.
        let rows = serde_json::to_string(&read.rows).unwrap();
        assert!(!rows.contains("secret"));
    }

    #[test]
    fn a_subagent_transcript_has_its_agent_id() {
        let text = fs::read_to_string(transcript("subagent_transcript.jsonl")).unwrap();
        let read = count(
            &text,
            0,
            &Offset::default(),
            &reference("/a.jsonl", Some("a3f81c")),
        );
        assert_eq!(read.rows.len(), 1);
        let row = &read.rows[0];
        assert_eq!(row.agent_id.as_deref(), Some("a3f81c"));
        assert_eq!(row.model.as_deref(), Some("claude-sonnet-5-5"));
        assert_eq!(
            row.id,
            Uuid::new_v5(&NAMESPACE, b"tokens:s1:a3f81c:claude-sonnet-5-5:0")
        );
    }

    #[test]
    fn a_half_written_line_waits_for_the_next_read() {
        let full = fs::read_to_string(transcript("transcript.jsonl")).unwrap();
        let cut = full.len() - 30;
        let read = count(&full[..cut], 0, &Offset::default(), &reference("/t", None));
        assert!(read.next.offset < cut as u64);
        assert_eq!(
            &full[read.next.offset as usize - 1..read.next.offset as usize],
            "\n"
        );
    }

    fn setup() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::for_queue(dir.path().join("events.jsonl"));
        (dir, paths)
    }

    #[test]
    fn a_growing_file_is_read_from_where_it_stopped() {
        let (dir, paths) = setup();
        let full = fs::read_to_string(transcript("transcript.jsonl")).unwrap();
        // Split after the second line of the three-block message: the rest of it comes later.
        let split = full.match_indices('\n').nth(2).unwrap().0 + 1;
        let file = dir.path().join("session.jsonl");
        fs::write(&file, &full[..split]).unwrap();
        let path = file.to_string_lossy().into_owned();
        queue::append_line(&paths.transcripts, &reference(&path, None)).unwrap();

        assert_eq!(read_transcripts(&paths, SystemTime::now()).unwrap(), 1);
        // Nothing new: nothing queued.
        assert_eq!(read_transcripts(&paths, SystemTime::now()).unwrap(), 0);
        fs::write(&file, &full).unwrap();
        read_transcripts(&paths, SystemTime::now()).unwrap();

        let (rows, _) = queue::read_lines::<TokenRow>(&paths.token_queue).unwrap();
        let opus: Vec<&TokenRow> = rows
            .iter()
            .filter(|r| r.model.as_deref() == Some("claude-opus-5-5"))
            .collect();
        // The message split across reads counts once, in the first read.
        assert_eq!(opus.iter().map(|r| r.requests).sum::<u64>(), 2);
        assert_ne!(opus[0].id, opus[1].id);
        // The list keeps the transcript for later reads.
        let (refs, _) = queue::read_lines::<TranscriptRef>(&paths.transcripts).unwrap();
        assert_eq!(refs.len(), 1);
    }

    #[test]
    fn duplicate_hooks_read_a_transcript_once_and_gone_files_are_forgotten() {
        let (dir, paths) = setup();
        let file = dir.path().join("session.jsonl");
        fs::copy(transcript("transcript.jsonl"), &file).unwrap();
        let path = file.to_string_lossy().into_owned();
        for _ in 0..3 {
            queue::append_line(&paths.transcripts, &reference(&path, None)).unwrap();
        }
        queue::append_line(&paths.transcripts, &reference("/gone/x.jsonl", None)).unwrap();
        assert_eq!(read_transcripts(&paths, SystemTime::now()).unwrap(), 2);
        let (refs, _) = queue::read_lines::<TranscriptRef>(&paths.transcripts).unwrap();
        assert_eq!(refs, [reference(&path, None)]);
        // Fully read and a week old: forgotten.
        let later = SystemTime::now() + FORGET_AFTER + Duration::from_secs(60);
        read_transcripts(&paths, later).unwrap();
        let (refs, _) = queue::read_lines::<TranscriptRef>(&paths.transcripts).unwrap();
        assert!(refs.is_empty());
    }

    #[test]
    fn hooks_record_the_right_transcript() {
        let mut stop = event(1);
        stop.kind = "agent_stopped".into();
        let input = json!({ "transcript_path": "/home/me/.claude/projects/p/s.jsonl" });
        let r = transcript_ref(&input, &stop).unwrap();
        assert_eq!(r.path, "/home/me/.claude/projects/p/s.jsonl");
        assert_eq!(r.agent_id, None);

        let mut sub = event(1);
        sub.kind = "subagent_stopped".into();
        sub.agent_id = Some("a3f81c".into());
        let input = json!({
            "transcript_path": "/home/me/.claude/projects/p/s.jsonl",
            "agent_transcript_path": "/home/me/.claude/projects/p/s/subagents/agent-a3f81c.jsonl"
        });
        let r = transcript_ref(&input, &sub).unwrap();
        assert!(r.path.ends_with("agent-a3f81c.jsonl"));
        assert_eq!(r.agent_id.as_deref(), Some("a3f81c"));

        // Other hooks, relative paths and other files name nothing.
        let mut prompt = event(1);
        prompt.kind = "prompt_submitted".into();
        assert!(transcript_ref(&json!({ "transcript_path": "/a.jsonl" }), &prompt).is_none());
        assert!(transcript_ref(&json!({ "transcript_path": "a.jsonl" }), &stop).is_none());
        assert!(transcript_ref(&json!({ "transcript_path": "/etc/passwd" }), &stop).is_none());
    }

    #[test]
    fn codex_rows_count_uncached_input() {
        let input: Value = serde_json::from_str(
            &fs::read_to_string(format!(
                "{}/fixtures/codex/post_model_request.json",
                env!("CARGO_MANIFEST_DIR")
            ))
            .unwrap(),
        )
        .unwrap();
        let mut request = event(1);
        request.tool = "codex".into();
        request.kind = MODEL_REQUEST.into();
        request.model = Some("gpt-6.2-sol".into());
        let row = codex_row(&input, &request).unwrap();
        assert_eq!(row.tool, "codex");
        assert_eq!(row.requests, 1);
        assert_eq!(row.input_tokens, 1_234 - 1_024);
        assert_eq!(row.cache_read_tokens, 1_024);
        assert_eq!(row.output_tokens, 56);
        assert_eq!(row.cache_write_tokens, 0);
        assert_eq!(row.model.as_deref(), Some("gpt-6.2-sol"));
        let mut failed = input.clone();
        failed["token_usage"] = Value::Null;
        assert!(codex_row(&failed, &request).is_none());
    }

    struct Fake {
        batches: Vec<usize>,
        fail: bool,
    }
    impl TokenUploader for Fake {
        fn upload(&mut self, batch: &[TokenRow]) -> Result<()> {
            anyhow::ensure!(!self.fail, "offline");
            self.batches.push(batch.len());
            Ok(())
        }
    }

    fn row(n: u32, key: &str) -> TokenRow {
        TokenRow {
            id: Uuid::new_v4(),
            tool: "codex".into(),
            session_id: format!("s{n}"),
            agent_id: None,
            model: None,
            machine_id: None,
            occurred_at: "2026-12-14T10:00:00Z".into(),
            requests: 1,
            input_tokens: 1,
            output_tokens: 1,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            repo_key: Some(key.into()),
        }
    }

    #[test]
    fn uploads_rows_and_drops_hidden_projects() {
        let (_dir, paths) = setup();
        for n in 0..3 {
            queue::append_line(&paths.token_queue, &row(n, "github.com/me/a")).unwrap();
        }
        queue::append_line(&paths.token_queue, &row(9, "github.com/me/hidden")).unwrap();
        assert!(pending(&paths));
        assert_eq!(queued_repo_keys(&paths).len(), 2);
        let hidden = HashSet::from(["github.com/me/hidden".to_owned()]);

        let mut offline = Fake {
            batches: vec![],
            fail: true,
        };
        assert!(upload(&paths, &hidden, &mut offline).is_err());
        let (left, _) = queue::read_lines::<TokenRow>(&paths.token_outbox).unwrap();
        assert_eq!(left.len(), 3);

        let mut online = Fake {
            batches: vec![],
            fail: false,
        };
        let report = upload(&paths, &hidden, &mut online).unwrap();
        assert_eq!(report.uploaded, 3);
        assert_eq!(report.remaining, 0);
        assert_eq!(online.batches, [3]);
        assert!(!pending(&paths));
        // The upload never sends the local repo key.
        assert!(!COLUMNS.contains("repo_key"));
    }
}
