# Teseo v2 tasks

Plan for Teseo v2, starting with phase 1 (automatic linking). Product truth: [v2 spec](https://claude.ai/artifact/QkqXiwcyM2LwULoptHNDQR), plus the v1 sources listed in `docs/TASKS.md`. Same rules as v1: one task, one branch, one PR; tick the box when the PR merges; edit this file in the same PR when a task changes the plan.

## Status

Spec approved 2026-12-11 with the recommended answers to its open questions. Wave 1 merged (V2.1 #29, V2.2 #30, V2.3 #31). Wave 2 merged (V2.4 #32, V2.5 #34), then V2.7 #33. V2.6 (this E2E check and docs) closes phase 1.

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

## Later phases

Phase 1 follow-ups: hide a project from the app, and mark auto-created projects in the project picker.

Phases 2 (agents and outcomes), 3 (pull requests), 4 (tokens), 5 (epics and tasks, with the active-epic rule) and 6 (connect the dots) get their task lists here before work starts. See the spec for scope.
