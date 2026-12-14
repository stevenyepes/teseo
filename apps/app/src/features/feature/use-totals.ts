import { useMemo } from 'react';

import { useFeatureViews } from '@/features/agents/provider';
import { type AgentRun, deriveAgentRuns } from '@/features/agents/runs';
import { LOOKBACK_MS, useTimelineInputs } from '@/features/derived/use-timeline';
import { derivePullRequests, type PrSummary } from '@/timeline';
import type { PrEventRow } from '@/timeline/types';

import { featureTotals, type FeatureTotals } from './totals';

export type FeatureWork = {
  totals: FeatureTotals;
  /** Main runs that worked on the feature (themselves or through a subagent), live first, then newest. */
  runs: AgentRun[];
  /** When this device last opened the feature. */
  seenAt: string | null;
  /** The feature's pull requests (V2.13), newest first, and their events for the state path. */
  prs: PrSummary[];
  prEvents: readonly PrEventRow[];
};

/**
 * Totals and agent runs for one feature, recomputed when any of its rows change. Queries
 * are bounded by the feature's lifetime; `now` (a minute clock) moves the end while it is in flight.
 */
export function useFeatureWork(featureId: string, createdAt: string | null, now: number): FeatureWork {
  // Sessions open at the feature's creation still count, so look a little further back.
  const fromMs = createdAt ? Date.parse(createdAt) - LOOKBACK_MS : now;
  const { inputs } = useTimelineInputs(fromMs, now);
  const views = useFeatureViews();

  const totals = useMemo(
    () => featureTotals(featureId, inputs, { now: new Date(now), createdAt }),
    [featureId, inputs, now, createdAt],
  );
  const runs = useMemo(() => {
    const all = deriveAgentRuns({ ...inputs, featureViews: views.featureViews }, new Date(now).toISOString());
    return all
      .filter((r) => r.featureId === featureId || r.subagents.some((s) => s.featureId === featureId))
      .sort((a, b) => Number(a.state === 'closed') - Number(b.state === 'closed') || b.lastEventAt.localeCompare(a.lastEventAt));
  }, [inputs, views, now, featureId]);
  const prs = useMemo(
    () => derivePullRequests(inputs, new Date(now).toISOString()).filter((p) => p.featureId === featureId),
    [inputs, now, featureId],
  );
  return { totals, runs, seenAt: views.seen.get(featureId) ?? null, prs, prEvents: inputs.prEvents ?? [] };
}
