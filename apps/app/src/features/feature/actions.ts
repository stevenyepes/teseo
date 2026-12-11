import { db } from '@/db/database';
import type { Stage } from '@/db/schema';
import { moveStage, slugify, startTesting } from '@/features/board/actions';

export type FeatureEdits = {
  title: string;
  why: string | null;
  slug: string | null;
  spec_url: string | null;
  repo_path: string | null;
  branch: string | null;
  done_ref: string | null;
};

/** J2: edit what a feature is and where it lives. Stage moves go through moveTo. */
export async function updateFeature(id: string, edits: FeatureEdits) {
  await db.execute(
    `UPDATE features SET title = ?, why = ?, slug = ?, spec_url = ?, repo_path = ?, branch = ?, done_ref = ?
     WHERE id = ?`,
    [
      edits.title,
      edits.why,
      edits.slug ? slugify(edits.slug) || null : null,
      edits.spec_url,
      edits.repo_path,
      edits.branch,
      edits.done_ref,
      id,
    ],
  );
}

/**
 * Sets the repo folder name `teseo start` and session linking match for a
 * project, for when the project name and the folder differ (e.g. "Test" in `orfeo`).
 */
export async function setProjectRepoName(projectId: string, repoName: string) {
  await db.execute(`UPDATE projects SET repo_name = ? WHERE id = ?`, [repoName.trim() || null, projectId]);
}

/** Any stage to any other, from the course. Testing starts the timer; Done can carry a PR or commit. */
export async function moveTo(id: string, from: Stage, to: Stage, doneRef?: string) {
  if (from === to) return;
  if (to === 'testing') return startTesting(id, from);
  return moveStage(id, from, to, doneRef);
}

/**
 * Records that this device opened the feature now, which clears "Needs you" for agent
 * stops before this moment (DESIGN.md rule 4). Local only, one row per feature.
 */
export async function markSeen(featureId: string) {
  const at = new Date().toISOString();
  const { rowsAffected } = await db.execute(`UPDATE feature_views SET seen_at = ? WHERE id = ?`, [
    at,
    featureId,
  ]);
  if (!rowsAffected) {
    await db.execute(`INSERT INTO feature_views (id, seen_at) VALUES (?, ?)`, [featureId, at]);
  }
}
