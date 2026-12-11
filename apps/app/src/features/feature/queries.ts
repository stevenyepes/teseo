import type { Feature } from '@/db/schema';
import { EVENT_FEATURE_JOIN } from '@/features/board/queries';

/** One feature with its project name and whether the testing timer runs. */
export const FEATURE_SQL = `
  SELECT f.*, p.name AS project_name, p.repo_name AS project_repo_name,
    EXISTS (SELECT 1 FROM testing_sessions t
      WHERE t.feature_id = f.id AND t.ended_at IS NULL) AS testing_active
  FROM features f
  LEFT JOIN projects p ON p.id = f.project_id
  WHERE f.id = ?`;

export type FeatureDetailRow = Feature & { project_name: string | null;
  project_repo_name: string | null;
  testing_active: number };

/** Latest event of each agent session linked to one feature, as AGENTS_SQL does for a project. */
export const FEATURE_AGENTS_SQL = `
  SELECT feature_id, session_id, tool, kind, occurred_at,
    (SELECT v.seen_at FROM feature_views v WHERE v.id = feature_id) AS seen_at
  FROM (
    SELECT f.id AS feature_id, e.session_id, e.tool, e.kind, e.occurred_at,
      ROW_NUMBER() OVER (PARTITION BY e.session_id ORDER BY e.occurred_at DESC) AS rn
    FROM agent_events e
    JOIN features f ON ${EVENT_FEATURE_JOIN}
    WHERE f.id = ? AND f.stage != 'done' AND e.occurred_at >= ?
  ) WHERE rn = 1`;

/** The feature's branch links (V2.5). */
export const FEATURE_BRANCHES_SQL = `
  SELECT branch, origin, created_at FROM feature_branches WHERE feature_id = ?`;

/**
 * Where agents ran on the feature's branches: each distinct worktree (null for the main
 * checkout) and machine (its machines name when it has one), matched by the project's repo key, or by repo path for the v1
 * `teseo start` link (features.repo_path and branch).
 */
export const FEATURE_BRANCH_PLACES_SQL = `
  SELECT DISTINCT e.branch, e.worktree_path, e.machine, m.name AS machine_name
  FROM agent_events e
  LEFT JOIN machines m ON m.id = e.machine_id
  WHERE EXISTS (
      SELECT 1 FROM feature_branches fb JOIN projects p ON p.id = fb.project_id
      WHERE fb.feature_id = ?1 AND p.repo_key IS NOT NULL AND e.repo_key = p.repo_key AND e.branch = fb.branch)
    OR EXISTS (
      SELECT 1 FROM features f
      WHERE f.id = ?1 AND f.repo_path IS NOT NULL AND e.repo_path = f.repo_path AND e.branch = f.branch)`;

/** Features a feature can merge with: the same project's first, then the rest; Done last. */
export const MERGE_CANDIDATES_SQL = `
  SELECT f.id, f.title, f.title_generated, f.stage, f.created_at, p.name AS project_name
  FROM features f LEFT JOIN projects p ON p.id = f.project_id
  WHERE f.id != ?1
  ORDER BY (f.project_id IS (SELECT project_id FROM features WHERE id = ?1)) DESC,
    (f.stage = 'done'), f.stage_changed_at DESC`;

export type MergeCandidateRow = {
  id: string;
  title: string | null;
  title_generated: number | null;
  stage: string | null;
  created_at: string | null;
  project_name: string | null;
};
