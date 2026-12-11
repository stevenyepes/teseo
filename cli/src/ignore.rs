//! `teseo ignore`: repos whose agent events are dropped before they are queued.
//!
//! A pattern is either an absolute path (a repo, a worktree or a folder of repos) or a repo key
//! glob such as `github.com/acme/*`. Both cover everything under them, and `*` matches any run of
//! characters. The list sits next to the login config in `ignore.json`, so signing out keeps it.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use crate::config;
use crate::event::AgentEvent;
use crate::workspace::repo_key_from_remote;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IgnoreList {
    #[serde(default)]
    pub patterns: Vec<String>,
}

impl IgnoreList {
    /// Whether the event comes from an ignored repo, worktree or folder.
    pub fn matches(&self, event: &AgentEvent) -> bool {
        self.patterns.iter().any(|pattern| {
            if is_absolute(pattern) {
                [&event.repo_path, &event.worktree_path]
                    .into_iter()
                    .flatten()
                    .any(|path| path_matches(pattern, path))
            } else {
                event
                    .repo_key
                    .as_deref()
                    .is_some_and(|key| key_matches(pattern, key))
            }
        })
    }

    /// Adds a normalised pattern. Returns false when it was already there.
    pub fn add(&mut self, pattern: String) -> bool {
        if self.patterns.contains(&pattern) {
            return false;
        }
        self.patterns.push(pattern);
        true
    }

    /// Removes the first of `candidates` that is in the list and returns it.
    pub fn remove(&mut self, candidates: &[String]) -> Option<String> {
        let index = candidates
            .iter()
            .find_map(|c| self.patterns.iter().position(|p| p == c))?;
        Some(self.patterns.remove(index))
    }
}

/// `ignore.json` in the config directory (next to `TESEO_CONFIG` when that is set).
pub fn path() -> Result<PathBuf> {
    Ok(config::config_path()?.with_file_name("ignore.json"))
}

/// Reads the list; a missing file is an empty list.
pub fn load(path: &Path) -> Result<IgnoreList> {
    match fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str(&text).with_context(|| format!("parsing {}", path.display()))
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(IgnoreList::default()),
        Err(err) => Err(err).with_context(|| format!("reading {}", path.display())),
    }
}

