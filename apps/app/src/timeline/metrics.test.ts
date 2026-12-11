import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs } from './deriveTimeline';
import { addDays, dayMetrics, type LevelMetrics, type MetricsOptions, weekBounds, weekMetrics } from './metrics';
import type { EventRow, FeatureRow, StageChangeRow, TestingSessionRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const WEEK = '2026-12-07';
const DAY = WEEK;
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: MetricsOptions = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };

/** '09:30' on `day` as an ISO instant. */
function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function feature(id: string, branch: string, stage = 'orchestrating'): FeatureRow {
  return {
    id,
    project_id: 'p',
    slug: null,
    stage,
    repo_path: REPO,
    branch,
    stage_changed_at: '2026-12-01T00:00:00.000Z',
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

function testing(featureId: string, start: string, end: string, day = DAY): TestingSessionRow {
  return { id: `t${++n}`, feature_id: featureId, started_at: at(start, day), ended_at: at(end, day) };
}

function change(featureId: string, from: string, to: string, clock: string, day = DAY): StageChangeRow {
  return { feature_id: featureId, from_stage: from, to_stage: to, changed_at: at(clock, day) };
}

const f1 = feature('f1', 'feat/one');
const f2 = feature('f2', 'feat/two');
const f3 = feature('f3', 'feat/three');
const fd = feature('fd', 'feat/shape', 'discovery');

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return {
    events: [],
    features: [f1, f2, f3, fd],
    stageChanges: [],
    testingSessions: [],
    overrides: [],
    ...partial,
  };
}

const level = (m: { levels: LevelMetrics[] }, label: string) => m.levels.find((l) => l.label === label)!;

describe('dayMetrics', () => {
  it('splits a single-feature morning into waiting, steering and missed signal', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: session('s1', 'feat/one', [
          ['09:00', 'prompt_submitted'],
          ['09:30', 'agent_stopped'],
          ['09:40', 'prompt_submitted'],
          ['10:00', 'agent_stopped'],
          ['10:01', 'prompt_submitted'],
          ['10:30', 'session_end'],
        ]),
      }),
      OPTIONS,
    );
    expect(m.waitingHours * 60).toBeCloseTo(79);
    expect(m.steeringHours * 60).toBeCloseTo(11);
    expect(m.trackedHours).toBeCloseTo(1.5);
    expect(m.focusHours).toBe(0);
    expect(m.waitingShare).toBeCloseTo(79 / 90);
    // 09:30-09:40 is 8 minutes past the 2-minute grace; 10:00-10:01 is within it.
    expect(m.missedSignalMinutes).toBeCloseTo(8);
    expect(level(m, '1').trackedHours).toBeCloseTo(1.5);
    expect(level(m, '2').trackedHours).toBe(0);
  });

  it('does not count a fresh session waiting for its first prompt as a missed signal', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: session('s1', 'feat/one', [
          ['09:00', 'session_start'],
          ['09:10', 'prompt_submitted'],
          ['09:30', 'session_end'],
        ]),
      }),
      OPTIONS,
    );
    expect(m.steeringHours * 60).toBeCloseTo(10);
    expect(m.missedSignalMinutes).toBe(0);
  });

  it('stops counting a missed signal once he is away', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: session('s1', 'feat/one', [
          ['09:00', 'prompt_submitted'],
          ['10:00', 'agent_stopped'],
          ['11:00', 'prompt_submitted'],
          ['11:30', 'session_end'],
        ]),
      }),
      OPTIONS,
    );
    // Present until 10:15 (away threshold), so 10:02-10:15.
    expect(m.missedSignalMinutes).toBeCloseTo(13);
  });

  it('counts a missed signal while he tests another feature, once per ignored agent', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: [
          ...session('s1', 'feat/one', [
            ['09:00', 'prompt_submitted'],
            ['09:20', 'agent_stopped'],
            ['10:00', 'prompt_submitted'],
            ['10:30', 'session_end'],
          ]),
          ...session('s2', 'feat/two', [
            ['09:00', 'prompt_submitted'],
            ['09:20', 'needs_input'],
            ['10:00', 'prompt_submitted'],
            ['10:30', 'session_end'],
          ]),
        ],
        testingSessions: [testing('f3', '09:20', '10:00')],
      }),
      OPTIONS,
    );
    expect(m.testingHours * 60).toBeCloseTo(40);
    expect(m.missedSignalMinutes).toBeCloseTo(2 * 38);
  });

  it('labels slots by features in flight and attributes finished features and bounce-backs', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: [
          // f1 alone 09:00-10:00, then f1 and f2 together 10:00-11:00.
          ...session('s1', 'feat/one', [
            ['09:00', 'prompt_submitted'],
            ['11:00', 'agent_stopped'],
            ['11:00', 'session_end'],
          ]),
          ...session('s2', 'feat/two', [
            ['10:00', 'prompt_submitted'],
            ['11:00', 'agent_stopped'],
            ['11:00', 'session_end'],
          ]),
        ],
        testingSessions: [testing('f1', '11:00', '11:30'), testing('f2', '13:00', '13:20')],
        stageChanges: [
          change('f1', 'orchestrating', 'testing', '11:00'),
          change('f1', 'testing', 'done', '11:30'),
          change('f2', 'orchestrating', 'testing', '13:00'),
          change('f2', 'testing', 'orchestrating', '13:20'),
        ],
      }),
      OPTIONS,
    );
    expect(m.featuresFinished).toBe(1);
    expect(m.bounceBacks).toBe(1);

    const one = level(m, '1');
    const two = level(m, '2');
    // Level 1: 09:00-10:00 waiting on f1, 11:00-11:30 testing f1, 13:00-13:20 testing f2.
    expect(one.trackedHours * 60).toBeCloseTo(110);
    expect(one.testingHours * 60).toBeCloseTo(50);
    expect(two.trackedHours).toBeCloseTo(1);
    // f1's tracked time: 60 + 30 minutes at level 1 and, as the most recently
    // prompted agent wins Waiting, none at level 2 (f2 owns 10:00-11:00).
    expect(one.featuresFinished).toBeCloseTo(1);
    expect(two.featuresFinished).toBeCloseTo(0);
    // The bounce at 13:20 lands just after testing stopped: its slot is 13:15.
    expect(one.bounceBacks).toBe(1);
    expect(one.finishedPerFocusHour).toBeCloseTo(1 / (50 / 60));
    expect(one.hasEnoughData).toBe(false);
    expect(level(m, '3').waitingShare).toBeNull();
  });

  it('counts an Unassigned session as a feature in flight', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: [
          ...session('s1', 'feat/one', [
            ['09:00', 'prompt_submitted'],
            ['10:00', 'session_end'],
          ]),
          ...session('s2', 'scratch', [
            ['09:00', 'prompt_submitted'],
            ['10:00', 'session_end'],
          ]),
          ...session('s3', 'other', [
            ['09:00', 'prompt_submitted'],
            ['10:00', 'session_end'],
          ]),
        ],
      }),
      OPTIONS,
    );
    expect(level(m, '3').trackedHours).toBeCloseTo(1);
  });

  it('puts five or more features in the 4+ level', () => {
    const branches = ['feat/one', 'feat/two', 'feat/three', 'x', 'y'];
    const m = dayMetrics(
      DAY,
      inputs({
        events: branches.flatMap((b, i) =>
          session(`s${i}`, b, [
            ['09:00', 'prompt_submitted'],
            ['09:30', 'session_end'],
          ]),
        ),
      }),
      OPTIONS,
    );
    expect(level(m, '4+').trackedHours).toBeCloseTo(0.5);
  });

  it('counts a feature finished without tracked time at the last tracked slot, else only in the total', () => {
    const tracked = dayMetrics(
      DAY,
      inputs({
        events: session('s1', 'feat/one', [
          ['09:00', 'prompt_submitted'],
          ['09:30', 'session_end'],
        ]),
        stageChanges: [change('f2', 'testing', 'done', '12:00')],
      }),
      OPTIONS,
    );
    expect(tracked.featuresFinished).toBe(1);
    expect(level(tracked, '1').featuresFinished).toBe(1);

    const untracked = dayMetrics(DAY, inputs({ stageChanges: [change('f2', 'testing', 'done', '12:00')] }), OPTIONS);
    expect(untracked.featuresFinished).toBe(1);
    expect(untracked.levels.every((l) => l.featuresFinished === 0)).toBe(true);
    expect(untracked.waitingShare).toBeNull();
  });

  it('counts discovery as focus and honours overrides', () => {
    const m = dayMetrics(
      DAY,
      inputs({
        events: session('s1', 'feat/shape', [
          ['09:00', 'prompt_submitted'],
          ['10:00', 'session_end'],
        ]),
        overrides: [
          {
            id: 'o1',
            kind: 'delete_range',
            session_id: null,
            feature_id: null,
            state: null,
            starts_at: at('09:30'),
            ends_at: at('10:00'),
            created_at: '2026-12-08T00:00:00Z',
          },
        ],
      }),
      OPTIONS,
    );
    expect(m.discoveryHours).toBeCloseTo(0.5);
    expect(m.focusHours).toBeCloseTo(0.5);
  });
});

