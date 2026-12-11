import type {
  AgentEvent,
  Feature,
  FeatureBranch,
  FeatureStageChange,
  Project,
  TestingSession,
  TimelineOverride,
} from '../db/schema';

/**
 * The columns the timeline engine reads. Rows straight from `useQuery` fit these
 * types, and tests can build them without filling every column.
 */
export type EventRow = Pick<AgentEvent, 'id' | 'kind' | 'session_id' | 'repo_path' | 'branch' | 'occurred_at'> &
  /**
   * v2 columns, optional so v1 queries and tests still fit: `repo_key`, the subagent's
   * `agent_id`, and the `machine` (hostname) and `machine_id` the hook ran on (shown, not used for linking).
   */
  Partial<Pick<AgentEvent, 'repo_key' | 'agent_id' | 'machine' | 'machine_id'>>;
export type FeatureRow = Pick<Feature, 'id' | 'project_id' | 'slug' | 'stage' | 'repo_path' | 'branch' | 'stage_changed_at'>;
export type ProjectRow = Pick<Project, 'id' | 'repo_name'> &
  /** v2 columns, optional so v1 queries and tests still fit. */
  Partial<Pick<Project, 'repo_key' | 'default_branch'>>;
export type FeatureBranchRow = Pick<FeatureBranch, 'feature_id' | 'project_id' | 'branch'> &
  Partial<Pick<FeatureBranch, 'created_at'>>;
export type StageChangeRow = Pick<FeatureStageChange, 'feature_id' | 'from_stage' | 'to_stage' | 'changed_at'>;
export type TestingSessionRow = Pick<TestingSession, 'id' | 'feature_id' | 'started_at' | 'ended_at'>;
export type OverrideRow = Pick<
  TimelineOverride,
  'id' | 'kind' | 'session_id' | 'feature_id' | 'state' | 'starts_at' | 'ends_at' | 'created_at'
>;

/**
 * Link key to feature id, or null for Unassigned. A link key is the agent session id,
 * or, for the later pieces of a session that switched branch and for subagents working
 * on another branch, `<session id>#<id of the piece's first event>` (see linkWork).
 */
export type SessionLinks = Map<string, string | null>;
/** Link key to project id, or null when the work happened outside any known project. */
export type ProjectLinks = Map<string, string | null>;
