import { describe, expect, it } from '@jest/globals';

import { type CeilingLevel, concurrencyCeiling, type ConcurrencyOptions } from './concurrency';
import type { TimelineInputs } from './deriveTimeline';
import { addDays } from './metrics';
import type { EventRow, FeatureRow, StageChangeRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: ConcurrencyOptions = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Minutes after local midnight on `day` as an ISO instant. */
function at(minute: number, day = DAY): string {
  return new Date(new Date(`${day}T00:00:00-05:00`).getTime() + minute * MIN).toISOString();
}

function clock(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

const FEATURES: FeatureRow[] = ['f1', 'f2', 'f3', 'f4', 'f5'].map((id) => ({
  id,
  project_id: 'p',
  slug: null,
  stage: 'orchestrating',
  repo_path: REPO,
  branch: `feat/${id}`,
  stage_changed_at: '2026-12-01T00:00:00.000Z',
}));

let n = 0;
function event(session: string, branch: string, minute: number, kind: string, day: string): EventRow {
  return { id: `e${++n}`, kind, session_id: session, repo_path: REPO, branch, occurred_at: at(minute, day) };
}

type Block = {
  day: string;
  /** Agents running side by side. */
  agents: number;
  from: string;
  hours: number;
  /** Minutes each agent sits stopped before he answers; each turn runs 20 minutes. */
  wait: number;
  /** Agents sharing each feature. Default 1. */
  perFeature?: number;
};

/** `agents` sessions, each looping a 20-minute turn and a `wait`-minute stop until the block ends. */
function block({ day, agents, from, hours, wait, perFeature = 1 }: Block): EventRow[] {
  const start = clock(from);
  const end = start + hours * 60;
  const out: EventRow[] = [];
  for (let i = 0; i < agents; i++) {
    const session = `${day}-${from}-s${i}`;
    const branch = `feat/${FEATURES[Math.floor(i / perFeature)].id}`;
    let t = start + i;
    while (t + 20 + wait < end) {
      out.push(event(session, branch, t, 'prompt_submitted', day));
      out.push(event(session, branch, t + 20, 'agent_stopped', day));
      t += 20 + wait;
    }
    out.push(event(session, branch, end - 1, 'session_end', day));
  }
  return out;
}

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: FEATURES, stageChanges: [], testingSessions: [], overrides: [], ...partial };
}

function change(featureId: string, from: string, to: string, hhmm: string, day = DAY): StageChangeRow {
  return { feature_id: featureId, from_stage: from, to_stage: to, changed_at: at(clock(hhmm), day) };
}

const days = (count: number) => Array.from({ length: count }, (_, i) => addDays(DAY, i));
const level = (levels: CeilingLevel[], l: number) => levels.find((x) => x.level === l)!;

/**
 * Per day: 4 hours at each of 1, 2 and 3 features, with the given waits, and
 * `perFeature` agents on each; 3 days give 12 hours a level.
 */
function spanWith(waits: [number, number, number], perFeature = 1): EventRow[] {
  return days(3).flatMap((day) => [
    ...block({ day, agents: perFeature, from: '06:00', hours: 4, wait: waits[0], perFeature }),
    ...block({ day, agents: 2 * perFeature, from: '10:30', hours: 4, wait: waits[1], perFeature }),
    ...block({ day, agents: 3 * perFeature, from: '15:00', hours: 4, wait: waits[2], perFeature }),
  ]);
}

