# teseo CLI

Records Claude Code and Codex hook events (session start/end, prompt submitted, agent stopped, needs input) with the repo, branch and machine, so Teseo can derive discovery, steering and waiting time without tagging. It never stores prompts, code or diffs. Events go to a local JSONL queue (`teseo queue-path`). Uploading them (`teseo sync`) is not built yet.

## Install

```bash
cargo install --path cli
```

## Sign in

```bash
teseo login    # Supabase URL, email, password
teseo whoami
teseo logout
```

`teseo login` defaults the URL and anon key to `TESEO_SUPABASE_URL` / `TESEO_SUPABASE_ANON_KEY`, or the app's `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` (for the local stack, `set -a; source apps/app/.env.local; set +a` first). It also takes `--url`, `--anon-key` and `--email`. The password is only sent to Supabase Auth: the CLI stores the URL, anon key and session tokens in `config.json` (mode 0600) in the platform config directory, or at `TESEO_CONFIG`. Access tokens refresh automatically; if the session is revoked, `teseo login` again.

## Claude Code hooks

Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "Notification": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }]
  }
}
```

## Codex hooks

Add to `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`). The Codex CLI and the Codex app read the same file, and both ask you to trust new hooks once: `/hooks` in the CLI, or **Settings > Hooks** in the app.

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "PermissionRequest": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "SubagentStart": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "SubagentStop": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "teseo hook codex", "async": true }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }]
  }
}
```

Codex has no `Notification` hook, so the event kinds map like this:

| Event kind | Claude Code hook | Codex hook |
| --- | --- | --- |
| `session_start` | `SessionStart` | `SessionStart` |
| `prompt_submitted` | `UserPromptSubmit` | `UserPromptSubmit` (prompts sent to subagents are skipped) |
| `needs_input` | `Notification` | `PermissionRequest` (Codex is about to ask you to approve something) |
| `agent_stopped` | `Stop` | `Stop`, and `Interrupt` when you stop a turn yourself (Codex sends no `Stop` then) |
| `session_end` | `SessionEnd` | `SessionEnd` (also after 30 idle minutes) |
| `subagent_started` | | `SubagentStart` |
| `subagent_stopped` | | `SubagentStop` |
| `agent_active` | | `PostToolUse`, at most one per session every 5 minutes |

Subagent hooks carry the parent's `session_id`, so subagent work counts toward the session that started it. `agent_active` is a heartbeat: it shows the agent (or a subagent or workflow it runs) is still working during long turns. `PostToolUse` runs after every tool call, so its hook is `async` and Codex never waits for it.

Codex's `needs_input` is narrower than Claude Code's: it only fires for approvals, not for "waiting for your reply" reminders, and it can fire for a request that an automatic reviewer then approves. Codex gives `SessionEnd` a 1 second timeout; the hook only appends a line to the queue, so it fits.
