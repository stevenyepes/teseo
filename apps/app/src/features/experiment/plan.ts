import { addDays, type Condition, type ExperimentResult, planDays } from '@/timeline';
import type { Slot } from '@/timeline/metrics';

/**
 * I.15: the pure side of running the experiment from the app. Planning, extending,
 * stopping, the single-day warning and when to offer the day rating. Writes live
 * in `actions.ts`; nothing here touches the database.
 */

export type PlannedDay = { day: string; condition: Condition };

/** Working days planned when an experiment starts: four weeks. */
export const PLAN_DAYS = 20;
/** Plan more once fewer than this many future days are planned. */
export const MIN_AHEAD = 10;
/** Tracked hours a day needs before the day rating is offered. */
export const RATING_AFTER_HOURS = 2;

/** The plan for a new experiment started on `today`: the next four weeks of working days, today excluded (it has started). */
export function startPlan(today: string, random: () => number): { startedOn: string; days: PlannedDay[] } {
  return { startedOn: today, days: planDays(addDays(today, 1), PLAN_DAYS, random) };
}

/**
 * Days to add to a running plan, or none. When fewer than `MIN_AHEAD` days after
 * `today` are planned, plans from the day after the last planned day (or tomorrow,
 * whichever is later) back up to `PLAN_DAYS` future days, passing the last planned
 * conditions as `after` so the joint never makes three of the same in a row.
 * A day already planned is never planned again.
 */
export function extendPlan(existing: readonly PlannedDay[], today: string, random: () => number): PlannedDay[] {
  const sorted = [...existing].sort((a, b) => a.day.localeCompare(b.day));
  const ahead = sorted.filter((d) => d.day > today).length;
  if (ahead >= MIN_AHEAD) return [];
  const last = sorted[sorted.length - 1];
  const tomorrow = addDays(today, 1);
  const from = last && last.day >= tomorrow ? addDays(last.day, 1) : tomorrow;
  const after = sorted.slice(-2).map((d) => d.condition);
  const taken = new Set(sorted.map((d) => d.day));
  return planDays(from, PLAN_DAYS - ahead, random, { after }).filter((d) => !taken.has(d.day));
}

/** Planned days that have not started yet: what stopping an experiment deletes. */
export function unstartedDays<T extends { day: string | null }>(days: readonly T[], today: string): T[] {
  return days.filter((d) => d.day !== null && d.day > today);
}

/**
 * Features in flight right now, from the day's 15-minute slots: the level of the
 * newest tracked slot that started in the last half hour, or null when nothing is
 * being tracked. Two slots so a fresh slot with little tracked yet does not hide the last.
 */
export function flightNow(slots: readonly Pick<Slot, 'start' | 'end' | 'level'>[], now: number): number | null {
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i];
    if (s.start > now) continue;
    if (s.start < now - 30 * 60_000) return null;
    if (s.level !== null) return s.level;
  }
  return null;
}

/** True when a single day has drifted into two or more features in flight. */
export function singleDayDrift(condition: Condition | null, level: number | null): boolean {
  return condition === 'single' && level !== null && level >= 2;
}

export type RatingState =
  /** Nothing to show. */
  | 'hidden'
  /** Offer the one-tap rating. */
  | 'offer'
  /** Show the stored rating, editable. */
  | 'rated';

/**
 * Whether Today shows the day rating. A stored rating always shows (editable) for
 * its day. A new one is offered only on the current day, after its first
 * `RATING_AFTER_HOURS` tracked hours, and not once dismissed that day.
 */
export function ratingState(args: {
  day: string;
  today: string;
  trackedHours: number;
  rating: number | null;
  dismissedDay: string | null;
}): RatingState {
  if (args.rating !== null) return 'rated';
  if (args.day !== args.today) return 'hidden';
  if (args.dismissedDay === args.day) return 'hidden';
  return args.trackedHours >= RATING_AFTER_HOURS ? 'offer' : 'hidden';
}

/** The rating when it is a whole number from 1 to 5, else null. */
export function validRating(value: number): number | null {
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

export type Progress = {
  /** Assigned days that are over. */
  over: number;
  /** Planned days still to come, today included. */
  ahead: number;
  validSingle: number;
  validMulti: number;
  /** Mean compliance over days that are over and had attention, 0 to 1, or null. */
  compliance: number | null;
};

/** Progress for the Insights card. */
export function progress(result: ExperimentResult, planned: readonly { day: string | null }[], today: string): Progress {
  const measured = result.days.map((d) => d.compliance).filter((c): c is number => c !== null);
  return {
    over: result.days.length,
    ahead: planned.filter((d) => d.day !== null && d.day >= today).length,
    validSingle: result.nSingle,
    validMulti: result.nMulti,
    compliance: measured.length > 0 ? measured.reduce((a, b) => a + b, 0) / measured.length : null,
  };
}

/** The verdict in words, or null under `not_enough` (progress only, PRODUCT.md principle 4). */
export function verdictLine(result: ExperimentResult): string | null {
  if (result.verdict === 'not_enough' || result.ratio === null) return null;
  const pct = Math.round(Math.abs(result.ratio - 1) * 100);
  const p = result.pValue === null ? '' : ` (p = ${result.pValue < 0.001 ? '<0.001' : result.pValue.toFixed(3)})`;
  if (result.verdict === 'multi_better') return `Multi days moved ${pct}% more per attention hour than single days${p}.`;
  if (result.verdict === 'single_better') return `Single days moved ${pct}% more per attention hour than multi days${p}.`;
  return `No clear difference between single and multi days${p}.`;
}

/** The rating gap beside the measured ratio, never on its own. */
export function ratingGapLine(result: ExperimentResult): string | null {
  if (result.verdict === 'not_enough' || result.ratingGap === null) return null;
  const gap = result.ratingGap;
  if (Math.abs(gap) < 0.05) return 'Your day ratings were about the same on both.';
  return `You rated multi days ${Math.abs(gap).toFixed(1)} ${gap > 0 ? 'higher' : 'lower'} on average.`;
}
