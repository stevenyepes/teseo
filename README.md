# Teseo

> Find your way out of the multitasking labyrinth.

Teseo is a feature pipeline for personal projects that times itself. Ideas captured on the phone move through five stages, and agent hooks record when you are focused, testing or waiting on agents, with no tagging.

Like Theseus with Ariadne's thread, Teseo keeps a trail of where your attention went, so you can find your way back.

## Why

Running several AI coding agents in parallel feels productive, but people overestimate AI speedups. Teseo measures it instead: outcomes per hour of attention, split by how many features you had in flight, rather than wall-clock time per task.

## How it works

- **Features** belong to a project (a repo) and move **Idea → Discovery → Orchestrating → Testing → Done**. Finding a bug while testing sends a feature back to Orchestrating and counts as a bounce-back.
- **Agent hooks** (Claude Code and Codex) record session start/end, prompt submitted, agent stopped, failed or interrupted, needs-input, subagents, the agent's own task subjects, git commit/push/PR markers, the repo, branch, worktree and machine. Metadata only, never prompts, replies or code.
- **Agents and Waiting on you.** The Agents tab shows every live agent and subagent with its state, and how each closed run ended (completed, failed, interrupted, abandoned). Waiting on you lists agents that need you, PRs ready for your review and features in Testing.
- **Day map.** Today draws one lane per feature: when its agents worked, when they waited on you, and your attention as a line crossing between them, so you can see what ran in parallel and what sat waiting.
- **Pull requests.** `teseo sync` polls GitHub (through `gh auth token`, or `teseo login --github`) for PRs on your branches, including ones cloud agents opened, and records their history. Review wait is measured, and Start reviewing makes Reviewing a focus state. When a feature's PR merges, the feature moves to Done by itself, with Undo; one in Testing stays until you finish it.
- **Tokens.** `teseo sync` sums Claude Code transcript usage (numbers only, read locally) and Codex `PostModelRequest` hooks per session, subagent and model; the app shows tokens with an "API-price equivalent" estimate.
- **Automatic linking.** `teseo sync` creates a project the first time it sees a repo (keyed by its origin remote) and a feature the first time it sees a branch, in Orchestrating with a "Name me" title made from the branch. A branch named after an idea picks that idea up instead. `main`, `master`, `develop`, `release/*`, detached HEAD and folders outside git stay unassigned, and a helper agent in its own worktree counts toward the session that started it. `teseo ignore <path or pattern>` keeps a repo or folder off the record entirely. Hiding a project on the Board takes it out of the app's lists and stops recording agent work there until you unhide it; past work stays in your numbers.
- **Machines.** Every event carries this machine's stable id; `teseo machine <name>` names it.
- **Presence.** Whether you were actually at work, instead of a guess from the last prompt: the app records when it is in the foreground, and `teseo presence`, a small desktop service, records when the computer has had input in the last 5 minutes. Only start and end times are stored (see [What Teseo records](#what-teseo-records)).
- **Permission mode and effort.** Each agent event keeps the session's permission mode (`default`, `acceptEdits`, `bypassPermissions`, ...) and Claude Code's effort level, so Insights can show how much agent time stops on permission prompts.
- **Pull request size and reverts.** `teseo sync` also reads each PR's lines added and removed, changed files, commits, review comment count and merge commit, and notices when a PR reverts another, so a finished feature whose PR was reverted within 14 days counts as having come back.
- **Testing** is a one-tap toggle, because hooks cannot see manual testing.
- **Time states** are derived from those raw facts: Discovery, Testing and Reviewing count as focus, Steering is when an agent waits on you, Waiting is when every agent is busy and nothing needs you, Away is no activity for 15 minutes.
- **Edits are overrides.** Fixing the day never changes raw events, so a rule change never loses data.
- **The weekly answer** compares features finished per focus hour, waiting share, missed signals and bounce-backs at 1, 2, 3 and 4+ features in flight, with a 90% interval per level; when the intervals overlap it says there is no clear difference.
- **Insights** over 4 or 12 weeks, compared with your own previous 4 weeks. The card that moved most against your usual leads and ends in one suggested decision. Cards cover agent time stopped on you, your concurrency ceiling (the number of agents or features at once where that time jumps), switching, flow and the review queue, autonomy, leverage and wasted spend, outcomes (features that came back after Done, PR size) and permissions. Every figure shows its n and says "No reading yet" until it has enough data. Every number is deterministic code over the raw facts; nothing derived is stored.
- **The experiment** answers the question Teseo exists for with a randomised trial instead of a correlation. See [The single versus multi experiment](#the-single-versus-multi-experiment).

## What Teseo records

| Recorded | Never recorded |
| --- | --- |
| Hook events: kind, time, repo, branch, worktree, machine, model, short codes such as a failure type | Prompts, replies, transcripts, code or diffs |
| Agent task subjects (one line each) | Any other text an agent writes |
| Permission mode and effort level of each event | |
| Token counts per session, subagent and model | Transcript content (it is read locally for usage numbers only) |
| PR state, title, branches, author, times, timeline events, size (lines added and removed, changed files, commits, review comment count), merge commit and the number of the PR it reverts | PR bodies, comment and review text (the body is read to spot a revert, never stored) |
| Presence: start and end of app foreground time, and of desktop `active` and `idle` stretches | Window titles, which apps are open, keystrokes, mouse positions |
| Your optional 1 to 5 day rating | |

### Desktop presence

```bash
cargo install --path cli
teseo install-hooks        # also offers the presence service in the same diff
```

On Linux it installs a systemd user unit (`systemctl --user status teseo-presence`), on macOS a launchd agent. It reads the OS idle time every 30 seconds and uploads through `teseo sync` at most every 5 minutes. `teseo install-hooks --no-presence` leaves it out and `--uninstall` removes it. Sources, logs and details: [cli/README.md](cli/README.md#desktop-presence). On prod, promote the insights migration before installing a CLI that sends these rows ([docs/hosting.md](docs/hosting.md#changing-the-schema)).

## The single versus multi experiment

Start it from the Insights tab.

- **Assignment ahead of time.** Starting plans the next 20 working days, from tomorrow, each as a single-feature day or a multi-feature day, by chance, with equal counts and never three of the same in a row. Every day is assigned before it starts, so how the day goes cannot influence its label. While it runs, Teseo plans another stretch whenever fewer than 10 days are left ahead; stopping removes the days that have not started.
- **On the day,** Today shows the condition. On a single day a quiet line appears when a second feature is in flight. Nothing blocks you.
- **What counts.** Each day's measure is forward stage moves per attention hour. A day is valid with at least an hour of attention and at least 70% of its attended time at the planned number of features in flight (one for single days, two or more for multi days). About 20 working days are needed.
- **The day rating** (1 to 5, offered once after two tracked hours, dismissible) is the only thing you report yourself. It is shown beside the measured result, never as the result.
- **Verdict.** No result until there are 20 valid days with at least 8 of each condition. Then Teseo compares the two conditions (a geometric mean ratio) with a permutation test over the assignments the plan could have made (exact, or 20,000 seeded draws when there are too many): "multi better" or "single better" when p < 0.05, otherwise "no difference".

## Platforms

Cross-platform: web and mobile, with sync between devices.

## Stack

- **App**: [Expo](https://expo.dev) (React Native + Expo Router) for iOS, Android and web from one TypeScript codebase.
- **Sync**: [PowerSync](https://www.powersync.com) keeps a local SQLite database on every device and syncs it with Postgres on [Supabase](https://supabase.com). Works offline.
- **Capture**: `teseo`, a small Rust CLI that Claude Code hooks call to record agent events.

## Repository layout

| Path | What |
| --- | --- |
| `apps/app` | Expo app |
| `supabase/migrations` | Postgres schema and row level security |
| `powersync/` | What syncs to each user, plus the local PowerSync Docker setup |
| `cli` | Rust hook CLI ([setup](cli/README.md)) |

## Getting started

You need Node 22+ and Docker (Docker Desktop or OrbStack).

```bash
npm install
npm run web              # app in the browser, works offline with no backend
```

### Local sync backend (all in Docker)

```bash
npm run backend:start    # Supabase (Postgres + Auth) and PowerSync, writes apps/app/.env.local
npm run web              # restart the app so it picks up the new env
```

Create an account in the app (any email, no confirmation locally). Open a second browser window, sign in with the same account, and blocks sync between them.

| Service | URL |
| --- | --- |
| Supabase API | http://localhost:54321 |
| Supabase Studio (browse tables) | http://localhost:54323 |
| PowerSync | http://localhost:8080 |

- `npm run backend:stop` stops everything. Data is kept.
- `npm run backend:reset` re-applies migrations and wipes data, PowerSync's bucket storage included.
- `npm run test:e2e` runs the end-to-end tests against it. See [docs/testing.md](docs/testing.md).
- On a phone or emulator, replace `localhost` in `apps/app/.env.local` with your computer's LAN IP. Native builds need a development build (`npx expo run:ios`), not Expo Go.

### Hosted backend

Supabase and PowerSync Cloud on their free tiers, so devices sync without Docker running. Setup and how to ship schema changes: [docs/hosting.md](docs/hosting.md).

## Status

v1 ([spec](https://claude.ai/artifact/DgPPFL2FyVR27EqNjk2fWn)) is released: sign-in and sync, projects, quick idea capture, the five-stage board, the testing toggle with bounce-backs, Claude Code and Codex hooks with `teseo sync`, `teseo start` and `teseo test`, the derived Today timeline with overrides, and the Week view.

v2 ([spec](https://claude.ai/artifact/QkqXiwcyM2LwULoptHNDQR), tasks in [docs/TASKS-v2.md](docs/TASKS-v2.md)): phases 1 to 4 are built: automatic linking and machines; every agent and subagent with how it ended (Agents tab and Waiting on you); pull requests from GitHub with review wait and a Reviewing focus state; and token counts with an API-price estimate. Next: epics and tasks, and suggestions that connect the dots.

Insights ([tasks](docs/TASKS-insights.md)): built. Presence from the app and the desktop, permission mode and effort, PR size and reverts, ranked insight cards against your own baseline, and the single versus multi experiment with the day rating. The verdicts need weeks of real use, the experiment about 20 working days.

## Background

The design draws on research into context switching, multitasking and AI coding agents. The full product design is the [v1 feature spec](https://claude.ai/artifact/DgPPFL2FyVR27EqNjk2fWn).

## Contributing

Teseo is a personal project, shared in the open. Issues and small pull requests are welcome; for anything larger, open an issue first.

- Run the local stack (above), then `npm run typecheck`, `npm run lint` and `npm test`, plus `cargo fmt`, `cargo clippy` and `cargo test` in `cli/` for CLI changes. Schema, sync or auth changes also need `npm run test:e2e`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/) with the scopes listed in `CLAUDE.md` (commitlint checks them).
- Never commit secrets: `.env.local`, signing keys and keystores are git-ignored. Report security issues as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License

[MIT](LICENSE)
