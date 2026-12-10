# teseo CLI

Records agent hook events (session start/end, prompt submitted, agent stopped, needs input) with the repo, branch and machine, so Teseo can derive discovery, steering and waiting time without tagging. It never stores prompts, code or diffs. Events go to a local JSONL queue (`teseo queue-path`). Uploading them (`teseo sync`) is not built yet.

## Install

```bash
cargo install --path cli
```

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

Codex hooks come next, once its hook event names are confirmed.
