//! The local event queue.
//!
//! Hooks append one JSON line per event to `events.jsonl`, so they stay fast and
//! work offline. `teseo sync` moves those lines into `events.outbox.jsonl`
//! (holding the queue's file lock only for that move, so hooks never wait on the
//! network), uploads the outbox, and rewrites it without the acknowledged events.
//! Only `teseo sync` touches the outbox, and only one sync runs at a time.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};
use directories::ProjectDirs;
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::event::AgentEvent;

/// The queue file and the files `teseo sync` keeps next to it.
#[derive(Debug, Clone)]
pub struct Paths {
    /// Hooks append here.
    pub queue: PathBuf,
    /// Events taken from the queue that the server has not acknowledged yet.
    pub outbox: PathBuf,
    /// Held while a sync runs, so two syncs never upload at once.
    pub sync_lock: PathBuf,
    /// Its modification time is when a hook last started a background sync.
    pub sync_stamp: PathBuf,
    /// Output of the last background sync.
    pub sync_log: PathBuf,
    /// One stamp file per session: when its last `agent_active` event was recorded.
    pub activity_dir: PathBuf,
    /// Its modification time is when `teseo sync` last polled GitHub for pull requests.
    pub pr_poll_stamp: PathBuf,
    /// Claude Code transcripts to count tokens from, one line per hook that named one.
    pub transcripts: PathBuf,
    /// How far `teseo sync` has read each transcript.
    pub transcript_offsets: PathBuf,
    /// Token rows waiting for a sync: Codex hooks and transcript reads append here.
    pub token_queue: PathBuf,
    /// Token rows taken from the queue that the server has not acknowledged yet.
    pub token_outbox: PathBuf,
    /// Desktop presence rows waiting for a sync; `teseo presence` rewrites its open row here.
    pub presence_queue: PathBuf,
    /// Held while the presence queue is read or rewritten.
    pub presence_lock: PathBuf,
    /// The open presence row, so a restarted service can close it and continue from it.
    pub presence_state: PathBuf,
    /// Held for as long as a `teseo presence` service runs.
    pub presence_instance: PathBuf,
}

impl Paths {
    /// `TESEO_QUEUE` overrides the queue location; the other files sit next to it.
    pub fn from_env() -> Result<Self> {
        let queue = match std::env::var("TESEO_QUEUE") {
            Ok(path) => PathBuf::from(path),
            Err(_) => ProjectDirs::from("dev", "stevenyepes", "teseo")
                .context("could not determine a data directory")?
                .data_dir()
                .join("events.jsonl"),
        };
        Ok(Self::for_queue(queue))
    }

    pub fn for_queue(queue: PathBuf) -> Self {
        let stem = queue
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "events".to_owned());
        let sibling = |suffix: &str| queue.with_file_name(format!("{stem}.{suffix}"));
        Self {
            outbox: sibling("outbox.jsonl"),
            sync_lock: sibling("sync.lock"),
            sync_stamp: sibling("sync.stamp"),
            sync_log: sibling("sync.log"),
            activity_dir: sibling("activity"),
            pr_poll_stamp: sibling("prs.stamp"),
            transcripts: sibling("transcripts.jsonl"),
            transcript_offsets: sibling("transcripts.offsets.json"),
            token_queue: sibling("tokens.jsonl"),
            token_outbox: sibling("tokens.outbox.jsonl"),
            presence_queue: queue.with_file_name("presence-queue.jsonl"),
            presence_lock: queue.with_file_name("presence-queue.lock"),
            presence_state: queue.with_file_name("presence-state.json"),
            presence_instance: queue.with_file_name("presence.lock"),
            queue,
        }
    }

    pub fn ensure_dir(&self) -> Result<()> {
        if let Some(dir) = self.queue.parent().filter(|d| !d.as_os_str().is_empty()) {
            fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        }
        Ok(())
    }
}

/// Appends one event to the queue. Takes the queue's file lock, which `teseo
/// sync` holds only while it moves lines to the outbox (a few milliseconds).
pub fn append(paths: &Paths, event: &AgentEvent) -> Result<()> {
    paths.ensure_dir()?;
    append_line(&paths.queue, event)
}

/// Appends one JSON line to `path` under its file lock.
pub fn append_line<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .with_context(|| format!("opening {}", path.display()))?;
    file.lock()
        .with_context(|| format!("locking {}", path.display()))?;
    let mut line = serde_json::to_string(value)?;
    line.push('\n');
    file.write_all(line.as_bytes())?;
    Ok(())
}

/// Moves every queued line to the end of the outbox and empties the queue.
/// Returns how many lines moved. If the process dies between the two steps the
/// lines end up in both files; that is safe because uploads ignore duplicates.
pub fn move_to_outbox(paths: &Paths) -> Result<usize> {
    move_lines(&paths.queue, &paths.outbox)
}

