import type { Transaction } from '@powersync/common';

import { db } from '@/db/database';
import type { Stage } from '@/db/schema';

const now = () => new Date().toISOString();

export async function createProject(name: string): Promise<string> {
  // PowerSync tables are views, which do not support RETURNING.
  const { id } = await db.get<{ id: string }>('SELECT uuid() AS id');
  await db.execute(`INSERT INTO projects (id, name, repo_name, created_at) VALUES (?, ?, ?, ?)`, [
    id,
    name,
    slugify(name),
    now(),
  ]);
  return id;
}

/**
 * Takes a project off the board, or puts it back. While it is hidden, `teseo sync` drops
 * its agent events instead of uploading them. Nothing already recorded changes.
 */
export async function setProjectHidden(projectId: string, hidden: boolean) {
  await db.execute(`UPDATE projects SET hidden = ? WHERE id = ?`, [hidden ? 1 : 0, projectId]);
}

/** J1: capture an idea. */
export async function createIdea(projectId: string, title: string, why: string | null) {
  await db.writeTransaction(async (tx) => {
    const at = now();
    const { id } = await tx.get<{ id: string }>('SELECT uuid() AS id');
    await tx.execute(
      `INSERT INTO features (id, project_id, title, why, slug, stage, created_at, stage_changed_at)
       VALUES (?, ?, ?, ?, ?, 'idea', ?, ?)`,
      [id, projectId, title, why, slugify(title), at, at],
    );
    await recordChange(tx, id, null, 'idea', at);
  });
}

export async function moveStage(featureId: string, from: Stage, to: Stage, doneRef?: string) {
  await db.writeTransaction(async (tx) => {
    const at = now();
    await tx.execute(
      `UPDATE features SET stage = ?, stage_changed_at = ?, done_ref = COALESCE(?, done_ref) WHERE id = ?`,
      [to, at, doneRef ?? null, featureId],
    );
    await recordChange(tx, featureId, from, to, at);
    // Leaving Testing always stops the testing timer.
    if (from === 'testing') await endTesting(tx, featureId, at);
  });
}

/** J4: the testing toggle. Moves the feature to Testing if needed and starts the timer. */
export async function startTesting(featureId: string, from: Stage) {
  if (from !== 'testing') await moveStage(featureId, from, 'testing');
  await db.execute(
    `INSERT INTO testing_sessions (id, feature_id, started_at) VALUES (uuid(), ?, ?)`,
    [featureId, now()],
  );
}

export async function stopTesting(featureId: string) {
  await db.writeTransaction((tx) => endTesting(tx, featureId, now()));
}

/** J4: found a bug while testing. Back to Orchestrating, recorded as a bounce-back. */
export function bounceBack(featureId: string) {
  return moveStage(featureId, 'testing', 'orchestrating');
}

async function endTesting(tx: Transaction, featureId: string, at: string) {
  await tx.execute(
    `UPDATE testing_sessions SET ended_at = ? WHERE feature_id = ? AND ended_at IS NULL`,
    [at, featureId],
  );
}

async function recordChange(
  tx: Transaction,
  featureId: string,
  from: Stage | null,
  to: Stage,
  at: string,
) {
  await tx.execute(
    `INSERT INTO feature_stage_changes (id, feature_id, from_stage, to_stage, changed_at)
     VALUES (uuid(), ?, ?, ?, ?)`,
    [featureId, from, to, at],
  );
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
