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
    /// `session_start`, `session_end`, `prompt_submitted`, `agent_stopped`, `agent_failed`,
    /// `agent_interrupted`, `needs_input`, `subagent_started`, `subagent_stopped`,
    /// `task_created`, `task_completed`, `cwd_changed`, `agent_active` (a tool call finished;
    /// the hook records at most one per session every 5 minutes), or a git marker:
    /// `git_commit`, `git_push`, `pr_created` (a tool call ran one of those commands).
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
    /// The agent's own task subject on `task_created` / `task_completed`: one line, at most
    /// 120 characters. The only text an agent wrote that Teseo keeps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// On `agent_stopped`: how many background tasks were still running (Claude Code's
    /// `Stop.background_tasks`); null when the payload has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_flight: Option<u16>,
    /// The session's permission mode when the hook fired (`default`, `acceptEdits`, `plan`,
    /// `bypassPermissions`, ...), from Claude Code and Codex payloads. A short code (see
    /// [`mode_code`]), else null; queue lines from before I.5 have none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "mode_code_field"
    )]
    pub permission_mode: Option<String>,
    /// Claude Code's reasoning effort (`effort.level`: `low`, `medium`, `high`, ...), same rule.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "mode_code_field"
    )]
    pub effort: Option<String>,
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
        "StopFailure" => "agent_failed",
        "Interrupt" => "agent_interrupted",
        "Notification" => "needs_input",
        "SubagentStart" => "subagent_started",
        "SubagentStop" => "subagent_stopped",
        "TaskCreated" => "task_created",
        "TaskCompleted" => "task_completed",
        "CwdChanged" => "cwd_changed",
        "PostToolUse" => "agent_active",
        _ => return None,
    })
}

/// Builds the events for a Claude Code hook payload (JSON on stdin): usually one, none for
/// hooks Teseo doesn't track, and one per git marker for a tool call that ran several.
/// `context` supplies the git branch and machine name so this stays testable.
pub fn from_claude_code_hook(input: &Value, context: &impl Context) -> Vec<AgentEvent> {
    let Some(kind) = hook_name(input).and_then(claude_code_kind) else {
        return Vec::new();
    };
    from_hook("claude-code", kind, input, context)
}

fn hook_name(input: &Value) -> Option<&str> {
    input.get("hook_event_name")?.as_str()
}

/// Maps a Codex hook name to an event kind.
///
/// Codex has no `Notification` hook: `PermissionRequest` (Codex is about to ask you to approve
/// a command) is the moment it waits on you. `Interrupt` (you stopped a running turn) ends the
/// turn without a `Stop` hook, and becomes `agent_interrupted` (it was `agent_stopped` before
/// V2.9). `PostToolUse` fires after
/// every tool call and becomes `agent_active`, a heartbeat that the hook path throttles per
/// session. Subagent hooks carry the parent's `session_id`, so they attach to the parent session.
///
/// `PostModelRequest` (a model call finished) carries its token usage, and becomes a token row.
///
/// Hook names: https://developers.openai.com/codex/hooks
pub fn codex_kind(hook: &str) -> Option<&'static str> {
    Some(match hook {
        "SessionStart" => "session_start",
        "SessionEnd" => "session_end",
        "UserPromptSubmit" => "prompt_submitted",
        "Stop" => "agent_stopped",
        "Interrupt" => "agent_interrupted",
        "PermissionRequest" => "needs_input",
        // Becomes a token row (`tokens::codex_row`), never an event.
        "PostModelRequest" => crate::tokens::MODEL_REQUEST,
        "SubagentStart" => "subagent_started",
        "SubagentStop" => "subagent_stopped",
        "PostToolUse" => "agent_active",
        _ => return None,
    })
}

