import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs, TimelineOptions } from './deriveTimeline';
import { flow } from './flow';
import { addDays } from './metrics';
import type { EventRow, FeatureRow, PrEventRow, PullRequestRow, StageChangeRow, TestingSessionRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07'; // a Monday
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: TimelineOptions = { timeZone: TZ, now: '2027-06-01T00:00:00Z' };
const MIN = 60_000;

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function feature(id: string, stage = 'orchestrating', changedAt = at('00:00', addDays(DAY, -30))): FeatureRow {
  return {
    id,
    project_id: 'p1',
    slug: null,
    stage,
    repo_path: REPO,
    branch: `feat/${id}`,
    stage_changed_at: changedAt,
  };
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
  return {
    feature_id: featureId,
    from_stage: from,
    to_stage: to,
    changed_at: at(clock, day),
  };
}

function testing(id: string, featureId: string, from: string, to: string, day = DAY): TestingSessionRow {
  return {
    id,
    feature_id: featureId,
    started_at: at(from, day),
    ended_at: at(to, day),
  };
}

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return {
    events: [],
    features: [],
    stageChanges: [],
    testingSessions: [],
    overrides: [],
    ...partial,
  };
}

const span = (count: number, from = DAY) => Array.from({ length: count }, (_, d) => addDays(from, d));

describe('flow', () => {
  it('weights work in progress by time over the span', () => {
    const features = [
      feature('a', 'orchestrating'),
      feature('b', 'orchestrating', at('12:00')),
      feature('c', 'idea'),
      { ...feature('d', 'done'), stage_changed_at: at('18:00') },
    ];
    const stageChanges = [change('d', 'idea', 'discovery', '06:00'), change('d', 'discovery', 'done', '18:00')];
    const f = flow([DAY], inputs({ features, stageChanges }), OPTIONS);
    // a all day, b from noon, d 06:00 to 18:00, c never.
    expect(f.wipAvg).toBeCloseTo(1 + 0.5 + 0.5);
  });

  it('stops the span at now', () => {
    const f = flow([DAY, addDays(DAY, 1)], inputs({ features: [feature('a')] }), { timeZone: TZ, now: at('12:00') });
    expect(f.wipAvg).toBeCloseTo(1);
    expect(f.throughputPerWeek).toBe(0);
  });

  it('counts finished features per week', () => {
    const stageChanges = [
      change('a', 'testing', 'done', '10:00'),
      change('b', 'testing', 'done', '10:00', addDays(DAY, 9)),
      change('c', 'testing', 'done', '10:00', addDays(DAY, 20)),
    ];
    const f = flow(
      span(14),
      inputs({
        features: ['a', 'b', 'c'].map((id) => feature(id, 'done')),
        stageChanges,
      }),
      OPTIONS,
    );
    expect(f.throughputPerWeek).toBe(1);
  });

  it('measures human and system flow efficiency over the cycle', () => {
    const events = session('s1', 'feat/a', [
      ['09:00', 'prompt_submitted'],
      ['09:30', 'agent_stopped'],
      ['09:40', 'prompt_submitted'],
      ['10:00', 'agent_stopped'],
      ['10:01', 'prompt_submitted'],
      ['10:30', 'session_end'],
    ]);
    const stageChanges = [change('a', 'idea', 'orchestrating', '09:00'), change('a', 'orchestrating', 'done', '11:00')];
    const f = flow([DAY], inputs({ events, features: [feature('a', 'done')], stageChanges }), OPTIONS);
    // 11 minutes of steering, 79 of agent work, in a 120 minute cycle.
    expect(f.humanFlowEff).toBeCloseTo(11 / 120);
    expect(f.systemFlowEff).toBeCloseTo(90 / 120);
  });

  it('follows a cycle that started before the span', () => {
    const before = addDays(DAY, -3);
    const events = [
      ...session(
        's1',
        'feat/a',
        [
          ['09:00', 'prompt_submitted'],
          ['10:00', 'session_end'],
        ],
        before,
      ),
      ...session('s2', 'feat/a', [
        ['09:00', 'prompt_submitted'],
        ['10:00', 'session_end'],
      ]),
    ];
    const stageChanges = [
      change('a', 'idea', 'orchestrating', '00:00', before),
      change('a', 'orchestrating', 'done', '00:00', addDays(DAY, 1)),
    ];
    const f = flow([DAY], inputs({ events, features: [feature('a', 'done')], stageChanges }), OPTIONS);
    expect(f.throughputPerWeek).toBe(0); // done the next day, outside the span
    const g = flow([addDays(DAY, 1)], inputs({ events, features: [feature('a', 'done')], stageChanges }), OPTIONS);
    expect(g.systemFlowEff).toBeCloseTo(120 / (4 * 24 * 60));
    expect(g.humanFlowEff).toBe(0);
  });

  it('reports bounce-backs and untested work on finished features', () => {
    const stageChanges = [
      change('a', 'idea', 'orchestrating', '08:00'),
      change('a', 'orchestrating', 'testing', '09:00'),
      change('a', 'testing', 'orchestrating', '09:30'),
      change('a', 'orchestrating', 'testing', '10:00'),
      change('a', 'testing', 'done', '11:00'),
      change('b', 'idea', 'orchestrating', '08:00'),
      change('b', 'orchestrating', 'done', '12:00'),
      // c bounced but is not finished.
      change('c', 'orchestrating', 'testing', '09:00'),
      change('c', 'testing', 'orchestrating', '09:30'),
    ];
    const features = [feature('a', 'done'), feature('b', 'done'), feature('c')];
    const testingSessions = [testing('t1', 'a', '09:00', '09:30'), testing('t2', 'c', '09:00', '09:30')];
    const f = flow([DAY], inputs({ features, stageChanges, testingSessions }), OPTIONS);
    expect(f.bounceBackRate).toBe(0.5);
    expect(f.untestedShare).toBe(0.5);
    expect(f.humanFlowEff).toBe(0);
    expect(f.finished).toBe(2);
    expect(f.cycles).toBe(2);
  });

  it('counts a finished feature with no cycle start as finished but not as a cycle', () => {
    const stageChanges = [change('a', 'idea', 'orchestrating', '08:00'), change('a', 'orchestrating', 'done', '11:00')];
    // b's only move is its Done: no start, so no efficiency.
    stageChanges.push(change('b', 'testing', 'done', '12:00'));
    const features = [feature('a', 'done'), feature('b', 'done')];
    const f = flow([DAY], inputs({ features, stageChanges }), OPTIONS);
    expect(f.finished).toBe(2);
    expect(f.cycles).toBe(1);
  });

  it('returns nulls for ratios over a span with nothing finished', () => {
    const f = flow(span(7), inputs({ features: [feature('a')] }), OPTIONS);
    expect(f).toEqual({
      finished: 0,
      cycles: 0,
      wipAvg: 1,
      throughputPerWeek: 0,
      humanFlowEff: null,
      systemFlowEff: null,
      bounceBackRate: null,
      untestedShare: null,
      reviewQueue: [],
      reviewQueueDays: 0,
      reviewQueueGrowing: null,
    });
  });

  it('is empty for an empty span', () => {
    const f = flow([], inputs({}), OPTIONS);
    expect(f.wipAvg).toBeNull();
    expect(f.throughputPerWeek).toBeNull();
  });
});

