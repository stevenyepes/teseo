# teseo CLI

Records Claude Code and Codex hook events (session start/end, prompt submitted, agent stopped, needs input, subagent started/stopped, and tool activity) with the repo, branch and machine, so Teseo can derive discovery, steering and waiting time without tagging. It never stores prompts, code or diffs. Events go to a local JSONL queue (`teseo queue-path`) and `teseo sync` uploads them to the `agent_events` table, from where PowerSync brings them to every device.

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

## Start a feature and test it

Run these from the feature's repo. They need the network (they write to Supabase directly) and are never called from hooks.

```bash
teseo start                 # list the open features of this repo's project and pick one
teseo start idea inbox      # fuzzy-match a title or slug
teseo test                  # start testing the feature on this branch
teseo test --done           # it works: stop the testing timer
teseo test --bug            # found a bug: stop testing, back to Orchestrating (a bounce-back)
```

- The project is the one whose repo name is the repo folder name (the app sets it from the project name). In a worktree that is the main checkout's folder. Done features are left out.
- `teseo start` links this repo and branch to the feature (`features.repo_path` and `branch`), so agent sessions on the branch count toward it. A feature in Idea moves to Discovery; later stages stay. Another feature linked to the same branch loses that link.
- Matching tries an exact title or slug, then a prefix, a substring, all the words in any order, and finally the letters in order. When several features match equally well, it lists them and changes nothing.
- `teseo test` uses the feature linked with `teseo start`, or else a feature whose slug is a word in the branch name (`feat/idea-inbox` finds `idea-inbox`), like the app's session linking. It moves the feature to Testing if needed. `--done` leaves the feature in Testing; move it to Done in the app.
- Every stage move writes a `feature_stage_changes` row and leaving Testing ends the testing session, the same rules as the board in the app.

## Where events come from

Each event records the repo and worktree the agent ran in, found with git from the hook's `cwd`:

- `repo_path`: the main checkout (from `git rev-parse --git-common-dir`), so every worktree of a repo shares it. Outside git it is the working directory.
- `worktree_path`: the linked worktree, or empty in the main checkout. The branch is read from the worktree.
- `repo_key`: `origin` normalised to `host/owner/repo`, lowercased, without user info, port or `.git` (`git@github.com:Owner/Repo.git` is `github.com/owner/repo`). Without a usable `origin` it is `local/<main checkout folder>`; outside git it is empty.
- `agent_id` and `agent_type` when the hook fired inside a subagent or teammate, and `model` when the payload has it.
- `detail`: a short code from the payload, `source` on session start (`startup`, `resume`, ...), `reason` on session end and `notification_type` on needs input. Values that are not short codes are dropped, so free text never gets in.

## Ignore repos

```bash
teseo ignore ~/work/client-x       # a repo, a worktree or a folder of repos
teseo ignore 'github.com/acme/*'   # repo key glob; a remote URL works too
teseo ignore                       # list
teseo unignore github.com/acme/*
```

Events from ignored places are dropped in the hook, before they are queued, so they never leave the machine. A pattern covers everything under it (`github.com/acme` covers all of acme's repos, a folder covers the repos inside it), and `*` matches any characters. Path patterns match `repo_path` or `worktree_path`; other patterns match `repo_key`. The list is `ignore.json` next to `config.json`, so `teseo logout` keeps it. Events queued or uploaded before you ignored a repo stay.

## Install the hooks

```bash
teseo install-hooks            # Claude Code and Codex, whichever is on this machine
teseo install-hooks --codex    # only Codex (or --claude-code)
teseo install-hooks --dry-run  # show the changes only
teseo install-hooks --uninstall
teseo install-hooks --no-presence  # hooks only, leave the presence service alone
```

It shows a diff of each file and asks before writing (`--yes` skips the question). Other settings and hooks stay as they are, the previous file is kept as `<file>.teseo-backup`, and running it again changes nothing. Teseo's entries are the handlers whose command is `<path>/teseo hook <tool>`: a reinstall updates them in place and removes duplicates, and `--uninstall` removes only them.

The hooks call this binary by its absolute path, so agents started from the Dock or another GUI app find it without your shell's `PATH`; pass `--binary` to choose another path. Run it from the installed `teseo`, not a `target/` build. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honoured.

After installing, Codex asks you to trust the new hooks once (`/hooks` in the CLI, **Settings > Hooks** in the app) and skips them until you do. It asks again only if a hook changes, for example when the binary moves. Claude Code picks the hooks up in new sessions.

It also offers the [desktop presence service](#desktop-presence) in the same diff and question: a systemd user unit on Linux, a launchd agent on macOS. `--uninstall` stops and removes it too.

The sections below show what it writes.

## Claude Code hooks

`teseo install-hooks` adds these to `~/.claude/settings.json` (with the binary's full path):

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "Notification": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SubagentStart": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SubagentStop": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "TaskCreated": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "TaskCompleted": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "CwdChanged": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "teseo hook claude-code" }] }]
  }
}
```

`PostToolUse` fires on every tool call, so the CLI records it as `agent_active` at most once per session every 5 minutes (a stamp file per session in `events.activity/`); the other calls exit right away. Those events show an agent that is still working between `Stop` events, for example while subagents or long tool runs are going. A tool call whose command runs `git commit`, `git push` or `gh pr create` becomes a `git_commit`, `git_push` or `pr_created` marker instead, never throttled; the command itself is only matched, never stored.

`TaskCreated` and `TaskCompleted` store the task's subject (one line, at most 120 characters) as the event's `label`: the only text an agent wrote that Teseo keeps. Teseo never hooks `WorktreeCreate` (a hook there replaces git's own worktree creation) or Claude Code's `PermissionRequest` (`Notification` already covers permission prompts).

## Codex hooks

`teseo install-hooks` adds these to `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`). The Codex CLI and the Codex app read the same file, and both ask you to trust new hooks once: `/hooks` in the CLI, or **Settings > Hooks** in the app.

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
    "PostModelRequest": [{ "hooks": [{ "type": "command", "command": "teseo hook codex", "async": true }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "teseo hook codex" }] }]
  }
}
```

