import { formatMinutes } from '@/features/agents/labels';
import type { Insights } from '@/timeline';

const HOUR = 3_600_000;

/** Tracked hours a span needs before Insights says what the numbers mean (as the Week verdict does). */
export const MIN_TRACKED_HOURS = 10;
/** Answered hand-backs needed before a usual answer time is named. */
export const MIN_ANSWERS = 5;
/** Finished features needed before a slow-end cycle time is shown. */
export const MIN_CYCLES = 5;

/** "×2.4", or a dash with nothing to divide. */
export function formatTimes(ratio: number | null): string {
  return ratio === null ? '–' : `×${ratio.toFixed(1)}`;
}

/** Days with one decimal under ten: "0.4 d", "6 d", "12 d". */
export function formatDays(ms: number | null): string {
  if (ms === null) return '–';
  const days = ms / (24 * HOUR);
  return `${days < 10 ? days.toFixed(1).replace(/\.0$/, '') : Math.round(days)} d`;
}

/**
 * The lead sentence: what agents stopped on him cost, with no reading of the numbers
 * until the span has enough tracked time (PRODUCT.md, honest about thin data).
 */
export function blockedSummary(i: Insights): string {
  const tracked = i.trackedMs / HOUR;
  if (tracked === 0) return 'Nothing tracked in this span yet.';
  if (tracked < MIN_TRACKED_HOURS) {
    return `No reading yet: ${tracked.toFixed(1)} of ${MIN_TRACKED_HOURS} tracked hours. The numbers below are what there is so far.`;
  }
  if (i.blocked.totalMs === 0) return 'No agent sat stopped on you while you were at work.';
  const share = Math.round((i.blocked.totalMs / i.trackedMs) * 100);
  const first = `Agents sat stopped on you for ${formatMinutes(i.blocked.totalMs)}, ${share === 0 ? 'under 1' : share}% as much as your tracked time.`;
  if (i.blocked.answered < MIN_ANSWERS || i.blocked.medianMs === null || i.blocked.p90Ms === null) return first;
  return `${first} You usually answer in ${formatMinutes(i.blocked.medianMs)}, and 9 in 10 times within ${formatMinutes(i.blocked.p90Ms)}.`;
}
