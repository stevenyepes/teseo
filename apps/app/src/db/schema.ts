import { column, Schema, Table } from '@powersync/common';

/**
 * Local SQLite schema, mirrored from supabase/migrations.
 *
 * PowerSync adds the `id` column (text uuid) to every table automatically.
 * Timestamps are ISO 8601 strings, booleans are 0/1 integers.
 */

const projects = new Table(
  {
    owner_id: column.text,
    name: column.text,
    color: column.text,
    created_at: column.text,
    archived_at: column.text,
  },
  { indexes: { owner: ['owner_id'] } },
);

const tasks = new Table(
  {
    owner_id: column.text,
    project_id: column.text,
    title: column.text,
    /** todo | doing | done */
    status: column.text,
    created_at: column.text,
    completed_at: column.text,
  },
  { indexes: { project: ['project_id'] } },
);

/** A stretch of work tagged with how you were working. */
const focus_blocks = new Table(
  {
    owner_id: column.text,
    project_id: column.text,
    task_id: column.text,
    /** single | parallel_agents | multi_project */
    mode: column.text,
    started_at: column.text,
    ended_at: column.text,
    /** Number of coding agents running during the block. */
    agent_count: column.integer,
    /** Self-rated output for the block, 1-5. */
    output_rating: column.integer,
    notes: column.text,
  },
  { indexes: { started: ['started_at'] } },
);

/** Moving attention from one task to another. */
const context_switches = new Table(
  {
    owner_id: column.text,
    focus_block_id: column.text,
    from_task_id: column.text,
    to_task_id: column.text,
    /** self | external | agent */
    trigger: column.text,
    switched_at: column.text,
    /** When work on the new task actually got going (for resumption lag). */
    resumed_at: column.text,
    /** One-line "where I left off" note. */
    resume_note: column.text,
  },
  { indexes: { switched: ['switched_at'] } },
);

/** Events captured automatically by the teseo CLI from agent and git hooks. */
const agent_events = new Table(
  {
    owner_id: column.text,
    project_id: column.text,
    task_id: column.text,
    /** claude-code | git | other */
    source: column.text,
    /** session_start | waiting_input | finished | commit | pr_merged | ... */
    kind: column.text,
    /** Agent session id, commit sha, PR url, etc. */
    ref: column.text,
    occurred_at: column.text,
    /** JSON string with source-specific details. */
    payload: column.text,
  },
  { indexes: { occurred: ['occurred_at'] } },
);

export const AppSchema = new Schema({
  projects,
  tasks,
  focus_blocks,
  context_switches,
  agent_events,
});

export type Database = (typeof AppSchema)['types'];
export type Project = Database['projects'];
export type Task = Database['tasks'];
export type FocusBlock = Database['focus_blocks'];
export type ContextSwitch = Database['context_switches'];
export type AgentEvent = Database['agent_events'];

export type WorkMode = 'single' | 'parallel_agents' | 'multi_project';
export type SwitchTrigger = 'self' | 'external' | 'agent';
