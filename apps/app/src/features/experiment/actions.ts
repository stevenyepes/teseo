import { db } from '@/db/database';
import { localDay } from '@/features/derived/dates';
import type { Condition } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { extendPlan, type PlannedDay, startPlan, unstartedDays, validRating } from './plan';

/**
 * I.15 writes. Each runs in one write transaction and re-reads what it depends on,
 * so two screens extending at once cannot plan the same day twice. Days are only
 * ever written after the current local day: a day's condition is assigned before it starts.
 */

type Tx = Parameters<Parameters<typeof db.writeTransaction>[0]>[0];

const today = () => localDay(Date.now(), systemTimeZone());

async function insertDays(tx: Tx, experimentId: string, days: readonly PlannedDay[], now: string) {
  const first = today();
  for (const d of days) {
    if (d.day <= first) continue;
    await tx.execute(
      `INSERT INTO experiment_days (id, experiment_id, day, condition, assigned_at) VALUES (uuid(), ?, ?, ?, ?)`,
      [experimentId, d.day, d.condition, now],
    );
  }
}

/** Every planned day, of any experiment: a day belongs to one experiment at most. */
async function plannedDays(tx: Tx): Promise<{ day: string; condition: Condition }[]> {
  return tx.getAll<{ day: string; condition: Condition }>(
    `SELECT day, condition FROM experiment_days WHERE day IS NOT NULL ORDER BY day`,
  );
}

/** Starts an experiment today and plans the next four weeks of working days. Does nothing while one runs. */
export async function startExperiment(random: () => number = Math.random): Promise<void> {
  await db.writeTransaction(async (tx) => {
    const running = await tx.getOptional(`SELECT id FROM experiments WHERE ended_on IS NULL LIMIT 1`);
    if (running) return;
    const now = new Date().toISOString();
    const day = today();
    const { startedOn, days } = startPlan(day, random);
    const id = (await tx.get<{ id: string }>(`SELECT uuid() AS id`)).id;
    await tx.execute(`INSERT INTO experiments (id, started_on, ended_on, created_at) VALUES (?, ?, NULL, ?)`, [
      id,
      startedOn,
      now,
    ]);
    const taken = new Set((await plannedDays(tx)).map((d) => d.day));
    await insertDays(
      tx,
      id,
      days.filter((d) => !taken.has(d.day)),
      now,
    );
  });
}

/** Plans more days for a running experiment when few are left ahead (see `extendPlan`). */
export async function extendExperiment(experimentId: string, random: () => number = Math.random): Promise<void> {
  await db.writeTransaction(async (tx) => {
    const running = await tx.getOptional(`SELECT id FROM experiments WHERE id = ? AND ended_on IS NULL`, [experimentId]);
    if (!running) return;
    const more = extendPlan(await plannedDays(tx), today(), random);
    if (more.length > 0) await insertDays(tx, experimentId, more, new Date().toISOString());
  });
}

/** Ends the experiment today and removes the days that have not started. Days already lived stay. */
export async function stopExperiment(experimentId: string): Promise<void> {
  await db.writeTransaction(async (tx) => {
    const day = today();
    const row = await tx.getOptional<{ started_on: string | null }>(`SELECT started_on FROM experiments WHERE id = ?`, [
      experimentId,
    ]);
    if (!row) return;
    // ended_on may not precede started_on.
    const endedOn = row.started_on && row.started_on > day ? row.started_on : day;
    await tx.execute(`UPDATE experiments SET ended_on = ? WHERE id = ?`, [endedOn, experimentId]);
    const days = await tx.getAll<{ id: string; day: string | null }>(
      `SELECT id, day FROM experiment_days WHERE experiment_id = ?`,
      [experimentId],
    );
    for (const d of unstartedDays(days, day)) await tx.execute(`DELETE FROM experiment_days WHERE id = ?`, [d.id]);
  });
}

/** Rates a day 1 to 5; a second rating for the same day updates its row. */
export async function rateDay(day: string, rating: number): Promise<void> {
  const value = validRating(rating);
  if (value === null) return;
  await db.writeTransaction(async (tx) => {
    const now = new Date().toISOString();
    const existing = await tx.getOptional<{ id: string }>(`SELECT id FROM day_ratings WHERE day = ? LIMIT 1`, [day]);
    if (existing) {
      await tx.execute(`UPDATE day_ratings SET rating = ?, rated_at = ? WHERE id = ?`, [value, now, existing.id]);
    } else {
      await tx.execute(`INSERT INTO day_ratings (id, day, rating, rated_at) VALUES (uuid(), ?, ?, ?)`, [day, value, now]);
    }
  });
}