/// Writes the list atomically, so a hook never reads half a file.
pub fn save(path: &Path, list: &IgnoreList) -> Result<()> {
    if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    let mut text = serde_json::to_string_pretty(list)?;
    text.push('\n');
    fs::write(&tmp, text).with_context(|| format!("writing {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))
}

/// Turns what the user typed into a stored pattern.
///
/// Paths (absolute, `~`, `.`-relative, or an existing folder) become absolute paths, resolved
/// through symlinks when they exist so they compare equal to the paths git reports. Remote URLs
/// become repo keys. Anything else is a repo key glob, lowercased.
pub fn normalize(arg: &str, cwd: &Path, home: Option<&Path>) -> Result<String> {
    let arg = arg.trim();
    if arg.is_empty() {
        bail!("give a path or a repo pattern such as github.com/acme/*");
    }
    let expanded = match (arg.strip_prefix('~'), home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            Some(home.join(rest.trim_start_matches(['/', '\\'])))
        }
        _ => None,
    };
    let looks_like_path = expanded.is_some()
        || is_absolute(arg)
        || arg == "."
        || arg == ".."
        || arg.starts_with("./")
        || arg.starts_with("../")
        || (!arg.contains('*') && cwd.join(arg).is_dir() && !arg.contains("://"));
    if looks_like_path {
        let path = expanded.unwrap_or_else(|| cwd.join(arg));
        let path = path.canonicalize().unwrap_or_else(|_| clean(&path));
        let text = path.to_string_lossy();
        let trimmed = text.trim_end_matches(['/', '\\']);
        return Ok(if trimmed.is_empty() {
            text.as_ref()
        } else {
            trimmed
        }
        .to_owned());
    }
    if arg.contains("://") || (arg.contains('@') && arg.contains(':')) {
        return repo_key_from_remote(arg)
            .with_context(|| format!("could not read a repo from the remote URL {arg:?}"));
    }
    let key = arg.trim_matches('/').to_lowercase();
    Ok(key.strip_suffix(".git").unwrap_or(&key).to_owned())
}

fn is_absolute(pattern: &str) -> bool {
    let bytes = pattern.as_bytes();
    pattern.starts_with('/')
        || pattern.starts_with('\\')
        || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
}

/// Resolves `.` and `..` without touching the disk.
fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The pattern matches the path or one of its parent folders.
fn path_matches(pattern: &str, path: &str) -> bool {
    Path::new(path)
        .ancestors()
        .any(|dir| glob(pattern, &dir.to_string_lossy()))
}

/// The pattern matches the key or a prefix of it at a `/`: `github.com/acme` covers
/// `github.com/acme/app`.
fn key_matches(pattern: &str, key: &str) -> bool {
    let pattern = pattern.to_lowercase();
    std::iter::once(key)
        .chain(key.match_indices('/').map(|(i, _)| &key[..i]))
        .any(|prefix| glob(&pattern, prefix))
}

/// `*` matches any run of characters, including `/`; everything else matches itself.
fn glob(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && p[pi] == '*' {
            star = Some((pi, ti));
            pi += 1;
        } else if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if let Some((sp, st)) = star {
            pi = sp + 1;
            ti = st + 1;
            star = Some((sp, st + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue::tests::event;

    fn at(repo_path: &str, worktree: Option<&str>, key: Option<&str>) -> AgentEvent {
        AgentEvent {
            repo_path: Some(repo_path.into()),
            worktree_path: worktree.map(Into::into),
            repo_key: key.map(Into::into),
            ..event(1)
        }
    }

    fn list(patterns: &[&str]) -> IgnoreList {
        IgnoreList {
            patterns: patterns.iter().map(|p| p.to_string()).collect(),
        }
    }

    #[test]
    fn paths_cover_everything_under_them() {
        let ignore = list(&["/home/me/work"]);
        assert!(ignore.matches(&at("/home/me/work", None, None)));
        assert!(ignore.matches(&at(
            "/home/me/work/api",
            None,
            Some("gitlab.acme.com/x/api")
        )));
        assert!(!ignore.matches(&at("/home/me/workshop", None, None)));
        assert!(!ignore.matches(&at("/home/me", None, None)));
    }

    #[test]
    fn worktree_paths_count_too() {
        let ignore = list(&["/tmp/trees"]);
        assert!(ignore.matches(&at("/home/me/teseo", Some("/tmp/trees/inbox"), None)));
        assert!(!ignore.matches(&at("/home/me/teseo", None, None)));
    }

    #[test]
    fn path_globs() {
        let ignore = list(&["/home/*/scratch-*"]);
        assert!(ignore.matches(&at("/home/me/scratch-1/src", None, None)));
        assert!(!ignore.matches(&at("/home/me/scratch", None, None)));
    }

    #[test]
    fn repo_key_globs() {
        let ignore = list(&["github.com/acme/*", "gitlab.work.com"]);
        assert!(ignore.matches(&at("/r", None, Some("github.com/acme/app"))));
        assert!(ignore.matches(&at("/r", None, Some("gitlab.work.com/team/svc"))));
        assert!(!ignore.matches(&at("/r", None, Some("github.com/acmesoft/app"))));
        assert!(!ignore.matches(&at("/r", None, Some("github.com/me/teseo"))));
        // Outside git there is no key, so only path patterns apply.
        assert!(!ignore.matches(&at("/r", None, None)));
        assert!(list(&["github.com/acme"]).matches(&at("/r", None, Some("github.com/acme/app"))));
        assert!(list(&["*/acme/app"]).matches(&at("/r", None, Some("gitlab.com/acme/app"))));
        assert!(!IgnoreList::default().matches(&at("/r", None, Some("github.com/acme/app"))));
    }

    #[test]
    fn normalizes_what_the_user_types() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        fs::create_dir(cwd.join("repo")).unwrap();
        let home = Path::new("/home/me");
        let n = |arg| normalize(arg, &cwd, Some(home)).unwrap();
        let repo = cwd.join("repo").to_string_lossy().into_owned();

        assert_eq!(n("."), cwd.to_string_lossy());
        assert_eq!(n("repo"), repo);
        assert_eq!(n("./repo/"), repo);
        assert_eq!(n("repo/../repo"), repo);
        assert_eq!(n("~/work"), "/home/me/work");
        assert_eq!(n("/srv/missing/../x/"), "/srv/x");
        assert_eq!(n("git@github.com:Acme/App.git"), "github.com/acme/app");
        assert_eq!(n("https://GitHub.com/Acme/App"), "github.com/acme/app");
        assert_eq!(n("GitHub.com/Acme/*"), "github.com/acme/*");
        assert_eq!(n("github.com/acme/app.git/"), "github.com/acme/app");
        assert!(normalize(" ", &cwd, None).is_err());
        assert!(normalize("file:///srv/repo.git", &cwd, None).is_err());
    }

    #[test]
    fn add_remove_and_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teseo/ignore.json");
        assert_eq!(load(&path).unwrap(), IgnoreList::default());
        let mut ignore = IgnoreList::default();
        assert!(ignore.add("github.com/acme/*".into()));
        assert!(!ignore.add("github.com/acme/*".into()));
        assert!(ignore.add("/home/me/work".into()));
        save(&path, &ignore).unwrap();
        assert_eq!(load(&path).unwrap(), ignore);
        let removed = ignore.remove(&["nope".into(), "/home/me/work".into()]);
        assert_eq!(removed.as_deref(), Some("/home/me/work"));
        assert_eq!(ignore.remove(&["/home/me/work".into()]), None);
        assert_eq!(ignore.patterns, vec!["github.com/acme/*"]);
    }

    #[test]
    fn globs() {
        assert!(glob("a*c", "abbbc"));
        assert!(glob("*", ""));
        assert!(glob("a**", "a/b/c"));
        assert!(!glob("a*c", "abcd"));
        assert!(!glob("abc", "ab"));
    }
}
