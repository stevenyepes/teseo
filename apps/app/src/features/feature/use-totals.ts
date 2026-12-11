import { useQuery } from '@powersync/react';
import { useMemo } from 'react';

import type {
  EventRow,
  FeatureRow,
  OverrideRow,
  ProjectRow,
  StageChangeRow,
  TestingSessionRow,
} from '@/timeline/types';

import {
  TOTALS_CHANGES_SQL,
  TOTALS_EVENTS_SQL,
  TOTALS_FEATURES_SQL,
  TOTALS_OVERRIDES_SQL,
  TOTALS_PROJECTS_SQL,
  TOTALS_TESTING_SQL,
} from './queries';
import { featureTotals, type FeatureTotals } from './totals';

/** Sessions open at the feature's creation still count, so look this far back. */
const LOOKBACK_MS = 3 * 60 * 60 * 1000;

/**
 * Totals for one feature, recomputed when any of its rows change. Queries are bounded by
 * the feature's lifetime; `now` (a minute clock) moves the end while it is in flight.
 */
export function useFeatureTotals(
  featureId: string,
  createdAt: string | null,
  now: number,
): FeatureTotals {
  const fromMs = createdAt ? Date.parse(createdAt) - LOOKBACK_MS : now;
  const from = new Date(fromMs).toISOString();
  const to = new Date(now).toISOString();

  const { data: events } = useQuery<EventRow>(TOTALS_EVENTS_SQL, [from, to]);
  const { data: features } = useQuery<FeatureRow>(TOTALS_FEATURES_SQL);
  const { data: projects } = useQuery<ProjectRow>(TOTALS_PROJECTS_SQL);
  const { data: stageChanges } = useQuery<StageChangeRow>(TOTALS_CHANGES_SQL, [to]);
  const { data: testingSessions } = useQuery<TestingSessionRow>(TOTALS_TESTING_SQL, [to, from]);
  const { data: overrides } = useQuery<OverrideRow>(TOTALS_OVERRIDES_SQL, [to, from]);

  return useMemo(
    () =>
      featureTotals(
        featureId,
        { events, features, projects, stageChanges, testingSessions, overrides },
        { now: new Date(now), createdAt },
      ),
    [featureId, events, features, projects, stageChanges, testingSessions, overrides, now, createdAt],
  );
}
