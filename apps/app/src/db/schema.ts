import { column, Schema, Table } from '@powersync/common';

/**
 * Local SQLite schema, mirrored from supabase/migrations.
 *
 * PowerSync adds the `id` column (text uuid) to every table automatically.
 * Timestamps are ISO 8601 strings. Time states are derived, never stored.
 */

const projects = new Table(
  {
    owner_id: column.text,
    name: column.text,
    repo_name: column.text,
    created_at: column.text,
    archived_at: column.text,
    /** Normalized git remote, e.g. github.com/owner/repo, or local/<folder>. Null for v1 rows. */
    repo_key: column.text,
    remote_url: column.text,
    /** github | gitlab | other */
    provider: column.text,
    default_branch: column.text,
    /** 1 when the CLI created the project from a repo it saw. */
    auto_created: column.integer,
    /** 1 when Steven hid the project; the CLI drops its events. */
    hidden: column.integer,
  },
  { indexes: { owner: ['owner_id'] } },
);

const features = new Table(
  {
    owner_id: column.text,
    project_id: column.text,
    title: column.text,
    why: column.text,
    slug: column.text,
    spec_url: column.text,
    /** idea | discovery | orchestrating | testing | done */
    stage: column.text,
    repo_path: column.text,
    branch: column.text,
    done_ref: column.text,
    created_at: column.text,
    stage_changed_at: column.text,
    /** manual | auto_branch */
    origin: column.text,
    /** 1 while the title is the one generated from the branch name. */
    title_generated: column.integer,
  },
  { indexes: { project_stage: ['project_id', 'stage'] } },
);

const feature_stage_changes = new Table(
  {
    owner_id: column.text,
    feature_id: column.text,
    from_stage: column.text,
    to_stage: column.text,
    changed_at: column.text,
  },
  { indexes: { feature: ['feature_id', 'changed_at'] } },
);

const testing_sessions = new Table(
  {
    owner_id: column.text,
    feature_id: column.text,
    started_at: column.text,
    ended_at: column.text,
  },
  { indexes: { feature: ['feature_id', 'started_at'] } },
);

/** Raw hook events written by the teseo CLI. */
const agent_events = new Table(
  {
    owner_id: column.text,
    /** claude-code | codex */
    tool: column.text,
    /**
     * session_start | session_end | prompt_submitted | agent_stopped | needs_input |
     * subagent_started | subagent_stopped | agent_active (at most one per session every 5 minutes) |
     * agent_failed | agent_interrupted | task_created | task_completed | git_commit | git_push |
     * pr_created | cwd_changed (V2.8)
     */
    kind: column.text,
    session_id: column.text,
    repo_path: column.text,
    branch: column.text,
    machine: column.text,
    occurred_at: column.text,
    feature_id: column.text,
    /** Normalized git remote of the repo (see projects.repo_key). */
    repo_key: column.text,
    /** Absolute path of a linked git worktree; null in the main checkout (repo_path). */
    worktree_path: column.text,
    /** Set when the hook fired inside a subagent or teammate. */
    agent_id: column.text,
    agent_type: column.text,
    model: column.text,
    /** Short code from the hook payload: start source, end reason, notification type. */
    detail: column.text,
    /** The machine's stable id (machines.id); null for events older than V2.7. */
    machine_id: column.text,
    /** The agent's own task subject on task_created / task_completed, one line, at most 120 chars. */
    label: column.text,
    /** On agent_stopped: background tasks still running (Claude Code Stop.background_tasks). */
    in_flight: column.integer,
    /** The hook payload's permission_mode (Claude Code and Codex), e.g. default, acceptEdits, plan. */
    permission_mode: column.text,
    /** Claude Code effort.level, e.g. low, medium, high. */
    effort: column.text,
  },
  { indexes: { occurred: ['occurred_at'], session: ['session_id'], repo_branch: ['repo_key', 'branch'] } },
);

/** Machines the CLI runs on: a stable id and a name Steven picked (`teseo machine <name>`). */
const machines = new Table(
  {
    owner_id: column.text,
    name: column.text,
    /** macos | linux | windows */
    os: column.text,
    hostname: column.text,
    last_seen_at: column.text,
    created_at: column.text,
  },
  { indexes: { owner: ['owner_id'] } },
);

/** Branches that carry a feature's code, created by `teseo start`, the CLI's sync or the app. */
const feature_branches = new Table(
  {
    owner_id: column.text,
    feature_id: column.text,
    project_id: column.text,
    branch: column.text,
    /** start | auto_branch | idea_match | manual */
    origin: column.text,
    created_at: column.text,
  },
  { indexes: { feature: ['feature_id'], project_branch: ['project_id', 'branch'] } },
);

/** Pull requests polled from GitHub by `teseo sync`. Link to a feature via feature_branches. */
const pull_requests = new Table(
  {
    owner_id: column.text,
    project_id: column.text,
    /** github | gitlab */
    provider: column.text,
    number: column.integer,
    url: column.text,
    title: column.text,
    head_branch: column.text,
    base_branch: column.text,
    author: column.text,
    /** open | closed | merged, as of the last poll */
    state: column.text,
    is_draft: column.integer,
    created_at: column.text,
    updated_at: column.text,
    merged_at: column.text,
    closed_at: column.text,
    polled_at: column.text,
    /** Size and review stats from the GitHub pull request endpoint; null until read. */
    additions: column.integer,
    deletions: column.integer,
    changed_files: column.integer,
    commits: column.integer,
    review_comments: column.integer,
    merge_commit_sha: column.text,
    /** The number of the PR this PR reverts, in the same project. */
    reverts_number: column.integer,
  },
  { indexes: { project_branch: ['project_id', 'head_branch'] } },
);

