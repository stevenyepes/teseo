import { useQuery } from '@powersync/react';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

import { useNow } from '@/features/board/use-now';
import { FEATURE_VIEWS_SQL } from '@/features/derived/queries';
import { type Inputs, LOOKBACK_MS, useTimelineInputs } from '@/features/derived/use-timeline';

import { derivePullRequests, type PrSummary } from '@/timeline';

import { withoutHidden } from './hidden';
import { type AgentRun, deriveAgentRuns, type TimelineInputs, type WaitingItem, waitingOnYou } from './runs';

/** Runs that ended longer ago than this are not loaded for the live views. */
export const LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type AgentsState = {
  /** Main runs of the last day, newest activity first. Closed ones included. */
  runs: AgentRun[];
  waiting: WaitingItem[];
  /** Every pull request with its review state (V2.13), newest first. */
  prs: PrSummary[];
  inputs: Inputs;
  /** When each feature was last opened here. */
  seen: Map<string, string | null>;
  now: number;
  isLoading: boolean;
};

/** When each feature was last opened here, which Waiting on you and the board read. */
export function useFeatureViews() {
  const { data: views } = useQuery<{ id: string; seen_at: string | null }>(FEATURE_VIEWS_SQL);
  return useMemo(() => ({ featureViews: views, seen: new Map(views.map((v) => [v.id, v.seen_at])) }), [views]);
}

/** Agent runs and Waiting on you over the last day, from the local database. */
export function useLiveAgents(): AgentsState {
  const now = useNow();
  const { inputs, isLoading } = useTimelineInputs(now - LIVE_WINDOW_MS - LOOKBACK_MS, now);
  const views = useFeatureViews();
  return useMemo(() => {
    const runInputs: TimelineInputs = { ...inputs, featureViews: views.featureViews };
    const at = new Date(now).toISOString();
    const runs = deriveAgentRuns(runInputs, at);
    const prs = derivePullRequests(runInputs, at);
    return {
      runs,
      waiting: withoutHidden(waitingOnYou(runs, runInputs, at), inputs.projects, inputs.features, prs),
      prs,
      inputs,
      seen: views.seen,
      now,
      isLoading,
    };
  }, [inputs, views, now, isLoading]);
}

const AgentsContext = createContext<AgentsState | null>(null);

/** Shares one derivation between the tab screens and the navigation badge. */
export function AgentsProvider({ children }: { children: ReactNode }) {
  const state = useLiveAgents();
  return <AgentsContext.Provider value={state}>{children}</AgentsContext.Provider>;
}

export function useAgents(): AgentsState {
  const state = useContext(AgentsContext);
  if (!state) throw new Error('useAgents must be used inside AgentsProvider');
  return state;
}

/** How many runs need Steven: the Agents tab badge. */
export function useNeedsYouCount(): number {
  return useAgents().waiting.filter((w) => w.kind === 'agent').length;
}
