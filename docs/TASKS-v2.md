# Teseo v2 tasks

Plan for Teseo v2: phase 1 (automatic linking), then phases 2 to 4 (agents and outcomes, pull requests, tokens) as one parallel wave. Product truth: [v2 spec](https://claude.ai/artifact/QkqXiwcyM2LwULoptHNDQR), plus the v1 sources listed in `docs/TASKS.md`. Same rules as v1: one task, one branch, one PR; tick the box when the PR merges; edit this file in the same PR when a task changes the plan.

## Status

Spec approved 2026-12-11 with the recommended answers to its open questions. Wave 1 merged (V2.1 #29, V2.2 #30, V2.3 #31). Wave 2 merged (V2.4 #32, V2.5 #34), then V2.7 #33. V2.6 closed phase 1. Phases 2 to 4 planned 2026-12-14 (V2.8 to V2.18 below); V2.8 shipped their whole schema first (#37); phase 2 merged (V2.9 #39, V2.10 #38, V2.11 #44), phase 3 (V2.12 #41, V2.13 #40, V2.14 #45), phase 4 (V2.15 #43, V2.16 #42, V2.17 #46), and V2.18 (#48) checks them end to end in `e2e/tests/agents-prs-tokens.spec.ts`. Phases 1 to 4 are done. Outside the plan, an Insights tab over 4 or 12 weeks merged (#50), then the whole insights phase (`docs/TASKS-insights.md`). Everything so far is on prod as v1.3.0. Next: the phase 1 follow-up (V2.19) and the phase 5 task list.

## Phase 1 contract

The lanes run in parallel, so they agree on these names and rules up front. A task that needs to change them edits this section in its PR.

### Columns (V2.1)

| Table | Column | Type and rule |
| --- | --- | --- |
| `projects` | `repo_key` | text, null for v1 rows; unique per `owner_id` when not null |
| `projects` | `remote_url` | text, null when the repo has no `origin` |
| `projects` | `provider` | text, `github`, `gitlab` or `other` |
| `projects` | `default_branch` | text, from `origin/HEAD`, null when unknown |
| `projects` | `auto_created` | boolean, default false |
| `projects` | `hidden` | boolean, default false; the CLI drops events for hidden projects |
| `features` | `origin` | text, `manual` (default) or `auto_branch` |
| `features` | `title_generated` | boolean, default false; true while the title is the one made from the branch |
| `feature_branches` | new table | `id`, `owner_id`, `feature_id`, `project_id`, `branch`, `origin` (`start`, `auto_branch`, `idea_match`, `manual`), `created_at`; unique (`owner_id`, `project_id`, `branch`) |
| `agent_events` | `repo_key` | text, null outside git or for v1 rows |
| `agent_events` | `worktree_path` | text, absolute path of a linked worktree; null in the main checkout |
| `agent_events` | `agent_id`, `agent_type` | text, set when the hook fired inside a subagent or teammate |
| `agent_events` | `model` | text, when the hook payload has it |
| `agent_events` | `detail` | text, a short code from the payload: `source` on session start, `reason` on session end, `notification_type` on needs input; never free text |

`agent_events.repo_path` keeps its v1 meaning but holds the main checkout path, so all worktrees of a repo share it.

### Repo key

From `git remote get-url origin`, lowercased: `git@github.com:Owner/Repo.git`, `https://github.com/Owner/Repo`, `ssh://git@github.com:22/Owner/Repo.git` all become `github.com/owner/repo`. Strip user info, port and `.git`. No `origin`: `local/<main checkout folder name>`. Not a git repo: null. Provider: host `github.com` is `github`, a host containing `gitlab` is `gitlab`, else `other`.

### Deterministic ids

UUID v5 with the Teseo namespace `4e3e4b57-a4b6-48bb-9970-d49066e63acb`:

- project: `project:<owner_id>:<repo_key>`
- feature created from a branch: `feature:<project_id>:<branch>`
- feature branch link: `branch:<project_id>:<branch>`

Two machines, or two syncs, creating the same row then write the same id, and the insert is an upsert that ignores duplicates.

### Branches that stay unassigned

`main`, `master`, `develop`, `release/*`, the project's `default_branch`, and detached HEAD. Their sessions count toward the project as "Unassigned in <project>".

Helper agents: a subagent in its own worktree gets a branch named `worktree-agent-<hex>`. It creates no feature and no link (V2.20), and its events stay in the piece of the session that started it.

### Link keys (V2.3)

The engine links pieces of work, not whole sessions. A session is split where its main agent switches branch; the first piece's key is the session id, later pieces are `<session id>#<id of their first event>`. A subagent reporting another repo or branch (its own worktree) gets a piece of its own. `reassign_session` overrides take a piece key (that piece only) or a session id (every piece); Today's Assign writes the piece key. `deriveDay` returns `links` and `projectLinks` by piece key.

### Titles from branches

Strip one leading `feat/`, `feature/`, `fix/`, `chore/`, `refactor/`, `docs/`, `claude/`, `codex/` or `worktree-`, then dashes and underscores become spaces and the first letter is capitalised: `feat/idea-inbox` is "Idea inbox". Set `title_generated = true`.

## Phase 1: Automatic linking

### [x] V2.1 Migration for automatic linking

- **Goal:** the schema in the contract above, live locally and ready for hosted.
- **Acceptance:** one additive migration (backward compatible with the current prod app); `feature_branches` with grants to `authenticated`, owner RLS and a place in the `powersync` publication; `sync-config.yaml` and `apps/app/src/db/schema.ts` updated; v1 `features.repo_path` and `branch` untouched; local stack resets cleanly and `npm run test:e2e` passes.
- **Depends on:** none. **Scope:** `db`. **Size:** S.

### [x] V2.2 CLI workspace detection and ignore list

- **Goal:** every queued event says which repo, worktree and agent it came from.
- **Context:** `cli/src/event.rs` (`Context` trait), contract sections Repo key and Columns.
- **Acceptance:** events carry `repo_key`, `repo_path` (main checkout via `git rev-parse --path-format=absolute --git-common-dir`), `worktree_path`, `agent_id`, `agent_type`, `model`, `detail`; `teseo ignore <path or remote glob>` and `teseo unignore` stored in the CLI config, and ignored events are dropped before they are queued; uploads send the new columns; hooks still exit 0 on anything unexpected; unit tests cover remote URL normalisation, worktree detection and ignore matching.
- **Depends on:** none to build; V2.1 merged before it ships, since uploads send the new columns. **Scope:** `cli`. **Size:** M.

### [x] V2.3 Engine: link by repo key and branch

- **Goal:** sessions link to features and projects by the v2 rules.
- **Context:** `apps/app/src/timeline/linkSessions.ts`, spec "Auto-linking rules" 4 to 7.
- **Acceptance:** rule order: override, `teseo start` link, `feature_branches` match on (project, branch), slug match (v1 rule 2); sessions on unassigned branches link to their project with no feature; new `projectLinks` (session to project id or null) using `repo_key`, falling back to `repo_path`/`repo_name` for v1 rows; subagent events count toward their parent session; a session that changes branch is split at the change; existing tests still pass.
- **Depends on:** none to build (types from the contract). **Scope:** `app`. **Size:** M.

### [x] V2.4 `teseo sync` creates projects, features and branch links

- **Goal:** a new repo and branch show up on the board with no clicks.
- **Context:** `cli/src/sync.rs`, `cli/src/rest.rs`, contract sections Deterministic ids, Branches, Titles; spec rules 3, 6, 7, 8.
- **Acceptance:** before uploading a batch, sync upserts missing projects and, for branches not unassigned, a feature-branch link: to an existing link, else to an Idea or Discovery feature whose slug matches the branch (moved to Orchestrating with a `feature_stage_changes` row), else to a new Orchestrating feature with a generated title; events of hidden projects are dropped; reruns create nothing new; tested against the local Supabase stack.
- **Depends on:** V2.1, V2.2. **Scope:** `cli`. **Size:** M.

### [x] V2.5 App: auto-created projects and features

- **Goal:** Steven can see and fix what was created for him.
- **Context:** approved UX: [Teseo v2 UX mockups](https://claude.ai/artifact/1ovWGJfp3LdykT3GTDBMny) (Board "Name me" card, Feature detail branches list).
- **Acceptance:** auto-created projects and features are marked; features with `title_generated` show a "name me" mark until renamed; rename clears it; merge two features (moves branch links and writes `reassign_session` overrides, never edits raw events); hide a project; feature detail lists its branches and worktrees; Today shows "Unassigned in <project>" (from `DaySession.projectId`); the timeline queries load `agent_events.repo_key` and `agent_id`, `projects.repo_key` and `default_branch`, and `feature_branches` into `TimelineInputs`.
- **Depends on:** V2.1, V2.3. **Scope:** `app`. **Size:** M.
- **Built (PR for V2.5):** the board's dashed "Name me" card (and "Auto · <branch>" line) for auto-created features; rename from a Name me card on Feature detail (any title edit clears `title_generated`); "Fix the link" merges two features, the one still named after its branch folding into the named one; Feature detail lists branches with their worktrees and machines; Today names Unassigned stretches "Unassigned in <project>" and shows each agent session's project and machine. Machines read through `machineLabel` (`features/derived/machine.ts`): the `machines` name for the event's `machine_id` (V2.7), else the short hostname. The board's agent status also matches `feature_branches` by repo key. Synthetic dev data adds one auto-created feature per day. Left for later: hiding a project and marking auto-created projects in the picker.

### [x] V2.6 End-to-end check and docs

- **Goal:** prove the whole path and document it.
- **Acceptance:** an E2E test feeds hook input from a new repo and branch through the CLI, syncs, and sees a linked feature on the board; `README.md`, `docs/TASKS-v2.md` and the CLI help updated.
- **Depends on:** V2.4, V2.5. **Scope:** `e2e`. **Size:** S.

### [x] V2.7 Machines

- **Goal:** every agent run says which machine it ran on, by a name Steven chose.
- **Context:** spec "Domain model", Machine. Hooks already send the hostname as `agent_events.machine`, but a Mac's hostname changes with the network.
- **Acceptance:** additive migration with a `machines` table (`id`, `owner_id`, `name`, `os`, `hostname`, `last_seen_at`; RLS, grants, publication, sync config, local schema) and `agent_events.machine_id`; the CLI makes a stable machine id (UUID v4) on first use (login or the first hook), named after the hostname, kept in `machine.json` next to the config; `teseo login` prints the name; `teseo machine <name>` renames it and updates the row right away; hooks add `machine_id` to events; sync upserts the `machines` row before uploading; v1 events with only `machine` still show their hostname.
- **Depends on:** V2.4 (same sync code). **Scope:** `db`, `cli`. **Size:** S. Requested by Steven 2026-12-11.

### Waves and merge order

| Wave | DB | CLI | Engine | UI |
| --- | --- | --- | --- | --- |
| 1 | V2.1 (merge 1st) | V2.2 (merge 2nd) | V2.3 (merge 3rd) | |
| 2 | | V2.4 (merge 4th) | | V2.5 (merge 5th) |
| 3 | V2.6 (merge 7th) | V2.7 (merge 6th) | | |

Migrations reach hosted beta on merge to `main`, so V2.1 merges before V2.2 starts uploading new columns.

## Phase 1 follow-ups

### [ ] V2.19 Hide projects and mark auto-created ones

- **Goal:** the board shows only the projects Steven cares about, and he can tell which ones Teseo added.
- **Built:** the project picker draws auto-created projects as dashed pills marked "auto", with the repo they came from; Hide project (with a confirmation) sets `projects.hidden`, and Hidden lists them with Unhide. A hidden project leaves the board, the side rail, New idea and Waiting on you; `teseo sync` already dropped its events (V2.4). Today, Week and Insights keep its past work, so hiding never changes a measured day. No schema change.
- **Scope:** `app`. **Size:** S.

### [ ] V2.20 Clean features and honest sync

- **Goal:** the board and every number count features, not helper agents or finished work, and a device that stopped syncing says so.
- **Built:**
  - Helper branches (`worktree-agent-<hex>`) create no feature in `teseo sync`, and the engine keeps their events with the session that started them, so one feature with five helpers counts as one in flight. Features an older CLI made for them are left out of the app's lists and numbers unless named; their rows stay.
  - `teseo sync` moves a feature to Done when its pull request merged, dated at the merge, from Discovery or Orchestrating only, with no other PR open and no stage change since the merge. Feature detail offers Undo, which removes the move from the history. This replaces the spec's Q4 answer (suggest Done, never move).
  - Screens say "Not synced since …" when a device has been disconnected for over 10 minutes, and Today shows no zeros for a day it may not have. The daily smoke run also checks that prod answers.
- **Scope:** `cli`, `app`, `ci`. **Size:** M. No schema change.

### [ ] V2.21 Day map

- **Goal:** Steven sees at a glance which features ran in parallel, where an agent needed him, and where his attention was instead.
- **Built:** `dayView().map` (`timeline/dayMap.ts`), worked out from the same stretches and segments as the route, so edits and removed time agree. Today draws it above the route: a lane per feature (Unassigned work shares one), bars for agents working and waiting on him, and his attention as the course line, with a sentence for the time side by side and the longest wait. An agent still waiting now counts until now; the engine otherwise closes an unanswered wait after 15 minutes.
- **Scope:** `app`. **Size:** S. No schema change.

## Phases 2 to 4 contract

Phases 2 (agents and outcomes), 3 (pull requests) and 4 (tokens) run as one wave of three lanes: CLI (`cli/`), Engine (`apps/app/src/timeline/`) and UI (`apps/app/src/app`, `apps/app/src/features`). Each lane works through its phases in order, and they merge phase by phase: all of phase 2, then 3, then 4. V2.8 ships the whole schema for the three phases first, so no lane waits on a migration. A task that needs to change this contract edits it in its PR.

Decisions taken from the spec's recommended answers (approved 2026-12-11): store the agent's task subjects but nothing else it writes (Q9); GitHub access through `gh auth token`, else a read-only token from `teseo login --github` (Q5); a merged PR suggests Done with one tap instead of moving the feature (Q4, replaced by V2.20); tokens first, dollars only as "API-price equivalent" (Q6); personal GitLab and work MRs wait (Q10).

### Schema (V2.8, migration `20261214000000_agents_prs_tokens.sql`)

| Table | Column or change | Rule |
| --- | --- | --- |
| `agent_events` | `kind` | adds `agent_failed`, `agent_interrupted`, `task_created`, `task_completed`, `git_commit`, `git_push`, `pr_created`, `cwd_changed` |
| `agent_events` | `label` | text, at most 120 chars, one line: the agent's task subject on `task_created` / `task_completed`; null on every other kind |
| `agent_events` | `in_flight` | smallint: on `agent_stopped`, how many entries `Stop.background_tasks` had; null when the payload has none |
| `pull_requests` | new table | `id` (UUID v5), `project_id`, `provider` (`github`, `gitlab`), `number`, `url`, `title`, `head_branch`, `base_branch`, `author`, `state` (`open`, `closed`, `merged`), `is_draft`, `created_at`, `updated_at`, `merged_at`, `closed_at`, `polled_at`; unique (`owner_id`, `project_id`, `number`) |
| `pr_events` | new table | `id` (UUID v5), `pull_request_id`, `kind` (`opened`, `converted_to_draft`, `ready`, `review_requested`, `commented`, `approved`, `changes_requested`, `checks_passed`, `checks_failed`, `merged`, `closed`, `reopened`), `actor` (login), `occurred_at` |
| `review_sessions` | new table | `id`, `feature_id`, `pull_request_id` (no foreign key), `started_at`, `ended_at`; like `testing_sessions` |
| `timeline_overrides` | `state` | adds `reviewing` |
| `token_usage` | new table | `id`, `tool`, `session_id`, `agent_id` (null for the main agent), `model`, `machine_id`, `occurred_at`, `requests`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens` |

A PR's feature is not stored: it is the feature whose `feature_branches` row has the PR's (`project_id`, `head_branch`), falling back to v1 `features.branch`. All new tables have owner RLS, grants to `authenticated`, a place in the `powersync` publication and a line in `sync-config.yaml`. Steven's CLI uploads to prod, and prod rejects unknown kinds and tables, so **Promote V2.8 to prod before installing a CLI built from V2.9 or later**; until then new events wait in the queue.

### Hook mapping (V2.9)

| Agent hook | Kind | `detail` | Other fields |
| --- | --- | --- | --- |
| Claude `Stop` | `agent_stopped` | | `in_flight` = length of `background_tasks` |
| Claude `StopFailure` | `agent_failed` | `error` (`rate_limit`, `billing_error`, `server_error`, `max_output_tokens`, ...) | |
| Claude `Interrupt`, Codex `Interrupt` | `agent_interrupted` | `source` (`user`, `session`, `system`) when sent | Codex `Interrupt` was `agent_stopped` before |
| Claude `Notification` | `needs_input` | `notification_type` (v1) | |
| Codex `PermissionRequest` | `needs_input` (unchanged) | `permission` | Claude's `PermissionRequest` is not hooked: `Notification` `permission_prompt` covers it |
| Claude `TaskCreated` / `TaskCompleted` | `task_created` / `task_completed` | `task_id` | `label` = `task_subject`, trimmed to one line and 120 chars |
| Claude `CwdChanged` | `cwd_changed` | | workspace fields from the new cwd |
| `PostToolUse` whose command runs `git commit`, `git push` or `gh pr create` | `git_commit`, `git_push`, `pr_created` | | the command is matched, never stored; these skip the 5-minute `agent_active` throttle |
| Claude `SubagentStop` | `subagent_stopped` (v1) | | the CLI keeps `agent_transcript_path` locally for tokens (V2.15), never uploads it |

Not hooked: `WorktreeCreate` (it replaces git's own worktree creation), `TeammateIdle`, Claude `PermissionRequest`.

### Agent runs (V2.10)

A run is one session (main agent) or one subagent inside it (`agent_id`). The engine exports, from `apps/app/src/timeline/`:

```ts
type LiveState = 'working' | 'needs_you' | 'finished_turn' | 'failed' | 'interrupted' | 'closed';
type Outcome = 'completed' | 'failed' | 'interrupted' | 'abandoned';

type AgentRun = {
  key: string;              // session id, or `<session id>/<agent id>` for a subagent
  sessionId: string;
  agentId: string | null;
  agentType: string | null; // Explore, test-runner, ...
  tool: string;             // claude-code | codex
  model: string | null;
  machineId: string | null;
  machine: string | null;   // hostname fallback
  featureId: string | null; // from the phase 1 links (piece key of its last event)
  projectId: string | null;
  branch: string | null;
  worktreePath: string | null;
  startedAt: string;
  lastEventAt: string;
  endedAt: string | null;   // set once closed
  state: LiveState;
  stateSince: string;       // when the current state began
  outcome: Outcome | null;  // set once closed
  detail: string | null;    // error type, notification type or interrupt source behind the state
  inFlight: number;         // background tasks at the last Stop
  tasks: { id: string; label: string; done: boolean }[];
  subagents: AgentRun[];    // only on main runs
};

type WaitingItem =
  | { kind: 'agent'; runKey: string; featureId: string | null; projectId: string | null; since: string; detail: string | null }
  | { kind: 'pr'; pullRequestId: string; featureId: string | null; since: string }      // filled in by V2.13
  | { kind: 'testing'; featureId: string; since: string };

deriveAgentRuns(inputs: TimelineInputs, now: string): AgentRun[];
waitingOnYou(runs: AgentRun[], inputs: TimelineInputs, now: string): WaitingItem[]; // newest first
```

Live state, from a run's events in order (spec "Agent state, live"):

| State | Rule |
| --- | --- |
| `working` | last event is `prompt_submitted`, `agent_active`, `subagent_started`, a git marker, a task event or `cwd_changed`; or `agent_stopped` with `in_flight > 0`; or a subagent of the run is `working`. It lasts until the next event or the 30-minute silence rule below |
| `needs_you` | last event is `needs_input` (any detail but `idle_prompt`, which is `finished_turn`) |
| `finished_turn` | last event is `agent_stopped` with nothing in flight, or `session_start` (waiting for a first prompt); a later `idle_prompt` keeps the time the turn finished |
| `failed` | last event is `agent_failed` |
| `interrupted` | last event is `agent_interrupted` |
| `closed` | `session_end`, or 180 minutes since the last event (v1 rule), or a `working` run silent for 30 minutes; a silence close sets `endedAt` to the last event. An event after a close reopens the run |

Outcome once closed: the state just before closing maps `finished_turn` to `completed`, `failed` to `failed`, `interrupted` to `interrupted`, `needs_you` to `abandoned`; a run that closed while `working` is `abandoned`. A subagent run closes at its `subagent_stopped` with outcome `completed` (so it never shows `finished_turn`), or with its parent, or as `abandoned` when it is `working` and silent for 30 minutes. Subagent events without `agent_id` (before V2.1) only keep the main run working. `agent_failed` and `agent_interrupted` end "working" in `deriveTimeline` the same way `agent_stopped` does. Waiting on you holds runs in `needs_you`, then PRs (V2.13), then features in Testing, each with how long it has waited; a needs-you run disappears once the feature is opened after it began waiting (`feature_views`, DESIGN.md rule 4), as the board does today. `TimelineInputs` gains `featureViews` (local `feature_views` rows: `id`, `seen_at`) for that; Unassigned runs stay until answered. A Testing item's `since` is its latest move to Testing.

Per-day and per-week agent numbers: `agentMetrics(days, inputs, options)` returns `runsByOutcome` (main runs closed in the span), `subagentsByType` (`agentType`, `runs`, `runMs` for subagents started in the span) and `agentWaitByProject` (time main runs sat in `needs_you`, `finished_turn`, `failed` or `interrupted`, until their next event and at most 180 minutes per wait). `dayView` returns it as `agents`.

### Pull requests (V2.12, V2.13)

Ids: UUID v5 with the Teseo namespace: `pr:<project_id>:<number>` and `pr_event:<pull_request_id>:<kind>:<occurred_at>`, `occurred_at` as RFC 3339 UTC with seconds.

Poll (in `teseo sync`, after events upload, at most every 5 minutes, skipped quietly with no GitHub token): for each project with `provider = 'github'`, list `GET /repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc` until PRs older than 14 days, keeping PRs whose head branch had events in the last 14 days or that are open. For each PR whose `updated_at` changed since the stored row, read `/issues/{n}/timeline` (`ready_for_review`, `convert_to_draft`, `review_requested`, `reviewed`, `merged`, `closed`, `reopened`) and the head commit's check runs, and upsert `pull_requests` plus new `pr_events`. `checks_passed` is written when every check run has completed without failure (or there are none 10 minutes after the last push); `checks_failed` when one failed.

A PR whose head branch has no feature yet goes through the V2.4 link rules (this catches cloud agents that never ran a hook). A PR found for a feature whose `title_generated` is still true renames it to the PR title and clears the flag.

Review state (engine, from `pr_events` in order): `draft` → `open` → `waiting_for_review` (open, not draft, latest checks event is `checks_passed`) → `changes_requested` or `approved` → `merged` or `closed`. Review wait = from entering `waiting_for_review` to the first `approved`, `changes_requested`, `merged` or `closed` after it. A PR is a Waiting on you item while it is `waiting_for_review`, since `since` = when it got there.

```ts
type PrState = 'draft' | 'open' | 'waiting_for_review' | 'changes_requested' | 'approved' | 'merged' | 'closed';
type PrSummary = {
  id: string; featureId: string | null; projectId: string; number: number; title: string; url: string;
  state: PrState; stateSince: string; reviewWaitMs: number | null; checks: 'passed' | 'failed' | 'pending' | null;
};
derivePullRequests(inputs: TimelineInputs, now: string): PrSummary[];
```

Reviewing is a focus time state, from `review_sessions` exactly as Testing comes from `testing_sessions`; `TimeState` gains `reviewing`, and it counts as focus in the Week metrics (docs: `teseo-metrics`).

Details pinned down in V2.13: a PR starts `draft` when its first draft event is `ready` (or the row is a draft with no draft events), else `open`; `checks_passed` after `changes_requested` puts it back in `waiting_for_review` (the fix was pushed); a merged or closed row with no matching event uses `merged_at` / `closed_at`. `checks` is `pending` when a `git_push` agent event on the head branch is newer than the latest checks event. Only the first review wait counts in `reviewWaitMs`. Testing beats Reviewing when both are on. `TimelineInputs` gains `pullRequests`, `prEvents` and `reviewSessions`; `AttentionTotals` gains `reviewingHours`. `prMetrics(days, inputs, options)` returns `opened`, `merged`, `medianReviewWaitMs` (waits that ended in the span) and `runsDelivered` (main runs closed in the span whose feature has a merged PR); `dayView` returns it as `prs`.

### Tokens (V2.15, V2.16)

Claude Code: hooks never parse transcripts. `Stop`, `SubagentStop` and `SessionEnd` add `{session_id, agent_id, path}` to `transcripts.json` next to the queue; `teseo sync` reads each file from its saved byte offset (`transcript-offsets.json`), counts each assistant message once by `message.id` (Claude Code writes one line per content block, each repeating the usage), sums `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` per model, and queues one `token_usage` row per (session, agent, model, read). Row id: UUID v5 `tokens:<session_id>:<agent_id or main>:<model>:<start offset>`. Lines it can't parse are skipped; the transcript format is not a stable API.

Codex: `PostModelRequest` queues one row per request from `token_usage`, id UUID v4 made at hook time. Capture a real payload (or read the hook's source in `openai/codex`) before naming its fields, and add it as a fixture.

Token rows go in their own outbox (`token-queue.jsonl`) and upload after events. Hidden and ignored projects drop their rows like events.

Engine: `tokenTotals(inputs, { from, to })` returns totals by run key, feature id and day (input, output, cache read, cache write, total), and `estimateCost(totals, model)` uses a dated price table in `apps/app/src/timeline/prices.ts` (USD per million tokens per model family, with cache read and write rates). A model with no price shows tokens only.

Details pinned down in V2.16: `TimelineInputs` gains `tokenUsage`. `tokenTotals(inputs, { from, to, timeZone })` returns `{ all, byRun, byFeature, byDay }` of `TokenCount` (`input`, `output`, `cacheRead`, `cacheWrite`, `total`, `costUsd`, `unpricedTokens`); a row's feature is its run's, else its main run's, else Unassigned (`null`). Each model is priced separately, and `costUsd` covers the priced models only (null when none is priced). `estimateCost(totals, model)` returns USD or null. `priceFor` matches the model id exactly after dropping a date, provider prefix, Bedrock version or `[1m]` tag, so a new model shows tokens only instead of a cousin's price. `input` means uncached input: the Codex capture (V2.15) subtracts cached tokens from OpenAI's `input_tokens`. `AgentRun.tokens` is `TokenCount | null`: a subagent's own tokens, a main run's including its subagents. `dayView` returns the day's tokens as `tokens`. `waitingOnYou` lives in `waiting.ts` (still exported from the engine's index) so the engine has no import cycles.

### Waves and merge order, phases 2 to 4

| Phase | CLI | Engine | UI |
| --- | --- | --- | --- |
| schema | V2.8 (merge 1st, this plan PR) | | |
| 2 | V2.9 (2nd) | V2.10 (3rd) | V2.11 (4th) |
| 3 | V2.12 (5th) | V2.13 (6th) | V2.14 (7th) |
| 4 | V2.15 (8th) | V2.16 (9th) | V2.17 (10th) |
| check | V2.18 E2E and docs (11th) | | |

Each lane is one thread that starts its next phase as soon as it opens the previous PR, branching from it if it needs the code. UI tasks build against the engine types above and can stub them until the engine PR merges.

## Phase 2: Agents and outcomes

### [x] V2.8 Migration for phases 2 to 4

- **Goal:** the schema in the contract above, so no lane waits on the database.
- **Acceptance:** one additive migration; new tables with RLS, grants, publication; `sync-config.yaml` and `apps/app/src/db/schema.ts` updated; local stack resets cleanly and `npm run test:e2e` passes.
- **Depends on:** none. **Scope:** `db`. **Size:** S.

### [x] V2.9 CLI: outcome hooks and git markers

- **Goal:** every way an agent turn ends, and the agent's own tasks, reach Teseo.
- **Context:** contract "Hook mapping"; `cli/src/event.rs`, `cli/src/install.rs`.
- **Acceptance:** kinds, detail codes, `label` and `in_flight` as in the hook mapping; `teseo install-hooks` registers `StopFailure`, `Interrupt`, `TaskCreated`, `TaskCompleted`, `CwdChanged` for Claude Code and `Interrupt` for Codex (diff and confirm as today); PostToolUse matches `git commit`, `git push`, `gh pr create` in the command and stores only the kind; labels are single-line, trimmed to 120 chars, and only from `task_subject`; uploads send `label` and `in_flight`; hooks exit 0 on anything unexpected; unit tests with real payload fixtures for each new hook.
- **Depends on:** V2.8 merged and promoted before the new CLI is installed. **Scope:** `cli`. **Size:** M.
- **Built (PR for V2.9):** the hook mapping above, with `teseo hook` now able to queue several events for one call (a command that commits and pushes queues both markers). Codex `PermissionRequest` gets the literal `detail` `permission`; Codex `Interrupt` sends no `source` in 0.176, so its `detail` stays null. `CwdChanged` takes its workspace from `new_cwd`. `StopFailure` and `Interrupt` also start the background sync. Claude Code fixtures in `cli/fixtures/claude-code/`: `StopFailure` is a real capture, the others follow the Agent SDK's hook input types field for field (no signed-in Claude Code was available to capture them); replace them with real captures when convenient.

### [x] V2.10 Engine: agent runs, live state, outcomes and Waiting on you

- **Goal:** the app can answer "did the agent finish, and what is waiting on me?"
- **Context:** contract "Agent runs"; `apps/app/src/timeline/linkSessions.ts` (piece keys), `apps/app/src/features/board/agents.ts` (the interim board rule this replaces).
- **Acceptance:** `deriveAgentRuns` and `waitingOnYou` with the types and rules above, pure and tested (each live state, each outcome, subagents, background tasks in flight, Codex interrupt); `agent_failed` and `agent_interrupted` end working time in `deriveTimeline`; per-day metrics: runs by outcome, subagent runs by type with total run time, agent waiting time per project; `TimelineInputs` events carry `tool`, `model`, `agent_id`, `agent_type`, `detail`, `label`, `in_flight`, `machine_id`, `worktree_path`; existing tests still pass.
- **Depends on:** none to build. **Scope:** `app`. **Size:** M.

### [x] V2.11 UI: Agents tab, Waiting on you and agent runs

- **Goal:** Steven sees every live agent and what needs him, on the phone and the web.
- **Context:** [Teseo v2 UX mockups](https://claude.ai/artifact/1ovWGJfp3LdykT3GTDBMny): Agents tab, Board "Waiting on you", Feature detail "Agent runs".
- **Acceptance:** an Agents tab (nav order Board, Agents, Today, Week; badge with the needs-you count) with live runs grouped by project: feature or "Unassigned in <project>" with Assign, tool, branch or worktree, state and time in state, running subagents, machine; a "Closed today" outcome summary; the board's Waiting on you section (agents and Testing, PRs once V2.13 lands) linking to each feature; Feature detail lists agent runs with outcome, duration, subagents and the agent's task labels as progress; Today and Week show runs by outcome; the queries load the new event columns; board agent status moves to the engine; light and dark, phone and web screenshots in the PR.
- **Depends on:** V2.10 (types from the contract to start). **Scope:** `app`. **Size:** L.

## Phase 3: Pull requests

### [x] V2.12 CLI: GitHub PR poller in `teseo sync`

- **Goal:** PRs for Steven's branches, including ones cloud agents opened, reach Teseo with their history.
- **Context:** contract "Pull requests"; `cli/src/sync.rs`, `cli/src/link.rs`, `cli/src/rest.rs`.
- **Acceptance:** GitHub token from `gh auth token` when `gh` is installed, else `teseo login --github` saves a fine-grained read-only token in the config (file mode 600); the poll rules, ids and events above; PRs on branches without a feature create one through the V2.4 rules; generated titles take the PR title; skips quietly without a token or network, never fails `teseo sync` for a GitHub error; GitHub calls behind a trait with recorded fixtures in tests; checked once against a real repo.
- **Depends on:** V2.8; V2.9 merged first (same sync code). **Scope:** `cli`. **Size:** M.

### [x] V2.13 Engine: PR review state, review wait and Reviewing

- **Goal:** the app knows which PRs wait on Steven and for how long.
- **Context:** contract "Pull requests"; `apps/app/src/timeline/deriveTimeline.ts` (testing sessions), `metrics.ts`.
- **Acceptance:** `derivePullRequests` with the types and rules above; PR items in `waitingOnYou`; `TimeState` gains `reviewing` from `review_sessions` and `set_range` overrides, counted as focus; metrics: PRs opened and merged per day and week, median review wait, runs delivered (their feature has a merged PR); tests for each state and for review wait.
- **Depends on:** V2.10. **Scope:** `app`. **Size:** M.

### [x] V2.14 UI: PR badges, PR section and Reviewing

- **Goal:** PRs show up where Steven decides what to do next.
- **Context:** mockups: Board PR badges and Waiting on you, Feature detail "Pull requests".
- **Acceptance:** board cards show a PR badge (draft, review, changes, approved, merged); Feature detail lists PRs with their state path, review wait, "Open on GitHub" and "Start reviewing" / "Stop reviewing" (a `review_sessions` row); PR items in Waiting on you; when a PR merges and the feature isn't Done, the feature offers "Mark done" with one tap (it stays put if Steven is testing); Today shows Reviewing stretches; Week shows PRs opened, merged and median review wait; screenshots in the PR.
- **Depends on:** V2.11, V2.13. **Scope:** `app`. **Size:** M.
- **Built (PR for V2.12):** `cli/src/prs.rs` and `cli/src/github.rs`, run at the end of `teseo sync` (which now also runs with an empty queue when a poll is due). Choices beyond the contract: a PR is kept when its head branch has a feature (instead of "had events in the last 14 days", which the CLI can't see without reading every event) or it is open and authored by the token's user, so bot PRs don't create features; open PRs re-read their timeline and checks on every poll, because a check run finishing doesn't change `updated_at`; checks fall back to GitHub Actions runs when the token can't read check runs (fine-grained tokens); the `closed` event of a merge is dropped; renamed features drop a conventional commit prefix from the PR title. Checked against `stevenyepes/teseo` with `gh api` (`cargo test real_repo -- --ignored`).

## Phase 4: Tokens

### [x] V2.15 CLI: token capture

- **Goal:** token counts for every session and subagent, without storing any text.
- **Context:** contract "Tokens"; `cli/src/queue.rs`, `cli/src/sync.rs`.
- **Acceptance:** transcript paths recorded by hooks and read by `teseo sync` from saved offsets, counted once per message id; Codex `PostModelRequest` hook (registered by `install-hooks`) queues a row per request, with a real payload fixture; separate token outbox uploaded after events, with deterministic ids so a retry writes nothing new; a hook still does no file parsing; tests with transcript fixtures (repeated usage lines, unknown lines, a subagent transcript, a file that grew between syncs).
- **Depends on:** V2.8; V2.12 merged first (same sync code). **Scope:** `cli`. **Size:** M.
- **Built (PR for V2.15):** `cli/src/tokens.rs`. File names: `events.transcripts.jsonl` (append-only under a file lock rather than one `transcripts.json`, so concurrent hooks can't lose a line), `events.transcripts.offsets.json`, `events.tokens.jsonl` and `events.tokens.outbox.jsonl`, all next to the queue. Repeated lines of one message keep the largest of each count; a message split across two reads counts once (the offsets file keeps the last message id). Codex rows store `input_tokens - cached_input_tokens` as input and `cached_input_tokens` as cache reads (the engine prices input as uncached), `cache_write_input_tokens` as cache writes, output as sent (it includes reasoning). Transcripts fully read and untouched for 7 days are forgotten. Checked against the local stack: events with the V2.9 columns, token rows and PR rows all upload.

### [x] V2.16 Engine: token totals and price table

- **Goal:** tokens per run, feature and day, with an estimated API-price cost.
- **Context:** contract "Tokens"; spec "Tokens" and open question 6.
- **Acceptance:** `tokenTotals` and `estimateCost`; `prices.ts` with current list prices for the Claude and OpenAI models Steven uses, dated and sourced in a comment; unknown models show tokens only; `AgentRun` gains `tokens`; metrics: tokens per day and feature split input, output and cache; tests.
- **Depends on:** V2.10. **Scope:** `app`. **Size:** S.

### [x] V2.17 UI: tokens on Agents, Feature detail, Today and Week

- **Goal:** Steven sees what each feature and day cost in tokens.
- **Context:** mockups: Agents rows ("41k tokens"), Feature detail tokens tile and per-run tokens.
- **Acceptance:** token counts on agent rows, feature runs and the Feature detail summary; Today and Week show tokens split input, output and cache, with the dollar figure labelled "API-price equivalent" as secondary text; screenshots in the PR.
- **Depends on:** V2.11, V2.16. **Scope:** `app`. **Size:** S.

### [x] V2.18 End-to-end check and docs

- **Goal:** prove phases 2 to 4 end to end.
- **Acceptance:** E2E tests feed `StopFailure` and `TaskCreated` hook input through the CLI and see the outcome and task on the Agents tab and Feature detail; a seeded PR row with events shows as waiting for review in Waiting on you; seeded token rows show on Feature detail; `README.md`, CLI help and this file updated.
- **Depends on:** V2.11, V2.14, V2.17. **Scope:** `e2e`. **Size:** S.

## Later phases

Phase 5 (epics and tasks, with the active-epic rule), phase 6 (connect the dots) and personal GitLab merge requests get their task lists here before work starts. See the spec for scope.

The insights phase (making Teseo conclude from what it measures) has its own plan in `docs/TASKS-insights.md`.
