//! `teseo install-hooks`: merges Teseo's hook entries into Claude Code's and Codex's settings.
//!
//! Only handlers whose command is `<path>/teseo hook <tool>` belong to Teseo. Everything else in
//! the file is kept as it is, and a second run with the same binary changes nothing, which also
//! keeps Codex from asking to trust the hooks again (it re-asks whenever a hook's hash changes).

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Agent {
    ClaudeCode,
    Codex,
}

impl Agent {
    pub fn label(self) -> &'static str {
        match self {
            Agent::ClaudeCode => "Claude Code",
            Agent::Codex => "Codex",
        }
    }

    /// The `teseo hook <arg>` subcommand for this agent.
    fn hook_arg(self) -> &'static str {
        match self {
            Agent::ClaudeCode => "claude-code",
            Agent::Codex => "codex",
        }
    }

    /// Hook events to register, and whether the handler runs async (the agent doesn't wait).
    /// Keep in sync with `event::claude_code_kind` and `event::codex_kind`.
    fn events(self) -> &'static [(&'static str, bool)] {
        match self {
            Agent::ClaudeCode => &[
                ("SessionStart", false),
                ("UserPromptSubmit", false),
                ("Notification", false),
                ("Stop", false),
                ("StopFailure", false),
                // Claude Code ignores `async` on Interrupt.
                ("Interrupt", false),
                ("SubagentStart", false),
                ("SubagentStop", false),
                // Exit 2 would block the task; the hook always exits 0.
                ("TaskCreated", false),
                ("TaskCompleted", false),
                ("CwdChanged", false),
                ("PostToolUse", false),
                ("SessionEnd", false),
            ],
            Agent::Codex => &[
                ("SessionStart", false),
                ("UserPromptSubmit", false),
                ("PermissionRequest", false),
                ("Stop", false),
                ("Interrupt", false),
                ("SubagentStart", false),
                ("SubagentStop", false),
                // Runs after every tool call: Codex should never wait for it.
                ("PostToolUse", true),
                // Runs after every model request, with its token usage.
                ("PostModelRequest", true),
                ("SessionEnd", false),
            ],
        }
    }

    /// The agent's config directory: `CLAUDE_CONFIG_DIR` or `~/.claude`, `CODEX_HOME` or `~/.codex`.
    pub fn config_dir(self) -> Result<PathBuf> {
        let (var, default) = match self {
            Agent::ClaudeCode => ("CLAUDE_CONFIG_DIR", ".claude"),
            Agent::Codex => ("CODEX_HOME", ".codex"),
        };
        if let Some(dir) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            return Ok(PathBuf::from(dir));
        }
        let home = directories::BaseDirs::new()
            .context("could not find the home directory")?
            .home_dir()
            .to_path_buf();
        Ok(home.join(default))
    }

    /// The file the hooks live in: `settings.json` for Claude Code, `hooks.json` for Codex.
    pub fn settings_path(self) -> Result<PathBuf> {
        let file = match self {
            Agent::ClaudeCode => "settings.json",
            Agent::Codex => "hooks.json",
        };
        Ok(self.config_dir()?.join(file))
    }
}

/// The hook command for `binary`, quoted for the shell when the path needs it.
pub fn hook_command(binary: &str, agent: Agent) -> String {
    let safe = |c: char| c.is_ascii_alphanumeric() || "/._-+:@%=,~".contains(c);
    let program = if !binary.is_empty() && binary.chars().all(safe) {
        binary.to_owned()
    } else {
        format!("'{}'", binary.replace('\'', r"'\''"))
    };
    format!("{program} hook {}", agent.hook_arg())
}

/// Whether `command` runs `teseo hook <agent>`, with any path to the binary.
pub fn is_teseo_command(command: &str, agent: Agent) -> bool {
    let Some(words) = shell_words(command) else {
        return false;
    };
    let [program, hook, arg] = words.as_slice() else {
        return false;
    };
    let name = Path::new(program)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    matches!(name, "teseo" | "teseo.exe") && hook == "hook" && arg == agent.hook_arg()
}