Codex has no `Notification` hook, so the event kinds map like this:

| Event kind | Claude Code hook | Codex hook |
| --- | --- | --- |
| `session_start` | `SessionStart` | `SessionStart` |
| `prompt_submitted` | `UserPromptSubmit` | `UserPromptSubmit` (prompts sent to subagents are skipped) |
| `needs_input` | `Notification` (`detail` = notification type) | `PermissionRequest` (Codex is about to ask you to approve something; `detail` = `permission`) |
| `agent_stopped` | `Stop` (`in_flight` = background tasks still running) | `Stop` |
| `agent_failed` | `StopFailure` (`detail` = error type, such as `rate_limit`) | |
| `agent_interrupted` | `Interrupt` (`detail` = `user`, `session` or `system`) | `Interrupt`, when you stop a turn yourself (Codex sends no `Stop` then; before V2.9 this was `agent_stopped`) |
| `task_created`, `task_completed` | `TaskCreated`, `TaskCompleted` (`detail` = task id, `label` = subject) | |
| `cwd_changed` | `CwdChanged` (repo and branch of the new directory) | |
| `git_commit`, `git_push`, `pr_created` | `PostToolUse` running that command | `PostToolUse` running that command |
| `session_end` | `SessionEnd` | `SessionEnd` (also after 30 idle minutes) |
| `subagent_started` | `SubagentStart` | `SubagentStart` |
| `subagent_stopped` | `SubagentStop` | `SubagentStop` |
| `agent_active` | `PostToolUse` | `PostToolUse` (both throttled to one per session every 5 minutes) |

Subagent hooks carry the parent's `session_id`, so subagent work counts toward the session that started it. `agent_active` is a heartbeat: it shows the agent (or a subagent or workflow it runs) is still working during long turns. `PostToolUse` runs after every tool call, so its hook is `async` and Codex never waits for it.

Every event also keeps the session's `permission_mode` (Claude Code and Codex, such as `default`, `acceptEdits` or `bypassPermissions`) and Claude Code's `effort` (`effort.level`, such as `medium`) when the hook payload has them. Both are kept only if they match `^[A-Za-z_-]{1,32}$`, so a new mode is stored as is and anything else becomes null. Uploading them needs the I.1 migration on the server.

Codex's `needs_input` is narrower than Claude Code's: it only fires for approvals, not for "waiting for your reply" reminders, and it can fire for a request that an automatic reviewer then approves. Codex gives `SessionEnd` a 1 second timeout; the hook only appends a line to the queue, so it fits.

## Sync

After a turn ends (`Stop`, `StopFailure`, `Interrupt`) or a `SessionEnd` hook, the CLI starts `teseo sync` in the background, at most once a minute, and returns at once (a few milliseconds), so the agent never waits on the network. You can also run `teseo sync` yourself at any time.

- The hook only appends to `events.jsonl`. A sync moves those lines into `events.outbox.jsonl`, uploads them through PostgREST in batches of 500, and removes each batch only after Supabase acknowledges it.
- Uploads are idempotent: every event has a uuid made when the hook ran, and rows whose id already exists are skipped, so a retry never duplicates an event.
- Offline or signed out, events stay queued and the hook still exits 0. The next sync uploads them.
- Only one sync runs at a time (`events.sync.lock`). The last background sync's output is in `events.sync.log`, next to the queue.

## Tokens

Teseo counts tokens per session, subagent and model, and never keeps any text.

