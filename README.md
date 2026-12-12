# Teseo

> Find your way out of the multitasking labyrinth.

Teseo is a feature pipeline for personal projects that times itself. Ideas captured on the phone move through five stages, and agent hooks record when you are focused, testing or waiting on agents, with no tagging.

Like Theseus with Ariadne's thread, Teseo keeps a trail of where your attention went, so you can find your way back.

## Why

Running several AI coding agents in parallel feels productive, but people overestimate AI speedups. Teseo measures it instead: outcomes per hour of attention, split by how many features you had in flight, rather than wall-clock time per task.

## How it works

- **Features** belong to a project (a repo) and move **Idea → Discovery → Orchestrating → Testing → Done**. Finding a bug while testing sends a feature back to Orchestrating and counts as a bounce-back.
- **Agent hooks** (Claude Code and Codex) record session start/end, prompt submitted, agent stopped and needs-input, subagents, the repo, branch, worktree and machine. Metadata only, never prompts or code.
- **Automatic linking.** `teseo sync` creates a project the first time it sees a repo (keyed by its origin remote) and a feature the first time it sees a branch, in Orchestrating with a "Name me" title made from the branch. A branch named after an idea picks that idea up instead. `main`, `master`, `develop`, `release/*`, detached HEAD and folders outside git stay unassigned. `teseo ignore <path or pattern>` keeps a repo or folder off the record entirely.
- **Machines.** Every event carries this machine's stable id; `teseo machine <name>` names it.
- **Testing** is a one-tap toggle, because hooks cannot see manual testing.
- **Time states** are derived from those raw facts: Discovery and Testing count as focus, Steering is when an agent waits on you, Waiting is when every agent is busy and nothing needs you, Away is no activity for 15 minutes.
- **Edits are overrides.** Fixing the day never changes raw events, so a rule change never loses data.
- **The weekly answer** compares features finished per focus hour, waiting share, missed signals and bounce-backs at 1, 2, 3 and 4+ features in flight.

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

v2 ([spec](https://claude.ai/artifact/QkqXiwcyM2LwULoptHNDQR), tasks in [docs/TASKS-v2.md](docs/TASKS-v2.md)): phase 1, automatic linking and machines, is built. Next: agents and outcomes, pull requests waiting on you, tokens, epics and tasks, and suggestions that connect the dots.

## Background

The design draws on research into context switching, multitasking and AI coding agents. The full product design is the [v1 feature spec](https://claude.ai/artifact/DgPPFL2FyVR27EqNjk2fWn).