/// Splits a command into words, honouring single quotes, double quotes and backslashes.
/// Returns `None` for anything more complex (unterminated quotes).
fn shell_words(command: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut chars = command.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                in_word = true;
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => word.push(c),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next()? {
                        '"' => break,
                        '\\' => word.push(chars.next()?),
                        c => word.push(c),
                    }
                }
            }
            '\\' => {
                in_word = true;
                word.push(chars.next()?);
            }
            c if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            c => {
                in_word = true;
                word.push(c);
            }
        }
    }
    if in_word {
        words.push(word);
    }
    Some(words)
}

fn is_match_all(group: &Value) -> bool {
    match group.get("matcher") {
        None | Some(Value::Null) => true,
        Some(Value::String(m)) => m.is_empty() || m == "*",
        Some(_) => false,
    }
}

fn is_teseo_handler(handler: &Value, agent: Agent) -> bool {
    handler
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| is_teseo_command(c, agent))
}

/// The `hooks` object of a settings file, created when missing.
fn hooks_object(settings: &mut Value) -> Result<&mut Map<String, Value>> {
    let Value::Object(root) = settings else {
        bail!("the settings file is not a JSON object");
    };
    let hooks = root
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    match hooks {
        Value::Object(hooks) => Ok(hooks),
        _ => bail!("`hooks` in the settings file is not a JSON object"),
    }
}

/// Removes Teseo handlers from one event's groups. The first one found in a match-all group is
/// replaced by `keep` instead of removed, so a reinstall leaves it where it was. Groups and
/// events that only held Teseo handlers are dropped. Returns whether `keep` was placed.
fn strip_event(
    hooks: &mut Map<String, Value>,
    event: &str,
    agent: Agent,
    mut keep: Option<Value>,
) -> Result<bool> {
    let Some(groups) = hooks.get_mut(event) else {
        return Ok(false);
    };
    let Value::Array(groups) = groups else {
        bail!("`hooks.{event}` is not a JSON array");
    };
    let mut placed = false;
    groups.retain_mut(|group| {
        let match_all = is_match_all(group);
        let Some(Value::Array(handlers)) = group.get_mut("hooks") else {
            return true;
        };
        let before = handlers.len();
        let mut emptied_by_us = false;
        handlers.retain_mut(|handler| {
            if !is_teseo_handler(handler, agent) {
                return true;
            }
            if match_all && let Some(desired) = keep.take() {
                *handler = desired;
                placed = true;
                return true;
            }
            false
        });
        if handlers.is_empty() && before > 0 {
            emptied_by_us = true;
        }
        !emptied_by_us
    });
    if groups.is_empty() {
        hooks.remove(event);
    }
    Ok(placed)
}

/// Adds Teseo's hooks for `agent` to `settings`, running `binary`. Other hooks stay as they are.
pub fn install(settings: &mut Value, agent: Agent, binary: &str) -> Result<()> {
    let hooks = hooks_object(settings)?;
    // Drop Teseo handlers from events this version no longer registers.
    let stale: Vec<String> = hooks
        .keys()
        .filter(|event| !agent.events().iter().any(|(name, _)| name == event))
        .cloned()
        .collect();
    for event in stale {
        strip_event(hooks, &event, agent, None)?;
    }
    for &(event, is_async) in agent.events() {
        let mut handler = json!({ "type": "command", "command": hook_command(binary, agent) });
        if is_async {
            handler["async"] = Value::Bool(true);
        }
        if !strip_event(hooks, event, agent, Some(handler.clone()))? {
            let groups = hooks
                .entry(event)
                .or_insert_with(|| Value::Array(Vec::new()));
            let Value::Array(groups) = groups else {
                unreachable!("strip_event checked that the event is an array");
            };
            groups.push(json!({ "hooks": [handler] }));
        }
    }
    Ok(())
}

