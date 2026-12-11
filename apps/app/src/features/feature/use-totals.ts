import { useMemo } from 'react';

import { LOOKBACK_MS, useTimelineInputs } from '@/features/derived/use-timeline';

import { featureTotals, type FeatureTotals } from './totals';

/**
 * Totals for one feature, recomputed when any of its rows change. Queries are bounded by
 * the feature's lifetime; `now` (a minute clock) moves the end while it is in flight.
 */
export function useFeatureTotals(
  featureId: string,
  createdAt: string | null,
  now: number,
): FeatureTotals {
  // Sessions open at the feature's creation still count, so look a little further back.
  const fromMs = createdAt ? Date.parse(createdAt) - LOOKBACK_MS : now;
  const { inputs } = useTimelineInputs(fromMs, now);

  return useMemo(
    () => featureTotals(featureId, inputs, { now: new Date(now), createdAt }),
    [featureId, inputs, now, createdAt],
  );
}
