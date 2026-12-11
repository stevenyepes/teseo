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
export type EventRow = Pick<AgentEvent, 'id' | 'kind' | 'session_id' | 'repo_path' | 'branch' | 'occurred_at'>;
export type FeatureRow = Pick<Feature, 'id' | 'project_id' | 'slug' | 'stage' | 'repo_path' | 'branch' | 'stage_changed_at'>;
export type ProjectRow = Pick<Project, 'id' | 'repo_name'>;
export type StageChangeRow = Pick<FeatureStageChange, 'feature_id' | 'from_stage' | 'to_stage' | 'changed_at'>;
export type TestingSessionRow = Pick<TestingSession, 'id' | 'feature_id' | 'started_at' | 'ended_at'>;
export type OverrideRow = Pick<
  TimelineOverride,
  'id' | 'kind' | 'session_id' | 'feature_id' | 'state' | 'starts_at' | 'ends_at' | 'created_at'
>;

/** Agent session id to feature id, or null for Unassigned. */
export type SessionLinks = Map<string, string | null>;