/// Removes every Teseo hook for `agent` from `settings`. Other hooks stay as they are.
pub fn uninstall(settings: &mut Value, agent: Agent) -> Result<()> {
    if settings.get("hooks").is_none() {
        return Ok(());
    }
    let hooks = hooks_object(settings)?;
    let events: Vec<String> = hooks.keys().cloned().collect();
    for event in events {
        strip_event(hooks, &event, agent, None)?;
    }
    if hooks.is_empty()
        && let Value::Object(root) = settings
    {
        root.remove("hooks");
    }
    Ok(())
}

/// Reads a settings file. A missing or blank file is an empty object.
pub fn read_settings(path: &Path) -> Result<Option<Value>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("reading {}", path.display())),
    };
    if text.trim().is_empty() {
        return Ok(Some(Value::Object(Map::new())));
    }
    let value = serde_json::from_str(&text)
        .with_context(|| format!("{} is not valid JSON", path.display()))?;
    Ok(Some(value))
}

pub fn to_pretty(settings: &Value) -> Result<String> {
    Ok(serde_json::to_string_pretty(settings)? + "\n")
}

/// Writes `settings` to `path`: backs the old file up to `<file>.teseo-backup`, keeps its
/// permissions, and replaces it atomically.
pub fn write_settings(path: &Path, settings: &Value) -> Result<Option<PathBuf>> {
    let dir = path.parent().context("settings path has no parent")?;
    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let file_name = path
        .file_name()
        .context("settings path has no file name")?
        .to_string_lossy();
    let mut backup = None;
    let permissions = match fs::metadata(path) {
        Ok(meta) => {
            let backup_path = dir.join(format!("{file_name}.teseo-backup"));
            fs::copy(path, &backup_path)
                .with_context(|| format!("backing up {}", path.display()))?;
            backup = Some(backup_path);
            Some(meta.permissions())
        }
        Err(err) if err.kind() == ErrorKind::NotFound => None,
        Err(err) => return Err(err).with_context(|| format!("reading {}", path.display())),
    };
    let tmp = dir.join(format!(".{file_name}.teseo-tmp"));
    fs::write(&tmp, to_pretty(settings)?).with_context(|| format!("writing {}", tmp.display()))?;
    if let Some(permissions) = permissions {
        fs::set_permissions(&tmp, permissions)?;
    }
    fs::rename(&tmp, path).with_context(|| format!("replacing {}", path.display()))?;
    Ok(backup)
}

