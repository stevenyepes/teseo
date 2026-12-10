//! The local event queue.
//!
//! Hooks append one JSON line per event to `events.jsonl`, so they stay fast and
//! work offline. `teseo sync` moves those lines into `events.outbox.jsonl`
//! (holding the queue's file lock only for that move, so hooks never wait on the
//! network), uploads the outbox, and rewrites it without the acknowledged events.
//! Only `teseo sync` touches the outbox, and only one sync runs at a time.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;

use anyhow::{Context, Result};
use directories::ProjectDirs;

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
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.queue)
        .with_context(|| format!("opening {}", paths.queue.display()))?;
    file.lock()
        .with_context(|| format!("locking {}", paths.queue.display()))?;
    let mut line = serde_json::to_string(event)?;
    line.push('\n');
    file.write_all(line.as_bytes())?;
    Ok(())
}

/// Moves every queued line to the end of the outbox and empties the queue.
/// Returns how many lines moved. If the process dies between the two steps the
/// lines end up in both files; that is safe because uploads ignore duplicates.
pub fn move_to_outbox(paths: &Paths) -> Result<usize> {
    let mut queue = match OpenOptions::new().read(true).write(true).open(&paths.queue) {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(0),
        Err(err) => return Err(err).with_context(|| format!("opening {}", paths.queue.display())),
    };
    queue
        .lock()
        .with_context(|| format!("locking {}", paths.queue.display()))?;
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
        .open(&paths.outbox)
        .with_context(|| format!("opening {}", paths.outbox.display()))?;
    outbox.write_all(text.as_bytes())?;
    outbox.sync_all()?;
    queue.set_len(0)?;
    queue.seek(SeekFrom::Start(0))?;
    queue.sync_all()?;
    Ok(text.lines().filter(|l| !l.trim().is_empty()).count())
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
    let text = match fs::read_to_string(&paths.outbox) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Outbox::default()),
        Err(err) => return Err(err).with_context(|| format!("reading {}", paths.outbox.display())),
    };
    let mut outbox = Outbox::default();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match serde_json::from_str(line) {
            Ok(event) => outbox.events.push(event),
            Err(_) => outbox.invalid_lines += 1,
        }
    }
    Ok(outbox)
}

/// Replaces the outbox with `events`, atomically, or deletes it when empty.
pub fn write_outbox(paths: &Paths, events: &[AgentEvent]) -> Result<()> {
    if events.is_empty() {
        return match fs::remove_file(&paths.outbox) {
            Err(err) if err.kind() != ErrorKind::NotFound => {
                Err(err).with_context(|| format!("removing {}", paths.outbox.display()))
            }
            _ => Ok(()),
        };
    }
    let tmp = paths.outbox.with_extension("jsonl.tmp");
    let mut file = File::create(&tmp).with_context(|| format!("creating {}", tmp.display()))?;
    for event in events {
        let mut line = serde_json::to_string(event)?;
        line.push('\n');
        file.write_all(line.as_bytes())?;
    }
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, &paths.outbox).with_context(|| format!("writing {}", paths.outbox.display()))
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
            branch: None,
            machine: Some("mac".into()),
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