/// Moves every line of `from` (taken under its lock) to the end of `to`, then empties `from`.
pub fn move_lines(from: &Path, to: &Path) -> Result<usize> {
    let mut queue = match OpenOptions::new().read(true).write(true).open(from) {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(0),
        Err(err) => return Err(err).with_context(|| format!("opening {}", from.display())),
    };
    queue
        .lock()
        .with_context(|| format!("locking {}", from.display()))?;
    let mut text = String::new();
    queue.read_to_string(&mut text)?;
    if text.is_empty() {
        return Ok(0);
    }
    if !text.ends_with('\n') {
        text.push('\n');
    }
    let mut outbox = OpenOptions::new()
        .create(true)
        .append(true)
        .open(to)
        .with_context(|| format!("opening {}", to.display()))?;
    outbox.write_all(text.as_bytes())?;
    outbox.sync_all()?;
    queue.set_len(0)?;
    queue.seek(SeekFrom::Start(0))?;
    queue.sync_all()?;
    Ok(text.lines().filter(|l| !l.trim().is_empty()).count())
}

/// `agent_active` is recorded at most this often per session. Tool calls come
/// seconds apart; one event per window is enough to show the agent is working.
pub const ACTIVITY_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Stamp files older than this are deleted by `teseo sync`.
const ACTIVITY_STAMP_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Whether `interval` has passed since the stamp file was last claimed, and if
/// so claims it now. Costs one `stat` when the slot is taken, so hooks stay fast.
pub fn claim_slot(stamp: &Path, now: SystemTime, interval: Duration) -> Result<bool> {
    if let Ok(modified) = fs::metadata(stamp).and_then(|m| m.modified())
        && now.duration_since(modified).is_ok_and(|age| age < interval)
    {
        return Ok(false);
    }
    let file = File::create(stamp).with_context(|| format!("writing {}", stamp.display()))?;
    file.set_modified(now)?;
    Ok(true)
}

/// Whether `interval` has passed since the stamp file was last claimed, without claiming it.
pub fn slot_free(stamp: &Path, now: SystemTime, interval: Duration) -> bool {
    fs::metadata(stamp)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|modified| now.duration_since(modified).ok())
        .is_none_or(|age| age >= interval)
}

/// Whether to record an `agent_active` event for this session now.
pub fn claim_activity(paths: &Paths, session_id: &str, now: SystemTime) -> Result<bool> {
    fs::create_dir_all(&paths.activity_dir)
        .with_context(|| format!("creating {}", paths.activity_dir.display()))?;
    claim_slot(&activity_stamp(paths, session_id), now, ACTIVITY_INTERVAL)
}

/// Session ids become file names, so keep only safe characters. A hash
/// suffix keeps two ids that differ only in unsafe characters apart.
fn activity_stamp(paths: &Paths, session_id: &str) -> PathBuf {
    let safe: String = session_id
        .chars()
        .take(100)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in session_id.bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    }
    paths.activity_dir.join(format!("{safe}-{hash:016x}"))
}

/// Deletes activity stamps of sessions idle for a day. Best effort.
pub fn prune_activity(paths: &Paths, now: SystemTime) {
    let Ok(entries) = fs::read_dir(&paths.activity_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let stale = entry.metadata().and_then(|m| m.modified()).is_ok_and(|m| {
            now.duration_since(m)
                .is_ok_and(|age| age > ACTIVITY_STAMP_MAX_AGE)
        });
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// What the outbox holds.
#[derive(Debug, Default)]
pub struct Outbox {
    pub events: Vec<AgentEvent>,
    /// Lines that are not valid events (for example a write cut short by a
    /// crash). They are dropped on the next rewrite so they never block uploads.
    pub invalid_lines: usize,
}

pub fn read_outbox(paths: &Paths) -> Result<Outbox> {
    let (events, invalid_lines) = read_lines(&paths.outbox)?;
    Ok(Outbox {
        events,
        invalid_lines,
    })
}

/// The JSON lines of `path` that parse as `T`, and how many did not. A missing file is empty.
pub fn read_lines<T: DeserializeOwned>(path: &Path) -> Result<(Vec<T>, usize)> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok((Vec::new(), 0)),
        Err(err) => return Err(err).with_context(|| format!("reading {}", path.display())),
    };
    let mut values = Vec::new();
    let mut invalid = 0;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match serde_json::from_str(line) {
            Ok(value) => values.push(value),
            Err(_) => invalid += 1,
        }
    }
    Ok((values, invalid))
}

/// Replaces the outbox with `events`, atomically, or deletes it when empty.
pub fn write_outbox(paths: &Paths, events: &[AgentEvent]) -> Result<()> {
    write_lines(&paths.outbox, events)
}

/// Replaces `path` with one JSON line per value, atomically, or deletes it when empty.
pub fn write_lines<T: Serialize>(path: &Path, values: &[T]) -> Result<()> {
    if values.is_empty() {
        return match fs::remove_file(path) {
            Err(err) if err.kind() != ErrorKind::NotFound => {
                Err(err).with_context(|| format!("removing {}", path.display()))
            }
            _ => Ok(()),
        };
    }
    let tmp = path.with_extension("jsonl.tmp");
    let mut file = File::create(&tmp).with_context(|| format!("creating {}", tmp.display()))?;
    for value in values {
        let mut line = serde_json::to_string(value)?;
        line.push('\n');
        file.write_all(line.as_bytes())?;
    }
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))
}

