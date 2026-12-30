import { describe, expect, it } from '@jest/globals';

import type { DayMap, MapLane } from '@/timeline';

import { laneLabel, mapAxis, mapSummary } from './day-map-rows';

const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m).getTime();
const lane = (partial: Partial<MapLane>): MapLane => ({ featureId: 'a', running: [], needed: [], attention: [], ...partial });

describe('mapAxis', () => {
  it('covers whole hours and labels every hour when they fit', () => {
    const axis = mapAxis({ lanes: [lane({ running: [{ start: at(9, 20), end: at(11, 5) }] })] }, 6);
    expect(axis).toEqual({ start: at(9), end: at(12), ticks: [at(9), at(10), at(11), at(12)] });
  });

  it('labels fewer hours on a long day or a narrow screen', () => {
    const { ticks } = mapAxis({ lanes: [lane({ needed: [{ start: at(9), end: at(18) }] })] }, 4);
    expect(ticks).toEqual([at(9), at(12), at(15), at(18)]);
  });
});

describe('words', () => {
  const map: DayMap = {
    lanes: [lane({ running: [{ start: at(9), end: at(10) }], needed: [{ start: at(10), end: at(12, 30) }] })],
    thread: [],
    peak: 3,
    parallelMs: 90 * 60_000,
    longestWait: { start: at(10), end: at(12, 30), lane: 0 },
  };

  it('says what ran side by side and what waited longest', () => {
    const text = mapSummary(map, () => 'Login flow');
    expect(text).toContain('side by side for 1 h 30 min, on up to 3 features at once.');
    expect(text).toContain('Login flow waited longest: 2 h 30 min from ');
    expect(mapSummary({ ...map, peak: 1, longestWait: null }, () => '')).toBe('Agents worked on one feature at a time.');
    expect(mapSummary({ ...map, peak: 0, longestWait: null }, () => '')).toBe('');
  });

  it('reads a lane out with only what it has', () => {
    expect(laneLabel(map.lanes[0], 'Login flow')).toBe('Login flow, agents working 1 h, waiting on you 2 h 30 min');
  });
});
