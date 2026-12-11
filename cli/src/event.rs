use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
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
    let session_id = input.get("session_id")?.as_str()?.to_owned();
    let repo_path = input
        .get("cwd")
        .and_then(Value::as_str)
        .map(|cwd| context.repo_root(cwd).unwrap_or_else(|| cwd.to_owned()));
    let branch = repo_path.as_deref().and_then(|p| context.branch(p));

    Some(AgentEvent {
        id: Uuid::new_v4(),
        tool: "claude-code".to_owned(),
        kind: kind.to_owned(),
        session_id,
        repo_path,
        branch,
        machine: context.machine(),
        occurred_at: context.now(),
    })
}

/// Environment lookups, behind a trait so tests can fake them.
pub trait Context {
    fn repo_root(&self, cwd: &str) -> Option<String>;
    fn branch(&self, repo: &str) -> Option<String>;
    fn machine(&self) -> Option<String>;
    fn now(&self) -> String;
}

pub struct SystemContext;

impl Context for SystemContext {
    fn repo_root(&self, cwd: &str) -> Option<String> {
        git(cwd, &["rev-parse", "--show-toplevel"])
    }

    fn branch(&self, repo: &str) -> Option<String> {
        git(repo, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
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
        fn repo_root(&self, _cwd: &str) -> Option<String> {
            Some("/home/me/teseo".into())
        }
        fn branch(&self, _repo: &str) -> Option<String> {
            Some("feat/idea-inbox".into())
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
        assert!(!serde_json::to_string(&event).unwrap().contains("secret"));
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
