# Teseo insights tasks

Plan for making Teseo draw conclusions from what it already measures, following the research report "Teseo measures plenty but concludes little" (2026-12-15, kept outside the repo). The first Insights tab shipped in #50. Same rules as v1 and v2: one task, one branch, one PR; tick the box when the PR merges; edit this file in the same PR when a task changes the plan.

## Status

Planned 2026-12-15. Decisions from Steven the same day:

- **Experiment:** yes, the randomised single versus multi experiment, with an optional one-tap day rating. No feature size estimate.
- **Local model:** a spike only (I.8): evaluate it and draft the privacy decision; ship nothing that calls a model.
- **Presence:** both signals: app foreground first (I.7), then desktop idle from the CLI (I.10).
- **Merging:** the orchestrating session merges each PR once CI passes and its diff is reviewed.

The research's build order holds: insights from data Teseo already has, then presence and survival capture, then the experiment. Every number, threshold and verdict is deterministic code. Nothing derived is stored.

Progress: the plan merged in #52. Wave 0 merged (I.1 #53). Wave 1 merged (I.2 #59, I.3 #62, I.4 #58, I.5 #54, I.6 #57, I.7 #55, I.8 #60, I.11 #56). Wave 2 merged (I.9 #61, I.10 #64, I.12 #63, I.13 #66). Wave 3 merged (I.13b #68, I.14 #67, I.15 #65). Wave 4 merged (I.16 #69: `e2e/tests/insights.spec.ts` and the docs for the new capture and the experiment). The phase is done and on prod since v1.3.0 (2026-12-15), so a CLI built from `main` can sync to prod.

**Real data is the true dependency.** T4.2 (dogfood) is still open: the Linux machine records and syncs to prod, the Mac and the phone are not confirmed yet. Every verdict below needs weeks of real days; the experiment needs about 20 working days.

## Contract

Lanes as before: Schema (`supabase/`, `powersync/`, `apps/app/src/db/schema.ts`), CLI (`cli/`), Engine (`apps/app/src/timeline/`, pure TypeScript, no React, no database calls), UI (`apps/app/src/app`, `apps/app/src/features`). I.1 ships the whole schema first, so no other task changes it. A task that must change this contract edits it in its PR.

General rules for every Engine task:

- One new file per module with a `*.test.ts` next to it, exported from `timeline/index.ts`. Do not grow `insights.ts`; I.13 composes the modules.
- Inputs are `(days: readonly string[], inputs: TimelineInputs, options)` like `insights()`, and reuse `deriveDay`, `deriveAgentRuns`, `waitingOnYou`, `tokenTotals` and the `percentile` helper (move it to `timeline/stats.ts` if two modules need it).
- Every figure carries its `n`. A figure below its minimum still returns its value, plus `enough: false`; UI decides what to say.
- Durations are milliseconds, rates are per hour, shares are 0 to 1. `null` means nothing to divide.

### Schema (I.1, migration `20261215100000_insights.sql`)

| Table | Column or change | Rule |
| --- | --- | --- |
| `agent_events` | `permission_mode` | text, null, `^[A-Za-z_-]{1,32}$`: the hook payload's `permission_mode` (Claude Code and Codex), on every event that carries it. Not an enum: a new mode must not make prod reject the batch |
| `agent_events` | `effort` | text, null, same pattern: Claude Code `effort.level` |
| `pull_requests` | `additions`, `deletions`, `changed_files`, `commits`, `review_comments` | integer, null, `>= 0`: from `GET /repos/{o}/{r}/pulls/{n}` |
| `pull_requests` | `merge_commit_sha` | text, null, 40 hex chars |
| `pull_requests` | `reverts_number` | integer, null: the PR number this PR reverts (I.6 rule) |
| `presence_intervals` | new table | `id` (uuid from the writer), `machine_id` (uuid, null for the app), `source` (`app`, `desktop`), `state` (`active`, `idle`), `started_at`, `ended_at` (not null, `>= started_at`). A writer extends its open row by updating `ended_at` |
| `experiments` | new table | `id`, `started_on` (date), `ended_on` (date, null while running), `created_at` |
| `experiment_days` | new table | `id`, `experiment_id`, `day` (date, local), `condition` (`single`, `multi`), `assigned_at` (timestamptz, must be before the day starts; the app checks, the database cannot know the time zone); unique (`owner_id`, `day`) |
| `day_ratings` | new table | `id`, `day` (date, local), `rating` (smallint 1 to 5), `rated_at`; unique (`owner_id`, `day`); an edit updates the row |

