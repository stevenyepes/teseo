//! The signed-in session, stored in a config file only the user can read.
//!
//! It holds the Supabase URL, the anon key and the tokens, never the password.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Config {
    /// Supabase project URL without a trailing slash, e.g. `http://localhost:54321`.
    pub supabase_url: String,
    /// Public anon key, sent as the `apikey` header.
    pub anon_key: String,
    pub user_id: String,
    pub email: String,
    /// Supabase rotates refresh tokens, so every refresh saves the new one.
    pub refresh_token: String,
    /// Cached so commands that run close together don't refresh every time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    /// Unix seconds when `access_token` expires.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    /// A read-only GitHub token from `teseo login --github`, used to poll pull requests
    /// when the GitHub CLI (`gh auth token`) has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_token: Option<String>,
}

/// Refresh this many seconds before the access token expires.
const REFRESH_MARGIN_SECS: i64 = 60;

impl Config {
    /// The cached access token, if it is still valid at `now` (Unix seconds).
    pub fn usable_access_token(&self, now: i64) -> Option<&str> {
        match (&self.access_token, self.expires_at) {
            (Some(token), Some(expires_at)) if expires_at - REFRESH_MARGIN_SECS > now => {
                Some(token)
            }
            _ => None,
        }
    }
}

/// `TESEO_CONFIG` overrides the default location (handy for tests and a second account).
pub fn config_path() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("TESEO_CONFIG") {
        return Ok(PathBuf::from(path));
    }
    let dirs = ProjectDirs::from("dev", "stevenyepes", "teseo")
        .context("could not determine a config directory")?;
    Ok(dirs.config_dir().join("config.json"))
}

/// Reads the config, or `None` when nobody is signed in.
pub fn load(path: &Path) -> Result<Option<Config>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("reading {}", path.display())),
    };
    let config = serde_json::from_str(&text)
        .with_context(|| format!("parsing {} (run `teseo login` again)", path.display()))?;
    Ok(Some(config))
}

/// Writes the config atomically with 0600 permissions, so a crash never leaves
/// a half-written file and the tokens are never readable by other users.
pub fn save(path: &Path, config: &Config) -> Result<()> {
    if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        create_private_dir(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    // Mode bits only apply when a file is created, so start from a fresh file.
    match fs::remove_file(&tmp) {
        Err(err) if err.kind() != ErrorKind::NotFound => {
            return Err(err).with_context(|| format!("removing {}", tmp.display()));
        }
        _ => {}
    }
    let mut file = private_file_options()
        .open(&tmp)
        .with_context(|| format!("creating {}", tmp.display()))?;
    file.write_all(serde_json::to_string_pretty(config)?.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}

/// Deletes the config. Returns whether there was one.
pub fn remove(path: &Path) -> Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err).with_context(|| format!("removing {}", path.display())),
    }
}

#[cfg(unix)]
fn private_file_options() -> fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    options
}

#[cfg(not(unix))]
fn private_file_options() -> fs::OpenOptions {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    options
}

fn create_private_dir(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .with_context(|| format!("creating {}", dir.display()))
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Config {
        Config {
            supabase_url: "http://localhost:54321".into(),
            anon_key: "anon".into(),
            user_id: "6f1c2b9e-0000-4000-8000-000000000001".into(),
            email: "me@example.com".into(),
            refresh_token: "refresh-1".into(),
            access_token: Some("access-1".into()),
            expires_at: Some(1_000_000),
            github_token: None,
        }
    }

    #[test]
    fn missing_file_means_signed_out() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(&dir.path().join("config.json")).unwrap(), None);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/teseo/config.json");
        save(&path, &sample()).unwrap();
        assert_eq!(load(&path).unwrap(), Some(sample()));
    }

    #[test]
    fn save_overwrites_and_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        save(&path, &sample()).unwrap();
        let rotated = Config {
            refresh_token: "refresh-2".into(),
            ..sample()
        };
        save(&path, &rotated).unwrap();
        assert_eq!(load(&path).unwrap(), Some(rotated));
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, vec!["config.json"]);
    }

    #[test]
    fn config_never_contains_a_password_field() {
        let json = serde_json::to_value(sample()).unwrap();
        assert!(json.get("password").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teseo/config.json");
        save(&path, &sample()).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let dir_mode = fs::metadata(path.parent().unwrap())
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
    }

    #[test]
    fn remove_reports_whether_signed_in() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        save(&path, &sample()).unwrap();
        assert!(remove(&path).unwrap());
        assert!(!remove(&path).unwrap());
    }

    #[test]
    fn reads_config_without_cached_access_token() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        fs::write(
            &path,
            r#"{"supabase_url":"u","anon_key":"k","user_id":"i","email":"e","refresh_token":"r"}"#,
        )
        .unwrap();
        let config = load(&path).unwrap().unwrap();
        assert_eq!(config.access_token, None);
        assert_eq!(config.usable_access_token(0), None);
    }

    #[test]
    fn access_token_is_refreshed_a_minute_early() {
        let config = sample();
        assert_eq!(config.usable_access_token(1_000_000 - 61), Some("access-1"));
        assert_eq!(config.usable_access_token(1_000_000 - 60), None);
        assert_eq!(config.usable_access_token(1_000_001), None);
    }
}
