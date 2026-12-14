import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs } from './deriveTimeline';
import { insights, type InsightsOptions } from './insights';
import { addDays, dayMetrics } from './metrics';
import type { EventRow, FeatureRow, StageChangeRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: InsightsOptions = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };
const MIN = 60_000;

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function feature(id: string, branch: string, project: string, stage = 'orchestrating'): FeatureRow {
  return { id, project_id: project, slug: null, stage, repo_path: REPO, branch, stage_changed_at: at('08:00') };
}

let n = 0;
function session(id: string, branch: string, steps: [string, string][], day = DAY): EventRow[] {
  return steps.map(([clock, kind]) => ({
    id: `e${++n}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch,
    occurred_at: at(clock, day),
  }));
}

function change(featureId: string, from: string, to: string, clock: string, day = DAY): StageChangeRow {
  return { feature_id: featureId, from_stage: from, to_stage: to, changed_at: at(clock, day) };
}

const f1 = feature('f1', 'feat/one', 'p1');
const f2 = feature('f2', 'feat/two', 'p2');

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: [f1, f2], stageChanges: [], testingSessions: [], overrides: [], ...partial };
}

const MORNING: [string, string][] = [
  ['09:00', 'prompt_submitted'],
  ['09:30', 'agent_stopped'],
  ['09:40', 'prompt_submitted'],
  ['10:00', 'agent_stopped'],
  ['10:01', 'prompt_submitted'],
  ['10:30', 'session_end'],
];

describe('insights', () => {
  it('measures blocked agent time, hand-backs and leverage for one agent', () => {
    const i = insights([DAY], inputs({ events: session('s1', 'feat/one', MORNING) }), OPTIONS);
    expect(i.trackedMs).toBe(90 * MIN);
    expect(i.attentionMs).toBe(11 * MIN);
    expect(i.blocked).toEqual({ totalMs: 11 * MIN, waits: 2, answered: 2, medianMs: 1 * MIN, p90Ms: 10 * MIN, peak: 1 });
    expect(i.agentRunMs).toBe(79 * MIN);
    expect(i.leverage).toBeCloseTo(79 / 11);
    expect(i.switching).toEqual({ switches: 0, perTrackedHour: 0, focusBlocks: 1, longestBlockMs: 90 * MIN });
    expect(i.projects).toEqual([{ projectId: 'p1', attentionMs: 11 * MIN, blockedMs: 11 * MIN, agentRunMs: 79 * MIN }]);
  });

  it('does not count a fresh session waiting for its first prompt as blocked', () => {
    const events = session('s1', 'feat/one', [
      ['09:00', 'session_start'],
      ['09:10', 'prompt_submitted'],
      ['09:30', 'session_end'],
    ]);
    const i = insights([DAY], inputs({ events }), OPTIONS);
    expect(i.blocked.totalMs).toBe(0);
    expect(i.blocked.waits).toBe(0);
    expect(i.blocked.medianMs).toBeNull();
  });

  it('stops counting blocked time once he is away, but keeps the full answer time', () => {
    const events = session('s1', 'feat/one', [
      ['09:00', 'prompt_submitted'],
      ['10:00', 'agent_stopped'],
      ['11:00', 'prompt_submitted'],
      ['11:30', 'session_end'],
    ]);
    const i = insights([DAY], inputs({ events }), OPTIONS);
    expect(i.blocked.totalMs).toBe(15 * MIN);
    expect(i.blocked.answered).toBe(1);
    expect(i.blocked.medianMs).toBe(60 * MIN);
  });

  it('leaves a hand-back unanswered when the session goes quiet', () => {
    const events = session('s1', 'feat/one', [
      ['09:00', 'prompt_submitted'],
      ['10:00', 'agent_stopped'],
      ['15:00', 'prompt_submitted'],
      ['15:10', 'session_end'],
    ]);
    const i = insights([DAY], inputs({ events }), OPTIONS);
    expect(i.blocked.waits).toBe(1);
    expect(i.blocked.answered).toBe(0);
    expect(i.blocked.medianMs).toBeNull();
  });

  it('counts two blocked agents twice, splits by project and counts switches', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['09:00', 'prompt_submitted'],
        ['09:20', 'agent_stopped'],
        ['10:00', 'prompt_submitted'],
        ['10:30', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['09:05', 'prompt_submitted'],
        ['09:25', 'agent_stopped'],
        ['09:30', 'prompt_submitted'],
        ['10:30', 'session_end'],
      ]),
    ];
    const i = insights([DAY], inputs({ events }), OPTIONS);
    // s1 waits 09:20-10:00 (s2 keeps the time tracked), s2 waits 09:25-09:30.
    expect(i.blocked.totalMs).toBe(45 * MIN);
    expect(i.blocked.peak).toBe(2);
    expect(i.blocked.waits).toBe(2);
    const byProject = new Map(i.projects.map((p) => [p.projectId, p]));
    expect(byProject.get('p1')?.blockedMs).toBe(40 * MIN);
    expect(byProject.get('p2')?.blockedMs).toBe(5 * MIN);
    expect(byProject.get('p1')?.agentRunMs).toBe(50 * MIN);
    expect(byProject.get('p2')?.agentRunMs).toBe(80 * MIN);
    expect(i.agentRunMs).toBe(130 * MIN);
    expect(i.switching.switches).toBeGreaterThanOrEqual(2);
    expect(i.switching.perTrackedHour).toBeCloseTo(i.switching.switches / 1.5);
  });

  it('agrees with the day metrics on each day of a longer span', () => {
    const second = addDays(DAY, 8);
    const events = [...session('s1', 'feat/one', MORNING), ...session('s3', 'feat/two', MORNING, second)];
    const days = Array.from({ length: 14 }, (_, d) => addDays(DAY, d));
    const all = inputs({ events });
    const i = insights(days, all, OPTIONS);
    expect(i.byDay).toHaveLength(14);
    for (const row of i.byDay) {
      expect(row.trackedMs / 3_600_000).toBeCloseTo(dayMetrics(row.day, all, OPTIONS).trackedHours);
    }
    expect(i.byDay.filter((d) => d.trackedMs > 0).map((d) => d.day)).toEqual([DAY, second]);
    expect(i.blocked.waits).toBe(4);
    expect(i.switching.switches).toBe(0);
  });

  it('skips days after now', () => {
    const i = insights([DAY, addDays(DAY, 1)], inputs({ events: session('s1', 'feat/one', MORNING) }), {
      timeZone: TZ,
      now: at('09:35'),
    });
    expect(i.byDay[1].trackedMs).toBe(0);
    expect(i.trackedMs).toBe(35 * MIN);
    expect(i.agentRunMs).toBe(30 * MIN);
  });

  it('reports finished features, cycle time and stalled work', () => {
    const start = addDays(DAY, -6);
    const done = { ...f1, stage: 'done' };
    const quiet = { ...f2, stage_changed_at: at('10:00', addDays(DAY, -10)) };
    const stageChanges = [
      change('f1', 'idea', 'orchestrating', '10:00', start),
      change('f1', 'orchestrating', 'testing', '09:00'),
      change('f1', 'testing', 'done', '10:00'),
    ];
    const days = Array.from({ length: 7 }, (_, d) => addDays(DAY, d));
    const i = insights(days, inputs({ features: [done, quiet], stageChanges }), OPTIONS);
    expect(i.flow.finished).toBe(1);
    expect(i.flow.cycles).toBe(1);
    expect(i.flow.cycleMedianMs).toBe(6 * 24 * 60 * MIN);
    expect(i.byDay[0].finished).toBe(1);
    expect(i.flow.stalled.map((s) => s.featureId)).toEqual(['f2']);
  });

  it('is empty with nothing tracked', () => {
    const i = insights([DAY], inputs({}), OPTIONS);
    expect(i.trackedMs).toBe(0);
    expect(i.leverage).toBeNull();
    expect(i.switching.perTrackedHour).toBeNull();
    expect(i.projects).toEqual([]);
  });
});
