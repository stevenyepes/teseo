use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

use crate::workspace::{self, GitDirs, Workspace};

/// One row for the `agent_events` table. Metadata only: never prompts, code or diffs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentEvent {
    pub id: Uuid,
    /// `claude-code` or `codex`.
    pub tool: String,
    /// `session_start`, `session_end`, `prompt_submitted`, `agent_stopped`, `needs_input`,
    /// `subagent_started`, `subagent_stopped`, or `agent_active` (a tool call finished;
    /// the hook records at most one per session every 5 minutes).
    pub kind: String,
    pub session_id: String,
    /// The main checkout, shared by every worktree of the repo; the working directory
    /// outside git.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_path: Option<String>,
    /// `github.com/owner/repo` from `origin`, `local/<folder>` without one, null outside git.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_key: Option<String>,
    /// The linked worktree the agent ran in; null in the main checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The hostname, as git and the shell report it today.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    /// The machine's stable id (`machine.json`), set by the hook command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<Uuid>,
    /// Set when the hook fired inside a subagent or teammate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// A short code from the payload: `source` on session start, `reason` on session end,
    /// `notification_type` on needs input. Never free text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// RFC 3339 timestamp.
    pub occurred_at: String,
}

/// Maps a Claude Code hook name to an event kind.
///
/// Hook names: https://code.claude.com/docs/en/hooks
pub fn claude_code_kind(hook: &str) -> Option<&'static str> {
    Some(match hook {
        "SessionStart" => "session_start",
        "SessionEnd" => "session_end",
        "UserPromptSubmit" => "prompt_submitted",
        "Stop" => "agent_stopped",
        "Notification" => "needs_input",
        "SubagentStart" => "subagent_started",
        "SubagentStop" => "subagent_stopped",
        "PostToolUse" => "agent_active",
        _ => return None,
    })
}

/// Builds an event from a Claude Code hook payload (JSON on stdin).
/// `context` supplies the git branch and machine name so this stays testable.
pub fn from_claude_code_hook(input: &Value, context: &impl Context) -> Option<AgentEvent> {
    let kind = claude_code_kind(input.get("hook_event_name")?.as_str()?)?;
    from_hook("claude-code", kind, input, context)
}

/// Maps a Codex hook name to an event kind.
///
/// Codex has no `Notification` hook: `PermissionRequest` (Codex is about to ask you to approve
/// a command) is the moment it waits on you. `Interrupt` (you stopped a running turn) ends the
/// turn without a `Stop` hook, so it also counts as `agent_stopped`. `PostToolUse` fires after
/// every tool call and becomes `agent_active`, a heartbeat that the hook path throttles per
/// session. Subagent hooks carry the parent's `session_id`, so they attach to the parent session.
///
/// Hook names: https://developers.openai.com/codex/hooks
pub fn codex_kind(hook: &str) -> Option<&'static str> {
    Some(match hook {
        "SessionStart" => "session_start",
        "SessionEnd" => "session_end",
        "UserPromptSubmit" => "prompt_submitted",
        "Stop" | "Interrupt" => "agent_stopped",
        "PermissionRequest" => "needs_input",
        "SubagentStart" => "subagent_started",
        "SubagentStop" => "subagent_stopped",
        "PostToolUse" => "agent_active",
        _ => return None,
    })
}

/// Builds an event from a Codex hook payload (JSON on stdin).
pub fn from_codex_hook(input: &Value, context: &impl Context) -> Option<AgentEvent> {
    let kind = codex_kind(input.get("hook_event_name")?.as_str()?)?;
    // Codex fires `UserPromptSubmit` for prompts sent to subagents too, under the parent's
    // session id. Those come from the agent, not from you, so they are not steering.
    if kind == "prompt_submitted" && input.get("agent_id").is_some_and(|id| !id.is_null()) {
        return None;
    }
    from_hook("codex", kind, input, context)
}

