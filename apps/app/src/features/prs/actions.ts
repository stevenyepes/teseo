import { db } from '@/db/database';

/** V2.14: Reviewing is a focus state Steven toggles from a PR, like testing. */
export async function startReviewing(featureId: string, pullRequestId: string | null) {
  await db.execute(
    `INSERT INTO review_sessions (id, feature_id, pull_request_id, started_at) VALUES (uuid(), ?, ?, ?)`,
    [featureId, pullRequestId, new Date().toISOString()],
  );
}

/** Ends every open review session of the feature. */
export async function stopReviewing(featureId: string) {
  await db.execute(`UPDATE review_sessions SET ended_at = ? WHERE feature_id = ? AND ended_at IS NULL`, [
    new Date().toISOString(),
    featureId,
  ]);
}

/** Open review session of the feature, if any. */
export const ACTIVE_REVIEW_SQL = `
  SELECT id, pull_request_id, started_at FROM review_sessions
  WHERE feature_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`;

/** Events of the feature's PRs, for each PR's state path. */
export const FEATURE_PR_EVENTS_SQL = `SELECT pull_request_id, kind, occurred_at FROM pr_events ORDER BY occurred_at`;
