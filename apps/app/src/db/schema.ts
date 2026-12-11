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
  },
  { indexes: { occurred: ['occurred_at'], session: ['session_id'] } },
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
  feature_views,
});

export type Database = (typeof AppSchema)['types'];
export type Project = Database['projects'];
export type Feature = Database['features'];
export type FeatureStageChange = Database['feature_stage_changes'];
export type TestingSession = Database['testing_sessions'];
export type AgentEvent = Database['agent_events'];
export type TimelineOverride = Database['timeline_overrides'];

export const STAGES = ['idea', 'discovery', 'orchestrating', 'testing', 'done'] as const;
export type Stage = (typeof STAGES)[number];

/** Derived from events, testing sessions and stages; never stored. */
export type TimeState = 'discovery' | 'testing' | 'steering' | 'waiting' | 'away';
