//! `teseo sync`: uploads queued events to `agent_events` through PostgREST.
//!
//! Uploads are idempotent: each event carries a uuid made when the hook ran,
//! and the insert ignores rows whose id already exists, so a retry after a
//! lost response never duplicates an event.

use std::fs::{self, OpenOptions};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, bail};
use serde_json::Value;
use ureq::Agent;

use crate::auth;
use crate::config::{self, Config};
use crate::event::AgentEvent;
use crate::link::{self, Linked};
use crate::queue::{self, Paths};
use crate::rest::Rest;

/// Rows per request. Small enough for any request size limit, large enough
/// that a week offline uploads in a few requests.
pub const BATCH_SIZE: usize = 500;

/// A background sync starts at most this often.
pub const MIN_INTERVAL: Duration = Duration::from_secs(60);

/// The columns we send. Naming them lets PostgREST accept rows where optional
/// fields are missing, and leaves `owner_id` to its `auth.uid()` default.
/// The v2 columns need the V2.1 migration on the server, `machine_id` the V2.7 one, and
/// `label`, `in_flight` and the phase 2 kinds the V2.8 one, `permission_mode` and `effort`
/// the I.1 one. Events queued without a column upload it as null.
const COLUMNS: &str = "id,tool,kind,session_id,repo_path,repo_key,worktree_path,branch,machine,\
                       machine_id,agent_id,agent_type,model,detail,label,in_flight,\
                       permission_mode,effort,occurred_at";

/// Sends one batch; `Ok` means the server stored (or already had) every row.
pub trait Uploader {
    fn upload(&mut self, batch: &[AgentEvent]) -> Result<()>;
}

pub struct PostgrestUploader {
    url: String,
    anon_key: String,
    access_token: String,
    agent: Agent,
    /// `ignore-duplicates` for append-only rows, `merge-duplicates` for rows that change.
    resolution: &'static str,
}

impl PostgrestUploader {
    /// Uploads `agent_events`.
    pub fn new(config: &Config, access_token: String) -> Self {
        Self::for_table(config, access_token, "agent_events", COLUMNS)
    }

    /// Uploads `token_usage` (V2.8 migration).
    pub fn tokens(config: &Config, access_token: String) -> Self {
        Self::for_table(config, access_token, "token_usage", crate::tokens::COLUMNS)
    }

    /// Upserts `presence_intervals` (I.1 migration): the open row comes back with a later
    /// `ended_at`, so existing ids are updated.
    pub fn presence(config: &Config, access_token: String) -> Self {
        Self {
            resolution: "merge-duplicates",
            ..Self::for_table(
                config,
                access_token,
                "presence_intervals",
                crate::presence::COLUMNS,
            )
        }
    }

    fn for_table(config: &Config, access_token: String, table: &str, columns: &str) -> Self {
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            .build()
            .into();
        Self {
            url: format!(
                "{}/rest/v1/{table}?on_conflict=id&columns={columns}",
                config.supabase_url.trim_end_matches('/')
            ),
            anon_key: config.anon_key.clone(),
            access_token,
            agent,
            resolution: "ignore-duplicates",
        }
    }
}

impl Uploader for PostgrestUploader {
    fn upload(&mut self, batch: &[AgentEvent]) -> Result<()> {
        self.post(batch)
    }
}

impl crate::tokens::TokenUploader for PostgrestUploader {
    fn upload(&mut self, batch: &[crate::tokens::TokenRow]) -> Result<()> {
        self.post(batch)
    }
}

impl crate::presence::PresenceUploader for PostgrestUploader {
    fn upload(&mut self, batch: &[crate::presence::PresenceRow]) -> Result<()> {
        self.post(batch)
    }
}