/// A line diff of `old` and `new` with three lines of context, `-`/`+` marking changes.
pub fn line_diff(old: &str, new: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    // Longest common subsequence table, filled from the end.
    let mut lcs = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i][j] = if a[i] == b[j] {
                lcs[i + 1][j + 1] + 1
            } else {
                lcs[i + 1][j].max(lcs[i][j + 1])
            };
        }
    }
    let mut ops: Vec<(char, &str)> = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            ops.push((' ', a[i]));
            i += 1;
            j += 1;
        } else if i < a.len() && (j == b.len() || lcs[i + 1][j] >= lcs[i][j + 1]) {
            ops.push(('-', a[i]));
            i += 1;
        } else {
            ops.push(('+', b[j]));
            j += 1;
        }
    }
    const CONTEXT: usize = 3;
    let changed: Vec<usize> = (0..ops.len()).filter(|&k| ops[k].0 != ' ').collect();
    let near_change = |k: usize| changed.iter().any(|&c| c.abs_diff(k) <= CONTEXT);
    let mut out = String::new();
    let mut skipped = false;
    for (k, (mark, line)) in ops.iter().enumerate() {
        if near_change(k) {
            if skipped && !out.is_empty() {
                out.push_str("  ...\n");
            }
            skipped = false;
            out.push_str(&format!("{mark} {line}\n"));
        } else {
            skipped = true;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const BIN: &str = "/usr/local/bin/teseo";

    fn claude_cmd() -> String {
        hook_command(BIN, Agent::ClaudeCode)
    }

    #[test]
    fn recognises_teseo_commands_with_any_path() {
        for command in [
            "teseo hook claude-code",
            "/Users/me/.cargo/bin/teseo hook claude-code",
            "'/Users/me/My Tools/teseo' hook claude-code",
            r"C:\tools\teseo.exe hook claude-code",
        ] {
            let command = command.replace('\\', "/");
            assert!(is_teseo_command(&command, Agent::ClaudeCode), "{command}");
        }
        assert!(!is_teseo_command("teseo hook codex", Agent::ClaudeCode));
        assert!(!is_teseo_command(
            "teseo hook claude-code --x",
            Agent::ClaudeCode
        ));
        assert!(!is_teseo_command(
            "notteseo hook claude-code",
            Agent::ClaudeCode
        ));
        assert!(!is_teseo_command(
            "'teseo hook claude-code",
            Agent::ClaudeCode
        ));
    }

    #[test]
    fn quotes_paths_with_spaces_and_round_trips() {
        let command = hook_command("/Users/me/My Tools/teseo", Agent::Codex);
        assert_eq!(command, "'/Users/me/My Tools/teseo' hook codex");
        assert!(is_teseo_command(&command, Agent::Codex));
        assert_eq!(
            hook_command(BIN, Agent::Codex),
            "/usr/local/bin/teseo hook codex"
        );
    }

    #[test]
    fn installs_into_an_empty_file() {
        let mut settings = json!({});
        install(&mut settings, Agent::Codex, BIN).unwrap();
        let hooks = settings["hooks"].as_object().unwrap();
        let events: Vec<&str> = hooks.keys().map(String::as_str).collect();
        assert_eq!(
            events,
            [
                "SessionStart",
                "UserPromptSubmit",
                "PermissionRequest",
                "Stop",
                "Interrupt",
                "SubagentStart",
                "SubagentStop",
                "PostToolUse",
                "PostModelRequest",
                "SessionEnd"
            ]
        );
        assert_eq!(
            hooks["PostToolUse"],
            json!([{ "hooks": [{ "type": "command", "command": "/usr/local/bin/teseo hook codex", "async": true }] }])
        );
        assert_eq!(
            hooks["Stop"],
            json!([{ "hooks": [{ "type": "command", "command": "/usr/local/bin/teseo hook codex" }] }])
        );
    }

    #[test]
    fn registers_the_outcome_hooks_for_claude_code() {
        let mut settings = json!({});
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        let hooks = settings["hooks"].as_object().unwrap();
        for event in [
            "StopFailure",
            "Interrupt",
            "TaskCreated",
            "TaskCompleted",
            "CwdChanged",
        ] {
            assert_eq!(
                hooks[event],
                json!([{ "hooks": [{ "type": "command", "command": "/usr/local/bin/teseo hook claude-code" }] }]),
                "{event}"
            );
        }
        // WorktreeCreate replaces git's worktree creation, and PermissionRequest is covered
        // by Notification: neither is ever hooked.
        assert!(!hooks.contains_key("WorktreeCreate"));
        assert!(!hooks.contains_key("PermissionRequest"));
    }

    #[test]
    fn every_registered_hook_makes_an_event() {
        for (name, _) in Agent::ClaudeCode.events() {
            assert!(crate::event::claude_code_kind(name).is_some(), "{name}");
        }
        for (name, _) in Agent::Codex.events() {
            assert!(crate::event::codex_kind(name).is_some(), "{name}");
        }
    }

    #[test]
    fn keeps_other_settings_and_hooks_in_order() {
        let mut settings = json!({
            "model": "opus",
            "hooks": {
                "Stop": [
                    { "hooks": [{ "type": "command", "command": "say done" }] }
                ],
                "PreToolUse": [
                    { "matcher": "Bash", "hooks": [{ "type": "command", "command": "check-bash" }] }
                ]
            },
            "permissions": { "allow": ["Bash(ls)"] }
        });
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        let keys: Vec<&str> = settings
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, ["model", "hooks", "permissions"]);
        assert_eq!(
            settings["hooks"]["Stop"],
            json!([
                { "hooks": [{ "type": "command", "command": "say done" }] },
                { "hooks": [{ "type": "command", "command": claude_cmd() }] }
            ])
        );
        assert_eq!(
            settings["hooks"]["PreToolUse"],
            json!([{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "check-bash" }] }])
        );
        assert_eq!(settings["permissions"], json!({ "allow": ["Bash(ls)"] }));
    }

    #[test]
    fn is_idempotent() {
        let mut settings = json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }] } });
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        // Another tool appends its own hook after ours; a reinstall must not move ours.
        settings["hooks"]["Stop"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "hooks": [{ "type": "command", "command": "other" }] }));
        let once = settings.clone();
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        assert_eq!(settings, once);
    }

    #[test]
    fn updates_an_old_entry_in_place_and_drops_duplicates() {
        let mut settings = json!({ "hooks": {
            "Stop": [
                { "hooks": [
                    { "type": "command", "command": "teseo hook claude-code" },
                    { "type": "command", "command": "say done" }
                ] },
                { "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }
            ],
            "PreCompact": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }]
        } });
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        assert_eq!(
            settings["hooks"]["Stop"],
            json!([{ "hooks": [
                { "type": "command", "command": claude_cmd() },
                { "type": "command", "command": "say done" }
            ] }])
        );
        // Teseo no longer registers PreCompact, so its stale entry goes away.
        assert!(settings["hooks"].get("PreCompact").is_none());
    }

    #[test]
    fn leaves_the_other_agents_hooks_alone() {
        let mut settings = json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }] } });
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        uninstall(&mut settings, Agent::ClaudeCode).unwrap();
        assert_eq!(
            settings,
            json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }] } })
        );
    }

    #[test]
    fn uninstall_restores_the_original_settings() {
        let original = json!({
            "model": "opus",
            "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }] }
        });
        let mut settings = original.clone();
        install(&mut settings, Agent::ClaudeCode, BIN).unwrap();
        uninstall(&mut settings, Agent::ClaudeCode).unwrap();
        assert_eq!(settings, original);

        let mut empty = json!({});
        install(&mut empty, Agent::Codex, BIN).unwrap();
        uninstall(&mut empty, Agent::Codex).unwrap();
        assert_eq!(empty, json!({}));
    }

    #[test]
    fn refuses_settings_it_does_not_understand() {
        assert!(install(&mut json!([]), Agent::Codex, BIN).is_err());
        assert!(install(&mut json!({ "hooks": [] }), Agent::Codex, BIN).is_err());
        assert!(install(&mut json!({ "hooks": { "Stop": {} } }), Agent::Codex, BIN).is_err());
    }

    #[test]
    fn writes_with_a_backup_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("hooks.json");
        assert_eq!(read_settings(&path).unwrap(), None);
        let mut settings = json!({});
        install(&mut settings, Agent::Codex, BIN).unwrap();
        assert_eq!(write_settings(&path, &settings).unwrap(), None);
        assert_eq!(read_settings(&path).unwrap(), Some(settings.clone()));

        uninstall(&mut settings, Agent::Codex).unwrap();
        let backup = write_settings(&path, &settings).unwrap().unwrap();
        assert!(backup.ends_with("hooks.json.teseo-backup"));
        assert!(
            fs::read_to_string(backup)
                .unwrap()
                .contains("teseo hook codex")
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "{}\n");
    }

    #[test]
    fn diff_marks_changed_lines_with_context() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\ni\n";
        let new = "a\nb\nc\nd\nE\nf\ng\nh\ni\n";
        assert_eq!(
            line_diff(old, new),
            "  b\n  c\n  d\n- e\n+ E\n  f\n  g\n  h\n"
        );
        assert_eq!(line_diff("x\n", "x\n"), "");
    }
}