All new tables have owner RLS, grants to `authenticated` and `service_role`, a place in the `powersync` publication, a line in `sync-config.yaml` and a table in `src/db/schema.ts`. Additive only, so the prod app one release behind keeps working. **Promote I.1 to prod before installing a CLI built from I.5, I.6 or I.10**; until then new rows wait in the queue.

PRODUCT.md principle 2 now allows the day rating (changed in this plan's PR): it is stored as a raw fact, optional, never prompted more than once a day, and only ever shown next to measured numbers, never as an outcome on its own.

### Presence (I.7, I.9, I.10)

- **App (I.7):** while the Teseo app is in the foreground (React Native `AppState` `active`; on web, `document.visibilityState === 'visible'`), keep one `presence_intervals` row with `source = 'app'`, `state = 'active'`, extending `ended_at` every 60 seconds and on going to the background. A new foreground after more than 2 minutes starts a new row. Written through PowerSync like everything else.
- **Desktop (I.10):** `teseo presence` runs as a user service (systemd user unit on Linux, launchd agent on macOS; `teseo install-hooks` offers to install it). Every 30 seconds it reads the OS input idle time (Linux: logind `IdleHint`/`IdleSinceHint` through `loginctl`, falling back to `org.freedesktop.ScreenSaver.GetSessionIdleTime` and then `xprintidle`; macOS: `ioreg -c IOHIDSystem` `HIDIdleTime`). Idle means 5 minutes or more without input; an idle row starts at the last input. It writes contiguous `active` and `idle` rows with `source = 'desktop'` and its `machine_id`, to its own outbox (`presence-queue.jsonl`) uploaded by `teseo sync`, which it runs at most every 5 minutes. It records times only: never window titles, apps or keystrokes. If no idle source works it logs once and exits 0.
- **Engine (I.9):** coverage is per machine: a desktop row (either state) covers a minute only for its own `machine_id`. Present = desktop `active` rows ∪ app `active` rows ∪ testing or review sessions ∪ the 15-minute guess built from hook events whose machine has no desktop row covering that minute (events with no `machine_id`, and testing or review toggles, count as uncovered). So an idle desktop on machine A does not erase hook activity on machine B, and with no presence rows the current rule stays. App presence makes Steven present but assigns no feature by itself. `TimelineInputs` gains `presence?: readonly PresenceRow[]`. Resumption lag = from the end of a desktop `idle` row to the next `prompt_submitted` on that machine, median and p90, only for returns followed by a prompt within 30 minutes.

### Engine modules

```ts
// I.2 timeline/concurrency.ts — insight 2, "your concurrency ceiling"
type CeilingLevel = {
  level: 1 | 2 | 3 | 4;          // 4 means 4+
  trackedMs: number;
  blockedPerHour: number | null; // agent ms blocked on you per tracked hour, as insights().blocked
  missedSignalMinPerHour: number | null;
  bounceBacksPerFeature: number | null;
  finishedPerAttnHour: number | null;
  enough: boolean;               // trackedMs >= 10 h
};
type ConcurrencyCeiling = {
  byFeatures: CeilingLevel[];    // levels from the existing 15-minute features-in-flight slots
  byAgents: CeilingLevel[];      // levels from main runs working or blocked at the same minute
  ceiling: { by: 'features' | 'agents'; level: 1 | 2 | 3 | 4 } | null; // see rule
};
concurrencyCeiling(days, inputs, options): ConcurrencyCeiling;
```

Ceiling rule: the lowest level L with `enough` whose `blockedPerHour` or `missedSignalMinPerHour` is at least 1.5 times level L−1's (also `enough`) and higher by a minimum absolute rise: 5 blocked minutes per tracked hour, or 2 missed-signal minutes per tracked hour (I.13), so zero to a few seconds names no ceiling. Agents first, then features. Correlational, and the UI says so.

```ts
// I.3 timeline/flow.ts — insights 5 and 6, plus their counter-metrics
type Flow = {
  finished: number;                   // features whose last move to Done is in the span: the n of throughput and the rates
  cycles: number;                     // finished features with a cycle start: the n of the two efficiencies
  wipAvg: number | null;              // time-weighted features in Discovery, Orchestrating or Testing over the span
  throughputPerWeek: number | null;   // finished / weeks in span
  humanFlowEff: number | null;        // Attn / cycle time, over finished features (median)
  systemFlowEff: number | null;       // union(Attn, AgentRun) / cycle time (median)
  bounceBackRate: number | null;      // bounce-backs on features finished in span / finished
  untestedShare: number | null;       // finished features with no testing session / finished
  reviewQueue: { day: string; maxDepth: number; oldestMs: number }[]; // waitingOnYou sampled hourly while present
  reviewQueueDays: number;            // days with a sample, the n of the queue figures
  reviewQueueGrowing: boolean | null; // last-third mean depth > first-third mean depth by 50%
};
flow(days, inputs, options): Flow;
```

```ts
// I.4 timeline/autonomy.ts — insights 3 and 7, the parts insights() lacks
type Autonomy = {
  turns: number;                      // prompt_submitted → next agent_stopped, needs_input, agent_failed or agent_interrupted, per main run
  turnP50Ms: number | null;
  turnP90Ms: number | null;
  clarificationRate: number | null;   // needs_input (not idle_prompt) / turns
  interventionRate: number | null;    // agent_interrupted with detail 'user' / turns; Claude Code turns only
  interventionTurns: number;          // the denominator above
  wastedSpendShare: number | null;    // cost on features back in Idea or stalled 7+ days / all priced cost
  attentionEntropy: number | null;    // −Σ p log2 p over features' share of attention
  promptedSwitchShare: number | null; // switches into a feature whose agent was needs_you at that moment / switches
  resumptionP50Ms: number | null;     // I.9: end of a desktop idle row → next prompt_submitted on that machine (within 30 min)
  resumptionP90Ms: number | null;
  resumptions: number;                // returns from idle followed by a prompt within 30 min, the n of the two above
};
autonomy(days, inputs, options): Autonomy;
```

```ts
// I.11 timeline/outcomes.ts — insights 8 and 9
type Outcomes = {
  finished: number;
  defects: number;                    // finished features whose merged PR was reverted, or that left Done, within 14 days
  judged: number;                     // finished features whose last move to Done is 14+ days before the span ends (or now)
  postDoneDefectRate: number | null;  // defects / finished, only counting features finished 14+ days before the span ends
  mergedPrs: number;                  // PRs merged in the span, the n of the three below
  prSizeP50: number | null;           // additions + deletions over merged PRs
  commitsPerPr: number | null;
  reviewCommentsPerPr: number | null;
  modeSessions: number;               // sessions with a permission_mode in the span, the n of the share
  autoApproveShare: number | null;    // sessions whose latest permission_mode is acceptEdits, auto, bypassPermissions or dontAsk / sessions with a mode
  permissionBlockedMs: number;        // blocked time (as insights().blocked) that began with needs_input detail permission_prompt or permission
};
outcomes(days, inputs, options): Outcomes;
```

Lines changed again within 14 days (GitClear's churn) is out of scope: GitHub's API gives no per-line history without cloning.

```ts
// I.12 timeline/experiment.ts — insight 11
planDays(fromDay: string, count: number, random: () => number, options?: { weekends?: boolean; after?: ('single' | 'multi')[] }):
  { day: string; condition: 'single' | 'multi' }[];  // never 3 same conditions in a row (also across `after`, the days just before); equal counts ±1
type ExperimentDay = {
  day: string; condition: 'single' | 'multi';
  attnMs: number;
  progress: number;          // forward stage moves that day (Discovery→Orchestrating→Testing→Done; bounces excluded)
  y: number | null;          // (progress + 0.5) / attention hours; null under 1 attention hour
  compliance: number | null; // single: share of attended 15-minute slots at features-in-flight 1; multi: share at 2+
  blockedPerHour: number | null;
  rating: number | null;     // day_ratings
  valid: boolean;            // y !== null && compliance >= 0.7
};
type ExperimentResult = {
  days: ExperimentDay[];
  nSingle: number; nMulti: number;    // valid days
  ratio: number | null;               // exp(mean_multi(log y) − mean_single(log y))
  pValue: number | null;              // two-sided permutation test over admissible assignments of the valid days
  ratingGap: number | null;           // mean rating multi − single, beside the measured ratio
  verdict: 'not_enough' | 'multi_better' | 'single_better' | 'no_difference';
};
experimentResult(experiment: ExperimentRow, days: ExperimentDayRow[], inputs, options): ExperimentResult;
```

Permutation test: exact over admissible assignments (no 3 in a row, same count of each condition) when there are at most 100,000, else 20,000 draws from a seeded generator (`options.seed`, default 1). `days` holds only assigned days that are over and whose `assigned_at` is before the day starts. Ratings come from `TimelineInputs.dayRatings`. Verdict `not_enough` until 20 valid days with at least 8 per condition; then `multi_better` or `single_better` when p < 0.05, else `no_difference`.

```ts
// I.13 timeline/ranking.ts — which card leads, and the Week verdict's interval
type CardKey = 'blocked' | 'ceiling' | 'switching' | 'projects' | 'flow' | 'reviewQueue' | 'leverage' | 'outcomes' | 'permissions';
type RankedCard = {
  key: CardKey;
  value: number | null;      // the card's headline figure (table below)
  n: number;                 // the figure's n: tracked or attention ms, cycles, sampled days or judged features
  baseline: number | null;   // median of the same figure over the baseline weeks (weeks of 7 days) that have one
  baselineWeeks: number;     // weeks with a value, the n of the baseline
  deviation: number | null;  // (value − baseline) / max(MAD, 5% of |baseline|, the card's floor)
  enough: boolean;           // the figure reached its minimum and at least 2 baseline weeks have a value
  direction: 'better' | 'worse' | 'same' | null; // same when |deviation| < 1
  decision: string | null;   // a template key per card and direction; null unless enough and better or worse
};
rankCards(span: string[], baseline: string[], inputs, options): RankedCard[]; // enough first, by |deviation|, ties in card order
levelInterval(weekDays: string[], inputs, options):
  { level: 1|2|3|4; estimate: number; low: number; high: number; days: number }[];
  // 90% percentile bootstrap over days of finished per focus hour (2000 draws, mulberry32 seeded by options.seed, default 1);
  // only levels with focus time; estimate equals the week view's finishedPerFocusHour; [low, high] widened to contain it
```

| Card | Headline figure | Up is | Minimum | Floor | Decision (worse / better) |
| --- | --- | --- | --- | --- | --- |
| `blocked` | blocked ms per tracked hour | worse | 10 tracked h | 1 min | `answer_faster` / `keep_answering` |
| `ceiling` | blocked ms per tracked hour at the highest level with enough data (else with any), by agents unless the ceiling fell back to features; baseline weeks read at the same level | worse | that level `enough` | 1 min | `cap_agents` / `keep_agent_count` |
| `switching` | switches per tracked hour | worse | 10 tracked h | 0.1 | `batch_switches` / `keep_focus` |
| `projects` | top project's share of attention | better | 5 attention h | 0.02 | `narrow_projects` / `keep_project_focus` |
| `flow` | median cycle time (ms) | worse | 5 cycles | 1 h | `limit_wip_tomorrow` / `keep_wip` |
| `reviewQueue` | mean of each sampled day's max depth | worse | 5 sampled days | 0.25 | `review_queue` / `keep_reviewing` |
| `leverage` | agent hours per attention hour | better | 5 attention h | 0.1 | `delegate_longer_turns` / `keep_delegating` |
| `outcomes` | `postDoneDefectRate` | worse | 5 judged | 0.02 | `test_before_done` / `keep_testing` |
| `permissions` | `permissionBlockedMs` per tracked hour | worse | 10 tracked h | 1 min | `allow_safe_tools` / `keep_permissions` |

The floor keeps a flat or zero baseline from dividing by zero. Every figure is a rate, so a span of several weeks compares with single baseline weeks.

`insights()` keeps its fields and gains `ceiling`, `autonomy`, `outcomes` and `cards` (from `rankCards` over `options.baselineDays`, default the 28 days before the span); the `flow()` module's fields join the existing `flow` object (both count `finished` and `cycles` the same way). The original body is `baseInsights()` in `insightsBase.ts`. `useInsights` loads the 4 baseline weeks, and events back to the earliest move out of Idea of any feature finished in the baseline or the span, at most 26 weeks before the span (an older cycle's efficiencies undercount).

## Tasks

### Wave 0

#### [x] I.1 Migration, sync and local schema for the insights phase

- **Goal:** Every table and column in the Schema contract exists locally, on beta and in the app's local SQLite.
- **Context:** `supabase/migrations/20261214000000_agents_prs_tokens.sql` is the pattern (grants, publication, RLS loop); CLAUDE.md Gotchas on grants and the PowerSync role.
- **Acceptance:** migration as in the table; `powersync/sync-config.yaml` and `apps/app/src/db/schema.ts` updated; row types added to `timeline/types.ts` (`PresenceRow`, `ExperimentRow`, `ExperimentDayRow`, `DayRatingRow`, new optional fields on `EventRow` and `PullRequestRow`); `npm run test:e2e` passes against the local stack.
- **Scope:** `db`, `sync`. **Size:** S.

### Wave 1 (after I.1; all in parallel)

#### [x] I.2 Engine: concurrency ceiling

- **Goal:** Insight 2 per the contract.
- **Acceptance:** `concurrencyCeiling` with table-driven tests: a span with too little time at a level, a clear inflection at 3 agents, no inflection, features versus agents levels disagreeing.
- **Scope:** `app` (engine). **Size:** M.

#### [x] I.3 Engine: flow, review queue and counter-metrics

- **Goal:** Insights 5 and 6 with bounce-back rate and untested share.
- **Acceptance:** `flow` with tests for each field, including a growing and a steady review queue and a span with nothing finished. Sampling the review queue over 12 weeks stays under 200 ms on the test fixture (measure it in a test).
- **Scope:** `app` (engine). **Size:** M.

#### [x] I.4 Engine: autonomy, wasted spend and switching detail

- **Goal:** The parts of insights 3 and 7 that `insights()` lacks.
- **Acceptance:** `autonomy` with tests: turns ending each way, Codex turns left out of the intervention rate, unpriced models left out of wasted spend, entropy of one feature is 0.
- **Scope:** `app` (engine). **Size:** M.

#### [x] I.5 CLI: permission mode and effort

- **Goal:** Insight 9's raw facts.
- **Context:** `cli/src/event.rs`; fixtures already carry `permission_mode` and `effort` (`cli/fixtures/claude-code/stop.json`, `cli/fixtures/codex/stop.json`).
- **Acceptance:** both fields stored on every event whose payload has them, validated against the column pattern (else null); queue and upload carry them; fixture tests; old queued events without them still upload.
- **Scope:** `cli`. **Size:** S.

#### [x] I.6 CLI: PR size and revert detection

- **Goal:** Insight 8's raw facts.
- **Context:** `cli/src/prs.rs`, `cli/src/github.rs`, `cli/fixtures/github/`.
- **Acceptance:** when a PR's `updated_at` changed, read `GET /pulls/{n}` once for the stats and `merge_commit_sha`. `reverts_number` is set when the body contains `Reverts {owner}/{repo}#N` (GitHub's revert button) or the title is `Revert "<title>"` and exactly one PR in the same project has that title. Recorded or hand-made fixtures; bodies are read, never stored.
- **Scope:** `cli`. **Size:** S.

