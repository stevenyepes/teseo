//! Which machine an agent ran on (V2.7, `docs/TASKS-v2.md`).
//!
//! Hostnames change (a Mac's follows the network), so the CLI makes a stable id once
//! and keeps it with a name Steven picks in `machine.json`, next to the config. Hooks
//! stamp the id on every event; sync upserts the `machines` row with the name.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::config;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Machine {
    pub id: Uuid,
    pub name: String,
}

/// `machine.json` in the config directory (next to `TESEO_CONFIG` when that is set).
pub fn path() -> Result<PathBuf> {
    Ok(config::config_path()?.with_file_name("machine.json"))
}

pub fn load(path: &Path) -> Result<Option<Machine>> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .with_context(|| format!("parsing {}", path.display())),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).with_context(|| format!("reading {}", path.display())),
    }
}

/// Writes atomically, so a hook never reads half a file.
pub fn save(path: &Path, machine: &Machine) -> Result<()> {
    if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(machine)?)
        .with_context(|| format!("writing {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))
}

/// The machine, made on first use: a new id, named after the hostname.
pub fn ensure(path: &Path, hostname: Option<&str>) -> Result<Machine> {
    if let Some(machine) = load(path)? {
        return Ok(machine);
    }
    let machine = Machine {
        id: Uuid::new_v4(),
        name: hostname
            .map(short_hostname)
            .filter(|n| !n.is_empty())
            .unwrap_or("This computer")
            .to_owned(),
    };
    save(path, &machine)?;
    Ok(machine)
}

/// Renames the machine, keeping its id.
pub fn rename(path: &Path, name: &str, hostname: Option<&str>) -> Result<Machine> {
    let mut machine = ensure(path, hostname)?;
    machine.name = name.trim().to_owned();
    save(path, &machine)?;
    Ok(machine)
}

/// `Stevens-MacBook-Pro.local` is shown as `Stevens-MacBook-Pro`.
fn short_hostname(hostname: &str) -> &str {
    let hostname = hostname.trim();
    hostname.strip_suffix(".local").unwrap_or(hostname)
}

pub fn hostname() -> Option<String> {
    let out = Command::new("hostname").output().ok()?;
    let name = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (!name.is_empty()).then_some(name)
}

/// The `machines` row sync upserts: name and last seen change, the id never does.
pub fn row(machine: &Machine, hostname: Option<&str>, now: &str) -> Value {
    json!({
        "id": machine.id,
        "name": machine.name,
        "os": std::env::consts::OS,
        "hostname": hostname,
        "last_seen_at": now,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_stable_machine_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("machine.json");
        let first = ensure(&path, Some("Stevens-MacBook-Pro.local")).unwrap();
        assert_eq!(first.name, "Stevens-MacBook-Pro");
        // A later hostname doesn't change the id or the name.
        let again = ensure(&path, Some("other-host")).unwrap();
        assert_eq!(again, first);
    }

    #[test]
    fn rename_keeps_the_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("machine.json");
        let first = ensure(&path, None).unwrap();
        assert_eq!(first.name, "This computer");
        let renamed = rename(&path, "  Mac ", None).unwrap();
        assert_eq!(renamed.id, first.id);
        assert_eq!(renamed.name, "Mac");
        assert_eq!(load(&path).unwrap(), Some(renamed));
    }

    #[test]
    fn row_carries_name_os_and_last_seen() {
        let machine = Machine {
            id: Uuid::nil(),
            name: "CachyOS".into(),
        };
        let row = row(&machine, Some("stvcloudcachy"), "2026-12-11T20:00:00Z");
        assert_eq!(row["name"], "CachyOS");
        assert_eq!(row["hostname"], "stvcloudcachy");
        assert_eq!(row["last_seen_at"], "2026-12-11T20:00:00Z");
        assert!(row["os"].is_string());
    }
}
