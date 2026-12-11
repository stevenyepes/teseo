//! Which repo and worktree a hook fired in.
//!
//! Every worktree of a repo shares one `repo_path` (the main checkout) and one `repo_key`
//! (the normalised `origin` URL), so the app can group work by repo however it was checked out.

use std::path::Path;

/// What git reports for a directory, from one `git rev-parse` call.
#[derive(Debug, Clone, PartialEq)]
pub struct GitDirs {
    /// `--show-toplevel`: the checkout the directory is in (a linked worktree or the main one).
    pub toplevel: String,
    /// `--git-dir`: `<main>/.git` in the main checkout, `<main>/.git/worktrees/<name>` in a
    /// linked worktree.
    pub git_dir: String,
    /// `--git-common-dir`: the `.git` directory every worktree shares.
    pub common_dir: String,
}

/// Where an event happened, as stored on `agent_events`.
#[derive(Debug, Clone, PartialEq)]
pub struct Workspace {
    /// The main checkout, shared by all worktrees of the repo.
    pub repo_path: String,
    /// The linked worktree, or `None` in the main checkout.
    pub worktree_path: Option<String>,
    /// `github.com/owner/repo`, or `local/<folder>` when the repo has no usable `origin`.
    pub repo_key: String,
}

impl Workspace {
    /// The checkout the agent works in: the worktree when there is one.
    pub fn checkout(&self) -> &str {
        self.worktree_path.as_deref().unwrap_or(&self.repo_path)
    }
}

/// Builds the workspace from git's answers. `remote` is `git remote get-url origin`.
pub fn from_git(dirs: &GitDirs, remote: Option<&str>) -> Workspace {
    let toplevel = trim_slash(&dirs.toplevel);
    let linked = trim_slash(&dirs.git_dir) != trim_slash(&dirs.common_dir);
    let repo_path = if linked {
        main_checkout(&dirs.common_dir)
    } else {
        // Also covers submodules, whose git dir lives under the parent's `.git/modules`.
        toplevel.to_owned()
    };
    let worktree_path = (linked && toplevel != repo_path).then(|| toplevel.to_owned());
    let repo_key = remote
        .and_then(repo_key_from_remote)
        .unwrap_or_else(|| format!("local/{}", folder_name(&repo_path)));
    Workspace {
        repo_path,
        worktree_path,
        repo_key,
    }
}

/// The main checkout for a shared git dir: the parent of `.git`, or the bare repo itself.
fn main_checkout(common_dir: &str) -> String {
    let common = trim_slash(common_dir);
    let path = Path::new(common);
    match (path.file_name(), path.parent()) {
        (Some(name), Some(parent)) if name == ".git" => parent.to_string_lossy().into_owned(),
        _ => common.to_owned(),
    }
}

fn trim_slash(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() { path } else { trimmed }
}

