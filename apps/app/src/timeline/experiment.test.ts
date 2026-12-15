import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs } from './deriveTimeline';
import {
  admissible,
  type Condition,
  experimentResult,
  type ExperimentOptions,
  mulberry32,
  permutationPValue,
  planDays,
} from './experiment';
import type {
  DayRatingRow,
  EventRow,
  ExperimentDayRow,
  ExperimentRow,
  FeatureRow,
  StageChangeRow,
  TestingSessionRow,
} from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: ExperimentOptions = {
  timeZone: TZ,
  now: '2027-01-01T00:00:00Z',
};
const EXPERIMENT: ExperimentRow = {
  id: 'x1',
  started_on: '2026-11-02',
  ended_on: null,
};
const MIN = 60_000;

function at(day: string, hhmm: string): string {
  return new Date(`${day}T${hhmm}:00-05:00`).toISOString();
}

function plus(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * MIN).toISOString();
}

const FEATURES: FeatureRow[] = ['f1', 'f2', 'f3'].map((id) => ({
  id,
  project_id: 'p',
  slug: id,
  stage: 'orchestrating',
  repo_path: REPO,
  branch: `feat/${id}`,
  stage_changed_at: '2026-10-01T00:00:00.000Z',
}));

const FORWARD_MOVES: [string, string][] = [
  ['discovery', 'orchestrating'],
  ['orchestrating', 'testing'],
  ['testing', 'done'],
];

type Spec = {
  day: string;
  condition: Condition;
  /** Forward stage moves that day. */
  progress: number;
  /** Testing hours on f1 from 09:00. Default 3. */
  hours?: number;
  /** Whether the day sticks to its condition. Default true. */
  complies?: boolean;
  rating?: number;
};

let n = 0;
/** Testing on f1, plus an agent working on f2 the whole time when the day should have two features in flight. */
function build(specs: Spec[]): {
  inputs: TimelineInputs;
  rows: ExperimentDayRow[];
} {
  const events: EventRow[] = [];
  const testingSessions: TestingSessionRow[] = [];
  const stageChanges: StageChangeRow[] = [];
  const rows: ExperimentDayRow[] = [];
  const dayRatings: DayRatingRow[] = [];
  for (const { day, condition, progress, hours = 3, complies = true, rating } of specs) {
    const start = at(day, '09:00');
    const minutes = hours * 60;
    testingSessions.push({
      id: `t${++n}`,
      feature_id: 'f1',
      started_at: start,
      ended_at: plus(start, minutes),
    });
    const second = (condition === 'multi') === complies;
    if (second) {
      const session = `s-${day}`;
      const event = (minute: number, kind: string): EventRow => ({
        id: `e${++n}`,
        kind,
        session_id: session,
        repo_path: REPO,
        branch: 'feat/f2',
        occurred_at: plus(start, minute),
      });
      for (let m = 0; m < minutes - 1; m += 10) events.push(event(m, 'prompt_submitted'));
      events.push(event(minutes - 1, 'session_end'));
    }
    for (let i = 0; i < progress; i++) {
      const [from, to] = FORWARD_MOVES[i % FORWARD_MOVES.length];
      stageChanges.push({
        feature_id: 'f3',
        from_stage: from,
        to_stage: to,
        changed_at: plus(start, 30 + i),
      });
    }
    rows.push({
      id: `d${++n}`,
      experiment_id: EXPERIMENT.id,
      day,
      condition,
      assigned_at: plus(at(day, '00:00'), -60),
    });
    if (rating !== undefined) dayRatings.push({ id: `r${++n}`, day, rating });
  }
  return {
    inputs: {
      events,
      features: FEATURES,
      stageChanges,
      testingSessions,
      overrides: [],
      dayRatings,
    },
    rows,
  };
}

/** A balanced plan of working days from 2026-11-02. */
function plan(count: number, seed = 7) {
  return planDays('2026-11-02', count, mulberry32(seed));
}