#### [x] I.7 App: presence from app foreground

- **Goal:** The app half of real presence.
- **Acceptance:** a hook mounted in the root layout writes rows per the Presence contract on native and web; tested with fake timers; no row while signed out or offline-only without a user id.
- **Scope:** `app`. **Size:** S.

#### [x] I.8 Spike: on-device model and its privacy decision

- **Goal:** Know whether a model on the Galaxy S25 Ultra can word cards and propose a feature type, and write down what it may see.
- **Acceptance:** `docs/model-spike.md`: whether `expo-ai-kit` (or another library) reaches the ML Kit Prompt API on Expo SDK 58, its maintainer and activity, limits (window, foreground only, quota), a web path, and a measured run if Steven can test on the phone; a proposed rule for PRODUCT.md on what text may go to a model, marked as a proposal for Steven. No app code ships.
- **Scope:** `docs`. **Size:** S. Steven runs it on the phone.

#### [x] I.11 Engine: survival and permission friction

- **Goal:** Insights 8 and 9 per the contract.
- **Acceptance:** `outcomes` with tests: a revert within and after 14 days, a feature that left Done, features finished too recently to judge, sessions with and without a mode, permission waits versus other waits.
- **Scope:** `app` (engine). **Size:** M.

### Wave 2

#### [x] I.9 Engine: presence in the timeline and resumption lag

