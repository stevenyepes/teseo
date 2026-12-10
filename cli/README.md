# teseo CLI

Records agent hook events (session start/end, prompt submitted, agent stopped, needs input) with the repo, branch and machine, so Teseo can derive discovery, steering and waiting time without tagging. It never stores prompts, code or diffs. Events go to a local JSONL queue (`teseo queue-path`). Uploading them (`teseo sync`) is not built yet.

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

Codex hooks come next, once its hook event names are confirmed.