- **Claude Code:** the `Stop`, `SubagentStop` and `SessionEnd` hooks only note the transcript's path in `events.transcripts.jsonl`. `teseo sync` reads each transcript from where it stopped (`events.transcripts.offsets.json`), counts every assistant message once (Claude Code writes one line per content block, each repeating the usage), and queues one row per session or subagent, model and read. Lines it can't read are skipped: the transcript format is not a stable API.
- **Codex:** the `PostModelRequest` hook (registered by `install-hooks`, async) queues one row per model request from its `token_usage`. OpenAI counts cached input inside `input_tokens`, so the row's `input_tokens` is the uncached part and `cache_read_tokens` the cached part, as Anthropic counts them.
- Rows wait in `events.tokens.jsonl`, move to `events.tokens.outbox.jsonl` on sync and upload to `token_usage` after the events. Transcript rows have ids made from the session, agent, model and read offset, and Codex rows get theirs in the hook, so a retried upload writes nothing new. Rows of ignored repos are never queued, and rows of hidden projects are dropped before upload.

## Desktop presence

`teseo presence` records when this computer is in use, so Teseo knows whether you were at the desk instead of guessing from the last prompt. It is a long-lived user service, separate from the hooks (which never wait on it).

- **What it reads:** every 30 seconds, the OS input idle time: the time since the last key press or pointer move. 5 minutes or more without input is `idle`, anything less is `active`. It records times only: never window titles, apps or keystrokes.
- **Idle sources**, the first that answers wins:
  - Linux: logind's session `IdleHint`/`IdleSinceHint` (`loginctl show-session`), used only once the desktop has set it (GNOME and KDE do, after their own idle delay, so an idle row starts when the desktop went idle); then `org.freedesktop.ScreenSaver.GetSessionIdleTime` (`gdbus`, or `busctl`); then the Wayland `ext-idle-notify-v1` protocol (Hyprland, Sway, niri; version 2 ignores idle inhibitors such as a playing video); then `xprintidle` (X11).
  - macOS: `HIDIdleTime` from `ioreg -c IOHIDSystem`. Not yet tried on a Mac.
  - If none works, it says so once and exits 0. `teseo presence --verbose` prints why each source was skipped and every reading; `--interval <seconds>` reads more often, for trying it out.
- **Rows:** contiguous `active` and `idle` rows for `presence_intervals`, with `source = desktop` and this machine's id. Each row gets a uuid when it starts, and every reading extends its `ended_at`. An idle row starts at the last input, so the active row before it is cut back to that moment. A restart, or a pause of more than two readings (the computer slept), leaves the open row closed at its last write; the next row starts where it stopped after a short pause, or at the current reading (an idle one at the last input) after a long one.
- **Queue and upload:** rows wait in `presence-queue.jsonl` next to the event queue; the open row is rewritten there in place, and also kept in `presence-state.json` for the next start. `teseo sync` uploads them after events and token counts, upserting by id, and drops a row only when the server has the version in the file, so a row extended during the upload goes up again next time. The service runs `teseo sync` itself at most every 5 minutes, sharing the hooks' throttle (`events.sync.stamp`) and lock. Uploading needs the I.1 migration on the server. Only one `teseo presence` runs per queue (`presence.lock`).
- **Service:** `teseo install-hooks` writes `~/.config/systemd/user/teseo-presence.service` (started with the graphical session, `systemctl --user status teseo-presence`, logs in `journalctl --user -u teseo-presence`) or `~/Library/LaunchAgents/dev.stevenyepes.teseo.presence.plist` (logs in `~/Library/Logs/teseo-presence.log`), and enables and starts it. `TESEO_QUEUE` and `TESEO_CONFIG`, when set, are copied into it. The Linux unit needs the compositor to export `WAYLAND_DISPLAY` or `DISPLAY` to the systemd user session, as most desktops do.

## Pull requests

After uploading events, `teseo sync` also follows the pull requests of your GitHub projects, at most every 5 minutes (`events.prs.stamp`).

- **Token:** `gh auth token` when the GitHub CLI is signed in. Otherwise run `teseo login --github` once and paste a token: a fine-grained one with read-only **Pull requests** and **Actions** access to your repos, or a classic one with `repo`. It is checked with GitHub and kept in the private config file. Without a token, sync skips pull requests quietly.
- **Which PRs:** those updated in the last 14 days that are on a branch with a feature, or open and opened by you (such as one a cloud agent opened without running any hook). Other people's PRs, like dependency bots, are left out.
- **What it stores:** a `pull_requests` row (state, draft, branches, title, author, times) and `pr_events` from the PR timeline: opened, draft and ready, review requested, reviews (approved, changes requested, commented), merged, closed, reopened, and checks passed or failed on the head commit (check runs, or GitHub Actions runs for tokens that can't read checks; a head with no checks counts as passed 10 minutes after the push). Comment and review text are never read or stored.
- **Features:** a PR on a branch with no feature gets one, by the same rules as agent work. A feature still named after its branch takes the PR's title, without a `feat(scope):` prefix.
- GitHub errors never fail a sync: the repo is skipped and named in the output, and the next sync tries again.