- **Goal:** Replace the 15-minute guess wherever presence is known.
- **Depends on:** I.1 (I.7 and I.10 only for real data).
- **Acceptance:** `deriveDay` follows the Presence contract; fixture days for covered, uncovered and mixed minutes, an app-only day and a desktop idle in the middle of a needs-you wait; resumption lag in `autonomy` (or its own export); existing tests unchanged where no presence rows exist.
- **Scope:** `app` (engine). **Size:** M.

#### [x] I.10 CLI: desktop idle service

- **Goal:** The desktop half of real presence.
- **Acceptance:** `teseo presence` and its install step per the contract; idle sources behind a trait with a fake for tests; rows contiguous across restarts (a restart closes the last open row at its last write); never blocks hooks; documented in `cli/README.md`. Checked on this Linux machine; macOS untested is stated in the PR.
- **Scope:** `cli`. **Size:** M.

#### [x] I.12 Engine: experiment planning and analysis

- **Goal:** Insight 11 per the contract.
- **Acceptance:** `planDays` never yields three in a row and balances counts; `experimentResult` tested on synthetic data with a known effect, no effect, low compliance and too few days; the exact and sampled permutation paths agree within 0.01 on a case both can run.
- **Scope:** `app` (engine). **Size:** M.

#### [x] I.13 Engine: ranking against your baseline, verdict interval, and composition