impl PostgrestUploader {
    fn post<T: serde::Serialize>(&mut self, batch: &[T]) -> Result<()> {
        let response = self
            .agent
            .post(&self.url)
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .header(
                "Prefer",
                &format!("resolution={},return=minimal", self.resolution),
            )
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
    /// Events of hidden projects, dropped before upload.
    pub dropped_hidden: usize,
    pub linked: Linked,
    pub pull_requests: crate::prs::PollReport,
    /// Why the PR poll failed as a whole, if it did; it never fails the sync.
    pub pull_request_error: Option<String>,
    pub tokens: crate::tokens::TokenReport,
    /// Why token counts didn't upload this time, if they didn't; they stay queued.
    pub token_error: Option<String>,
    pub presence: crate::presence::PresenceReport,
    /// Why desktop presence rows didn't upload this time, if they didn't; they stay queued.
    pub presence_error: Option<String>,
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

    queue::prune_activity(paths, SystemTime::now());

    // Move hook events out of the queue even when we can't upload, so the
    // queue the hooks lock stays small.
    queue::move_to_outbox(paths)?;
    let has_events = !queue::read_outbox(paths)?.events.is_empty();

    let config_path = config::config_path()?;
    let Some(mut config) = config::load(&config_path)? else {
        if !has_events {
            return Ok(Some(Report::default()));
        }
        bail!(
            "not signed in, so {} events stay queued; run `teseo login`",
            queue::pending(paths)?
        );
    };
    // Nothing to upload and no PR poll due: no need to touch the network.
    let poll_due = queue::slot_free(&paths.pr_poll_stamp, SystemTime::now(), PR_POLL_INTERVAL);
    let has_tokens = crate::tokens::pending(paths);
    let has_presence = crate::presence::pending(paths);
    if !has_events && !has_tokens && !has_presence && !poll_due {
        return Ok(Some(Report::default()));
    }
    let token = auth::access_token(&config_path, &mut config)
        .with_context(|| format!("{} events stay queued", queue::pending(paths).unwrap_or(0)))?;

    let mut store = Rest::new(&config, token.clone());
    let mut report = Report::default();
    if has_events {
        // Create missing projects, features and branch links first, so the board has them
        // by the time the events arrive. A failure here never blocks the upload: the
        // engine links events at read time, and the next sync tries again.
        if let Err(err) = register_machine(&store) {
            eprintln!("teseo: machine not registered: {err:#}");
        }
        let (linked, dropped_hidden) = match link_outbox(paths, &mut store, &config.user_id) {
            Ok(result) => result,
            Err(err) => {
                eprintln!("teseo: linking skipped: {err:#}");
                (Linked::default(), 0)
            }
        };

        let mut uploader = PostgrestUploader::new(&config, token.clone());
        report = upload_outbox(paths, &mut uploader)?;
        report.linked = linked;
        report.dropped_hidden = dropped_hidden;
    }

    // Token counts, after the events. A failure leaves them queued for the next sync.
    if has_tokens {
        let result = upload_tokens(paths, &mut store, &config, token.clone());
        match result {
            Ok(tokens) => report.tokens = tokens,
            Err(err) => report.token_error = Some(format!("{err:#}")),
        }
    }

    // Desktop presence, after events and tokens. A failure leaves the rows queued.
    if has_presence {
        let mut uploader = PostgrestUploader::presence(&config, token.clone());
        match crate::presence::upload(paths, &mut uploader) {
            Ok(presence) => report.presence = presence,
            Err(err) => report.presence_error = Some(format!("{err:#}")),
        }
    }

    // Pull requests, after the events: at most every 5 minutes, quietly skipped without a
    // GitHub token, and never a reason for the sync to fail.
    if let Some(github_token) = crate::github::token(&config)
        && queue::claim_slot(&paths.pr_poll_stamp, SystemTime::now(), PR_POLL_INTERVAL)?
    {
        let mut github = crate::github::Api::new(github_token);
        match crate::prs::poll(
            &mut store,
            &mut github,
            &config.user_id,
            time::OffsetDateTime::now_utc(),
        ) {
            Ok(polled) => report.pull_requests = polled,
            Err(err) => report.pull_request_error = Some(format!("{err:#}")),
        }
    }
    Ok(Some(report))
}

/// Reads new transcript lines into token rows, then uploads the token outbox, leaving out
/// rows of hidden projects.
fn upload_tokens(
    paths: &Paths,
    store: &mut Rest,
    config: &Config,
    token: String,
) -> Result<crate::tokens::TokenReport> {
    crate::tokens::read_transcripts(paths, SystemTime::now())?;
    let keys = crate::tokens::queued_repo_keys(paths);
    let hidden: std::collections::HashSet<String> = if keys.is_empty() {
        Default::default()
    } else {
        link::LinkStore::projects(store)?
            .into_iter()
            .filter(|p| p.hidden)
            .filter_map(|p| p.repo_key)
            .filter(|k| keys.contains(k))
            .collect()
    };
    let mut uploader = PostgrestUploader::tokens(config, token);
    crate::tokens::upload(paths, &hidden, &mut uploader)
}

/// GitHub is polled for pull requests at most this often.
pub const PR_POLL_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Sends this machine's row now, when signed in (after `teseo machine <name>`).
pub fn register_machine_now() -> Result<()> {
    let config_path = config::config_path()?;
    let Some(mut config) = config::load(&config_path)? else {
        bail!("not signed in");
    };
    let token = auth::access_token(&config_path, &mut config)?;
    register_machine(&Rest::new(&config, token))
}

/// Upserts this machine's row, so the app can show its name on agent runs.
fn register_machine(store: &Rest) -> Result<()> {
    let host = crate::machine::hostname();
    let this = crate::machine::ensure(&crate::machine::path()?, host.as_deref())?;
    let now = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .context("formatting the time")?;
    store.merge_rows(
        "machines",
        &[crate::machine::row(&this, host.as_deref(), &now)],
    )
}

/// Links the outbox's repos and branches, then drops events of hidden projects.
pub fn link_outbox(
    paths: &Paths,
    store: &mut impl link::LinkStore,
    owner_id: &str,
) -> Result<(Linked, usize)> {
    let outbox = queue::read_outbox(paths)?;
    let now = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .context("formatting the time")?;
    let linked = link::link(&outbox.events, store, owner_id, &now, &link::Git)?;
    let keep: Vec<AgentEvent> = outbox
        .events
        .iter()
        .filter(|e| {
            e.repo_key
                .as_ref()
                .is_none_or(|k| !linked.hidden_keys.contains(k))
        })
        .cloned()
        .collect();
    let dropped = outbox.events.len() - keep.len();
    if dropped > 0 || outbox.invalid_lines > 0 {
        queue::write_outbox(paths, &keep)?;
    }
    Ok((linked, dropped))
}

/// Hook events after which a background sync starts: the agent has finished
/// a turn (however it ended) or a session, so there is something worth uploading.
pub fn triggers_upload(kind: &str) -> bool {
    matches!(
        kind,
        "agent_stopped" | "agent_failed" | "agent_interrupted" | "session_end"
    )
}

/// Starts `teseo sync` in the background, detached from the hook, at most once
/// a minute. Returns right after the spawn; the sync's output goes to the sync log.
pub fn spawn_background(paths: &Paths) -> Result<bool> {
    paths.ensure_dir()?;
    if !queue::claim_slot(&paths.sync_stamp, SystemTime::now(), MIN_INTERVAL)? {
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
    fn old_and_new_queue_lines_upload_together() {
        let (_dir, paths) = temp_paths();
        // A line queued by a CLI from before I.5, then one with both fields.
        let old = r#"{"id":"6f1c2b9e-0000-4000-8000-000000000001","tool":"claude-code","kind":"agent_stopped","session_id":"s","occurred_at":"2026-12-10T21:00:00Z"}"#;
        std::fs::create_dir_all(paths.queue.parent().unwrap()).unwrap();
        std::fs::write(&paths.queue, format!("{old}\n")).unwrap();
        let new = AgentEvent {
            permission_mode: Some("acceptEdits".into()),
            effort: Some("high".into()),
            ..event(2)
        };
        queue::append(&paths, &new).unwrap();
        let mut fake = Fake::default();
        let report = upload_outbox(&paths, &mut fake).unwrap();
        assert_eq!((report.uploaded, report.dropped_invalid), (2, 0));
        let sent = fake.batches.concat();
        assert_eq!(sent[0].permission_mode, None);
        assert_eq!(sent[1], new);
        assert!(COLUMNS.contains(",permission_mode,effort,"));
    }

    #[test]
    fn background_sync_starts_at_most_once_a_minute() {
        let dir = tempfile::tempdir().unwrap();
        let stamp = dir.path().join("events.sync.stamp");
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let claim = |t| queue::claim_slot(&stamp, t, MIN_INTERVAL).unwrap();
        assert!(claim(t0));
        assert!(!claim(t0 + Duration::from_secs(59)));
        assert!(claim(t0 + Duration::from_secs(60)));
        assert!(!claim(t0 + Duration::from_secs(61)));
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

    #[test]
    fn presence_rows_upsert_while_events_and_tokens_only_insert() {
        let config = Config {
            supabase_url: "http://localhost:54321/".into(),
            anon_key: "anon".into(),
            user_id: "u".into(),
            email: "me@example.com".into(),
            refresh_token: "r".into(),
            access_token: None,
            expires_at: None,
            github_token: None,
        };
        let presence = PostgrestUploader::presence(&config, "t".into());
        assert_eq!(presence.resolution, "merge-duplicates");
        assert_eq!(
            presence.url,
            "http://localhost:54321/rest/v1/presence_intervals?on_conflict=id\
             &columns=id,machine_id,source,state,started_at,ended_at"
        );
        assert_eq!(
            PostgrestUploader::new(&config, "t".into()).resolution,
            "ignore-duplicates"
        );
        assert_eq!(
            PostgrestUploader::tokens(&config, "t".into()).resolution,
            "ignore-duplicates"
        );
    }
}
