const HEX = '[0-9a-f]';
/** `isHelperBranch` (timeline/helperBranch.ts) in SQL, for a `feature_branches` row `b`. */
const HELPER_BRANCH = `(b.branch GLOB 'worktree-agent-${HEX.repeat(8)}*' AND b.branch NOT GLOB 'worktree-agent-*[^0-9a-f]*')`;
/**
 * True for a `features` row `f` that only exists because an older CLI saw a helper agent's
 * branch. Every list leaves these out; the rows stay, and naming one brings it back.
 */
export const IS_HELPER_FEATURE = `(
  COALESCE(f.origin, '') = 'auto_branch' AND COALESCE(f.title_generated, 0) = 1
  AND EXISTS (SELECT 1 FROM feature_branches b WHERE b.feature_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM feature_branches b WHERE b.feature_id = f.id AND NOT ${HELPER_BRANCH}))`;

/**
 * Inputs for the timeline engine, bounded by a time range [from, to] (ISO strings).
 * Stage changes and features are not bounded below: a feature's stage at any minute
 * needs its history. Overrides that reassign a session have no range and always load.
 */
export const TIMELINE_EVENTS_SQL = `
  SELECT id, kind, session_id, repo_path, branch, occurred_at, repo_key, agent_id, machine, machine_id,
    tool, model, agent_type, detail, label, in_flight, worktree_path, permission_mode, effort
  FROM agent_events
  WHERE occurred_at >= ? AND occurred_at <= ? ORDER BY occurred_at`;
export const TIMELINE_FEATURES_SQL = `
  SELECT f.id, f.project_id, f.title, f.slug, f.stage, f.repo_path, f.branch, f.stage_changed_at FROM features f
  WHERE NOT ${IS_HELPER_FEATURE}`;
export const TIMELINE_PROJECTS_SQL = `SELECT id, name, repo_name, repo_key, default_branch, hidden FROM projects`;
export const TIMELINE_FEATURE_BRANCHES_SQL = `SELECT feature_id, project_id, branch, created_at FROM feature_branches`;
export const TIMELINE_CHANGES_SQL = `
  SELECT feature_id, from_stage, to_stage, changed_at FROM feature_stage_changes
  WHERE changed_at <= ? AND feature_id NOT IN (SELECT f.id FROM features f WHERE ${IS_HELPER_FEATURE})
  ORDER BY changed_at`;
export const TIMELINE_TESTING_SQL = `
  SELECT id, feature_id, started_at, ended_at FROM testing_sessions
  WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`;
export const TIMELINE_OVERRIDES_SQL = `
  SELECT id, kind, session_id, feature_id, state, starts_at, ends_at, created_at
  FROM timeline_overrides
  WHERE kind = 'reassign_session' OR (starts_at <= ? AND ends_at >= ?)`;

/**
 * I.13: the earliest move out of Idea of any feature moved to Done in [from, to], so
 * Insights can load events back to the start of those features' cycles (`flow()`'s
 * efficiencies). A feature's cycle starts at or after its first move out of Idea.
 */
export const EARLIEST_CYCLE_START_SQL = `
  SELECT MIN(changed_at) AS start FROM feature_stage_changes
  WHERE to_stage IS NOT NULL AND to_stage <> 'idea'
    AND feature_id IN (
      SELECT feature_id FROM feature_stage_changes WHERE to_stage = 'done' AND changed_at >= ? AND changed_at <= ?
    )`;

/** When each feature was last opened on this device (id is the feature id). */
export const FEATURE_VIEWS_SQL = `SELECT id, seen_at FROM feature_views`;

/** V2.13 inputs: every PR and its events (a few per PR), and review sessions overlapping the range. */
export const TIMELINE_PULL_REQUESTS_SQL = `
  SELECT id, project_id, provider, number, url, title, head_branch, state, is_draft, created_at, updated_at, merged_at, closed_at,
    additions, deletions, changed_files, commits, review_comments, merge_commit_sha, reverts_number
  FROM pull_requests`;
export const TIMELINE_PR_EVENTS_SQL = `SELECT id, pull_request_id, kind, occurred_at FROM pr_events ORDER BY occurred_at`;
export const TIMELINE_REVIEWS_SQL = `
  SELECT id, feature_id, pull_request_id, started_at, ended_at FROM review_sessions
  WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`;

/** I.9 input: app and desktop presence rows overlapping the range (`ended_at` is never null). */
export const TIMELINE_PRESENCE_SQL = `
  SELECT id, machine_id, source, state, started_at, ended_at FROM presence_intervals
  WHERE started_at <= ? AND ended_at >= ?`;

/** V2.16 inputs: token rows in the range (numbers only, one per session, agent, model and read). */
export const TIMELINE_TOKENS_SQL = `
  SELECT id, tool, session_id, agent_id, model, machine_id, occurred_at, requests,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
  FROM token_usage WHERE occurred_at >= ? AND occurred_at <= ?`;
