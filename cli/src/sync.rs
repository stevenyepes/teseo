//! `teseo sync`: uploads queued events to `agent_events` through PostgREST.
//!
//! Uploads are idempotent: each event carries a uuid made when the hook ran,
//! and the insert ignores rows whose id already exists, so a retry after a
//! lost response never duplicates an event.

use std::fs::{self, OpenOptions};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, bail};
use serde_json::Value;
use ureq::Agent;

use crate::auth;
use crate::config::{self, Config};
use crate::event::AgentEvent;
use crate::queue::{self, Paths};

/// Rows per request. Small enough for any request size limit, large enough
/// that a week offline uploads in a few requests.
pub const BATCH_SIZE: usize = 500;

/// A background sync starts at most this often.
pub const MIN_INTERVAL: Duration = Duration::from_secs(60);

/// The columns we send. Naming them lets PostgREST accept rows where optional
/// fields are missing, and leaves `owner_id` to its `auth.uid()` default.
const COLUMNS: &str = "id,tool,kind,session_id,repo_path,branch,machine,occurred_at";

/// Sends one batch; `Ok` means the server stored (or already had) every row.
pub trait Uploader {
    fn upload(&mut self, batch: &[AgentEvent]) -> Result<()>;
}

pub struct PostgrestUploader {
    url: String,
    anon_key: String,
    access_token: String,
    agent: Agent,
}

impl PostgrestUploader {
    pub fn new(config: &Config, access_token: String) -> Self {
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            .build()
            .into();
        Self {
            url: format!(
                "{}/rest/v1/agent_events?on_conflict=id&columns={COLUMNS}",
                config.supabase_url.trim_end_matches('/')
            ),
            anon_key: config.anon_key.clone(),
            access_token,
            agent,
        }
    }
}

impl Uploader for PostgrestUploader {
    fn upload(&mut self, batch: &[AgentEvent]) -> Result<()> {
        let response = self
            .agent
            .post(&self.url)
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .header("Prefer", "resolution=ignore-duplicates,return=minimal")
            .send_json(batch)
            .context("could not reach Supabase")?;
        let status = response.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(());
        }
        let body = response.into_body().read_to_string().unwrap_or_default();
        bail!("{}", postgrest_error(status, &body));
    }
}

fn postgrest_error(status: u16, body: &str) -> String {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let message = ["message", "msg", "error"]
        .iter()
        .find_map(|key| json.get(key).and_then(Value::as_str))
        .map(str::to_owned)
        .unwrap_or_else(|| "upload failed".to_owned());
    format!("Supabase rejected the upload: {message} (HTTP {status})")
}

#[derive(Debug, Default, PartialEq)]
pub struct Report {
    pub uploaded: usize,
    pub remaining: usize,
    pub dropped_invalid: usize,
}

/// Moves the queue into the outbox, then uploads the outbox batch by batch,
/// rewriting it after each acknowledged batch. Stops at the first failure and
/// leaves the rest for the next sync.
pub fn upload_outbox(paths: &Paths, uploader: &mut impl Uploader) -> Result<Report> {
    queue::move_to_outbox(paths)?;
    let outbox = queue::read_outbox(paths)?;
    let mut report = Report {
        dropped_invalid: outbox.invalid_lines,
        remaining: outbox.events.len(),
        ..Report::default()
    };
    let mut rest = outbox.events.as_slice();
    if outbox.invalid_lines > 0 {
        queue::write_outbox(paths, rest)?;
    }
    while !rest.is_empty() {
        let (batch, after) = rest.split_at(rest.len().min(BATCH_SIZE));
        uploader.upload(batch).with_context(|| {
            format!(
                "{} events uploaded, {} still queued",
                report.uploaded, report.remaining
            )
        })?;
        rest = after;
        queue::write_outbox(paths, rest)?;
        report.uploaded += batch.len();
        report.remaining = rest.len();
    }
    Ok(report)
}

/// `teseo sync`. Returns `Ok(None)` when another sync is already running.
pub fn run(paths: &Paths) -> Result<Option<Report>> {
    paths.ensure_dir()?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&paths.sync_lock)
        .with_context(|| format!("opening {}", paths.sync_lock.display()))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => return Ok(None),
        Err(fs::TryLockError::Error(err)) => {
            return Err(err).with_context(|| format!("locking {}", paths.sync_lock.display()));
        }
    }

    // Move hook events out of the queue even when we can't upload, so the
    // queue the hooks lock stays small.
    queue::move_to_outbox(paths)?;
    if queue::read_outbox(paths)?.events.is_empty() {
        return Ok(Some(Report::default()));
    }

    let config_path = config::config_path()?;
    let Some(mut config) = config::load(&config_path)? else {
        bail!(
            "not signed in, so {} events stay queued; run `teseo login`",
            queue::pending(paths)?
        );
    };
    let token = auth::access_token(&config_path, &mut config)
        .with_context(|| format!("{} events stay queued", queue::pending(paths).unwrap_or(0)))?;
    let mut uploader = PostgrestUploader::new(&config, token);
    upload_outbox(paths, &mut uploader).map(Some)
}

/// Hook events after which a background sync starts: the agent has finished
/// a turn or a session, so there is something worth uploading.
pub fn triggers_upload(kind: &str) -> bool {
    matches!(kind, "agent_stopped" | "session_end")
}

