use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

/// One row for the `agent_events` table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentEvent {
    pub id: Uuid,
    /// `claude-code`, `git`, ...
    pub source: String,
    /// `session_start`, `waiting_input`, `finished`, `commit`, ...
    pub kind: String,
    /// Agent session id, commit sha, PR url, etc.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    /// RFC 3339 timestamp.
    pub occurred_at: String,
    /// Working directory the event came from; used later to match a project.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Value::is_null", default)]
    pub payload: Value,
}

impl AgentEvent {
    pub fn new(source: &str, kind: &str) -> Self {
        Self {
            id: Uuid::new_v4(),
            source: source.to_owned(),
            kind: kind.to_owned(),
            r#ref: None,
            occurred_at: now_rfc3339(),
            cwd: std::env::current_dir()
                .ok()
                .map(|p| p.to_string_lossy().into_owned()),
            payload: Value::Null,
        }
    }
}

fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("RFC 3339 formatting of the current time cannot fail")
}

/// Maps a Claude Code hook payload (JSON on stdin) to an event.
///
/// Hook names: https://code.claude.com/docs/en/hooks
pub fn from_claude_code_hook(input: &Value) -> Option<AgentEvent> {
    let hook = input.get("hook_event_name")?.as_str()?;
    let kind = match hook {
        "SessionStart" => "session_start",
        "UserPromptSubmit" => "prompt",
        "Notification" => "waiting_input",
        "Stop" => "finished",
        "SessionEnd" => "session_end",
        _ => return None,
    };

    let mut event = AgentEvent::new("claude-code", kind);
    event.r#ref = input
        .get("session_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if let Some(cwd) = input.get("cwd").and_then(Value::as_str) {
        event.cwd = Some(cwd.to_owned());
    }
    // Keep only small, non-sensitive fields; never store prompts or transcripts.
    event.payload = serde_json::json!({ "hook_event_name": hook });
    Some(event)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn maps_stop_hook_to_finished() {
        let input = json!({
            "hook_event_name": "Stop",
            "session_id": "abc123",
            "cwd": "/repo",
            "prompt": "secret"
        });
        let event = from_claude_code_hook(&input).unwrap();
        assert_eq!(event.source, "claude-code");
        assert_eq!(event.kind, "finished");
        assert_eq!(event.r#ref.as_deref(), Some("abc123"));
        assert_eq!(event.cwd.as_deref(), Some("/repo"));
        assert!(!event.payload.to_string().contains("secret"));
    }

    #[test]
    fn ignores_unknown_hooks() {
        assert!(from_claude_code_hook(&json!({ "hook_event_name": "PreToolUse" })).is_none());
    }
}
