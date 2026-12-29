# Teseo v1 tasks

Phased plan for building Teseo v1 from the merged scaffold (PR 1). Each task is sized for one coding agent session and one PR. Product truth: [v1 spec](https://claude.ai/artifact/DgPPFL2FyVR27EqNjk2fWn), `apps/app/PRODUCT.md`, `apps/app/DESIGN.md`. Data model rules: `.claude/rules/data-model.md`.

## Status

Every task is merged except T4.2 (dogfood start), which Steven drives: the Linux machine records and syncs to prod; the Mac, the phone and one fully reviewed day are left. T4.1 shipped differently from its acceptance: no `eas.json`; the release workflows build signed APKs in CI (see `docs/releasing.md`) and #49 replaced the Expo icon. Work continues in `docs/TASKS-v2.md`.

## How to use this file

- Pick any task whose **Depends on** tasks are merged. Tasks in the same phase with no dependency between them can run in parallel.
- Give the agent the task ID and tell it to read this file, `CLAUDE.md` and the linked context first.
- One task, one branch, one PR. Conventional commit scope as listed.
- Tick the box when the PR merges. If a task changes the plan, edit this file in the same PR.

## Lanes

Three lanes touch different folders, so one agent per lane rarely conflicts:

| Lane | Folder | Tasks |
| --- | --- | --- |
| CLI | `cli/` | T1.x |
| Engine | `apps/app/src/timeline/` (pure TypeScript, no React) | T2.x |
| UI | `apps/app/src/app/`, `apps/app/src/features/` | T0.2, T3.x |

Schema changes (any task touching `supabase/`, `powersync/`, `src/db/schema.ts`) should not run in parallel with another schema change.

## Order at a glance

```
Phase 0  T0.1 tests ──┬───────────────► T2.x engine ──┐
         T0.2 shell ──┼─► T3.1 board, T3.2 capture    ├─► T3.4 Today ─► T3.5 edits
         T0.3 backend ┘                               └─► T3.6 Week
Phase 1  T1.1 login ─► T1.2 sync ─► T1.3 start/test, T1.4 Codex, T1.5 install
Phase 4  T4.1 Android build, T4.2 dogfood (needs T0.3 + T1.2)
```

The CLI lane goes first on purpose: the weekly verdict needs at least 10 hours per level, so every day hooks upload real events before the Today and Week screens exist is data we keep.

## Phase 0: Foundations

### [x] T0.1 Add a test runner and CI step ([#2](https://github.com/stevenyepes/teseo/pull/2))

- **Goal:** Pure TypeScript logic (the timeline engine) can be unit tested, and CI runs the tests.
- **Context:** No JS test runner yet. `.github/workflows/ci.yml` runs typecheck, lint, web build. Prefer `jest-expo` (Expo's supported preset) so component tests are possible later; check the version matching the installed SDK in `node_modules/expo/bundledNativeModules.json`.
- **Acceptance:**
  - `npm test` at the root runs app tests; one sample test passes.
  - CI `app` job runs `npm test`.
  - `CLAUDE.md` Commands lists `npm test`.
- **Depends on:** none. **Scope:** `ci`, `app`. **Size:** S.

### [x] T0.2 App shell: navigation, fonts, theme ([#5](https://github.com/stevenyepes/teseo/pull/5))

- **Goal:** The Course map frame every screen sits in.
- **Context:** `DESIGN.md` Navigation and Type sections; tokens in `src/theme/`. Today the app is a single `src/app/index.tsx`.
- **Acceptance:**
  - Android: bottom navigation Board, Today, Week, plus an extended New idea FAB on every tab (FAB can open the existing quick capture for now).
  - Web: side rail with New idea, Board, Today, Week and the project list.
  - Today and Week routes exist as placeholders with the header band.
  - Archivo and Archivo Narrow load via expo-font in the root layout; `type` tokens use them; light and dark follow the system.
  - Typecheck, lint, web export pass. Screenshot of web light and dark in the PR.
- **Depends on:** none. **Scope:** `app`. **Size:** M.

### [x] T0.3 Hosted backend ([#3](https://github.com/stevenyepes/teseo/pull/3))

- **Goal:** Phone and Mac sync without the Mac's Docker stack running.
- **Context:** Local stack is `npm run backend:start`. Decided 2026-12-10: Supabase free tier plus PowerSync Cloud free tier. Setup is in `docs/hosting.md`; the hosted backend is live with sign-ups turned off.
- **Acceptance:**
  - Supabase project with `supabase/migrations` applied; PowerSync instance using `powersync/sync-config.yaml`.
  - `docs/hosting.md` with the steps and how to apply new migrations.
  - App on web signs in and syncs against it.
- **Depends on:** none. **Scope:** `sync`, `docs`. **Size:** S. Needs Steven for accounts.

## Phase 1: Capture pipeline (CLI lane)

### [x] T1.1 `teseo login` ([#4](https://github.com/stevenyepes/teseo/pull/4))

- **Goal:** The CLI can act as Steven's Supabase user, so RLS applies to its writes.
- **Context:** `cli/src/main.rs`; `agent_events` RLS checks `owner_id`. Supabase Auth password grant returns access and refresh tokens.
- **Acceptance:**
  - `teseo login` asks for the Supabase URL (default from env), email and password; stores URL, anon key and refresh token in a config file with 0600 permissions (never the password).
  - `teseo logout` and `teseo whoami`.
  - Token refresh is handled transparently; tests cover config read/write.
- **Depends on:** none. **Scope:** `cli`. **Size:** M.

### [x] T1.2 `teseo sync` and automatic upload ([#8](https://github.com/stevenyepes/teseo/pull/8))

- **Goal:** Queued hook events reach `agent_events` in Postgres and sync to every device.
- **Context:** `cli/src/queue.rs` (JSONL queue), `supabase/migrations/*_init.sql` (`agent_events`). Hooks must never block: the hook path only appends; upload runs detached.
- **Acceptance:**
  - `teseo sync` inserts queued events via PostgREST in batches, idempotent by client-generated uuid, and removes only acknowledged events.
  - After `SessionEnd` and `Stop` hooks, a detached `teseo sync` runs at most once a minute (lock file); the hook returns in under 50 ms.
  - Offline or logged out: events stay queued, hook still exits 0.
  - Events appear in the app's database (verify with the local stack).
- **Depends on:** T1.1. **Scope:** `cli`. **Size:** M.

### [x] T1.3 `teseo start` and `teseo test` ([#16](https://github.com/stevenyepes/teseo/pull/16))

- **Goal:** Link the current repo and branch to a feature, and toggle testing from the terminal (J2, J4).
- **Context:** `features` (`slug`, `repo_path`, `branch`, `stage`), `feature_stage_changes`, `testing_sessions`. App equivalents in `apps/app/src/features/board/actions.ts`; mirror their rules (stage change row on every move, bounce-back on testing to orchestrating).
- **Acceptance:**
  - `teseo start [feature]` fuzzy-matches title or slug within the project whose `repo_name` matches the repo folder (lists features if no argument), moves Idea to Discovery, sets `repo_path` and `branch`.
  - `teseo test` starts testing on the feature linked to the current branch; `teseo test --done` and `teseo test --bug` (bounce-back) end it.
  - Clear error with no network; never called from hooks.
- **Depends on:** T1.1. **Scope:** `cli`. **Size:** M.

### [x] T1.4 Codex hooks ([#9](https://github.com/stevenyepes/teseo/pull/9))

- **Goal:** Codex sessions produce the same five event kinds as Claude Code.
- **Context:** [Codex hooks docs](https://developers.openai.com/codex/hooks); `cli/src/event.rs` maps Claude Code JSON. Steven uses the Codex app: confirm the app runs the same hooks as the CLI.
- **Acceptance:**
  - `teseo hook codex` maps Codex hook input to `session_start`, `prompt_submitted`, `agent_stopped`, `needs_input`, `session_end` (document any kind Codex lacks).
  - Fixture tests from real Codex hook payloads; unknown input exits 0.
  - `cli/README.md` has the Codex config snippet.
- **Depends on:** none (T1.2 for upload). **Scope:** `cli`. **Size:** S.

### [x] T1.5 `teseo install-hooks` ([#14](https://github.com/stevenyepes/teseo/pull/14))

- **Goal:** One command wires hooks on a new machine.
- **Acceptance:** Merges the hook entries into `~/.claude/settings.json` and the Codex config without dropping existing hooks, is idempotent, prints a diff and asks before writing.
- **Depends on:** T1.4. **Scope:** `cli`. **Size:** S.

## Phase 2: Timeline engine (Engine lane)

Pure functions in `apps/app/src/timeline/`, fed by rows from PowerSync queries, no React and no database calls inside. Everything derived, nothing stored (spec: Core model, Automatic capture, Metrics).

### [x] T2.1 Session to feature linking ([#7](https://github.com/stevenyepes/teseo/pull/7))

- **Goal:** Every agent session resolves to a feature or to Unassigned.
- **Context:** Spec "Linking a session to a feature": repo and branch match a `teseo start` link, then branch contains a feature slug, then Unassigned. `reassign_session` overrides win over all rules.
- **Acceptance:** `linkSessions(events, features, overrides)` returns session id to feature id or null; table-driven tests for each rule and the override.
- **Depends on:** T0.1. **Scope:** `app`. **Size:** S.

### [x] T2.2 Time state derivation ([#10](https://github.com/stevenyepes/teseo/pull/10))

- **Goal:** Turn raw facts into a minute-accurate list of state stretches per day.
- **Context:** Spec "Time states" table and overlap priority Testing, Discovery, Steering, Waiting; Away after 15 minutes without events or toggle; testing auto-stops at the away threshold; `set_range` and `delete_range` overrides.
- **Acceptance:**
  - `deriveTimeline(day, inputs)` returns ordered, non-overlapping stretches `{start, end, state, featureId | null}`.
  - Fixture days cover: one feature in discovery; two agents with steering and waiting; testing over an agent; away gap; each override kind; a day crossing midnight in local time.
  - Away threshold is a parameter.
- **Depends on:** T2.1. **Scope:** `app`. **Size:** L. Split if the PR grows past ~600 lines.

### [x] T2.3 Metrics and features in flight ([#15](https://github.com/stevenyepes/teseo/pull/15))

- **Goal:** The numbers Today and Week show.
- **Context:** Spec "Metrics and the multitasking question": 15-minute slots labelled 1, 2, 3, 4+ features in flight; missed signal beyond 2 minutes; verdict only with 10 hours at a level.
- **Acceptance:** `dayMetrics` and `weekMetrics` return features finished, focus, testing, waiting (hours and share), steering, missed-signal minutes, bounce-backs, and per-level breakdown with a `hasEnoughData` flag; tests on fixture weeks.
- **Depends on:** T2.2. **Scope:** `app`. **Size:** M.

### [x] T2.4 Data hooks for screens ([#21](https://github.com/stevenyepes/teseo/pull/21))

- **Goal:** Screens get derived data with one hook call, recomputed when rows change.
- **Acceptance:** `useDayTimeline(date)` and `useWeekMetrics(weekStart)` built on `useQuery`, with queries bounded by date range; a seed script or dev-only button inserts a synthetic day labelled as synthetic.
- **Depends on:** T2.3. **Scope:** `app`. **Size:** S.

## Phase 3: Screens (UI lane)

Every screen follows `DESIGN.md`; run Impeccable's critique locally before opening the PR (do not upload reports).

### [x] T3.1 Board restyled to Course map ([#11](https://github.com/stevenyepes/teseo/pull/11))

- **Goal:** The board looks like the mockups: five stages as controls on one course, counts in the circles.
- **Context:** `src/features/board/*`, `DESIGN.md` Signature: Board. Mockups: https://claude.ai/artifact/E9Wn2qkraeU4cpLg8CB7es
- **Acceptance:** Course header with start triangle and finish double circle; web columns under the course, Android grouped list per stage; "Needs you" pill and `courseTint` row for a feature whose agent waits (from latest `agent_events`); no hardcoded colours; light and dark screenshots.
- **Depends on:** T0.2. **Scope:** `app`. **Size:** M.

### [x] T3.2 Capture sheet ([#12](https://github.com/stevenyepes/teseo/pull/12))

- **Goal:** J1 in under 10 seconds: bottom sheet, idea field focused, last project preselected, optional why line.
- **Acceptance:** Opens from the FAB and the rail; saves offline; last project remembered on device; timed manually on Android under 10 s.
- **Depends on:** T0.2. **Scope:** `app`. **Size:** S.

### [x] T3.3 Feature detail ([#17](https://github.com/stevenyepes/teseo/pull/17))

- **Goal:** J2 and J5: see and edit a feature, and its totals.
- **Acceptance:** Title, why, slug, spec URL, stage controls (including testing toggle and bounce), linked repo and branch, Done with optional PR or commit ref; totals for discovery, steering, waiting, testing, bounce-backs, calendar days (from T2.3).
- **Depends on:** T0.2, T2.3 (totals section can land after). **Scope:** `app`. **Size:** M.

### [x] T3.4 Today view ([#21](https://github.com/stevenyepes/teseo/pull/21))

- **Goal:** J6 read side: the day as a vertical route.
- **Context:** `DESIGN.md` Signature: Today, `stateLine` in `src/theme/states.ts`.
- **Acceptance:** Stretches drawn in each state's line form with a control circle at every switch; lead number is focus hours; Unassigned sessions show an Assign button; date picker for past days; readable without colour.
- **Depends on:** T0.2, T2.4. **Scope:** `app`. **Size:** L.

### [x] T3.5 Today edits as overrides ([#21](https://github.com/stevenyepes/teseo/pull/21))

- **Goal:** Fix a wrong block in two taps or fewer.
- **Acceptance:** Assign/reassign a session (writes `reassign_session`), change a stretch's state (`set_range`), drop a stretch (`delete_range`), undo the last override; raw rows never updated.
- **Depends on:** T3.4. **Scope:** `app`. **Size:** M.

### [x] T3.6 Week view ([#22](https://github.com/stevenyepes/teseo/pull/22))

- **Goal:** J7: the multitasking answer.
- **Context:** `DESIGN.md` Signature: Week.
- **Acceptance:** Lead number features finished; levels 1, 2, 3, 4+ as controls on a course with finished per focus hour, tracked hours and waiting share; a level under 10 hours is a dashed circle and no verdict; course line draws once (600 ms) unless reduced motion; week picker.
- **Depends on:** T0.2, T2.4. **Scope:** `app`. **Size:** L.

## Phase 4: On the phone and in daily use

### [x] T4.1 Android development build ([#24](https://github.com/stevenyepes/teseo/pull/24), [#49](https://github.com/stevenyepes/teseo/pull/49))

- **Goal:** Teseo runs on Steven's Android phone with PowerSync native.
- **Context:** CLAUDE.md Gotchas (no Expo Go); `app.json` (icons and splash still Expo defaults).
- **Acceptance:** `eas.json` with development and preview profiles; preview APK installs and syncs with the hosted backend; Teseo icon and splash replace the Expo defaults; steps in `apps/app/README.md`.
- **Depends on:** T0.3. **Scope:** `app`. **Size:** M. Needs Steven's Expo account.

### [ ] T4.2 Dogfood start

- **Goal:** Real data flows every day.
- **Acceptance:** Hooks installed on the Mac (and Linux box), CLI logged in to the hosted backend, phone app installed; one full day reviewed in Today; issues filed as new tasks here.
- **Depends on:** T0.3, T1.2, T1.5, T4.1. **Size:** S. Steven-driven.

## Suggested waves for 2 to 4 agents

| Wave | Agent 1 (CLI) | Agent 2 (Engine) | Agent 3 (UI) | Agent 4 / Steven |
| --- | --- | --- | --- | --- |
| 1 | T1.1 | T0.1 | T0.2 | T0.3 (accounts) |
| 2 | T1.2 | T2.1 then T2.2 | T3.1, T3.2 | T1.4 |
| 3 | T1.3, T1.5 | T2.3, T2.4 | T3.3 | T4.1 |
| 4 | fixes from dogfood | T3.5 | T3.4 | T3.6 |

## Open decisions

- Linking convention: branch slug versus worktree path as the key (spec open question).
- Away threshold: keep 15 minutes until real data says otherwise.
- `agent_events.feature_id`: the plan derives links at read time (T2.1) and leaves this column null from the CLI. Drop the column later, or keep it for caching.