describe('concurrencyCeiling', () => {
  it('measures one agent: blocked time, missed signal, bounce-backs and throughput', () => {
    const events = [
      event('s1', 'feat/f1', clock('09:00'), 'prompt_submitted', DAY),
      event('s1', 'feat/f1', clock('09:30'), 'agent_stopped', DAY),
      event('s1', 'feat/f1', clock('09:40'), 'prompt_submitted', DAY),
      event('s1', 'feat/f1', clock('10:00'), 'agent_stopped', DAY),
      event('s1', 'feat/f1', clock('10:01'), 'prompt_submitted', DAY),
      event('s1', 'feat/f1', clock('10:30'), 'session_end', DAY),
    ];
    const stageChanges = [change('f1', 'testing', 'orchestrating', '10:10'), change('f1', 'testing', 'done', '10:20')];
    const c = concurrencyCeiling([DAY], inputs({ events, stageChanges }), OPTIONS);
    for (const levels of [c.byAgents, c.byFeatures]) {
      expect(level(levels, 1)).toEqual({
        level: 1,
        trackedMs: 90 * MIN,
        blockedPerHour: (11 * MIN) / 1.5,
        missedSignalMinPerHour: 8 / 1.5,
        bounceBacksPerFeature: 1,
        finishedPerAttnHour: 1 / (11 / 60),
        enough: false,
      });
      for (const l of [2, 3, 4]) {
        expect(level(levels, l)).toEqual({
          level: l,
          trackedMs: 0,
          blockedPerHour: null,
          missedSignalMinPerHour: null,
          bounceBacksPerFeature: null,
          finishedPerAttnHour: null,
          enough: false,
        });
      }
    }
    expect(c.ceiling).toBeNull();
  });

  const cases: {
    name: string;
    days: number;
    events: () => EventRow[];
    enough: { agents: boolean[]; features: boolean[] };
    ceiling: ConcurrencyCeilingResult;
  }[] = [
    {
      name: 'too little time at any level still returns values, with no ceiling',
      days: 1,
      events: () => spanWith([10, 3, 10]).filter((e) => (e.occurred_at ?? '') < at(24 * 60)),
      enough: { agents: [false, false, false, false], features: [false, false, false, false] },
      ceiling: null,
    },
    {
      name: 'a clear inflection at 3 agents',
      days: 3,
      events: () => spanWith([10, 3, 10]),
      enough: { agents: [true, true, true, false], features: [true, true, true, false] },
      ceiling: { by: 'agents', level: 3 },
    },
    {
      name: 'no inflection when each agent waits less as more run',
      days: 3,
      events: () => spanWith([10, 3, 2]),
      enough: { agents: [true, true, true, false], features: [true, true, true, false] },
      ceiling: null,
    },
    {
      name: 'agents and features disagree when every agent works on one feature',
      days: 3,
      events: () =>
        days(3).flatMap((day) => [
          ...block({ day, agents: 1, from: '06:00', hours: 4, wait: 10, perFeature: 3 }),
          ...block({ day, agents: 2, from: '10:30', hours: 4, wait: 3, perFeature: 3 }),
          ...block({ day, agents: 3, from: '15:00', hours: 4, wait: 10, perFeature: 3 }),
        ]),
      enough: { agents: [true, true, true, false], features: [true, false, false, false] },
      ceiling: { by: 'agents', level: 3 },
    },
    {
      name: 'falls back to features when the agents levels have no two neighbours with enough data',
      days: 3,
      // Two agents per feature: agents levels 2 and 4+ only, features levels 1, 2 and 3.
      events: () => spanWith([10, 3, 10], 2),
      enough: { agents: [false, true, false, true], features: [true, true, true, false] },
      ceiling: { by: 'features', level: 3 },
    },
  ];
  type ConcurrencyCeilingResult = { by: 'features' | 'agents'; level: 1 | 2 | 3 | 4 } | null;

  it.each(cases)('$name', ({ days: count, events, enough, ceiling }) => {
    const c = concurrencyCeiling(days(count), inputs({ events: events() }), OPTIONS);
    expect(c.byAgents.map((l) => l.enough)).toEqual(enough.agents);
    expect(c.byFeatures.map((l) => l.enough)).toEqual(enough.features);
    for (const l of [...c.byAgents, ...c.byFeatures]) {
      if (l.trackedMs > 0) expect(l.blockedPerHour).not.toBeNull();
    }
    expect(c.ceiling).toEqual(ceiling);
  });

  it('names no ceiling when blocked time rises by the ratio but only by a few minutes an hour', () => {
    // One-minute waits: blocked time and missed signal grow with each agent, but only a little.
    const c = concurrencyCeiling(days(3), inputs({ events: spanWith([1, 1, 1]) }), OPTIONS);
    const [one, two] = [level(c.byAgents, 1), level(c.byAgents, 2)];
    expect(one.enough && two.enough).toBe(true);
    expect(two.blockedPerHour!).toBeGreaterThanOrEqual(1.5 * one.blockedPerHour!);
    expect(two.blockedPerHour! - one.blockedPerHour!).toBeLessThan(5 * MIN);
    expect(two.missedSignalMinPerHour! - one.missedSignalMinPerHour!).toBeLessThan(2);
    expect(c.ceiling).toBeNull();
  });

  it('counts 5 agents as level 4, and a fresh unprompted session as no agent', () => {
    const events = [
      ...block({ day: DAY, agents: 5, from: '09:00', hours: 2, wait: 5 }),
      event('fresh', 'feat/f2', clock('14:00'), 'session_start', DAY),
      event('fresh', 'feat/f2', clock('14:10'), 'session_end', DAY),
      ...block({ day: DAY, agents: 1, from: '14:00', hours: 1, wait: 5 }),
    ];
    const c = concurrencyCeiling([DAY], inputs({ events }), OPTIONS);
    expect(level(c.byAgents, 4).trackedMs).toBeGreaterThan(90 * MIN);
    // The 14:00 hour is level 1 by agents (the fresh session is no signal) ...
    expect(level(c.byAgents, 1).trackedMs).toBeGreaterThanOrEqual(55 * MIN);
    // ... but its first slot has two sessions open by features.
    expect(level(c.byFeatures, 2).trackedMs).toBeGreaterThan(0);
    expect(level(c.byAgents, 4).trackedMs + level(c.byAgents, 1).trackedMs).toBeLessThanOrEqual(3 * HOUR + 10 * MIN);
  });

  it('ignores days after now', () => {
    const c = concurrencyCeiling(days(3), inputs({ events: spanWith([10, 3, 10]) }), {
      ...OPTIONS,
      now: at(24 * 60),
    });
    expect(c.byAgents.map((l) => l.enough)).toEqual([false, false, false, false]);
    expect(level(c.byAgents, 1).trackedMs).toBeGreaterThan(3 * HOUR);
    expect(level(c.byAgents, 1).trackedMs).toBeLessThanOrEqual(4 * HOUR);
  });
});
