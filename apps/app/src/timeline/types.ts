import type {
  AgentEvent,
  DayRating,
  Experiment,
  ExperimentDay,
  Feature,
  FeatureBranch,
  FeatureStageChange,
  PrEvent,
  PresenceInterval,
  Project,
  PullRequest,
  ReviewSession,
  TokenUsage,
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
  Partial<Pick<AgentEvent, 'repo_key' | 'agent_id' | 'machine' | 'machine_id'>> &
  /**
   * v2 phase 2 columns for agent runs (V2.10), optional for the same reason: the agent
   * `tool`, `model` and subagent `agent_type`, the `detail` code behind a state, the task
   * `label`, `in_flight` background tasks at a Stop, and the run's `worktree_path`.
   */
  Partial<Pick<AgentEvent, 'tool' | 'model' | 'agent_type' | 'detail' | 'label' | 'in_flight' | 'worktree_path'>> &
  /** Insights columns (I.1): the hook's `permission_mode` and Claude Code `effort` level. */
  Partial<Pick<AgentEvent, 'permission_mode' | 'effort'>>;
export type FeatureRow = Pick<Feature, 'id' | 'project_id' | 'slug' | 'stage' | 'repo_path' | 'branch' | 'stage_changed_at'>;
/** When this device last opened a feature (local `feature_views`, id = feature id). */
export type FeatureViewRow = { id: string; seen_at: string | null };
export type ProjectRow = Pick<Project, 'id' | 'repo_name'> &
  /** v2 columns, optional so v1 queries and tests still fit. */
  Partial<Pick<Project, 'repo_key' | 'default_branch'>>;
export type FeatureBranchRow = Pick<FeatureBranch, 'feature_id' | 'project_id' | 'branch'> &
  Partial<Pick<FeatureBranch, 'created_at'>>;
export type StageChangeRow = Pick<FeatureStageChange, 'feature_id' | 'from_stage' | 'to_stage' | 'changed_at'>;
export type TestingSessionRow = Pick<TestingSession, 'id' | 'feature_id' | 'started_at' | 'ended_at'>;
export type PullRequestRow = Pick<
  PullRequest,
  'id' | 'project_id' | 'number' | 'url' | 'title' | 'head_branch' | 'state' | 'is_draft' | 'created_at'
> &
  Partial<Pick<PullRequest, 'provider' | 'merged_at' | 'closed_at' | 'updated_at'>> &
  /** Insights columns (I.1): size, review stats and revert link, null until the CLI reads them. */
  Partial<
    Pick<
      PullRequest,
      | 'additions'
      | 'deletions'
      | 'changed_files'
      | 'commits'
      | 'review_comments'
      | 'merge_commit_sha'
      | 'reverts_number'
    >
  >;
export type PrEventRow = Pick<PrEvent, 'id' | 'pull_request_id' | 'kind' | 'occurred_at'>;
export type ReviewSessionRow = Pick<ReviewSession, 'id' | 'feature_id' | 'started_at' | 'ended_at'> &
  Partial<Pick<ReviewSession, 'pull_request_id'>>;
export type TokenUsageRow = Pick<
  TokenUsage,
  | 'id'
  | 'session_id'
  | 'agent_id'
  | 'model'
  | 'occurred_at'
  | 'input_tokens'
  | 'output_tokens'
  | 'cache_read_tokens'
  | 'cache_write_tokens'
> &
  Partial<Pick<TokenUsage, 'tool' | 'machine_id' | 'requests'>>;
/** App foreground or desktop activity (`source`), active or idle (`state`). */
export type PresenceRow = Pick<PresenceInterval, 'id' | 'source' | 'state' | 'started_at' | 'ended_at'> &
  Partial<Pick<PresenceInterval, 'machine_id'>>;
export type ExperimentRow = Pick<Experiment, 'id' | 'started_on' | 'ended_on'> & Partial<Pick<Experiment, 'created_at'>>;
export type ExperimentDayRow = Pick<ExperimentDay, 'id' | 'experiment_id' | 'day' | 'condition' | 'assigned_at'>;
export type DayRatingRow = Pick<DayRating, 'id' | 'day' | 'rating'> & Partial<Pick<DayRating, 'rated_at'>>;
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
