import type {
  AgentEvent,
  Feature,
  FeatureStageChange,
  Project,
  TestingSession,
  TimelineOverride,
} from '../db/schema';

/**
 * The columns the timeline engine reads. Rows straight from `useQuery` fit these
 * types, and tests can build them without filling every column.
 */
export type EventRow = Pick<AgentEvent, 'id' | 'kind' | 'session_id' | 'repo_path' | 'branch' | 'occurred_at'> & {
  /** v2 (docs/TASKS-v2.md, Phase 1 contract): `github.com/owner/repo`, or null outside git and for v1 rows. */
  repo_key?: string | null;
  /** v2: set when the hook fired inside a subagent or teammate. */
  agent_id?: string | null;
};
export type FeatureRow = Pick<Feature, 'id' | 'project_id' | 'slug' | 'stage' | 'repo_path' | 'branch' | 'stage_changed_at'>;
export type ProjectRow = Pick<Project, 'id' | 'repo_name'> & {
  /** v2: the repo key the project was created for; null for v1 projects. */
  repo_key?: string | null;
  /** v2: from `origin/HEAD`; its sessions stay Unassigned in the project. */
  default_branch?: string | null;
};
/** v2 `feature_branches`: a branch of a project that belongs to a feature. */
export type FeatureBranchRow = {
  feature_id: string | null;
  project_id: string | null;
  branch: string | null;
  created_at?: string | null;
};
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
