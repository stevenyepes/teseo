use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use anyhow::{Context, Result};
use directories::ProjectDirs;

use crate::event::AgentEvent;

/// Events are appended to a local JSONL file first so hooks stay fast and
/// work offline. `teseo sync` (not implemented yet) will upload them.
pub fn queue_path() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("TESEO_QUEUE") {
        return Ok(PathBuf::from(path));
    }
    let dirs = ProjectDirs::from("dev", "stevenyepes", "teseo")
        .context("could not determine a data directory")?;
    Ok(dirs.data_dir().join("events.jsonl"))
}

pub fn append(event: &AgentEvent) -> Result<()> {
    let path = queue_path()?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .with_context(|| format!("opening {}", path.display()))?;
    writeln!(file, "{}", serde_json::to_string(event)?)?;
    Ok(())
}
