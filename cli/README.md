# teseo CLI

Records agent and git events so Teseo can measure switches and agent waits without manual input. Events go to a local JSONL queue (`teseo queue-path`). Uploading them (`teseo sync`) is not built yet.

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

## Git

`.git/hooks/post-commit`:

```sh
#!/bin/sh
teseo hook git commit --ref "$(git rev-parse HEAD)"
```
