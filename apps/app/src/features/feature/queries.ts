import type { Feature } from '@/db/schema';

/** One feature with its project name and whether the testing timer runs. */
export const FEATURE_SQL = `
  SELECT f.*, p.name AS project_name,
    EXISTS (SELECT 1 FROM testing_sessions t
      WHERE t.feature_id = f.id AND t.ended_at IS NULL) AS testing_active
  FROM features f
  LEFT JOIN projects p ON p.id = f.project_id
  WHERE f.id = ?`;

export type FeatureDetailRow = Feature & { project_name: string | null; testing_active: number };

/** Latest event of each agent session linked to one feature, as AGENTS_SQL does for a project. */
export const FEATURE_AGENTS_SQL = `
  SELECT feature_id, session_id, tool, kind, occurred_at,
    (SELECT v.seen_at FROM feature_views v WHERE v.id = feature_id) AS seen_at
  FROM (
    SELECT f.id AS feature_id, e.session_id, e.tool, e.kind, e.occurred_at,
      ROW_NUMBER() OVER (PARTITION BY e.session_id ORDER BY e.occurred_at DESC) AS rn
    FROM agent_events e
    JOIN features f ON f.id = e.feature_id
      OR (e.feature_id IS NULL AND f.repo_path IS NOT NULL AND f.branch IS NOT NULL
          AND e.repo_path = f.repo_path AND e.branch = f.branch)
    WHERE f.id = ? AND f.stage != 'done' AND e.occurred_at >= ?
  ) WHERE rn = 1`;

// Inputs for the timeline engine over a feature's lifetime, bounded by [from, to].
export const TOTALS_EVENTS_SQL = `
  SELECT id, kind, session_id, repo_path, branch, occurred_at FROM agent_events
  WHERE occurred_at >= ? AND occurred_at <= ? ORDER BY occurred_at`;
export const TOTALS_FEATURES_SQL = `
  SELECT id, project_id, slug, stage, repo_path, branch, stage_changed_at FROM features`;
export const TOTALS_PROJECTS_SQL = `SELECT id, repo_name FROM projects`;
export const TOTALS_CHANGES_SQL = `
  SELECT feature_id, from_stage, to_stage, changed_at FROM feature_stage_changes
  WHERE changed_at <= ? ORDER BY changed_at`;
export const TOTALS_TESTING_SQL = `
  SELECT id, feature_id, started_at, ended_at FROM testing_sessions
  WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`;
export const TOTALS_OVERRIDES_SQL = `
  SELECT id, kind, session_id, feature_id, state, starts_at, ends_at, created_at
  FROM timeline_overrides
  WHERE kind = 'reassign_session' OR (starts_at <= ? AND ends_at >= ?)`;