- **Goal:** One lead card chosen by a testable rule, and the Week verdict gets an interval.
- **Depends on:** I.2, I.3, I.4, I.11.
- **Acceptance:** `rankCards` and `levelInterval` per the contract with tests; `insights()` gains the composed fields; `useInsights` loads 4 baseline weeks before the span; screen performance noted in the PR.
- **Scope:** `app` (engine). **Size:** M.

### Wave 3

#### [x] I.14 UI: Insights cards, ranking and counter-metrics

- **Goal:** Show every new figure, led by the top-ranked card, each speed figure beside its counter-metric.
- **Depends on:** I.9, I.13.
- **Acceptance:** cards for ceiling, flow and review queue, autonomy, outcomes and permissions; the lead card follows `rankCards`, ending in its decision sentence; each card shows its n and says "no reading yet" when not enough; figures labelled effort, output or outcome; presence coverage noted when attention rests on the 15-minute guess; Week verdict wording uses `levelInterval` and says "no clear difference" when intervals overlap. Follows DESIGN.md; web screenshots light and dark, desktop and phone width.
- **Scope:** `app`. **Size:** L.

#### [x] I.15 UI: experiment and day rating

- **Goal:** Run the experiment from the app.
- **Depends on:** I.12.
- **Acceptance:** start an experiment (plans the next 4 weeks of working days and writes `experiment_days` before they start; extends ahead as days pass); Today shows today's condition and, for single days, a quiet warning when a second feature becomes in flight; a one-tap day rating offered once per day after the day's first 2 tracked hours, dismissible, editable; an Insights card shows progress (valid days per condition, compliance) and the result only per the verdict rule; stop an experiment.
- **Scope:** `app`. **Size:** L.

