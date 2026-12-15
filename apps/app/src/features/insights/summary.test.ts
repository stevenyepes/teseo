import { describe, expect, it } from '@jest/globals';

import type { Insights } from '@/timeline';

import { blockedSummary, formatDays, formatTimes } from './summary';

const HOUR = 3_600_000;
const MIN = 60_000;

function insights(trackedMs: number, blocked: Partial<Insights['blocked']> = {}): Insights {
  return {
    byDay: [],
    trackedMs,
    attentionMs: 0,
    blocked: { totalMs: 0, waits: 0, answered: 0, medianMs: null, p90Ms: null, peak: 0, ...blocked },
    agentRunMs: 0,
    leverage: null,
    switching: { switches: 0, perTrackedHour: null, focusBlocks: 0, longestBlockMs: 0 },
    projects: [],
    flow: { finished: 0, cycles: 0, cycleMedianMs: null, cycleP80Ms: null, stalled: [] },
  };
}

describe('blockedSummary', () => {
  it('says nothing was tracked', () => {
    expect(blockedSummary(insights(0))).toBe('Nothing tracked in this span yet.');
  });

  it('gives no reading under 10 tracked hours', () => {
    expect(blockedSummary(insights(4.25 * HOUR, { totalMs: HOUR }))).toBe(
      'No reading yet: 4.3 of 10 tracked hours. The numbers below are what there is so far.',
    );
  });

  it('names blocked time without an answer time when few hand-backs were answered', () => {
    expect(blockedSummary(insights(20 * HOUR, { totalMs: 2 * HOUR, answered: 4, medianMs: MIN, p90Ms: MIN }))).toBe(
      'Agents sat stopped on you for 2h, 10% as much as your tracked time.',
    );
  });

  it('adds the usual and slow answer times with enough hand-backs', () => {
    expect(
      blockedSummary(insights(20 * HOUR, { totalMs: 90 * MIN, answered: 12, medianMs: 3 * MIN, p90Ms: 25 * MIN })),
    ).toBe(
      'Agents sat stopped on you for 1h 30m, 8% as much as your tracked time. You usually answer in 3m, and 9 in 10 times within 25m.',
    );
  });

  it('says so when no agent was left waiting', () => {
    expect(blockedSummary(insights(12 * HOUR))).toBe('No agent sat stopped on you while you were at work.');
  });
});

describe('formats', () => {
  it('formats ratios and days', () => {
    expect(formatTimes(null)).toBe('–');
    expect(formatTimes(2.44)).toBe('×2.4');
    expect(formatDays(null)).toBe('–');
    expect(formatDays(6 * 24 * HOUR)).toBe('6 d');
    expect(formatDays(10 * HOUR)).toBe('0.4 d');
    expect(formatDays(12.4 * 24 * HOUR)).toBe('12 d');
  });
});