/// Builds an event from a Codex hook payload (JSON on stdin).
pub fn from_codex_hook(input: &Value, context: &impl Context) -> Vec<AgentEvent> {
    let Some(kind) = hook_name(input).and_then(codex_kind) else {
        return Vec::new();
    };
    // Codex fires `UserPromptSubmit` for prompts sent to subagents too, under the parent's
    // session id. Those come from the agent, not from you, so they are not steering.
    if kind == "prompt_submitted" && input.get("agent_id").is_some_and(|id| !id.is_null()) {
        return Vec::new();
    }
    from_hook("codex", kind, input, context)
}

/// Shared by every agent: both send `session_id` and `cwd` in their hook JSON, and
/// `agent_id`, `agent_type` and `model` when they have them.
fn from_hook(tool: &str, kind: &str, input: &Value, context: &impl Context) -> Vec<AgentEvent> {
    let Some(session_id) = input.get("session_id").and_then(Value::as_str) else {
        return Vec::new();
    };
    // `CwdChanged` sends the old and the new directory: the event belongs to the new one.
    let cwd = match kind {
        "cwd_changed" => input.get("new_cwd").or_else(|| input.get("cwd")),
        _ => input.get("cwd"),
    }
    .and_then(Value::as_str);
    let workspace = cwd.and_then(|cwd| context.workspace(cwd));
    let branch = workspace
        .as_ref()
        .and_then(|w| context.branch(w.checkout()));
    let (repo_path, repo_key, worktree_path) = match workspace {
        Some(w) => (Some(w.repo_path), Some(w.repo_key), w.worktree_path),
        None => (cwd.map(str::to_owned), None, None),
    };
    let detail = match (tool, kind) {
        (_, "session_start") => code(input, "source"),
        (_, "session_end") => code(input, "reason"),
        (_, "agent_failed") => code(input, "error"),
        (_, "agent_interrupted") => code(input, "source"),
        (_, "task_created" | "task_completed") => code(input, "task_id"),
        // Codex waits on you only for a permission; it sends no notification type.
        ("codex", "needs_input") => Some("permission".to_owned()),
        (_, "needs_input") => code(input, "notification_type"),
        _ => None,
    };
    let label = match kind {
        "task_created" | "task_completed" => input
            .get("task_subject")
            .and_then(Value::as_str)
            .and_then(one_line),
        _ => None,
    };
    let in_flight = match kind {
        "agent_stopped" => input
            .get("background_tasks")
            .and_then(Value::as_array)
            .map(|tasks| u16::try_from(tasks.len()).unwrap_or(u16::MAX)),
        _ => None,
    };
    let permission_mode = input
        .get("permission_mode")
        .and_then(Value::as_str)
        .and_then(mode_code);
    let effort = input
        .get("effort")
        .and_then(|effort| effort.get("level"))
        .and_then(Value::as_str)
        .and_then(mode_code);
    // A tool call that committed, pushed or opened a PR becomes those markers instead of
    // a heartbeat. The command is only matched, never stored.
    let kinds = match kind {
        "agent_active" => {
            let markers = input
                .get("tool_input")
                .and_then(|tool_input| tool_input.get("command"))
                .map(command_text)
                .map(|command| git_markers(&command))
                .unwrap_or_default();
            if markers.is_empty() {
                vec![kind]
            } else {
                markers
            }
        }
        _ => vec![kind],
    };
    let machine = context.machine();
    let now = context.now();

    kinds
        .into_iter()
        .map(|kind| AgentEvent {
            id: Uuid::new_v4(),
            tool: tool.to_owned(),
            kind: kind.to_owned(),
            session_id: session_id.to_owned(),
            repo_path: repo_path.clone(),
            repo_key: repo_key.clone(),
            worktree_path: worktree_path.clone(),
            branch: branch.clone(),
            machine: machine.clone(),
            machine_id: None,
            agent_id: code(input, "agent_id"),
            agent_type: code(input, "agent_type"),
            model: code(input, "model"),
            detail: detail.clone(),
            label: label.clone(),
            in_flight,
            permission_mode: permission_mode.clone(),
            effort: effort.clone(),
            occurred_at: now.clone(),
        })
        .collect()
}