/// Shared by every agent: both send `session_id` and `cwd` in their hook JSON, and
/// `agent_id`, `agent_type` and `model` when they have them.
fn from_hook(tool: &str, kind: &str, input: &Value, context: &impl Context) -> Option<AgentEvent> {
    let session_id = input.get("session_id")?.as_str()?.to_owned();
    let cwd = input.get("cwd").and_then(Value::as_str);
    let workspace = cwd.and_then(|cwd| context.workspace(cwd));
    let branch = workspace
        .as_ref()
        .and_then(|w| context.branch(w.checkout()));
    let (repo_path, repo_key, worktree_path) = match workspace {
        Some(w) => (Some(w.repo_path), Some(w.repo_key), w.worktree_path),
        None => (cwd.map(str::to_owned), None, None),
    };
    let detail_field = match kind {
        "session_start" => Some("source"),
        "session_end" => Some("reason"),
        "needs_input" => Some("notification_type"),
        _ => None,
    };

    Some(AgentEvent {
        id: Uuid::new_v4(),
        tool: tool.to_owned(),
        kind: kind.to_owned(),
        session_id,
        repo_path,
        repo_key,
        worktree_path,
        branch,
        machine: context.machine(),
        machine_id: None,
        agent_id: code(input, "agent_id"),
        agent_type: code(input, "agent_type"),
        model: code(input, "model"),
        detail: detail_field.and_then(|field| code(input, field)),
        occurred_at: context.now(),
    })
}

/// A short identifier-like string field, or `None` when it is missing or looks like free text,
/// so a payload change can never leak a prompt into a row.
fn code(input: &Value, field: &str) -> Option<String> {
    let value = input.get(field)?.as_str()?.trim();
    let ok = !value.is_empty()
        && value.len() <= 100
        && value.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/' | '@' | '[' | ']')
        });
    ok.then(|| value.to_owned())
}

/// Environment lookups, behind a trait so tests can fake them.
pub trait Context {
    /// The repo and worktree of `cwd`, or `None` outside git.
    fn workspace(&self, cwd: &str) -> Option<Workspace>;
    fn branch(&self, checkout: &str) -> Option<String>;
    fn machine(&self) -> Option<String>;
    fn now(&self) -> String;
}

pub struct SystemContext;

impl Context for SystemContext {
    fn workspace(&self, cwd: &str) -> Option<Workspace> {
        let out = git(
            cwd,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--git-dir",
                "--git-common-dir",
            ],
        )?;
        let mut lines = out.lines();
        let dirs = GitDirs {
            toplevel: lines.next()?.to_owned(),
            git_dir: lines.next()?.to_owned(),
            common_dir: lines.next()?.to_owned(),
        };
        let remote = git(&dirs.toplevel, &["remote", "get-url", "origin"]);
        Some(workspace::from_git(&dirs, remote.as_deref()))
    }

    fn branch(&self, checkout: &str) -> Option<String> {
        git(checkout, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
    }

    fn machine(&self) -> Option<String> {
        let out = Command::new("hostname").output().ok()?;
        let name = String::from_utf8(out.stdout).ok()?.trim().to_owned();
        (!name.is_empty()).then_some(name)
    }

    fn now(&self) -> String {
        OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .expect("RFC 3339 formatting of the current time cannot fail")
    }
}

