export const PROJECTS_SQL = `
  SELECT * FROM projects WHERE archived_at IS NULL ORDER BY created_at`;

/** Features of a project with bounce-back count and whether the testing timer runs. */
export const BOARD_SQL = `
  SELECT f.*,
    (SELECT COUNT(*) FROM feature_stage_changes c
      WHERE c.feature_id = f.id AND c.from_stage = 'testing' AND c.to_stage = 'orchestrating') AS bounces,
    EXISTS (SELECT 1 FROM testing_sessions t
      WHERE t.feature_id = f.id AND t.ended_at IS NULL) AS testing_active
  FROM features f
  WHERE f.project_id = ?
  ORDER BY f.stage_changed_at DESC`;

export type BoardRow = {
  id: string;
  title: string | null;
  why: string | null;
  stage: string | null;
  bounces: number;
  testing_active: number;
};

/**
 * Latest event of each agent session linked to a feature of the project, since `cutoff`.
 * A session links by feature id, or by the feature's repo and branch (a `teseo start` link).
 * The timeline engine (T2.1) replaces this interim rule.
 */
export const AGENTS_SQL = `
  SELECT feature_id, session_id, tool, kind, occurred_at,
    (SELECT v.seen_at FROM feature_views v WHERE v.id = feature_id) AS seen_at
  FROM (
    SELECT f.id AS feature_id, e.session_id, e.tool, e.kind, e.occurred_at,
      ROW_NUMBER() OVER (PARTITION BY f.id, e.session_id ORDER BY e.occurred_at DESC) AS rn
    FROM agent_events e
    JOIN features f ON f.id = e.feature_id
      OR (e.feature_id IS NULL AND f.repo_path IS NOT NULL AND f.branch IS NOT NULL
          AND e.repo_path = f.repo_path AND e.branch = f.branch)
    WHERE f.project_id = ? AND f.stage != 'done' AND e.occurred_at >= ?
  ) WHERE rn = 1`;
