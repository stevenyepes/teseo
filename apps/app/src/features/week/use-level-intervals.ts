import { useMemo } from 'react';

import type { Inputs } from '@/features/derived/use-timeline';
import { type LevelInterval, levelInterval, type LevelMetrics, weekDays } from '@/timeline';

/**
 * I.14: the Week verdict's 90% intervals (`levelInterval`), from the week's own inputs.
 * Worked out only once two levels have enough hours to compare, since the bootstrap is
 * the costliest part of the week; undefined before that.
 */
export function useLevelIntervals(
  week: string,
  levels: readonly LevelMetrics[],
  inputs: Inputs,
  timeZone: string,
  now: number,
): LevelInterval[] | undefined {
  const comparable = levels.filter((l) => l.hasEnoughData && l.finishedPerFocusHour !== null).length >= 2;
  return useMemo(
    () => (comparable ? levelInterval(weekDays(week), inputs, { timeZone, now: new Date(now) }) : undefined),
    [comparable, week, inputs, timeZone, now],
  );
}