fn git(dir: &str, args: &[&str]) -> Option<String> {
    if !Path::new(dir).is_dir() {
        return None;
    }
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8(out.stdout).ok()?.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fake;
    impl Context for Fake {
        fn workspace(&self, cwd: &str) -> Option<Workspace> {
            // Anything under `.claude/worktrees/<name>` is a linked worktree; `/tmp` is not git.
            if cwd.starts_with("/tmp") {
                return None;
            }
            let worktree_path = cwd
                .split_once("/.claude/worktrees/")
                .map(|(_, name)| format!("/home/me/teseo/.claude/worktrees/{name}"));
            Some(Workspace {
                repo_path: "/home/me/teseo".into(),
                worktree_path,
                repo_key: "github.com/stevenyepes/teseo".into(),
            })
        }
        fn branch(&self, checkout: &str) -> Option<String> {
            Some(if checkout.contains("/worktrees/") {
                "worktree-inbox".into()
            } else {
                "feat/idea-inbox".into()
            })
        }
        fn machine(&self) -> Option<String> {
            Some("mac".into())
        }
        fn now(&self) -> String {
            "2026-12-10T21:00:00Z".into()
        }
    }

    #[test]
    fn maps_stop_hook_to_agent_stopped_with_context() {
        let input = json!({
            "hook_event_name": "Stop",
            "session_id": "abc123",
            "cwd": "/home/me/teseo/apps",
            "prompt": "secret"
        });
        let event = from_claude_code_hook(&input, &Fake).unwrap();
        assert_eq!(event.tool, "claude-code");
        assert_eq!(event.kind, "agent_stopped");
        assert_eq!(event.session_id, "abc123");
        assert_eq!(event.repo_path.as_deref(), Some("/home/me/teseo"));
        assert_eq!(event.branch.as_deref(), Some("feat/idea-inbox"));
        assert_eq!(event.machine.as_deref(), Some("mac"));
        assert_eq!(
            event.repo_key.as_deref(),
            Some("github.com/stevenyepes/teseo")
        );
        assert_eq!(event.worktree_path, None);
        assert_eq!(event.detail, None);
        assert!(!serde_json::to_string(&event).unwrap().contains("secret"));
    }

    #[test]
    fn worktree_events_share_the_main_checkout() {
        let input = json!({
            "hook_event_name": "Stop",
            "session_id": "abc123",
            "cwd": "/home/me/teseo/.claude/worktrees/inbox",
        });
        let event = from_claude_code_hook(&input, &Fake).unwrap();
        assert_eq!(event.repo_path.as_deref(), Some("/home/me/teseo"));
        assert_eq!(
            event.worktree_path.as_deref(),
            Some("/home/me/teseo/.claude/worktrees/inbox")
        );
        // The branch comes from the worktree, not the main checkout.
        assert_eq!(event.branch.as_deref(), Some("worktree-inbox"));
    }

    #[test]
    fn outside_git_keeps_the_working_directory() {
        let input = json!({ "hook_event_name": "Stop", "session_id": "s", "cwd": "/tmp/scratch" });
        let event = from_claude_code_hook(&input, &Fake).unwrap();
        assert_eq!(event.repo_path.as_deref(), Some("/tmp/scratch"));
        assert_eq!(event.repo_key, None);
        assert_eq!(event.branch, None);
    }

    #[test]
    fn records_agent_model_and_detail_codes() {
        let start = json!({
            "hook_event_name": "SessionStart",
            "session_id": "s",
            "cwd": "/home/me/teseo",
            "source": "resume",
            "model": "claude-opus-5-5",
        });
        let event = from_claude_code_hook(&start, &Fake).unwrap();
        assert_eq!(event.detail.as_deref(), Some("resume"));
        assert_eq!(event.model.as_deref(), Some("claude-opus-5-5"));

        let notification = json!({
            "hook_event_name": "Notification",
            "session_id": "s",
            "notification_type": "permission_prompt",
            "message": "Claude needs your permission to use Bash",
            "agent_id": "a1b2c3",
            "agent_type": "Explore",
        });
        let event = from_claude_code_hook(&notification, &Fake).unwrap();
        assert_eq!(event.detail.as_deref(), Some("permission_prompt"));
        assert_eq!(event.agent_id.as_deref(), Some("a1b2c3"));
        assert_eq!(event.agent_type.as_deref(), Some("Explore"));
        assert!(
            !serde_json::to_string(&event)
                .unwrap()
                .contains("permission to")
        );

        let end = json!({ "hook_event_name": "SessionEnd", "session_id": "s", "reason": "logout" });
        assert_eq!(
            from_claude_code_hook(&end, &Fake)
                .unwrap()
                .detail
                .as_deref(),
            Some("logout")
        );
        // Only the field that belongs to the hook becomes the detail.
        let stop = json!({ "hook_event_name": "Stop", "session_id": "s", "reason": "x" });
        assert_eq!(from_claude_code_hook(&stop, &Fake).unwrap().detail, None);
    }

    #[test]
    fn free_text_never_becomes_a_code() {
        let input = json!({
            "hook_event_name": "SessionEnd",
            "session_id": "s",
            "reason": "the user typed this sentence",
            "model": "x".repeat(101),
            "agent_type": 42,
        });
        let event = from_claude_code_hook(&input, &Fake).unwrap();
        assert_eq!(event.detail, None);
        assert_eq!(event.model, None);
        assert_eq!(event.agent_type, None);
    }

    #[test]
    fn reads_queue_lines_written_before_v2() {
        let line = r#"{"id":"6f1c2b9e-0000-4000-8000-000000000001","tool":"codex","kind":"agent_stopped","session_id":"s","repo_path":"/r","occurred_at":"2026-12-10T21:00:00Z"}"#;
        let event: AgentEvent = serde_json::from_str(line).unwrap();
        assert_eq!(event.repo_key, None);
        assert_eq!(event.agent_id, None);
    }

    #[test]
    fn codex_subagent_and_session_codes() {
        let start = from_codex_hook(&codex_fixture("subagent_start"), &Fake).unwrap();
        assert_eq!(
            start.agent_id.as_deref(),
            Some("01a26271-4fb4-7341-b96f-54a1b610a265")
        );
        assert_eq!(start.agent_type.as_deref(), Some("default"));
        assert_eq!(start.model.as_deref(), Some("fake-model"));
        let session = from_codex_hook(&codex_fixture("session_start"), &Fake).unwrap();
        assert_eq!(session.detail.as_deref(), Some("startup"));
        assert_eq!(session.agent_id, None);
        let end = from_codex_hook(&codex_fixture("session_end"), &Fake).unwrap();
        assert_eq!(end.detail.as_deref(), Some("other"));
    }

    #[test]
    fn maps_every_tracked_hook() {
        for (hook, kind) in [
            ("SessionStart", "session_start"),
            ("SessionEnd", "session_end"),
            ("UserPromptSubmit", "prompt_submitted"),
            ("Stop", "agent_stopped"),
            ("Notification", "needs_input"),
            ("SubagentStart", "subagent_started"),
            ("SubagentStop", "subagent_stopped"),
            ("PostToolUse", "agent_active"),
        ] {
            assert_eq!(claude_code_kind(hook), Some(kind));
        }
    }

    /// Payloads captured from codex-cli 0.176.0 (see `fixtures/codex/README.md`).
    fn codex_fixture(name: &str) -> Value {
        let path = format!("{}/fixtures/codex/{name}.json", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn maps_real_codex_payloads() {
        for (fixture, kind) in [
            ("session_start", "session_start"),
            ("user_prompt_submit", "prompt_submitted"),
            ("permission_request", "needs_input"),
            ("stop", "agent_stopped"),
            ("interrupt", "agent_stopped"),
            ("session_end", "session_end"),
            ("subagent_start", "subagent_started"),
            ("subagent_stop", "subagent_stopped"),
            ("post_tool_use", "agent_active"),
        ] {
            let input = codex_fixture(fixture);
            let event = from_codex_hook(&input, &Fake).unwrap_or_else(|| panic!("{fixture}"));
            assert_eq!(event.tool, "codex");
            assert_eq!(event.kind, kind, "{fixture}");
            assert_eq!(event.session_id, input["session_id"].as_str().unwrap());
            assert_eq!(event.repo_path.as_deref(), Some("/home/me/teseo"));
            assert_eq!(event.branch.as_deref(), Some("feat/idea-inbox"));
        }
    }

    #[test]
    fn codex_events_never_store_prompts_or_replies() {
        for fixture in [
            "user_prompt_submit",
            "stop",
            "permission_request",
            "subagent_stop",
            "post_tool_use",
        ] {
            let event = from_codex_hook(&codex_fixture(fixture), &Fake).unwrap();
            let row = serde_json::to_string(&event).unwrap();
            for text in [
                "make a file",
                "hi\"",
                "sub done",
                "touch",
                "\"ls\"",
                "transcript",
            ] {
                assert!(!row.contains(text), "{fixture} stored {text}");
            }
        }
    }

    #[test]
    fn ignores_codex_tool_hooks_and_subagent_prompts() {
        assert!(from_codex_hook(&codex_fixture("pre_tool_use"), &Fake).is_none());
        // Subagent hooks keep the parent's session id, so their events join the parent session.
        let start = from_codex_hook(&codex_fixture("subagent_start"), &Fake).unwrap();
        assert_eq!(start.session_id, "01a26271-4f0f-7211-9745-07063c661173");
        let mut subagent = codex_fixture("user_prompt_submit");
        subagent["agent_id"] = json!("agent_1");
        assert!(from_codex_hook(&subagent, &Fake).is_none());
        assert!(from_codex_hook(&json!({ "hook_event_name": "Stop" }), &Fake).is_none());
        assert!(from_codex_hook(&json!("not an object"), &Fake).is_none());
    }

    #[test]
    fn ignores_unknown_hooks_and_missing_session() {
        assert!(
            from_claude_code_hook(
                &json!({ "hook_event_name": "PreToolUse", "session_id": "s" }),
                &Fake
            )
            .is_none()
        );
        assert!(from_claude_code_hook(&json!({ "hook_event_name": "Stop" }), &Fake).is_none());
    }
}
