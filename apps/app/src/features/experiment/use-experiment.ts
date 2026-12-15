import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { LOOKBACK_MS, useTimelineInputs } from '@/features/derived/use-timeline';
import { type Condition, experimentResult, type ExperimentResult, localDayBounds } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';
import type { DayRatingRow, ExperimentDayRow, ExperimentRow } from '@/timeline/types';

import { extendExperiment } from './actions';

/** The running experiment first, else the newest one that ended. */
const EXPERIMENT_SQL = `
  SELECT id, started_on, ended_on, created_at FROM experiments
  ORDER BY (ended_on IS NULL) DESC, started_on DESC, created_at DESC LIMIT 1`;
const EXPERIMENT_DAYS_SQL = `
  SELECT id, experiment_id, day, condition, assigned_at FROM experiment_days
  WHERE experiment_id = ? ORDER BY day`;
const DAY_RATINGS_SQL = `SELECT id, day, rating, rated_at FROM day_ratings ORDER BY day`;
const DAY_CONDITION_SQL = `
  SELECT d.condition FROM experiment_days d JOIN experiments e ON e.id = d.experiment_id
  WHERE d.day = ? AND (e.ended_on IS NULL OR e.ended_on >= d.day) LIMIT 1`;
const DAY_RATING_SQL = `SELECT id, day, rating, rated_at FROM day_ratings WHERE day = ? LIMIT 1`;

const DISMISSED_KEY = 'teseo.dayRating.dismissed';

export type ExperimentState = {
  experiment: ExperimentRow | null;
  running: boolean;
  days: ExperimentDayRow[];
  ratings: DayRatingRow[];
  isLoading: boolean;
};

/** The current (or last) experiment, its planned days and every day rating. */
export function useExperiment(): ExperimentState {
  const experiments = useQuery<ExperimentRow>(EXPERIMENT_SQL);
  const experiment = experiments.data[0] ?? null;
  const days = useQuery<ExperimentDayRow>(EXPERIMENT_DAYS_SQL, [experiment?.id ?? '']);
  const ratings = useQuery<DayRatingRow>(DAY_RATINGS_SQL);
  return {
    experiment,
    running: experiment !== null && experiment.ended_on === null,
    days: days.data,
    ratings: ratings.data,
    isLoading: experiments.isLoading || days.isLoading || ratings.isLoading,
  };
}

/**
 * Keeps a running experiment planned ahead: when the local day changes (or the
 * plan changes), plans more days if fewer than ten are left. Mount where the app
 * is opened daily.
 */
export function useExperimentPlanner(today: string): void {
  const { experiment, running, days, isLoading } = useExperiment();
  const id = running ? experiment?.id : undefined;
  const count = days.length;
  useEffect(() => {
    if (!id || isLoading) return;
    // Best effort: the next open tries again.
    extendExperiment(id).catch(() => {});
  }, [id, isLoading, count, today]);
}

/** Today's experiment condition, or null on a day outside any experiment. */
export function useDayCondition(day: string): Condition | null {
  const { data } = useQuery<{ condition: string | null }>(DAY_CONDITION_SQL, [day]);
  const condition = data[0]?.condition;
  return condition === 'single' || condition === 'multi' ? condition : null;
}

/** The day's rating row value, or null. */
export function useDayRating(day: string): { rating: number | null; isLoading: boolean } {
  const { data, isLoading } = useQuery<DayRatingRow>(DAY_RATING_SQL, [day]);
  return { rating: data[0]?.rating ?? null, isLoading };
}

/**
 * The last day the rating offer was dismissed, kept on this device only. `loaded`
 * is false until storage answers, so the offer does not flash.
 */
export function useRatingDismissal(): { dismissedDay: string | null; loaded: boolean; dismiss: (day: string) => void } {
  const [state, setState] = useState<{ dismissedDay: string | null; loaded: boolean }>({ dismissedDay: null, loaded: false });
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(DISMISSED_KEY)
      .catch(() => null)
      .then((value) => live && setState({ dismissedDay: value, loaded: true }));
    return () => {
      live = false;
    };
  }, []);
  const dismiss = useCallback((day: string) => {
    setState({ dismissedDay: day, loaded: true });
    // Best effort: losing it only offers the rating once more.
    AsyncStorage.setItem(DISMISSED_KEY, day).catch(() => {});
  }, []);
  return { ...state, dismiss };
}

/**
 * The experiment's result from raw rows, with `day_ratings` passed to the engine.
 * Events load from a few hours before the experiment until `now` (or its end).
 */
export function useExperimentResult(
  state: ExperimentState,
  now: number,
  timeZone: string = systemTimeZone(),
): { result: ExperimentResult | null; isLoading: boolean } {
  const { experiment, days, ratings } = state;
  const startedOn = experiment?.started_on ?? null;
  const endedOn = experiment?.ended_on ?? null;
  const range = useMemo(() => {
    if (!startedOn) return { from: now, until: now };
    const from = localDayBounds(startedOn, timeZone).start - LOOKBACK_MS;
    const end = endedOn ? localDayBounds(endedOn, timeZone).end : now;
    return { from, until: Math.min(now, end) };
  }, [startedOn, endedOn, now, timeZone]);
  const { inputs, isLoading } = useTimelineInputs(range.from, range.until);
  const result = useMemo(() => {
    if (!experiment) return null;
    return experimentResult(experiment, days, { ...inputs, dayRatings: ratings }, { timeZone, now: new Date(now) });
  }, [experiment, days, inputs, ratings, timeZone, now]);
  return { result, isLoading: isLoading || state.isLoading };
}
