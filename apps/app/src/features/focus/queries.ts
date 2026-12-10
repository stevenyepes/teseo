import { db } from '@/db/database';
import type { WorkMode } from '@/db/schema';

export const ACTIVE_BLOCK_SQL = `
  SELECT * FROM focus_blocks
  WHERE ended_at IS NULL
  ORDER BY started_at DESC
  LIMIT 1`;

export const RECENT_BLOCKS_SQL = `
  SELECT * FROM focus_blocks
  WHERE ended_at IS NOT NULL
  ORDER BY started_at DESC
  LIMIT 20`;

export async function startFocusBlock(mode: WorkMode, agentCount: number) {
  await db.execute(
    `INSERT INTO focus_blocks (id, mode, agent_count, started_at)
     VALUES (uuid(), ?, ?, ?)`,
    [mode, agentCount, new Date().toISOString()],
  );
}

export async function endFocusBlock(id: string, outputRating: number | null) {
  await db.execute(
    `UPDATE focus_blocks SET ended_at = ?, output_rating = ? WHERE id = ?`,
    [new Date().toISOString(), outputRating, id],
  );
}