describe('weekMetrics', () => {
  // Mornings alone on f1: 2 h waiting, then a stop he leaves unanswered while he
  // steps away (15 min steering, then away). Afternoons f1 and f2 together (2 h).
  function fixtureWeek(): TimelineInputs {
    const events: EventRow[] = [];
    const testingSessions: TestingSessionRow[] = [];
    for (let i = 0; i < 5; i++) {
      const day = addDays(WEEK, i);
      events.push(
        ...session(
          `m${i}`,
          'feat/one',
          [
            ['09:00', 'prompt_submitted'],
            ['11:00', 'agent_stopped'],
            ['11:30', 'prompt_submitted'],
            ['11:30', 'session_end'],
          ],
          day,
        ),
        ...session(
          `a${i}`,
          'feat/one',
          [
            ['14:00', 'prompt_submitted'],
            ['16:00', 'session_end'],
          ],
          day,
        ),
        ...session(
          `b${i}`,
          'feat/two',
          [
            ['14:05', 'prompt_submitted'],
            ['16:00', 'session_end'],
          ],
          day,
        ),
      );
    }
    testingSessions.push(testing('f1', '16:00', '17:00', addDays(WEEK, 4)));
    return inputs({
      events,
      testingSessions,
      stageChanges: [change('f1', 'testing', 'done', '17:00', addDays(WEEK, 4))],
    });
  }

  it('adds the days up and gives a verdict only to levels with 10 hours', () => {
    const w = weekMetrics(WEEK, fixtureWeek(), OPTIONS);
    expect(w.days.map((d) => d.day)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    expect(w.trackedHours).toBeCloseTo(5 * 4.25 + 1);
    expect(w.days[5].trackedHours).toBe(0);
    expect(w.featuresFinished).toBe(1);
    // 11:02-11:15 each day: stopped past the grace period while he was still around.
    expect(w.missedSignalMinutes).toBeCloseTo(5 * 13);

    const one = level(w, '1');
    const two = level(w, '2');
    expect(one.trackedHours).toBeCloseTo(5 * 2.25 + 1);
    expect(one.hasEnoughData).toBe(true);
    expect(two.trackedHours).toBeCloseTo(10);
    expect(two.hasEnoughData).toBe(true);
    expect(level(w, '3').hasEnoughData).toBe(false);
    expect(two.waitingShare).toBeCloseTo(1);
    expect(two.featuresWorked).toBe(2);
    expect(one.missedSignalMinutesPerHour).toBeCloseTo((5 * 13) / 12.25);

    // f1 has 12.25 h at level 1 and 14:00-14:05 each day at level 2 (from 14:05
    // Waiting goes to f2, the most recently prompted agent).
    const share = 12.25 / (12.25 + 25 / 60);
    expect(one.featuresFinished).toBeCloseTo(share);
    expect(two.featuresFinished).toBeCloseTo(1 - share);
    expect(one.finishedPerFocusHour).toBeCloseTo(share / 1);
    expect(two.finishedPerFocusHour).toBeNull();
  });

  it('is stricter when verdictMinHours is raised', () => {
    const w = weekMetrics(WEEK, fixtureWeek(), { ...OPTIONS, verdictMinHours: 12 });
    expect(level(w, '1').hasEnoughData).toBe(true);
    expect(level(w, '2').hasEnoughData).toBe(false);
  });

  it('bounds the week for queries', () => {
    const b = weekBounds(WEEK, TZ);
    expect(new Date(b.start).toISOString()).toBe('2026-12-07T05:00:00.000Z');
    expect(new Date(b.end).toISOString()).toBe('2026-12-14T05:00:00.000Z');
  });
});
