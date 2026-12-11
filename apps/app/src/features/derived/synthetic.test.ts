import { describe, expect, it } from '@jest/globals';

import { dayView, weekMetrics } from '@/timeline';

import { SYNTHETIC, syntheticDay, syntheticWeekDays } from './synthetic';

const TZ = 'America/Bogota';
const OPTIONS = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };

function inputs(rows: ReturnType<typeof syntheticDay>[]) {
  let n = 0;
  return {
    events: rows.flatMap((r) =>
      r.events.map((e) => ({ id: `e${++n}`, repo_path: SYNTHETIC.repoPath, ...e })),
    ),
    features: rows.flatMap((r) =>
      r.features.map((f) => ({ ...f, project_id: 'p', repo_path: SYNTHETIC.repoPath })),
    ),
    stageChanges: rows.flatMap((r) => r.stageChanges),
    testingSessions: rows.flatMap((r) => r.testingSessions.map((t) => ({ id: `t${++n}`, ...t }))),
    overrides: [],
  };
}

describe('synthetic data', () => {
  it('makes a full day with every state, an Unassigned session and finished features', () => {
    const rows = syntheticDay('2026-12-08', 2, TZ);
    expect(rows.features).toHaveLength(2);
    expect(rows.features.every((f) => f.stage === 'done')).toBe(true);
    const view = dayView('2026-12-08', inputs([rows]), OPTIONS);
    const states = new Set(view.stretches.map((s) => s.state));
    for (const s of ['discovery', 'testing', 'steering', 'waiting', 'away']) expect(states).toContain(s);
    expect(view.sessions.some((s) => s.featureId === null)).toBe(true);
    expect(view.metrics.featuresFinished).toBe(2);
    expect(view.metrics.bounceBacks).toBe(1);
    expect(view.metrics.trackedHours).toBeGreaterThan(5);
  });

  it('is the same every time', () => {
    expect(syntheticDay('2026-12-08', 3, TZ)).toEqual(syntheticDay('2026-12-08', 3, TZ));
  });

  it('a synthetic week gives a verdict at one level at least', () => {
    const week = syntheticWeekDays('2026-12-07').map(({ day, agents }) => syntheticDay(day, agents, TZ));
    const m = weekMetrics('2026-12-07', inputs(week), OPTIONS);
    expect(m.featuresFinished).toBe(9);
    expect(m.levels.some((l) => l.hasEnoughData)).toBe(true);
  });
});
