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
     * subagent_started | subagent_stopped | agent_active (at most one per session every 5 minutes)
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

export const STAGES = ['idea', 'discovery', 'orchestrating', 'testing', 'done'] as const;
export type Stage = (typeof STAGES)[number];

/** Derived from events, testing sessions and stages; never stored. */
export type TimeState = 'discovery' | 'testing' | 'steering' | 'waiting' | 'away';