function isWeekend(day: string): boolean {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

describe('planDays', () => {
  it('keeps its rules over many seeds and lengths', () => {
    for (let seed = 1; seed <= 300; seed++) {
      for (const count of [1, 2, 3, 5, 10, 20, 21, 40]) {
        const days = planDays('2026-12-14', count, mulberry32(seed));
        expect(days).toHaveLength(count);
        const conditions = days.map((d) => d.condition);
        expect(admissible(conditions)).toBe(true);
        const multi = conditions.filter((c) => c === 'multi').length;
        expect(Math.abs(multi - (count - multi))).toBeLessThanOrEqual(1);
        expect(days.some((d) => isWeekend(d.day))).toBe(false);
        expect(days[0].day).toBe('2026-12-14');
        for (let i = 1; i < days.length; i++) expect(days[i].day > days[i - 1].day).toBe(true);
      }
    }
  });

  it('is deterministic for a given random source and varies across seeds', () => {
    expect(planDays('2026-12-14', 20, mulberry32(3))).toEqual(planDays('2026-12-14', 20, mulberry32(3)));
    const distinct = new Set(
      Array.from({ length: 50 }, (_, s) =>
        planDays('2026-12-14', 20, mulberry32(s))
          .map((d) => d.condition[0])
          .join(''),
      ),
    );
    expect(distinct.size).toBeGreaterThan(40);
  });

  it('skips weekends unless asked, and starts from a weekend day only when allowed', () => {
    expect(planDays('2026-12-19', 3, mulberry32(1)).map((d) => d.day)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
    ]);
    expect(planDays('2026-12-19', 3, mulberry32(1), { weekends: true }).map((d) => d.day)).toEqual([
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
    ]);
  });

  it('continues a running plan without three in a row across the joint', () => {
    for (let seed = 1; seed <= 200; seed++) {
      for (const after of [
        ['multi', 'multi'],
        ['single', 'single'],
        ['single', 'multi'],
      ] as Condition[][]) {
        const next = planDays('2026-12-14', 4, mulberry32(seed), { after });
        expect(admissible([...after, ...next.map((d) => d.condition)])).toBe(true);
      }
    }
  });

  it('returns nothing for no days', () => {
    expect(planDays('2026-12-14', 0, mulberry32(1))).toEqual([]);
  });
});

describe('permutationPValue', () => {
  it('matches brute force over every admissible assignment', () => {
    const random = mulberry32(11);
    const values = Array.from({ length: 10 }, () => random());
    const observed: Condition[] = [
      'single',
      'multi',
      'multi',
      'single',
      'multi',
      'single',
      'single',
      'multi',
      'multi',
      'single',
    ];
    const k = 5;
    const stat = (cs: Condition[]) => {
      const m = values.filter((_, i) => cs[i] === 'multi');
      const s = values.filter((_, i) => cs[i] === 'single');
      return Math.abs(m.reduce((a, b) => a + b, 0) / m.length - s.reduce((a, b) => a + b, 0) / s.length);
    };
    let total = 0;
    let hits = 0;
    for (let mask = 0; mask < 1 << 10; mask++) {
      const cs = Array.from({ length: 10 }, (_, i) => ((mask >> i) & 1 ? 'multi' : 'single') as Condition);
      if (cs.filter((c) => c === 'multi').length !== k || !admissible(cs)) continue;
      total += 1;
      if (stat(cs) >= stat(observed) - 1e-12) hits += 1;
    }
    expect(permutationPValue(observed, values)).toBeCloseTo(hits / total, 12);
  });

  it('gives the same answer on the exact and sampled paths', () => {
    const random = mulberry32(5);
    const conditions = plan(18).map((d) => d.condition);
    for (const shift of [0, 0.2, 0.5]) {
      const values = conditions.map((c) => random() + (c === 'multi' ? shift : 0));
      const exact = permutationPValue(conditions, values) as number;
      const sampled = permutationPValue(conditions, values, {
        exactLimit: 0,
        seed: 3,
      }) as number;
      expect(Math.abs(exact - sampled)).toBeLessThan(0.01);
    }
  });

  it('samples, seeded, when there are too many assignments to enumerate', () => {
    const conditions = plan(60).map((d) => d.condition);
    const values = conditions.map((c, i) => (c === 'multi' ? 1 : 0) + (i % 7) / 7);
    const p = permutationPValue(conditions, values) as number;
    expect(p).toBeCloseTo(1 / 20_001, 8);
    expect(permutationPValue(conditions, values, { seed: 2 })).toBe(p);
  });

  it('needs both conditions', () => {
    expect(permutationPValue(['single', 'single'], [1, 2])).toBeNull();
  });
});

