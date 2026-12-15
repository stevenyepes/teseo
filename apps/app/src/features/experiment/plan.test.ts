import { describe, expect, it } from '@jest/globals';

import { addDays, type ExperimentResult } from '@/timeline';
import { admissible, mulberry32 } from '@/timeline/experiment';

import {
  extendPlan,
  flightNow,
  MIN_AHEAD,
  PLAN_DAYS,
  progress,
  ratingGapLine,
  ratingState,
  singleDayDrift,
  startPlan,
  unstartedDays,
  validRating,
  verdictLine,
} from './plan';

const MONDAY = '2026-12-14';
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

describe('startPlan', () => {
  it('plans four weeks of working days from tomorrow, balanced and admissible', () => {
    const { startedOn, days } = startPlan(MONDAY, mulberry32(7));
    expect(startedOn).toBe(MONDAY);
    expect(days).toHaveLength(PLAN_DAYS);
    expect(days[0].day).toBe('2026-12-15');
    expect(days.every((d) => d.day > MONDAY && !isWeekend(d.day))).toBe(true);
    expect(days[days.length - 1].day).toBe('2027-01-11');
    expect(days.filter((d) => d.condition === 'multi')).toHaveLength(PLAN_DAYS / 2);
    expect(admissible(days.map((d) => d.condition))).toBe(true);
  });
});

describe('extendPlan', () => {
  const { days } = startPlan(MONDAY, mulberry32(3));

  it('adds nothing while enough days are ahead', () => {
    expect(extendPlan(days, MONDAY, mulberry32(1))).toEqual([]);
    const today = days[days.length - MIN_AHEAD - 1].day;
    expect(extendPlan(days, today, mulberry32(1))).toEqual([]);
  });

  it('refills to four weeks ahead after the last day, never three in a row across the joint', () => {
    const today = days[days.length - MIN_AHEAD].day;
    for (let seed = 1; seed < 40; seed++) {
      const more = extendPlan(days, today, mulberry32(seed));
      expect(more).toHaveLength(PLAN_DAYS - (MIN_AHEAD - 1));
      expect(more[0].day > days[days.length - 1].day).toBe(true);
      expect(admissible([...days, ...more].map((d) => d.condition))).toBe(true);
    }
  });

  it('starts from tomorrow when the plan ran out, never planning today or the past', () => {
    const today = addDays(days[days.length - 1].day, 5);
    const more = extendPlan(days, today, mulberry32(2));
    expect(more).toHaveLength(PLAN_DAYS);
    expect(more.every((d) => d.day > today)).toBe(true);
  });

  it('plans a fresh run when nothing is planned', () => {
    expect(extendPlan([], MONDAY, mulberry32(2))).toHaveLength(PLAN_DAYS);
  });
});

describe('unstartedDays', () => {
  it('keeps days after today only', () => {
    const rows = [{ day: '2026-12-14' }, { day: '2026-12-15' }, { day: '2026-12-16' }, { day: null }];
    expect(unstartedDays(rows, '2026-12-15')).toEqual([{ day: '2026-12-16' }]);
  });
});

describe('flightNow and singleDayDrift', () => {
  const MIN = 60_000;
  const slot = (start: number, level: 1 | 2 | 3 | 4 | null) => ({ start: start * MIN, end: (start + 15) * MIN, level });

  it('reads the newest tracked slot of the last half hour', () => {
    const slots = [slot(0, 1), slot(15, 2), slot(30, null), slot(45, null)];
    expect(flightNow(slots, 40 * MIN)).toBe(2);
    expect(flightNow(slots, 50 * MIN)).toBe(null);
    expect(flightNow([slot(0, 1), slot(15, 3)], 20 * MIN)).toBe(3);
  });

  it('warns only on single days with two or more features', () => {
    expect(singleDayDrift('single', 2)).toBe(true);
    expect(singleDayDrift('single', 1)).toBe(false);
    expect(singleDayDrift('multi', 3)).toBe(false);
    expect(singleDayDrift(null, 3)).toBe(false);
    expect(singleDayDrift('single', null)).toBe(false);
  });
});

describe('ratingState', () => {
  const base = { day: MONDAY, today: MONDAY, trackedHours: 2.5, rating: null, dismissedDay: null };

  it('offers after two tracked hours on the current day', () => {
    expect(ratingState(base)).toBe('offer');
    expect(ratingState({ ...base, trackedHours: 1.9 })).toBe('hidden');
  });

  it('stays away once dismissed that day, and comes back the next', () => {
    expect(ratingState({ ...base, dismissedDay: MONDAY })).toBe('hidden');
    expect(ratingState({ ...base, dismissedDay: '2026-12-13' })).toBe('offer');
  });

  it('shows a stored rating for editing on any day, and offers none on past days', () => {
    expect(ratingState({ ...base, rating: 4, trackedHours: 0, dismissedDay: MONDAY })).toBe('rated');
    expect(ratingState({ ...base, day: '2026-12-13' })).toBe('hidden');
  });

  it('accepts whole ratings from 1 to 5 only', () => {
    expect([0, 1, 3, 5, 6, 2.5].map(validRating)).toEqual([null, 1, 3, 5, null, null]);
  });
});

function result(over: Partial<ExperimentResult>): ExperimentResult {
  return { days: [], nSingle: 0, nMulti: 0, ratio: null, pValue: null, ratingGap: null, verdict: 'not_enough', ...over };
}

describe('verdict and progress', () => {
  it('shows no result under not_enough, even with a ratio', () => {
    expect(verdictLine(result({ ratio: 1.4, pValue: 0.01, ratingGap: 1 }))).toBeNull();
    expect(ratingGapLine(result({ ratio: 1.4, pValue: 0.01, ratingGap: 1 }))).toBeNull();
  });

  it('words each verdict', () => {
    expect(verdictLine(result({ verdict: 'multi_better', ratio: 1.25, pValue: 0.012 }))).toBe(
      'Multi days moved 25% more per attention hour than single days (p = 0.012).',
    );
    expect(verdictLine(result({ verdict: 'single_better', ratio: 0.8, pValue: 0.0004 }))).toBe(
      'Single days moved 20% more per attention hour than multi days (p = <0.001).',
    );
    expect(verdictLine(result({ verdict: 'no_difference', ratio: 1.02, pValue: 0.6 }))).toBe(
      'No clear difference between single and multi days (p = 0.600).',
    );
    expect(ratingGapLine(result({ verdict: 'no_difference', ratio: 1, ratingGap: -0.5 }))).toBe(
      'You rated multi days 0.5 lower on average.',
    );
  });

  it('counts valid days, days ahead and mean compliance', () => {
    const day = (d: string, compliance: number | null) => ({
      day: d,
      condition: 'single' as const,
      attnMs: 0,
      progress: 0,
      y: null,
      compliance,
      blockedPerHour: null,
      rating: null,
      valid: false,
    });
    const r = result({ days: [day('2026-12-10', 0.9), day('2026-12-11', 0.5), day('2026-12-12', null)], nSingle: 1, nMulti: 0 });
    const planned = [{ day: '2026-12-10' }, { day: '2026-12-11' }, { day: '2026-12-12' }, { day: MONDAY }, { day: '2026-12-15' }];
    expect(progress(r, planned, MONDAY)).toEqual({ over: 3, ahead: 2, validSingle: 1, validMulti: 0, compliance: 0.7 });
  });
});