/// The longest label Teseo stores, in characters (the `agent_events.label` check).
pub const LABEL_MAX_CHARS: usize = 120;

/// The first non-empty line of `text`, trimmed and cut to [`LABEL_MAX_CHARS`] characters.
fn one_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let line: String = line
        .chars()
        .filter(|c| !c.is_control())
        .take(LABEL_MAX_CHARS)
        .collect();
    let line = line.trim_end();
    (!line.is_empty()).then(|| line.to_owned())
}

/// A tool's command as one string: Claude Code sends a string, and some Codex tools an argv.
fn command_text(command: &Value) -> String {
    match command {
        Value::String(text) => text.clone(),
        Value::Array(words) => words
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// The git markers a shell command contains, in order and without repeats: `git_commit` for
/// `git commit`, `git_push` for `git push`, `pr_created` for `gh pr create`. Handles chains
/// (`&&`, `;`, `|`, new lines), leading `VAR=value` assignments, and git's global options
/// such as `git -C dir commit`. Anything more exotic (a command inside `bash -c`) is missed,
/// which only costs a marker.
pub fn git_markers(command: &str) -> Vec<&'static str> {
    let mut markers = Vec::new();
    for segment in command.split(['\n', ';', '&', '|', '(', ')']) {
        let mut words = segment
            .split_whitespace()
            .map(|word| word.trim_matches(|c| c == '\'' || c == '"'))
            .skip_while(|word| is_assignment(word) || matches!(*word, "time" | "command"));
        let marker = match words.next() {
            Some("git") => {
                let mut subcommand = None;
                while let Some(word) = words.next() {
                    match word {
                        // Global options that take a separate value.
                        "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" => {
                            words.next();
                        }
                        _ if word.starts_with('-') => {}
                        _ => {
                            subcommand = Some(word);
                            break;
                        }
                    }
                }
                match subcommand {
                    Some("commit") => Some("git_commit"),
                    Some("push") => Some("git_push"),
                    _ => None,
                }
            }
            Some("gh") => {
                let rest: Vec<&str> = words.filter(|w| !w.starts_with('-')).take(2).collect();
                (rest == ["pr", "create"]).then_some("pr_created")
            }
            _ => None,
        };
        if let Some(marker) = marker
            && !markers.contains(&marker)
        {
            markers.push(marker);
        }
    }
    markers
}

fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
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

/// The longest permission mode or effort Teseo stores (the column check).
pub const MODE_MAX_CHARS: usize = 32;

/// `value` when it matches the `agent_events.permission_mode` / `effort` check,
/// `^[A-Za-z_-]{1,32}$`, else `None`: an unknown mode is kept, anything that could make the
/// server reject the batch is dropped.
pub fn mode_code(value: &str) -> Option<String> {
    let ok = !value.is_empty()
        && value.len() <= MODE_MAX_CHARS
        && value
            .chars()
            .all(|c| c.is_ascii_alphabetic() || matches!(c, '_' | '-'));
    ok.then(|| value.to_owned())
}

/// Reads a queued mode leniently: anything that isn't a valid code becomes `None`, so one bad
/// line can neither be dropped as invalid nor block its batch at the server.
fn mode_code_field<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.as_ref().and_then(Value::as_str).and_then(mode_code))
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

    /// The single event a hook makes, or `None` when it makes none.
    fn single(mut events: Vec<AgentEvent>) -> Option<AgentEvent> {
        assert!(events.len() <= 1, "expected one event, got {events:?}");
        events.pop()
    }

    fn claude(input: &Value, context: &impl Context) -> Option<AgentEvent> {
        single(from_claude_code_hook(input, context))
    }

    fn codex(input: &Value, context: &impl Context) -> Option<AgentEvent> {
        single(from_codex_hook(input, context))
    }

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
        let event = claude(&input, &Fake).unwrap();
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
        let event = claude(&input, &Fake).unwrap();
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
        let event = claude(&input, &Fake).unwrap();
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
        let event = claude(&start, &Fake).unwrap();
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
        let event = claude(&notification, &Fake).unwrap();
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
            claude(&end, &Fake).unwrap().detail.as_deref(),
            Some("logout")
        );
        // Only the field that belongs to the hook becomes the detail.
        let stop = json!({ "hook_event_name": "Stop", "session_id": "s", "reason": "x" });
        assert_eq!(claude(&stop, &Fake).unwrap().detail, None);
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
        let event = claude(&input, &Fake).unwrap();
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
        let start = codex(&codex_fixture("subagent_start"), &Fake).unwrap();
        assert_eq!(
            start.agent_id.as_deref(),
            Some("01a26271-4fb4-7341-b96f-54a1b610a265")
        );
        assert_eq!(start.agent_type.as_deref(), Some("default"));
        assert_eq!(start.model.as_deref(), Some("fake-model"));
        let session = codex(&codex_fixture("session_start"), &Fake).unwrap();
        assert_eq!(session.detail.as_deref(), Some("startup"));
        assert_eq!(session.agent_id, None);
        let permission = codex(&codex_fixture("permission_request"), &Fake).unwrap();
        assert_eq!(permission.detail.as_deref(), Some("permission"));
        // Codex 0.176 sends no interrupt source; a later one may.
        let interrupt = codex(&codex_fixture("interrupt"), &Fake).unwrap();
        assert_eq!(interrupt.kind, "agent_interrupted");
        assert_eq!(interrupt.detail, None);
        let mut with_source = codex_fixture("interrupt");
        with_source["source"] = json!("user");
        assert_eq!(
            codex(&with_source, &Fake).unwrap().detail.as_deref(),
            Some("user")
        );
        let end = codex(&codex_fixture("session_end"), &Fake).unwrap();
        assert_eq!(end.detail.as_deref(), Some("other"));
    }

    #[test]
    fn maps_every_tracked_hook() {
        for (hook, kind) in [
            ("SessionStart", "session_start"),
            ("SessionEnd", "session_end"),
            ("UserPromptSubmit", "prompt_submitted"),
            ("Stop", "agent_stopped"),
            ("StopFailure", "agent_failed"),
            ("Interrupt", "agent_interrupted"),
            ("Notification", "needs_input"),
            ("SubagentStart", "subagent_started"),
            ("SubagentStop", "subagent_stopped"),
            ("TaskCreated", "task_created"),
            ("TaskCompleted", "task_completed"),
            ("CwdChanged", "cwd_changed"),
            ("PostToolUse", "agent_active"),
        ] {
            assert_eq!(claude_code_kind(hook), Some(kind));
        }
        // Replaces git's own worktree creation, so Teseo must never hook it.
        assert_eq!(claude_code_kind("WorktreeCreate"), None);
        assert_eq!(claude_code_kind("PermissionRequest"), None);
    }

    /// Claude Code payloads for the V2.9 hooks (see `fixtures/claude-code/README.md`).
    fn claude_fixture(name: &str) -> Value {
        let path = format!(
            "{}/fixtures/claude-code/{name}.json",
            env!("CARGO_MANIFEST_DIR")
        );
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn turn_endings_carry_their_codes() {
        let failed = claude(&claude_fixture("stop_failure"), &Fake).unwrap();
        assert_eq!(failed.kind, "agent_failed");
        assert_eq!(failed.detail.as_deref(), Some("authentication_failed"));
        assert_eq!(failed.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(failed.in_flight, None);

        let interrupted = claude(&claude_fixture("interrupt"), &Fake).unwrap();
        assert_eq!(interrupted.kind, "agent_interrupted");
        assert_eq!(interrupted.detail.as_deref(), Some("user"));

        let stopped = claude(&claude_fixture("stop"), &Fake).unwrap();
        assert_eq!(stopped.kind, "agent_stopped");
        assert_eq!(stopped.in_flight, Some(2));
        assert_eq!(stopped.detail, None);

        // An empty list means nothing is in flight; no list at all (older Claude Code, Codex)
        // means unknown.
        let subagent = claude(&claude_fixture("subagent_stop"), &Fake).unwrap();
        assert_eq!(subagent.kind, "subagent_stopped");
        assert_eq!(subagent.in_flight, None);
        assert_eq!(subagent.agent_type.as_deref(), Some("code-reviewer"));
        let mut done = claude_fixture("stop");
        done["background_tasks"] = json!([]);
        assert_eq!(claude(&done, &Fake).unwrap().in_flight, Some(0));
        let codex_stop = codex(&codex_fixture("stop"), &Fake).unwrap();
        assert_eq!(codex_stop.in_flight, None);

        for fixture in ["stop_failure", "stop", "subagent_stop", "interrupt"] {
            let row =
                serde_json::to_string(&claude(&claude_fixture(fixture), &Fake).unwrap()).unwrap();
            for text in [
                "Authentication error",
                "test suite",
                "npm test",
                "Review the diff",
                "No issues",
                "transcript",
            ] {
                assert!(!row.contains(text), "{fixture} stored {text}");
            }
        }
    }

    #[test]
    fn tasks_keep_only_their_subject() {
        let created = claude(&claude_fixture("task_created"), &Fake).unwrap();
        assert_eq!(created.kind, "task_created");
        assert_eq!(created.detail.as_deref(), Some("3"));
        assert_eq!(
            created.label.as_deref(),
            Some("Add the Interrupt hook to install-hooks")
        );
        let row = serde_json::to_string(&created).unwrap();
        assert!(!row.contains("diff and confirm"), "stored the description");

        let completed = claude(&claude_fixture("task_completed"), &Fake).unwrap();
        assert_eq!(completed.kind, "task_completed");
        assert_eq!(completed.label, created.label);

        // Labels never appear on other kinds, even if a payload sends a subject.
        let mut stop = claude_fixture("stop");
        stop["task_subject"] = json!("not a task");
        assert_eq!(claude(&stop, &Fake).unwrap().label, None);
    }

    #[test]
    fn labels_are_one_short_line() {
        let mut task = claude_fixture("task_created");
        task["task_subject"] = json!("\n  Fix the login bug  \nand also this second line\n");
        assert_eq!(
            claude(&task, &Fake).unwrap().label.as_deref(),
            Some("Fix the login bug")
        );
        task["task_subject"] = json!("é".repeat(200));
        let label = claude(&task, &Fake).unwrap().label.unwrap();
        assert_eq!(label.chars().count(), LABEL_MAX_CHARS);
        task["task_subject"] = json!("   \n\t ");
        assert_eq!(claude(&task, &Fake).unwrap().label, None);
        task["task_subject"] = json!(7);
        assert_eq!(claude(&task, &Fake).unwrap().label, None);
    }

    #[test]
    fn cwd_changed_uses_the_new_directory() {
        let mut changed = claude_fixture("cwd_changed");
        // Even if `cwd` still named the old directory, the new one wins.
        changed["cwd"] = json!("/home/me/teseo");
        let event = claude(&changed, &Fake).unwrap();
        assert_eq!(event.kind, "cwd_changed");
        assert_eq!(
            event.worktree_path.as_deref(),
            Some("/home/me/teseo/.claude/worktrees/inbox")
        );
        assert_eq!(event.branch.as_deref(), Some("worktree-inbox"));
        changed["new_cwd"] = json!("/tmp/elsewhere");
        let event = claude(&changed, &Fake).unwrap();
        assert_eq!(event.repo_path.as_deref(), Some("/tmp/elsewhere"));
        assert_eq!(event.repo_key, None);
    }

    #[test]
    fn git_commands_become_markers_and_are_never_stored() {
        let events = from_claude_code_hook(&claude_fixture("post_tool_use_git"), &Fake);
        let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
        assert_eq!(kinds, ["git_commit", "git_push"]);
        assert_ne!(events[0].id, events[1].id);
        for event in &events {
            assert_eq!(event.branch.as_deref(), Some("feat/idea-inbox"));
            let row = serde_json::to_string(event).unwrap();
            for text in ["secret", "git add", "origin", "1a2b3c4", "toolu_"] {
                assert!(!row.contains(text), "stored {text}");
            }
        }
        // Any other command stays a heartbeat.
        let plain = claude(&codex_fixture("post_tool_use"), &Fake).unwrap();
        assert_eq!(plain.kind, "agent_active");
        let mut codex_push = codex_fixture("post_tool_use");
        codex_push["tool_input"]["command"] = json!(["git", "push"]);
        assert_eq!(codex(&codex_push, &Fake).unwrap().kind, "git_push");
    }

    #[test]
    fn matches_git_markers_in_shell_commands() {
        for (command, markers) in [
            ("git commit -m 'x'", vec!["git_commit"]),
            (
                "git -C /repo -c user.name=me commit --amend",
                vec!["git_commit"],
            ),
            ("GIT_EDITOR=true git commit", vec!["git_commit"]),
            ("cd app && git push origin HEAD", vec!["git_push"]),
            (
                "git push --force-with-lease; gh pr create --fill",
                vec!["git_push", "pr_created"],
            ),
            ("gh pr create --title t --body b", vec!["pr_created"]),
            ("git commit -m a\ngit commit -m b", vec!["git_commit"]),
            ("(git commit -m a)", vec!["git_commit"]),
            ("git status", vec![]),
            ("git log --grep commit", vec![]),
            ("echo git commit", vec![]),
            ("gh pr view 12", vec![]),
            ("gh pr list --search create", vec![]),
            ("git", vec![]),
            ("", vec![]),
        ] {
            assert_eq!(git_markers(command), markers, "{command}");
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
            ("interrupt", "agent_interrupted"),
            ("session_end", "session_end"),
            ("subagent_start", "subagent_started"),
            ("subagent_stop", "subagent_stopped"),
            ("post_tool_use", "agent_active"),
        ] {
            let input = codex_fixture(fixture);
            let event = codex(&input, &Fake).unwrap_or_else(|| panic!("{fixture}"));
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
            let event = codex(&codex_fixture(fixture), &Fake).unwrap();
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
        assert!(codex(&codex_fixture("pre_tool_use"), &Fake).is_none());
        // Subagent hooks keep the parent's session id, so their events join the parent session.
        let start = codex(&codex_fixture("subagent_start"), &Fake).unwrap();
        assert_eq!(start.session_id, "01a26271-4f0f-7211-9745-07063c661173");
        let mut subagent = codex_fixture("user_prompt_submit");
        subagent["agent_id"] = json!("agent_1");
        assert!(codex(&subagent, &Fake).is_none());
        assert!(codex(&json!({ "hook_event_name": "Stop" }), &Fake).is_none());
        assert!(codex(&json!("not an object"), &Fake).is_none());
    }

    #[test]
    fn records_permission_mode_and_effort_from_fixtures() {
        let stop = claude(&claude_fixture("stop"), &Fake).unwrap();
        assert_eq!(stop.permission_mode.as_deref(), Some("default"));
        assert_eq!(stop.effort.as_deref(), Some("medium"));
        // Every event of a multi-marker tool call carries them.
        for event in from_claude_code_hook(&claude_fixture("post_tool_use_git"), &Fake) {
            assert_eq!(event.permission_mode.as_deref(), Some("default"));
            assert_eq!(event.effort.as_deref(), Some("medium"));
        }
        // A payload without a mode (StopFailure) or without effort (Interrupt) leaves it null.
        let failed = claude(&claude_fixture("stop_failure"), &Fake).unwrap();
        assert_eq!(failed.permission_mode, None);
        assert_eq!(failed.effort.as_deref(), Some("medium"));
        let interrupted = claude(&claude_fixture("interrupt"), &Fake).unwrap();
        assert_eq!(interrupted.permission_mode.as_deref(), Some("default"));
        assert_eq!(interrupted.effort, None);

        // Codex sends a mode and no effort.
        let codex_stop = codex(&codex_fixture("stop"), &Fake).unwrap();
        assert_eq!(codex_stop.permission_mode.as_deref(), Some("default"));
        assert_eq!(codex_stop.effort, None);
        let subagent = codex(&codex_fixture("subagent_start"), &Fake).unwrap();
        assert_eq!(
            subagent.permission_mode.as_deref(),
            Some("bypassPermissions")
        );
        let end = codex(&codex_fixture("session_end"), &Fake).unwrap();
        assert_eq!(end.permission_mode, None);
    }

    #[test]
    fn modes_follow_the_column_pattern() {
        for (value, ok) in [
            ("acceptEdits", true),
            ("dont-ask_now", true),
            (&*"a".repeat(MODE_MAX_CHARS), true),
            (&*"a".repeat(MODE_MAX_CHARS + 1), false),
            ("", false),
            ("plan mode", false),
            ("x2", false),
            ("auto.v2", false),
            ("é", false),
        ] {
            assert_eq!(mode_code(value).is_some(), ok, "{value}");
        }
        let mut stop = claude_fixture("stop");
        stop["permission_mode"] = json!("the user typed this sentence");
        stop["effort"] = json!({ "level": 3 });
        let event = claude(&stop, &Fake).unwrap();
        assert_eq!(event.permission_mode, None);
        assert_eq!(event.effort, None);
        // `effort` must be an object with a level; a bare string is not Claude Code's shape.
        stop["effort"] = json!("high");
        assert_eq!(claude(&stop, &Fake).unwrap().effort, None);
    }

    #[test]
    fn queue_lines_keep_valid_modes_and_drop_bad_ones() {
        let event = claude(&claude_fixture("stop"), &Fake).unwrap();
        let line = serde_json::to_string(&event).unwrap();
        assert!(line.contains(r#""permission_mode":"default""#));
        assert!(line.contains(r#""effort":"medium""#));
        assert_eq!(serde_json::from_str::<AgentEvent>(&line).unwrap(), event);

        // Lines from before I.5 have neither field, and nulls never reach the row.
        let old = r#"{"id":"6f1c2b9e-0000-4000-8000-000000000001","tool":"codex","kind":"agent_stopped","session_id":"s","occurred_at":"2026-12-10T21:00:00Z"}"#;
        let old: AgentEvent = serde_json::from_str(old).unwrap();
        assert_eq!(
            (old.permission_mode.as_deref(), old.effort.as_deref()),
            (None, None)
        );
        let row = serde_json::to_string(&old).unwrap();
        assert!(!row.contains("permission_mode") && !row.contains("effort"));

        // A bad value in the queue becomes null instead of failing the line or the batch.
        let bad = r#"{"id":"6f1c2b9e-0000-4000-8000-000000000002","tool":"codex","kind":"agent_stopped","session_id":"s","permission_mode":"not a mode","effort":7,"occurred_at":"2026-12-10T21:00:00Z"}"#;
        let bad: AgentEvent = serde_json::from_str(bad).unwrap();
        assert_eq!((bad.permission_mode, bad.effort), (None, None));
        let null = r#"{"id":"6f1c2b9e-0000-4000-8000-000000000003","tool":"codex","kind":"agent_stopped","session_id":"s","permission_mode":null,"occurred_at":"2026-12-10T21:00:00Z"}"#;
        assert_eq!(
            serde_json::from_str::<AgentEvent>(null)
                .unwrap()
                .permission_mode,
            None
        );
    }

    #[test]
    fn ignores_unknown_hooks_and_missing_session() {
        assert!(
            claude(
                &json!({ "hook_event_name": "PreToolUse", "session_id": "s" }),
                &Fake
            )
            .is_none()
        );
        assert!(claude(&json!({ "hook_event_name": "Stop" }), &Fake).is_none());
    }
}
