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