describe('experimentResult', () => {
  it('measures each day', () => {
    const { inputs, rows } = build([
      { day: '2026-11-02', condition: 'single', progress: 2, rating: 4 },
      { day: '2026-11-03', condition: 'multi', progress: 1, hours: 2 },
      { day: '2026-11-04', condition: 'multi', progress: 3, hours: 0.5 },
    ]);
    const r = experimentResult(EXPERIMENT, rows, inputs, OPTIONS);
    expect(r.days.map(({ blockedPerHour: _, ...d }) => d)).toEqual([
      {
        day: '2026-11-02',
        condition: 'single',
        attnMs: 180 * MIN,
        progress: 2,
        y: 2.5 / 3,
        compliance: 1,
        rating: 4,
        valid: true,
      },
      {
        day: '2026-11-03',
        condition: 'multi',
        attnMs: 120 * MIN,
        progress: 1,
        y: 1.5 / 2,
        compliance: 1,
        rating: null,
        valid: true,
      },
      {
        day: '2026-11-04',
        condition: 'multi',
        attnMs: 30 * MIN,
        progress: 3,
        y: null,
        compliance: 1,
        rating: null,
        valid: false,
      },
    ]);
    expect(r.days[0].blockedPerHour).toBe(0);
    expect(r.nSingle).toBe(1);
    expect(r.nMulti).toBe(1);
    expect(r.ratio).toBeCloseTo(0.75 / (2.5 / 3), 12);
    expect(r.verdict).toBe('not_enough');
  });

  it('finds a known effect', () => {
    const specs = plan(24).map(({ day, condition }, i) => ({
      day,
      condition,
      progress: condition === 'multi' ? 4 + (i % 3) : i % 3,
      rating: condition === 'multi' ? 2 : 4,
    }));
    const { inputs, rows } = build(specs);
    const r = experimentResult(EXPERIMENT, rows, inputs, OPTIONS);
    expect(r.nSingle + r.nMulti).toBe(24);
    expect(r.nSingle).toBe(12);
    expect(r.ratio).toBeGreaterThan(3);
    expect(r.pValue).toBeLessThan(0.001);
    expect(r.ratingGap).toBe(-2);
    expect(r.verdict).toBe('multi_better');

    const flipped = build(
      specs.map((s) => ({
        ...s,
        condition: (s.condition === 'multi' ? 'single' : 'multi') as Condition,
      })),
    );
    expect(experimentResult(EXPERIMENT, flipped.rows, flipped.inputs, OPTIONS).verdict).toBe('single_better');
  });

  it('finds no difference when progress does not depend on the condition', () => {
    const specs = plan(24).map(({ day, condition }, i) => ({
      day,
      condition,
      progress: [1, 3, 2, 0, 2][i % 5],
    }));
    const { inputs, rows } = build(specs);
    const r = experimentResult(EXPERIMENT, rows, inputs, OPTIONS);
    expect(r.nSingle).toBeGreaterThanOrEqual(8);
    expect(r.nMulti).toBeGreaterThanOrEqual(8);
    expect(r.pValue).toBeGreaterThan(0.05);
    expect(r.verdict).toBe('no_difference');
    expect(r.ratingGap).toBeNull();
  });

  it('drops days that did not stick to their condition', () => {
    const specs = plan(24).map(({ day, condition }) => ({
      day,
      condition,
      progress: condition === 'multi' ? 5 : 0,
      complies: condition === 'single',
    }));
    const { inputs, rows } = build(specs);
    const r = experimentResult(EXPERIMENT, rows, inputs, OPTIONS);
    expect(r.days.filter((d) => d.condition === 'multi').every((d) => d.compliance === 0 && !d.valid)).toBe(true);
    expect(r.nMulti).toBe(0);
    expect(r.ratio).toBeNull();
    expect(r.pValue).toBeNull();
    expect(r.verdict).toBe('not_enough');
  });

  it('waits for enough valid days', () => {
    const specs = plan(12).map(({ day, condition }, i) => ({
      day,
      condition,
      progress: condition === 'multi' ? 4 + (i % 3) : i % 3,
    }));
    const { inputs, rows } = build(specs);
    const r = experimentResult(EXPERIMENT, rows, inputs, OPTIONS);
    expect(r.nSingle + r.nMulti).toBe(12);
    expect(r.ratio).toBeGreaterThan(1);
    expect(r.pValue).not.toBeNull();
    expect(r.verdict).toBe('not_enough');
  });

  it('leaves out days not over yet, assigned late, outside the experiment or of another one', () => {
    const { inputs, rows } = build([
      { day: '2026-11-02', condition: 'single', progress: 1 },
      { day: '2026-11-03', condition: 'multi', progress: 1 },
      { day: '2026-11-04', condition: 'multi', progress: 1 },
      { day: '2026-11-05', condition: 'single', progress: 1 },
      { day: '2026-11-06', condition: 'single', progress: 1 },
    ]);
    rows[1].assigned_at = at('2026-11-03', '08:00');
    rows[2].experiment_id = 'other';
    const ended = { ...EXPERIMENT, ended_on: '2026-11-05' };
    const r = experimentResult(ended, rows, inputs, {
      ...OPTIONS,
      now: at('2026-11-05', '23:00'),
    });
    expect(r.days.map((d) => d.day)).toEqual(['2026-11-02']);
  });
});