fn folder_name(path: &str) -> &str {
    let path = trim_slash(path);
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// Normalises a remote URL to `host/owner/repo`, lowercased, without user info, port or
/// `.git`: `git@github.com:Owner/Repo.git`, `https://github.com/Owner/Repo` and
/// `ssh://git@github.com:22/Owner/Repo.git` all become `github.com/owner/repo`.
/// Local paths and `file://` remotes have no host and return `None`.
pub fn repo_key_from_remote(url: &str) -> Option<String> {
    let url = url.trim();
    let (authority, path) = if let Some((_scheme, rest)) = url.split_once("://") {
        rest.split_once('/')?
    } else {
        // scp-like `user@host:owner/repo`; a `/` before the `:` means a local path.
        let (authority, path) = url.split_once(':')?;
        if authority.contains(['/', '\\']) || authority.len() == 1 {
            // `C:\repo` on Windows is a path too.
            return None;
        }
        (authority, path)
    };
    let host = authority.rsplit('@').next()?;
    let host = match host.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => host,
        _ => host,
    };
    let path = path.trim_matches('/');
    let path = path
        .strip_suffix(".git")
        .unwrap_or(path)
        .trim_end_matches('/');
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some(format!("{host}/{path}").to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_remote_urls() {
        for url in [
            "git@github.com:Owner/Repo.git",
            "https://github.com/Owner/Repo",
            "https://github.com/Owner/Repo/",
            "https://user:token@github.com/Owner/Repo.git",
            "ssh://git@github.com:22/Owner/Repo.git",
            "ssh://git@github.com/Owner/Repo",
            "  git@GitHub.com:owner/repo.git\n",
        ] {
            assert_eq!(
                repo_key_from_remote(url).as_deref(),
                Some("github.com/owner/repo"),
                "{url}"
            );
        }
        assert_eq!(
            repo_key_from_remote("https://gitlab.example.com:8443/Group/Sub/Project.git")
                .as_deref(),
            Some("gitlab.example.com/group/sub/project")
        );
    }

    #[test]
    fn local_remotes_have_no_key() {
        for url in [
            "/srv/git/repo.git",
            "../repo",
            "file:///srv/git/repo.git",
            "C:\\repos\\teseo",
            "https://github.com",
            "",
        ] {
            assert_eq!(repo_key_from_remote(url), None, "{url}");
        }
    }

    fn dirs(toplevel: &str, git_dir: &str, common_dir: &str) -> GitDirs {
        GitDirs {
            toplevel: toplevel.into(),
            git_dir: git_dir.into(),
            common_dir: common_dir.into(),
        }
    }

    #[test]
    fn main_checkout_has_no_worktree() {
        let ws = from_git(
            &dirs(
                "/home/me/teseo",
                "/home/me/teseo/.git",
                "/home/me/teseo/.git",
            ),
            Some("git@github.com:stevenyepes/teseo.git"),
        );
        assert_eq!(ws.repo_path, "/home/me/teseo");
        assert_eq!(ws.worktree_path, None);
        assert_eq!(ws.repo_key, "github.com/stevenyepes/teseo");
        assert_eq!(ws.checkout(), "/home/me/teseo");
    }

    #[test]
    fn linked_worktree_shares_the_main_checkout() {
        let ws = from_git(
            &dirs(
                "/home/me/teseo/.claude/worktrees/inbox",
                "/home/me/teseo/.git/worktrees/inbox",
                "/home/me/teseo/.git/",
            ),
            None,
        );
        assert_eq!(ws.repo_path, "/home/me/teseo");
        assert_eq!(
            ws.worktree_path.as_deref(),
            Some("/home/me/teseo/.claude/worktrees/inbox")
        );
        assert_eq!(ws.repo_key, "local/teseo");
        assert_eq!(ws.checkout(), "/home/me/teseo/.claude/worktrees/inbox");
    }

    #[test]
    fn worktree_of_a_bare_repo_uses_the_bare_repo() {
        let ws = from_git(
            &dirs(
                "/home/me/work/feature",
                "/home/me/repo.git/worktrees/feature",
                "/home/me/repo.git",
            ),
            None,
        );
        assert_eq!(ws.repo_path, "/home/me/repo.git");
        assert_eq!(ws.worktree_path.as_deref(), Some("/home/me/work/feature"));
        assert_eq!(ws.repo_key, "local/repo.git");
    }

    #[test]
    fn submodule_is_its_own_repo() {
        let ws = from_git(
            &dirs(
                "/home/me/app/vendor/lib",
                "/home/me/app/.git/modules/vendor/lib",
                "/home/me/app/.git/modules/vendor/lib",
            ),
            Some("https://github.com/acme/lib.git"),
        );
        assert_eq!(ws.repo_path, "/home/me/app/vendor/lib");
        assert_eq!(ws.worktree_path, None);
        assert_eq!(ws.repo_key, "github.com/acme/lib");
    }

    /// Runs the real git, so the `rev-parse` flags and their output stay right.
    #[test]
    fn detects_a_real_worktree() {
        use crate::event::{Context, SystemContext};
        use std::process::Command;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let main = root.join("My Repo");
        let git = |dir: &Path, args: &[&str]| {
            let ok = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(["-c", "user.name=t", "-c", "user.email=t@t"])
                .args(args)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        std::fs::create_dir_all(main.join("src")).unwrap();
        git(&main, &["init", "-q", "-b", "main"]);
        git(&main, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(
            &main,
            &["remote", "add", "origin", "git@github.com:Acme/Repo.git"],
        );
        let tree = root.join("trees/inbox");
        git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feat/inbox",
                tree.to_str().unwrap(),
            ],
        );

        let ws = SystemContext
            .workspace(main.join("src").to_str().unwrap())
            .unwrap();
        assert_eq!(ws.repo_path, main.to_str().unwrap());
        assert_eq!(ws.worktree_path, None);
        assert_eq!(ws.repo_key, "github.com/acme/repo");

        let ws = SystemContext.workspace(tree.to_str().unwrap()).unwrap();
        assert_eq!(ws.repo_path, main.to_str().unwrap());
        assert_eq!(ws.worktree_path.as_deref(), tree.to_str());
        assert_eq!(ws.repo_key, "github.com/acme/repo");
        assert_eq!(
            SystemContext.branch(ws.checkout()).as_deref(),
            Some("feat/inbox")
        );

        assert_eq!(SystemContext.workspace(root.to_str().unwrap()), None);
    }
}
