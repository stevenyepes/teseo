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

/// Shared by every agent: both send `session_id` and `cwd` in their hook JSON.
fn from_hook(tool: &str, kind: &str, input: &Value, context: &impl Context) -> Option<AgentEvent> {
    let session_id = input.get("session_id")?.as_str()?.to_owned();
    let repo_path = input
        .get("cwd")
        .and_then(Value::as_str)
        .map(|cwd| context.repo_root(cwd).unwrap_or_else(|| cwd.to_owned()));
    let branch = repo_path.as_deref().and_then(|p| context.branch(p));

    Some(AgentEvent {
        id: Uuid::new_v4(),
        tool: tool.to_owned(),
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