/// Whether a background sync is due, and if so records that one is starting.
/// Uses the stamp file's modification time, so it costs one `stat` on the hook path.
pub fn claim_background_slot(stamp: &Path, now: SystemTime) -> Result<bool> {
    if let Ok(modified) = fs::metadata(stamp).and_then(|m| m.modified())
        && now
            .duration_since(modified)
            .is_ok_and(|age| age < MIN_INTERVAL)
    {
        return Ok(false);
    }
    let file = fs::File::create(stamp).with_context(|| format!("writing {}", stamp.display()))?;
    file.set_modified(now)?;
    Ok(true)
}

/// Starts `teseo sync` in the background, detached from the hook, at most once
/// a minute. Returns right after the spawn; the sync's output goes to the sync log.
pub fn spawn_background(paths: &Paths) -> Result<bool> {
    paths.ensure_dir()?;
    if !claim_background_slot(&paths.sync_stamp, SystemTime::now())? {
        return Ok(false);
    }
    let log = fs::File::create(&paths.sync_log)
        .with_context(|| format!("creating {}", paths.sync_log.display()))?;
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg("sync")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    detach(&mut command);
    command.spawn().context("starting a background sync")?;
    Ok(true)
}

/// Puts the child in its own process group (Unix) or console-less process
/// (Windows), so it outlives the hook and the agent never waits on it.
#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}

#[cfg(not(any(unix, windows)))]
fn detach(_command: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue::tests::{event, temp_paths};
    use anyhow::anyhow;

    /// Records batches and fails on the call numbers in `fail_on`.
    #[derive(Default)]
    struct Fake {
        batches: Vec<Vec<AgentEvent>>,
        fail_on: Vec<usize>,
        calls: usize,
    }

    impl Uploader for Fake {
        fn upload(&mut self, batch: &[AgentEvent]) -> Result<()> {
            self.calls += 1;
            if self.fail_on.contains(&self.calls) {
                return Err(anyhow!("offline"));
            }
            self.batches.push(batch.to_vec());
            Ok(())
        }
    }

    #[test]
    fn uploads_in_batches_and_empties_the_outbox() {
        let (_dir, paths) = temp_paths();
        let events: Vec<_> = (0..(BATCH_SIZE as u32 * 2 + 3)).map(event).collect();
        for e in &events {
            queue::append(&paths, e).unwrap();
        }
        let mut fake = Fake::default();
        let report = upload_outbox(&paths, &mut fake).unwrap();
        assert_eq!(report.uploaded, events.len());
        assert_eq!(report.remaining, 0);
        let sizes: Vec<_> = fake.batches.iter().map(Vec::len).collect();
        assert_eq!(sizes, vec![BATCH_SIZE, BATCH_SIZE, 3]);
        assert_eq!(fake.batches.concat(), events);
        assert_eq!(queue::pending(&paths).unwrap(), 0);
    }

    #[test]
    fn keeps_unacknowledged_events_and_retries_them_next_time() {
        let (_dir, paths) = temp_paths();
        let events: Vec<_> = (0..(BATCH_SIZE as u32 + 5)).map(event).collect();
        for e in &events {
            queue::append(&paths, e).unwrap();
        }
        let mut fake = Fake {
            fail_on: vec![2],
            ..Fake::default()
        };
        assert!(upload_outbox(&paths, &mut fake).is_err());
        assert_eq!(fake.batches.concat(), events[..BATCH_SIZE]);
        assert_eq!(
            queue::read_outbox(&paths).unwrap().events,
            events[BATCH_SIZE..]
        );

        // An event recorded while offline joins the retry, after the older ones.
        let late = event(9999);
        queue::append(&paths, &late).unwrap();
        let mut fake = Fake::default();
        let report = upload_outbox(&paths, &mut fake).unwrap();
        assert_eq!(report.uploaded, 6);
        let mut expected = events[BATCH_SIZE..].to_vec();
        expected.push(late);
        assert_eq!(fake.batches.concat(), expected);
        assert_eq!(queue::pending(&paths).unwrap(), 0);
    }

    #[test]
    fn offline_first_batch_keeps_everything() {
        let (_dir, paths) = temp_paths();
        queue::append(&paths, &event(1)).unwrap();
        let mut fake = Fake {
            fail_on: vec![1],
            ..Fake::default()
        };
        let err = upload_outbox(&paths, &mut fake).unwrap_err();
        assert!(format!("{err:#}").contains("1 still queued"));
        assert_eq!(queue::pending(&paths).unwrap(), 1);
    }

    #[test]
    fn background_sync_starts_at_most_once_a_minute() {
        let dir = tempfile::tempdir().unwrap();
        let stamp = dir.path().join("events.sync.stamp");
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert!(claim_background_slot(&stamp, t0).unwrap());
        assert!(!claim_background_slot(&stamp, t0 + Duration::from_secs(59)).unwrap());
        assert!(claim_background_slot(&stamp, t0 + Duration::from_secs(60)).unwrap());
        assert!(!claim_background_slot(&stamp, t0 + Duration::from_secs(61)).unwrap());
    }

    #[test]
    fn reads_postgrest_errors() {
        let msg = postgrest_error(
            401,
            r#"{"code":"PGRST301","message":"JWT expired","details":null}"#,
        );
        assert_eq!(msg, "Supabase rejected the upload: JWT expired (HTTP 401)");
        assert!(postgrest_error(502, "<html>").contains("HTTP 502"));
    }
}
