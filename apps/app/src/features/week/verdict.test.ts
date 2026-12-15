import { describe, expect, it } from '@jest/globals';

import type { FlightLevel, LevelInterval, LevelMetrics } from '@/timeline';

import { weekVerdict } from './verdict';

function level(n: FlightLevel, trackedHours: number, finishedPerFocusHour: number | null): LevelMetrics {
  return {
    level: n,
    label: n === 4 ? '4+' : String(n),
    trackedHours,
    focusHours: trackedHours / 2,
    discoveryHours: 0,
    testingHours: 0,
    reviewingHours: 0,
    steeringHours: 0,
    waitingHours: 0,
    waitingShare: null,
    missedSignalMinutes: 0,
    featuresFinished: 0,
    bounceBacks: 0,
    featuresWorked: 0,
    finishedPerFocusHour,
    missedSignalMinutesPerHour: null,
    bounceBacksPerFeature: null,
    hasEnoughData: trackedHours >= 10,
  };
}

describe('weekVerdict', () => {
  it('says nothing was tracked', () => {
    expect(weekVerdict([level(1, 0, null), level(2, 0, null)])).toBe('Nothing tracked this week yet.');
  });

  it('gives no verdict under 10 hours and names the closest level', () => {
    expect(weekVerdict([level(1, 4, 0.5), level(2, 6.14, 0.2)])).toBe(
      'No verdict yet: a level needs 10 tracked hours. The closest is 2 features in flight, with 6.1 h.',
    );
  });

  it('does not compare with one level ready', () => {
    expect(weekVerdict([level(1, 12, 0.5), level(2, 3, 0.9)])).toMatch(/^Only 1 feature in flight has 10 hours/);
  });

  it('compares the best and worst ready levels', () => {
    expect(weekVerdict([level(1, 12, 0.5), level(2, 11, 0.25), level(4, 10, 0.3)])).toBe(
      'You finished most per focus hour with 1 feature in flight: 0.50, against 0.25 with 2.',
    );
  });

  const interval = (n: FlightLevel, estimate: number, low: number, high: number): LevelInterval => ({
    level: n,
    estimate,
    low,
    high,
    days: 3,
  });

  it('says no clear difference when the intervals overlap', () => {
    expect(
      weekVerdict([level(1, 12, 0.5), level(2, 11, 0.25)], 10, [interval(1, 0.5, 0.2, 0.8), interval(2, 0.25, 0.1, 0.4)]),
    ).toBe(
      'No clear difference yet: 1 feature in flight finished 0.50 per focus hour (0.20 to 0.80) and 2 finished 0.25 (0.10 to 0.40), and those ranges overlap. Keep collecting.',
    );
  });

  it('names the better level when the intervals do not overlap', () => {
    expect(
      weekVerdict([level(1, 12, 0.5), level(2, 11, 0.25)], 10, [interval(1, 0.5, 0.4, 0.6), interval(2, 0.25, 0.1, 0.3)]),
    ).toBe(
      'You finished more per focus hour with 1 feature in flight: 0.50 (0.40 to 0.60), against 0.25 (0.10 to 0.30) with 2.',
    );
  });

  it('keeps the 10-hour minimum even with intervals', () => {
    expect(weekVerdict([level(1, 12, 0.5), level(2, 3, 0.1)], 10, [interval(1, 0.5, 0.4, 0.6), interval(2, 0.1, 0, 0.1)])).toMatch(
      /^Only 1 feature in flight has 10 hours/,
    );
  });

  it('treats a missing interval as no clear difference', () => {
    expect(weekVerdict([level(1, 12, 0.5), level(2, 11, 0.25)], 10, [])).toMatch(/^No clear difference yet/);
  });
});
