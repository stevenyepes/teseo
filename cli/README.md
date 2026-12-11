# teseo CLI

Records agent hook events (session start/end, prompt submitted, agent stopped, needs input, subagent started/stopped, and tool activity) with the repo, branch and machine, so Teseo can derive discovery, steering and waiting time without tagging. It never stores prompts, code or diffs. Events go to a local JSONL queue (`teseo queue-path`) and `teseo sync` uploads them to the `agent_events` table, from where PowerSync brings them to every device.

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
    "SubagentStart": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SubagentStop": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }]
  }
}
```

`PostToolUse` fires on every tool call, so the CLI records it as `agent_active` at most once per session every 5 minutes (a stamp file per session in `events.activity/`); the other calls exit right away. Those events show an agent that is still working between `Stop` events, for example while subagents or long tool runs are going.

## Sync

After a `Stop` or `SessionEnd` hook, the CLI starts `teseo sync` in the background, at most once a minute, and returns at once (a few milliseconds), so the agent never waits on the network. You can also run `teseo sync` yourself at any time.

- The hook only appends to `events.jsonl`. A sync moves those lines into `events.outbox.jsonl`, uploads them through PostgREST in batches of 500, and removes each batch only after Supabase acknowledges it.
- Uploads are idempotent: every event has a uuid made when the hook ran, and rows whose id already exists are skipped, so a retry never duplicates an event.
- Offline or signed out, events stay queued and the hook still exits 0. The next sync uploads them.
- Only one sync runs at a time (`events.sync.lock`). The last background sync's output is in `events.sync.log`, next to the queue.

Codex hooks come next, once its hook event names are confirmed.