/// Events still waiting in the queue and the outbox (invalid lines not counted).
pub fn pending(paths: &Paths) -> Result<usize> {
    let queued = match fs::read_to_string(&paths.queue) {
        Ok(text) => text
            .lines()
            .filter(|l| serde_json::from_str::<AgentEvent>(l).is_ok())
            .count(),
        Err(err) if err.kind() == ErrorKind::NotFound => 0,
        Err(err) => return Err(err).with_context(|| format!("reading {}", paths.queue.display())),
    };
    Ok(queued + read_outbox(paths)?.events.len())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use uuid::Uuid;

    pub fn event(n: u32) -> AgentEvent {
        AgentEvent {
            id: Uuid::new_v4(),
            tool: "claude-code".into(),
            kind: "agent_stopped".into(),
            session_id: format!("s{n}"),
            repo_path: Some("/home/me/teseo".into()),
            repo_key: Some("github.com/stevenyepes/teseo".into()),
            worktree_path: None,
            branch: None,
            machine: Some("mac".into()),
            machine_id: None,
            agent_id: None,
            agent_type: None,
            model: None,
            detail: None,
            label: None,
            in_flight: None,
            permission_mode: None,
            effort: None,
            occurred_at: format!("2026-12-10T21:00:{:02}Z", n % 60),
        }
    }

    pub fn temp_paths() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::for_queue(dir.path().join("data/events.jsonl"));
        (dir, paths)
    }

    #[test]
    fn sibling_files_sit_next_to_the_queue() {
        let paths = Paths::for_queue(PathBuf::from("/tmp/t/events.jsonl"));
        assert_eq!(paths.outbox, PathBuf::from("/tmp/t/events.outbox.jsonl"));
        assert_eq!(paths.sync_lock, PathBuf::from("/tmp/t/events.sync.lock"));
        assert_eq!(paths.sync_stamp, PathBuf::from("/tmp/t/events.sync.stamp"));
    }

    #[test]
    fn activity_is_claimed_once_per_session_window() {
        let (_dir, paths) = temp_paths();
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let later = |secs| t0 + Duration::from_secs(secs);
        assert!(claim_activity(&paths, "s1", t0).unwrap());
        assert!(!claim_activity(&paths, "s1", later(299)).unwrap());
        // Another session has its own window.
        assert!(claim_activity(&paths, "s2", later(10)).unwrap());
        assert!(claim_activity(&paths, "s1", later(300)).unwrap());
        // Odd characters in a session id never escape the directory.
        assert!(claim_activity(&paths, "../../etc/x", t0).unwrap());
        assert!(claim_activity(&paths, "a/b", t0).unwrap());
        assert!(claim_activity(&paths, "a_b", t0).unwrap());
        assert_eq!(fs::read_dir(&paths.activity_dir).unwrap().count(), 5);

        prune_activity(&paths, later(24 * 60 * 60 + 200));
        let left: Vec<_> = fs::read_dir(&paths.activity_dir).unwrap().collect();
        assert_eq!(
            left.len(),
            1,
            "only s1, claimed at t0+300, is younger than a day"
        );
    }

    #[test]
    fn moves_queued_events_to_the_outbox_and_empties_the_queue() {
        let (_dir, paths) = temp_paths();
        assert_eq!(move_to_outbox(&paths).unwrap(), 0);
        let (a, b) = (event(1), event(2));
        append(&paths, &a).unwrap();
        append(&paths, &b).unwrap();
        assert_eq!(pending(&paths).unwrap(), 2);
        assert_eq!(move_to_outbox(&paths).unwrap(), 2);
        assert_eq!(fs::read_to_string(&paths.queue).unwrap(), "");

        // New events keep landing in the queue while the outbox is pending.
        let c = event(3);
        append(&paths, &c).unwrap();
        assert_eq!(move_to_outbox(&paths).unwrap(), 1);
        assert_eq!(read_outbox(&paths).unwrap().events, vec![a, b, c]);
    }

    #[test]
    fn skips_invalid_lines_and_rewrites_without_them() {
        let (_dir, paths) = temp_paths();
        paths.ensure_dir().unwrap();
        let good = event(1);
        fs::write(
            &paths.queue,
            format!(
                "{}\n{{\"id\":\"trunc",
                serde_json::to_string(&good).unwrap()
            ),
        )
        .unwrap();
        move_to_outbox(&paths).unwrap();
        let outbox = read_outbox(&paths).unwrap();
        assert_eq!(outbox.events, vec![good.clone()]);
        assert_eq!(outbox.invalid_lines, 1);
        write_outbox(&paths, &outbox.events).unwrap();
        assert_eq!(read_outbox(&paths).unwrap().invalid_lines, 0);
        write_outbox(&paths, &[]).unwrap();
        assert!(!paths.outbox.exists());
    }
}
