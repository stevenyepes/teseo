import { useQuery } from '@powersync/react';
import { useMemo } from 'react';

import {
  dayView,
  type DayView,
  insights,
  type Insights,
  localDayBounds,
  type TimelineInputs,
  weekBounds,
  weekMetrics,
  type WeekMetrics,
} from '@/timeline';
import { systemTimeZone } from '@/timeline/time';
import type {
  EventRow,
  FeatureBranchRow,
  FeatureRow,
  OverrideRow,
  PrEventRow,
  PresenceRow,
  ProjectRow,
  PullRequestRow,
  ReviewSessionRow,
  TokenUsageRow,
  StageChangeRow,
  TestingSessionRow,
} from '@/timeline/types';

import {
  TIMELINE_CHANGES_SQL,
  TIMELINE_EVENTS_SQL,
  TIMELINE_FEATURE_BRANCHES_SQL,
  TIMELINE_FEATURES_SQL,
  TIMELINE_OVERRIDES_SQL,
  TIMELINE_PR_EVENTS_SQL,
  TIMELINE_PRESENCE_SQL,
  TIMELINE_PROJECTS_SQL,
  TIMELINE_PULL_REQUESTS_SQL,
  TIMELINE_REVIEWS_SQL,
  TIMELINE_TESTING_SQL,
  TIMELINE_TOKENS_SQL,
} from './queries';

/** Events this long before a range can still open a session at its start (the engine's 180 min gap). */
export const LOOKBACK_MS = 3 * 60 * 60 * 1000;

export type FeatureInfo = FeatureRow & { title: string | null };
export type ProjectInfo = ProjectRow & { name: string | null };
export type Inputs = Omit<TimelineInputs, 'events' | 'features' | 'projects'> & {
  /** With the v2 columns agent runs read (tool, model, detail, label, in_flight, ...). */
  events: EventRow[];
  features: FeatureInfo[];
  projects: ProjectInfo[];
};

/**
 * Engine inputs for [fromMs, toMs], from the local database, recomputed when any of
 * those rows change. Events are bounded by the range; see `queries.ts` for the rest.
 */
export function useTimelineInputs(fromMs: number, toMs: number): { inputs: Inputs; isLoading: boolean } {
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  const events = useQuery<EventRow>(TIMELINE_EVENTS_SQL, [from, to]);
  const features = useQuery<FeatureInfo>(TIMELINE_FEATURES_SQL);
  const projects = useQuery<ProjectInfo>(TIMELINE_PROJECTS_SQL);
  const stageChanges = useQuery<StageChangeRow>(TIMELINE_CHANGES_SQL, [to]);
  const testingSessions = useQuery<TestingSessionRow>(TIMELINE_TESTING_SQL, [to, from]);
  const overrides = useQuery<OverrideRow>(TIMELINE_OVERRIDES_SQL, [to, from]);
  const featureBranches = useQuery<FeatureBranchRow>(TIMELINE_FEATURE_BRANCHES_SQL);
  const pullRequests = useQuery<PullRequestRow>(TIMELINE_PULL_REQUESTS_SQL);
  const prEvents = useQuery<PrEventRow>(TIMELINE_PR_EVENTS_SQL);
  const reviewSessions = useQuery<ReviewSessionRow>(TIMELINE_REVIEWS_SQL, [to, from]);
  const tokenUsage = useQuery<TokenUsageRow>(TIMELINE_TOKENS_SQL, [from, to]);
  const presence = useQuery<PresenceRow>(TIMELINE_PRESENCE_SQL, [to, from]);

  const inputs = useMemo(
    () => ({
      events: events.data,
      features: features.data,
      projects: projects.data,
      stageChanges: stageChanges.data,
      testingSessions: testingSessions.data,
      overrides: overrides.data,
      featureBranches: featureBranches.data,
      pullRequests: pullRequests.data,
      prEvents: prEvents.data,
      reviewSessions: reviewSessions.data,
      tokenUsage: tokenUsage.data,
      presence: presence.data,
    }),
    [
      events.data,
      features.data,
      projects.data,
      stageChanges.data,
      testingSessions.data,
      overrides.data,
      featureBranches.data,
      pullRequests.data,
      prEvents.data,
      reviewSessions.data,
      tokenUsage.data,
      presence.data,
    ],
  );
  const isLoading = [events, features, projects, stageChanges, testingSessions, overrides, featureBranches, pullRequests, prEvents, reviewSessions, tokenUsage, presence].some((q) => q.isLoading);
  return { inputs, isLoading };
}

/**
 * T2.4: one local day derived for Today. `now` is a minute clock; a past day stops
 * depending on it, so it is not recomputed every minute.
 */
export function useDayTimeline(
  day: string,
  now: number,
  timeZone: string = systemTimeZone(),
): { view: DayView; inputs: Inputs; isLoading: boolean } {
  const bounds = useMemo(() => localDayBounds(day, timeZone), [day, timeZone]);
  const until = Math.min(now, bounds.end);
  const { inputs, isLoading } = useTimelineInputs(bounds.start - LOOKBACK_MS, until);
  const view = useMemo(
    () => dayView(day, inputs, { timeZone, now: new Date(until) }),
    [day, inputs, timeZone, until],
  );
  return { view, inputs, isLoading };
}

/** T2.4: the seven local days from `weekStart` derived for Week. */
export function useWeekMetrics(
  weekStart: string,
  now: number,
  timeZone: string = systemTimeZone(),
): { metrics: WeekMetrics; inputs: Inputs; isLoading: boolean } {
  const bounds = useMemo(() => weekBounds(weekStart, timeZone), [weekStart, timeZone]);
  const until = Math.min(now, bounds.end);
  const { inputs, isLoading } = useTimelineInputs(bounds.start - LOOKBACK_MS, until);
  const metrics = useMemo(
    () => weekMetrics(weekStart, inputs, { timeZone, now: new Date(until) }),
    [weekStart, inputs, timeZone, until],
  );
  return { metrics, inputs, isLoading };
}

/**
 * The Insights numbers for a span of local days (several weeks). Events load for the
 * whole span, and nothing derived is stored: it is worked out again from raw rows.
 */
export function useInsights(
  days: readonly string[],
  now: number,
  timeZone: string = systemTimeZone(),
): { insights: Insights; inputs: Inputs; from: number; until: number; isLoading: boolean } {
  const first = days[0];
  const last = days[days.length - 1];
  const bounds = useMemo(
    () => ({ start: localDayBounds(first, timeZone).start, end: localDayBounds(last, timeZone).end }),
    [first, last, timeZone],
  );
  const until = Math.min(now, bounds.end);
  const { inputs, isLoading } = useTimelineInputs(bounds.start - LOOKBACK_MS, until);
  const value = useMemo(
    () => insights(days, inputs, { timeZone, now: new Date(until) }),
    [days, inputs, timeZone, until],
  );
  return { insights: value, inputs, from: bounds.start, until, isLoading };
}
