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

/**
 * J2: edit what a feature is and where it lives. Stage moves go through moveTo. A new
 * title clears `title_generated` (V2.5 "Name me").
 */
export async function updateFeature(id: string, edits: FeatureEdits) {
  await db.execute(
    `UPDATE features SET title_generated = CASE WHEN title IS ? THEN title_generated ELSE 0 END,
       title = ?, why = ?, slug = ?, spec_url = ?, repo_path = ?, branch = ?, done_ref = ?
     WHERE id = ?`,
    [
      edits.title,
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
 * Undoes the last move to Done, as if it never happened: the move leaves the history, so the
 * feature doesn't count as finished and come back. The stage change now is newer than the
 * merge, so `teseo sync` won't move it to Done for the same pull request again.
 */
export async function undoDone(id: string) {
  await db.writeTransaction(async (tx) => {
    const done = await tx.getOptional<{ id: string; from_stage: string | null }>(
      `SELECT id, from_stage FROM feature_stage_changes
       WHERE feature_id = ? AND to_stage = 'done' ORDER BY changed_at DESC LIMIT 1`,
      [id],
    );
    if (done) await tx.execute(`DELETE FROM feature_stage_changes WHERE id = ?`, [done.id]);
    await tx.execute(`UPDATE features SET stage = ?, stage_changed_at = ?, done_ref = NULL WHERE id = ?`, [
      done?.from_stage ?? 'orchestrating',
      new Date().toISOString(),
      id,
    ]);
  });
}

/**
 * Records that this device opened the feature now, which clears "Needs you" for agent
 * stops before this moment (DESIGN.md rule 4). Local only, one row per feature.
 */
export async function markSeen(featureId: string) {
  const at = new Date().toISOString();
  // PowerSync tables are views, whose UPDATE reports no affected rows, so check for the row
  // first. One transaction, so two quick visits can't both insert it.
  await db.writeTransaction(async (tx) => {
    const row = await tx.getOptional(`SELECT id FROM feature_views WHERE id = ?`, [featureId]);
    if (row) await tx.execute(`UPDATE feature_views SET seen_at = ? WHERE id = ?`, [at, featureId]);
    else await tx.execute(`INSERT INTO feature_views (id, seen_at) VALUES (?, ?)`, [featureId, at]);
  });
}

/** V2.5: name a feature whose title was made from its branch. Keeps the slug, which branch matching uses. */
export async function renameFeature(id: string, title: string) {
  const name = title.trim();
  if (!name) return;
  await db.execute(`UPDATE features SET title = ?, title_generated = 0 WHERE id = ?`, [name, id]);
}

/**
 * V2.5: fold `sourceId` into `targetId`. Branch links, overrides and testing sessions move
 * to the target; every piece of agent work the engine linked to the source (`pieceKeys`)
 * gets a `reassign_session` override to the target, so slug and `teseo start` links follow
 * too. Raw agent events are never edited. A v1 `teseo start` link moves when the target has
 * none. Then the source and its stage history are deleted.
 */
export async function mergeFeatures(sourceId: string, targetId: string, pieceKeys: readonly string[]) {
  if (sourceId === targetId) return;
  await db.writeTransaction(async (tx) => {
    const at = new Date().toISOString();
    await tx.execute(`UPDATE feature_branches SET feature_id = ? WHERE feature_id = ?`, [targetId, sourceId]);
    await tx.execute(`UPDATE timeline_overrides SET feature_id = ? WHERE feature_id = ?`, [targetId, sourceId]);
    for (const key of pieceKeys) {
      await tx.execute(
        `INSERT INTO timeline_overrides (id, kind, session_id, feature_id, created_at)
         VALUES (uuid(), 'reassign_session', ?, ?, ?)`,
        [key, targetId, at],
      );
    }
    await tx.execute(`UPDATE testing_sessions SET feature_id = ? WHERE feature_id = ?`, [targetId, sourceId]);
    await tx.execute(
      `UPDATE features SET
         repo_path = (SELECT repo_path FROM features WHERE id = ?2),
         branch = (SELECT branch FROM features WHERE id = ?2)
       WHERE id = ?1 AND (repo_path IS NULL OR branch IS NULL)
         AND EXISTS (SELECT 1 FROM features WHERE id = ?2 AND repo_path IS NOT NULL AND branch IS NOT NULL)`,
      [targetId, sourceId],
    );
    await tx.execute(`DELETE FROM feature_stage_changes WHERE feature_id = ?`, [sourceId]);
    await tx.execute(`DELETE FROM feature_views WHERE id = ?`, [sourceId]);
    await tx.execute(`DELETE FROM features WHERE id = ?`, [sourceId]);
  });
}
