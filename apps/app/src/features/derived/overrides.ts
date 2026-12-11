import { db } from '@/db/database';
import type { TimeState } from '@/db/schema';

/**
 * T3.5: Today edits. Each one adds a `timeline_overrides` row; raw events, testing
 * sessions and stage changes are never updated. Undo deletes the override.
 */

const iso = (ms: number) => new Date(ms).toISOString();

/** Assign or reassign an agent session to a feature; null moves it to Unassigned. */
export async function reassignSession(sessionId: string, featureId: string | null) {
  await db.execute(
    `INSERT INTO timeline_overrides (id, kind, session_id, feature_id, created_at)
     VALUES (uuid(), 'reassign_session', ?, ?, ?)`,
    [sessionId, featureId, iso(Date.now())],
  );
}

/** Paint [start, end) as one state, for a feature or none. */
export async function setRange(start: number, end: number, state: TimeState, featureId: string | null) {
  await db.execute(
    `INSERT INTO timeline_overrides (id, kind, feature_id, state, starts_at, ends_at, created_at)
     VALUES (uuid(), 'set_range', ?, ?, ?, ?, ?)`,
    [featureId, state, iso(start), iso(end), iso(Date.now())],
  );
}

/** Stop counting [start, end). */
export async function deleteRange(start: number, end: number) {
  await db.execute(
    `INSERT INTO timeline_overrides (id, kind, starts_at, ends_at, created_at)
     VALUES (uuid(), 'delete_range', ?, ?, ?)`,
    [iso(start), iso(end), iso(Date.now())],
  );
}

export async function undoOverride(id: string) {
  await db.execute(`DELETE FROM timeline_overrides WHERE id = ?`, [id]);
}
