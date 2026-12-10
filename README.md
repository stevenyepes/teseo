# Teseo

> Find your way out of the multitasking labyrinth.

Teseo is a personal performance tracker for software development with AI coding agents. It records how you actually work across tasks and projects, then compares **single-tasking** with **multitasking** so you can see which focus patterns produce your best output.

Like Theseus with Ariadne's thread, Teseo keeps a trail of every switch so you can always find your way back to where you were.

## Why

Running several AI coding agents in parallel feels productive, but every switch has a cost: resumption lag, missed agent signals, half-reviewed changes. Wall-clock time hides that cost. Teseo measures **outcomes per focus block** instead, so the comparison between work modes is fair.

## What it tracks

- **Focus blocks**: time spent on one task, tagged with a work mode:
  - single task
  - parallel agents on one project
  - multiple projects at once
- **Context switches**, and who triggered them: you, an external interruption, or an agent finishing or asking for input.
- **Resumption lag**: how long it takes to get productive again after a switch.
- **Agent waits**: time spent waiting on an agent, and agent signals you noticed late or missed.
- **Review vs build time**: how much of a block goes to reviewing agent output versus directing new work.
- **Output per block**: commits, merged PRs, closed tasks, or your own rating of what got done.

## Core ideas

- **Capture automatically where possible.** Switches and agent waits should be recorded from your tools (agent and git hooks), not typed in after the fact.
- **Ready-to-resume notes.** Every switch prompts for a one-line note on where you left off, so coming back is cheap.
- **A personal concurrency cap.** Once the data shows how many agents you can supervise well, Teseo helps you stay at or under that number.
- **Insights, not just logs.** Compare modes side by side and spot the patterns: time of day, task type, number of concurrent agents.

## Platforms

Cross-platform: web and mobile, with sync between devices.

## Stack

- **App**: [Expo](https://expo.dev) (React Native + Expo Router) for iOS, Android and web from one TypeScript codebase.
- **Sync**: [PowerSync](https://www.powersync.com) keeps a local SQLite database on every device and syncs it with Postgres on [Supabase](https://supabase.com). Works offline.
- **Capture**: `teseo`, a small Rust CLI that Claude Code and git hooks call to record agent and commit events.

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
- `npm run backend:reset` re-applies migrations and wipes data.
- On a phone or emulator, replace `localhost` in `apps/app/.env.local` with your computer's LAN IP. Native builds need a development build (`npx expo run:ios`), not Expo Go.

For a hosted backend, point the same three `EXPO_PUBLIC_*` values at a Supabase project and a PowerSync instance that use `supabase/migrations` and `powersync/sync-config.yaml`.

## Status

Scaffold: sign in, start and end focus blocks with a work mode and output rating, synced across devices. Switch capture, insights and the CLI upload are next.

## Background

The design draws on research into context switching, multitasking, and AI coding agents: measure output per focus block, and record switches and agent waits automatically.