/** A day on which `waiting` agents ask for input before 09:00, and he tests 09:00-11:00. */
function queueDay(day: string, waiting: number): Partial<TimelineInputs> {
  const events: EventRow[] = [];
  for (let i = 0; i < waiting; i++) {
    events.push(
      ...session(
        `${day}-s${i}`,
        `feat/w${i}`,
        [
          ['08:50', 'prompt_submitted'],
          ['08:55', 'needs_input'],
        ],
        day,
      ),
    );
  }
  return {
    events,
    testingSessions: [testing(`${day}-t`, 'tester', '09:00', '11:00', day)],
  };
}

function queueInputs(days: string[], depths: number[], extra: Partial<TimelineInputs> = {}): TimelineInputs {
  const parts = days.map((d, i) => queueDay(d, depths[i]));
  const features = [feature('tester'), ...Array.from({ length: 4 }, (_, i) => feature(`w${i}`))];
  return inputs({
    events: parts.flatMap((p) => p.events ?? []),
    testingSessions: parts.flatMap((p) => p.testingSessions ?? []),
    features,
    ...extra,
    ...(extra.features ? { features: [...features, ...extra.features] } : {}),
  });
}

describe('flow review queue', () => {
  it('samples hourly while present and keeps the deepest and oldest per day', () => {
    const f = flow([DAY], queueInputs([DAY], [2]), OPTIONS);
    // Present 08:50-11:00: samples at 08:50 (agents working), 09:50 and 10:50.
    expect(f.reviewQueue).toEqual([{ day: DAY, maxDepth: 2, oldestMs: 115 * MIN }]);
  });

  it('leaves out days with no presence', () => {
    const days = span(3);
    const f = flow(days, queueInputs([DAY, days[2]], [1, 1]), OPTIONS);
    expect(f.reviewQueue.map((d) => d.day)).toEqual([DAY, days[2]]);
    expect(f.reviewQueueGrowing).toBeNull(); // under 3 sampled days
  });

  it('sees a growing queue', () => {
    const days = span(9);
    const f = flow(days, queueInputs(days, [1, 1, 1, 2, 2, 2, 3, 3, 3]), OPTIONS);
    expect(f.reviewQueue.map((d) => d.maxDepth)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3]);
    expect(f.reviewQueueGrowing).toBe(true);
  });

  it('sees a steady queue', () => {
    const days = span(9);
    const f = flow(days, queueInputs(days, [2, 3, 2, 2, 2, 3, 2, 2, 3]), OPTIONS);
    expect(f.reviewQueueGrowing).toBe(false);
  });

  it('replays stages, pull requests and views as they were at each sample', () => {
    const [d1, d2, d3] = span(3);
    const pr: PullRequestRow = {
      id: 'pr1',
      project_id: 'p1',
      number: 7,
      url: 'https://example.test/pr/7',
      title: 'Seven',
      head_branch: 'feat/pr',
      state: 'merged',
      is_draft: 0,
      created_at: at('07:00', d1),
      merged_at: at('07:00', d2),
    };
    const prEvents: PrEventRow[] = [
      {
        id: 'pe1',
        pull_request_id: 'pr1',
        kind: 'checks_passed',
        occurred_at: at('07:30', d1),
      },
    ];
    const extra: Partial<TimelineInputs> = {
      features: [feature('t', 'testing', at('08:00', d3))],
      stageChanges: [change('t', 'orchestrating', 'testing', '08:00', d3)],
      pullRequests: [pr],
      prEvents,
      // Day 2's agent was looked at after it asked; day 3's view is later than day 3's samples.
      featureViews: [{ id: 'w0', seen_at: at('08:58', d2) }],
    };
    const f = flow([d1, d2, d3], queueInputs([d1, d2, d3], [1, 1, 1], extra), OPTIONS);
    // Day 1: the agent and the PR. Day 2: PR merged, agent seen. Day 3: agent and the feature in testing.
    expect(f.reviewQueue.map((d) => d.maxDepth)).toEqual([2, 0, 2]);
    expect(f.reviewQueue[0].oldestMs).toBe(10 * 60 * MIN + 50 * MIN - 7.5 * 60 * MIN); // PR since 07:30, sample 10:50
  });

  it('samples 12 weeks in under 200 ms (1 s on CI runners)', () => {
    // Weekdays with three features started and finished each, about three times real use.
    const days = span(84);
    const events: EventRow[] = [];
    const testingSessions: TestingSessionRow[] = [];
    const stageChanges: StageChangeRow[] = [];
    const features: FeatureRow[] = [];
    days.forEach((day, d) => {
      const weekday = d % 7 < 5;
      if (!weekday) return;
      for (let s = 0; s < 3; s++) {
        const id = `f${d}-${s}`;
        features.push(feature(id, 'done'));
        stageChanges.push(
          change(id, 'idea', 'orchestrating', '09:00', day),
          change(id, 'testing', 'done', '17:00', day),
        );
        const h = 9 + s * 2;
        const clock = (hour: number, minute: number) =>
          `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
        events.push(
          ...session(
            `${id}-s`,
            `feat/${id}`,
            [
              [clock(h, 0), 'session_start'],
              [clock(h, 1), 'prompt_submitted'],
              [clock(h, 20), 'agent_active'],
              [clock(h, 40), 'needs_input'],
              [clock(h, 50), 'prompt_submitted'],
              [clock(h + 1, 30), 'agent_stopped'],
              [clock(h + 1, 45), 'prompt_submitted'],
              [clock(h + 2, 30), 'agent_stopped'],
            ],
            day,
          ),
        );
      }
      testingSessions.push(testing(`t${d}`, `f${d}-0`, '15:00', '16:30', day));
    });
    const all = inputs({ events, features, stageChanges, testingSessions });
    flow(days.slice(0, 7), all, OPTIONS); // warm up
    // Best of three, so a busy test runner (other suites share the CPU) does not fail it.
    let f = flow([], all, OPTIONS);
    let elapsed = Infinity;
    for (let run = 0; run < 3; run++) {
      const started = performance.now();
      f = flow(days, all, OPTIONS);
      elapsed = Math.min(elapsed, performance.now() - started);
    }
    expect(f.reviewQueue.length).toBe(60);
    expect(f.reviewQueueDays).toBe(60);
    expect(f.finished).toBe(180);
    expect(f.cycles).toBe(180);
    expect(f.throughputPerWeek).toBe(15);
    // CI runners are slower and share CPU; the CI bound only catches a blow-up, not drift.
    expect(elapsed).toBeLessThan(process.env.CI ? 1000 : 200);
  });
});