/** What happened to a pull request, from GitHub timestamps. */
const pr_events = new Table(
  {
    owner_id: column.text,
    pull_request_id: column.text,
    /**
     * opened | converted_to_draft | ready | review_requested | commented | approved |
     * changes_requested | checks_passed | checks_failed | merged | closed | reopened
     */
    kind: column.text,
    actor: column.text,
    occurred_at: column.text,
  },
  { indexes: { pr: ['pull_request_id', 'occurred_at'] } },
);

/** Reviewing a PR, a focus state Steven toggles like testing_sessions. */
const review_sessions = new Table(
  {
    owner_id: column.text,
    feature_id: column.text,
    pull_request_id: column.text,
    started_at: column.text,
    ended_at: column.text,
  },
  { indexes: { feature: ['feature_id', 'started_at'] } },
);

/** Tokens per session or subagent and model, numbers only. */
const token_usage = new Table(
  {
    owner_id: column.text,
    /** claude-code | codex */
    tool: column.text,
    session_id: column.text,
    /** Null for the main agent. */
    agent_id: column.text,
    model: column.text,
    machine_id: column.text,
    occurred_at: column.text,
    requests: column.integer,
    input_tokens: column.integer,
    output_tokens: column.integer,
    cache_read_tokens: column.integer,
    cache_write_tokens: column.integer,
  },
  { indexes: { occurred: ['occurred_at'], session: ['session_id'] } },
);

/**
 * When Steven was at the app or the desktop. A writer extends its open row by
 * updating ended_at. Times only.
 */
const presence_intervals = new Table(
  {
    owner_id: column.text,
    /** The CLI's machine id; null for the app. */
    machine_id: column.text,
    /** app | desktop */
    source: column.text,
    /** active | idle */
    state: column.text,
    started_at: column.text,
    ended_at: column.text,
  },
  { indexes: { started: ['started_at'] } },
);

/** The randomised single versus multi experiment. Dates are local YYYY-MM-DD. */
const experiments = new Table(
  {
    owner_id: column.text,
    started_on: column.text,
    /** Null while running. */
    ended_on: column.text,
    created_at: column.text,
  },
  { indexes: { started: ['started_on'] } },
);

/** One planned experiment day, assigned before it starts. One per day. */
const experiment_days = new Table(
  {
    owner_id: column.text,
    experiment_id: column.text,
    /** Local date, YYYY-MM-DD. */
    day: column.text,
    /** single | multi */
    condition: column.text,
    assigned_at: column.text,
  },
  { indexes: { experiment_day: ['experiment_id', 'day'], day: ['day'] } },
);

/** The optional one-tap day rating, 1 to 5. One per day; an edit updates the row. */
const day_ratings = new Table(
  {
    owner_id: column.text,
    /** Local date, YYYY-MM-DD. */
    day: column.text,
    rating: column.integer,
    rated_at: column.text,
  },
  { indexes: { day: ['day'] } },
);

/** Corrections layered over the derived timeline. */
const timeline_overrides = new Table(
  {
    owner_id: column.text,
    /** reassign_session | set_range | delete_range */
    kind: column.text,
    session_id: column.text,
    feature_id: column.text,
    state: column.text,
    starts_at: column.text,
    ends_at: column.text,
    created_at: column.text,
  },
  { indexes: { starts: ['starts_at'] } },
);

/**
 * When this device last opened each feature (id = feature id). Local only: it never
 * syncs, so it needs no migration. It clears the board's "Needs you" highlight for
 * agent stops that happened before the visit (DESIGN.md rule 4).
 */
const feature_views = new Table(
  {
    seen_at: column.text,
  },
  { localOnly: true },
);

export const AppSchema = new Schema({
  projects,
  features,
  feature_stage_changes,
  testing_sessions,
  agent_events,
  timeline_overrides,
  feature_branches,
  machines,
  pull_requests,
  pr_events,
  review_sessions,
  token_usage,
  presence_intervals,
  experiments,
  experiment_days,
  day_ratings,
  feature_views,
});

export type Database = (typeof AppSchema)['types'];
export type Project = Database['projects'];
export type Feature = Database['features'];
export type FeatureStageChange = Database['feature_stage_changes'];
export type TestingSession = Database['testing_sessions'];
export type AgentEvent = Database['agent_events'];
export type TimelineOverride = Database['timeline_overrides'];
export type FeatureBranch = Database['feature_branches'];
export type Machine = Database['machines'];
export type PullRequest = Database['pull_requests'];
export type PrEvent = Database['pr_events'];
export type ReviewSession = Database['review_sessions'];
export type TokenUsage = Database['token_usage'];
export type PresenceInterval = Database['presence_intervals'];
export type Experiment = Database['experiments'];
export type ExperimentDay = Database['experiment_days'];
export type DayRating = Database['day_ratings'];

export const STAGES = ['idea', 'discovery', 'orchestrating', 'testing', 'done'] as const;
export type Stage = (typeof STAGES)[number];

/** Derived from events, testing sessions and stages; never stored. */
export type TimeState = 'discovery' | 'testing' | 'reviewing' | 'steering' | 'waiting' | 'away';
