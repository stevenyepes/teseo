import { IS_HELPER_FEATURE } from '@/features/derived/queries';

/** Projects to pick from: archived and hidden ones are left out. Rows made here have a null `hidden`. */
export const PROJECTS_SQL = `
  SELECT * FROM projects WHERE archived_at IS NULL AND COALESCE(hidden, 0) = 0 ORDER BY created_at`;

export const HIDDEN_PROJECTS_SQL = `
  SELECT * FROM projects WHERE archived_at IS NULL AND hidden = 1 ORDER BY name`;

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
  WHERE f.project_id = ? AND NOT ${IS_HELPER_FEATURE}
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