#### [x] I.13b Engine: one derivation per day in `insights()`

- **Goal:** `insights()` fast enough to refresh every 5 minutes on a phone. On a 12-week span plus 4 baseline weeks (fixture at about 3 times real use) it took about 1 s on a desktop, because each module derived every day again.
- **Acceptance:** `timeline/context.ts` `createDerivationContext(inputs)` memoises per call `deriveDay`, `daySlots`, `deriveAgentRuns`, `derivePullRequests` and the links, keyed by day and the options they read; the modules take it as an optional last parameter and make their own without it; no global or cross-call cache. Output deep-equals the modules run without a shared context on the big fixture; existing tests unchanged; the timing test's local bound tightened to 600 ms (2 s on CI). Public engine types and results unchanged.
- **Scope:** `app` (engine). **Size:** S.

### Wave 4

#### [x] I.16 End-to-end check and docs

- **Goal:** The whole phase works against the local stack.
- **Acceptance:** an e2e spec covering presence rows from the CLI and the app syncing, permission mode on events, PR stats from fixtures, an experiment day and rating syncing, and the Insights screen showing the new cards; `README.md` and `docs/` describe the new capture (what is recorded and what never is) and the experiment.
- **Scope:** `e2e`, `docs`. **Size:** M.

## Waves and merge order

| Wave | Tasks | Merge order |
| --- | --- | --- |
| 0 | I.1 | first, with this plan merged |
| 1 | I.2, I.3, I.4, I.5, I.6, I.7, I.8, I.11 | as they pass; the orchestrator resolves `timeline/index.ts` conflicts |
| 2 | I.9, I.10, I.12, I.13 | I.13 after I.2, I.3, I.4 and I.11 |
| 3 | I.13b, I.14, I.15 | either order (I.13b changes no public engine type) |
| 4 | I.16 | last |
