export const PROJECTS_SQL = `
  SELECT * FROM projects WHERE archived_at IS NULL ORDER BY created_at`;

/**
 * Features of a project with bounce-back count, whether the testing timer runs, and the
 * first branch linked to it (V2.5: auto-created features show it).
 */
export const BOARD_SQL = `
  SELECT f.*,
    (SELECT fb.branch FROM feature_branches fb
      WHERE fb.feature_id = f.id ORDER BY fb.created_at LIMIT 1) AS link_branch,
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
  /** manual | auto_branch */
  origin?: string | null;
  /** 1 while the title is the one the CLI made from the branch: the board shows "Name me". */
  title_generated?: number | null;
  /** First `feature_branches` branch of the feature, if any. */
  link_branch?: string | null;
};

/**
 * Joins an agent event `e` to a feature `f` it belongs to, by the interim rule: the event's
 * feature id, a `teseo start` link (repo path and branch), or a `feature_branches` row for
 * the event's repo (by `projects.repo_key`) and branch. The timeline engine owns the full rules.
 */
export const EVENT_FEATURE_JOIN = `
  f.id = e.feature_id
  OR (e.feature_id IS NULL AND f.repo_path IS NOT NULL AND f.branch IS NOT NULL
      AND e.repo_path = f.repo_path AND e.branch = f.branch)
  OR (e.feature_id IS NULL AND e.repo_key IS NOT NULL AND e.branch IS NOT NULL AND EXISTS (
      SELECT 1 FROM feature_branches fb JOIN projects p ON p.id = fb.project_id
      WHERE fb.feature_id = f.id AND fb.branch = e.branch AND p.repo_key = e.repo_key))`;

/**
 * Latest event of each agent session linked to a feature of the project, since `cutoff`.
 * A session links by EVENT_FEATURE_JOIN.
 * The timeline engine (T2.1) replaces this interim rule.
 */
export const AGENTS_SQL = `
  SELECT feature_id, session_id, tool, kind, occurred_at,
    (SELECT v.seen_at FROM feature_views v WHERE v.id = feature_id) AS seen_at
  FROM (
    SELECT f.id AS feature_id, e.session_id, e.tool, e.kind, e.occurred_at,
      ROW_NUMBER() OVER (PARTITION BY f.id, e.session_id ORDER BY e.occurred_at DESC) AS rn
    FROM agent_events e
    JOIN features f ON ${EVENT_FEATURE_JOIN}
    WHERE f.project_id = ? AND f.stage != 'done' AND e.occurred_at >= ?
  ) WHERE rn = 1`;
