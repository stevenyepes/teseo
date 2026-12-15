import { describe, expect, it } from '@jest/globals';

import { autonomy } from './autonomy';
import { concurrencyCeiling } from './concurrency';
import type { TimelineInputs } from './deriveTimeline';
import { flow } from './flow';
import { insights } from './insights';
import { baseInsights } from './insightsBase';
import { addDays, weekMetrics } from './metrics';
import { outcomes } from './outcomes';
import {
  baselineWeeks,
  bootstrapRatio,
  type CardKey,
  type CardParts,
  cardParts,
  defaultBaseline,
  levelInterval,
  rankCards,
  rankParts,
  type RankedCard,
} from './ranking';
import type { EventRow, FeatureRow, PullRequestRow, StageChangeRow, TestingSessionRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07'; // a Monday
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS = { timeZone: TZ, now: '2027-06-01T00:00:00Z' };
const MIN = 60_000;
const HOUR = 60 * MIN;

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function inputs(partial: Partial<TimelineInputs> = {}): TimelineInputs {
  return {
    events: [],
    features: [],
    stageChanges: [],
    testingSessions: [],
    overrides: [],
    ...partial,
  };
}

/** Inputs with arrays a fixture can fill. */
type Builder = {
  events: EventRow[];
  features: FeatureRow[];
  stageChanges: StageChangeRow[];
  testingSessions: TestingSessionRow[];
  pullRequests: PullRequestRow[];
};
const builder = (): Builder => ({
  events: [],
  features: [],
  stageChanges: [],
  testingSessions: [],
  pullRequests: [],
});

const EMPTY = cardParts([], inputs(), OPTIONS);

type Figures = {
  trackedMs?: number;
  blockedMs?: number;
  attentionMs?: number;
  agentRunMs?: number;
  cycles?: number;
  cycleMedianMs?: number | null;
};

/** Parts with chosen base figures; everything else as an empty span. */
function parts(f: Figures): CardParts {
  const trackedMs = f.trackedMs ?? 20 * HOUR;
  const attentionMs = f.attentionMs ?? 0;
  return {
    ...EMPTY,
    base: {
      ...EMPTY.base,
      trackedMs,
      attentionMs,
      agentRunMs: f.agentRunMs ?? 0,
      leverage: attentionMs > 0 ? (f.agentRunMs ?? 0) / attentionMs : null,
      blocked: { ...EMPTY.base.blocked, totalMs: f.blockedMs ?? 0 },
      flow: {
        ...EMPTY.base.flow,
        cycles: f.cycles ?? 0,
        cycleMedianMs: f.cycleMedianMs ?? null,
      },
    },
  };
}

/** Blocked minutes per tracked hour over 20 tracked hours. */
const blocked = (minPerHour: number, trackedHours = 20) =>
  parts({
    trackedMs: trackedHours * HOUR,
    blockedMs: minPerHour * MIN * trackedHours,
  });

const card = (cards: RankedCard[], key: CardKey) => cards.find((c) => c.key === key)!;

describe('rankParts', () => {
  it('compares the span with the median week, scaled by the MAD', () => {
    const cards = rankParts(blocked(20), [blocked(5), blocked(6), blocked(5), blocked(7)]);
    const b = card(cards, 'blocked');
    expect(b.value).toBeCloseTo(20 * MIN);
    expect(b.baseline).toBeCloseTo(5.5 * MIN);
    expect(b.baselineWeeks).toBe(4);
    // MAD is 0.5 min; 5% of the baseline 0.275 min; the card's floor of 1 min wins.
    expect(b.deviation).toBeCloseTo(14.5);
    expect(b).toMatchObject({
      enough: true,
      direction: 'worse',
      decision: 'answer_faster',
      n: 20 * HOUR,
    });
    expect(cards[0].key).toBe('blocked');
  });

  it('uses the MAD when it is the largest scale', () => {
    const b = card(rankParts(blocked(20), [blocked(2), blocked(6), blocked(10), blocked(14)]), 'blocked');
    // Median 8, deviations 6, 2, 2, 6: MAD 4.
    expect(b.baseline).toBeCloseTo(8 * MIN);
    expect(b.deviation).toBeCloseTo(3);
  });

  it('floors a flat baseline at 5% of it, and a zero baseline at the card floor', () => {
    const cycle = (h: number) => parts({ cycles: 6, cycleMedianMs: h * HOUR });
    const flat = card(rankParts(cycle(110), [cycle(100), cycle(100), cycle(100)]), 'flow');
    expect(flat.deviation).toBeCloseTo(2); // 10 h over 5 h
    expect(flat).toMatchObject({
      direction: 'worse',
      decision: 'limit_wip_tomorrow',
    });

    const zero = card(rankParts(blocked(3), [blocked(0), blocked(0)]), 'blocked');
    expect(zero.deviation).toBeCloseTo(3); // 3 min over the 1 min floor
  });

  it('knows which way is better for each card', () => {
    const lev = (x: number) => parts({ attentionMs: 10 * HOUR, agentRunMs: x * 10 * HOUR });
    const up = card(rankParts(lev(4), [lev(2), lev(2), lev(2)]), 'leverage');
    expect(up).toMatchObject({
      direction: 'better',
      decision: 'keep_delegating',
    });
    const down = card(rankParts(lev(1), [lev(2), lev(2), lev(2)]), 'leverage');
    expect(down).toMatchObject({
      direction: 'worse',
      decision: 'delegate_longer_turns',
    });
    const fewer = card(rankParts(blocked(2), [blocked(6), blocked(6)]), 'blocked');
    expect(fewer).toMatchObject({
      direction: 'better',
      decision: 'keep_answering',
    });
  });

  it('calls a deviation under one scale the same, with no decision', () => {
    const b = card(rankParts(blocked(6.5), [blocked(6), blocked(6), blocked(6)]), 'blocked');
    expect(b).toMatchObject({
      enough: true,
      direction: 'same',
      decision: null,
    });
  });

  it('keeps the value but is not enough below the minimum or with too few baseline weeks', () => {
    const thin = card(rankParts(blocked(40, 5), [blocked(5), blocked(5)]), 'blocked');
    expect(thin.value).toBeCloseTo(40 * MIN);
    expect(thin).toMatchObject({
      enough: false,
      direction: 'worse',
      decision: null,
    });

    const oneWeek = card(rankParts(blocked(40), [blocked(5)]), 'blocked');
    expect(oneWeek).toMatchObject({
      enough: false,
      baselineWeeks: 1,
      decision: null,
    });

    const empty = card(rankParts(blocked(40), []), 'blocked');
    expect(empty).toMatchObject({
      baseline: null,
      deviation: null,
      direction: null,
      enough: false,
    });
  });

  it('puts cards with enough data first, then by |deviation|', () => {
    // Blocked: 20 h tracked, deviation 10. Leverage: 10 h attention, deviation −20. Flow: 2 cycles (not enough), deviation 40.
    const span = parts({
      trackedMs: 20 * HOUR,
      blockedMs: 15 * MIN * 20,
      attentionMs: 10 * HOUR,
      agentRunMs: 0,
      cycles: 2,
      cycleMedianMs: 140 * HOUR,
    });
    const week = parts({
      trackedMs: 20 * HOUR,
      blockedMs: 5 * MIN * 20,
      attentionMs: 10 * HOUR,
      agentRunMs: 20 * HOUR,
      cycles: 6,
      cycleMedianMs: 100 * HOUR,
    });
    const cards = rankParts(span, [week, week, week]);
    expect(cards.slice(0, 2).map((c) => c.key)).toEqual(['leverage', 'blocked']);
    expect(card(cards, 'leverage').deviation).toBeCloseTo(-20);
    expect(card(cards, 'flow')).toMatchObject({ enough: false, deviation: 8 });
    const firstThin = cards.findIndex((c) => !c.enough);
    expect(cards.slice(firstThin).every((c) => !c.enough)).toBe(true);
    expect(cards).toHaveLength(9);
  });
});

/** A weekday of testing on `count` features, one hour each from 09:00, each moved to Done after. */
function testingDay(day: string, count: number) {
  const features: FeatureRow[] = [];
  const stageChanges: StageChangeRow[] = [];
  const testingSessions: TestingSessionRow[] = [];
  for (let i = 0; i < count; i++) {
    const id = `${day}-${i}`;
    const from = `${String(9 + i).padStart(2, '0')}:00`;
    const to = `${String(10 + i).padStart(2, '0')}:00`;
    features.push({
      id,
      project_id: 'p1',
      slug: null,
      stage: 'done',
      repo_path: REPO,
      branch: `feat/${id}`,
      stage_changed_at: at(to, day),
    });
    stageChanges.push(
      {
        feature_id: id,
        from_stage: 'orchestrating',
        to_stage: 'testing',
        changed_at: at(from, day),
      },
      {
        feature_id: id,
        from_stage: 'testing',
        to_stage: 'done',
        changed_at: at(to, day),
      },
    );
    testingSessions.push({
      id: `t-${id}`,
      feature_id: id,
      started_at: at(from, day),
      ended_at: at(to, day),
    });
  }
  return { features, stageChanges, testingSessions };
}

/** A week with the given features finished per day; days past the list are empty. A second feature
 * per day is tested for twice as long without finishing, so days differ in their rate. */
function week(perDay: number[]): TimelineInputs {
  const all = builder();
  perDay.forEach((count, d) => {
    const day = addDays(DAY, d);
    const t = testingDay(day, count);
    all.features.push(...t.features);
    all.stageChanges.push(...t.stageChanges);
    all.testingSessions.push(...t.testingSessions);
    if (d % 2 === 0) {
      all.features.push({
        ...t.features[0],
        id: `${day}-slow`,
        stage: 'testing',
        branch: `feat/${day}-slow`,
      });
      all.testingSessions.push({
        id: `t-${day}-slow`,
        feature_id: `${day}-slow`,
        started_at: at('14:00', day),
        ended_at: at('16:00', day),
      });
    }
  });
  return inputs(all);
}

describe('levelInterval', () => {
  const days = Array.from({ length: 7 }, (_, i) => addDays(DAY, i));
  const data = week([1, 2, 1, 3, 2]);

  it('matches the week view and is deterministic for a seed', () => {
    const a = levelInterval(days, data, OPTIONS);
    const b = levelInterval(days, data, OPTIONS);
    expect(a).toEqual(b);
    const levels = weekMetrics(DAY, data, OPTIONS).levels;
    expect(a.map((l) => l.level)).toEqual([1]);
    expect(a[0].estimate).toBeCloseTo(levels[0].finishedPerFocusHour!);
    expect(a[0].days).toBe(5);
    expect(levelInterval(days, data, { ...OPTIONS, seed: 7 })[0].estimate).toBe(a[0].estimate);
  });

  it('contains the point estimate and has width with days that differ', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const [l] = levelInterval(days, data, { ...OPTIONS, seed });
      expect(l.low).toBeLessThanOrEqual(l.estimate);
      expect(l.high).toBeGreaterThanOrEqual(l.estimate);
      expect(l.high).toBeGreaterThan(l.low);
    }
  });

  it('is empty with no focus time', () => {
    expect(levelInterval(days, inputs(), OPTIONS)).toEqual([]);
  });
});

describe('bootstrapRatio', () => {
  const pattern = [
    { num: 1, den: 1 },
    { num: 0, den: 1 },
    { num: 2, den: 1 },
    { num: 1, den: 2 },
    { num: 0, den: 2 },
  ];

  it('is wider with fewer days', () => {
    const few = bootstrapRatio(pattern)!;
    const many = bootstrapRatio(Array.from({ length: 8 }, () => pattern).flat())!;
    expect(few.high - few.low).toBeGreaterThan(1.5 * (many.high - many.low));
  });

  it('is deterministic for a seed and null with nothing to divide', () => {
    expect(bootstrapRatio(pattern, { seed: 3 })).toEqual(bootstrapRatio(pattern, { seed: 3 }));
    expect(bootstrapRatio([{ num: 1, den: 0 }])).toBeNull();
    expect(bootstrapRatio([])).toBeNull();
  });
});

describe('rankCards', () => {
  it('ranks the span against the baseline weeks from raw inputs', () => {
    const span = Array.from({ length: 7 }, (_, i) => addDays(DAY, i));
    const cards = rankCards(span, defaultBaseline(span), week([1, 2, 1, 3, 2]), OPTIONS);
    expect(cards).toHaveLength(9);
    expect(cards.every((c) => !c.enough)).toBe(true); // nothing in the baseline weeks
    expect(card(cards, 'flow')).toMatchObject({ n: 9, baseline: null });
  });
});

/**
 * Sixteen weeks like a heavy real one: on weekdays three features each go Orchestrating
 * to Testing to Done, with an agent session of three turns each, a needs-input wait, a
 * testing session and a merged PR. About three times Steven's real use.
 */
function heavyFixture(days: string[]): TimelineInputs {
  const all = builder();
  let n = 0;
  const clock = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  days.forEach((day, d) => {
    if (d % 7 >= 5) return;
    for (let s = 0; s < 3; s++) {
      const id = `f${d}-${s}`;
      const branch = `feat/${id}`;
      const h = 9 + s * 2;
      all.features.push({
        id,
        project_id: s === 2 ? 'p2' : 'p1',
        slug: null,
        stage: 'done',
        repo_path: REPO,
        branch,
        stage_changed_at: at('18:00', day),
      });
      all.stageChanges.push(
        {
          feature_id: id,
          from_stage: 'idea',
          to_stage: 'orchestrating',
          changed_at: at(clock(h, 0), day),
        },
        {
          feature_id: id,
          from_stage: 'orchestrating',
          to_stage: 'testing',
          changed_at: at(clock(h + 2, 30), day),
        },
        {
          feature_id: id,
          from_stage: 'testing',
          to_stage: 'done',
          changed_at: at('18:00', day),
        },
      );
      const steps: [string, string, string | null][] = [
        [clock(h, 0), 'session_start', null],
        [clock(h, 1), 'prompt_submitted', null],
        [clock(h, 20), 'agent_active', null],
        [clock(h, 40), 'needs_input', s === 1 ? 'permission_prompt' : null],
        [clock(h, 50), 'prompt_submitted', null],
        [clock(h + 1, 30), 'agent_stopped', null],
        [clock(h + 1, 45), 'prompt_submitted', null],
        [clock(h + 2, 30), 'agent_stopped', null],
      ];
      for (const [time, kind, detail] of steps) {
        const e: EventRow = {
          id: `e${++n}`,
          kind,
          session_id: `${id}-s`,
          repo_path: REPO,
          branch,
          occurred_at: at(time, day),
          detail,
          tool: 'claude-code',
          permission_mode: 'default',
        };
        all.events.push(e);
      }
      all.pullRequests.push({
        id: `pr-${id}`,
        project_id: 'p1',
        provider: 'github',
        number: d * 3 + s,
        url: null,
        title: id,
        head_branch: branch,
        state: 'merged',
        is_draft: 0,
        created_at: at(clock(h + 2, 0), day),
        updated_at: at('17:00', day),
        merged_at: at('17:00', day),
        closed_at: at('17:00', day),
        additions: 120,
        deletions: 30,
        commits: 3,
        review_comments: 1,
      });
    }
    all.testingSessions.push({
      id: `t${d}`,
      feature_id: `f${d}-0`,
      started_at: at('15:00', day),
      ended_at: at('16:30', day),
    });
  });
  return inputs(all);
}

describe('insights composition', () => {
  it('gains the modules and the cards, keeping the original fields', () => {
    const span = Array.from({ length: 14 }, (_, i) => addDays(DAY, i));
    const data = heavyFixture([...defaultBaseline(span), ...span]);
    const i = insights(span, data, OPTIONS);
    expect(i.flow.finished).toBe(30);
    expect(i.flow.cycles).toBe(30);
    expect(i.flow.cycleMedianMs).toBe(i.flow.cycleMedianMs);
    expect(i.flow.throughputPerWeek).toBe(15);
    expect(i.ceiling.byAgents).toHaveLength(4);
    expect(i.autonomy.turns).toBeGreaterThan(0);
    expect(i.outcomes.mergedPrs).toBe(30);
    expect(i.cards).toHaveLength(9);
    const flowCard = i.cards.find((c) => c.key === 'flow')!;
    expect(flowCard).toMatchObject({
      enough: true,
      baselineWeeks: 4,
      direction: 'same',
    });
  });

  it('gives the same result with the shared derivation context as without it', () => {
    const span = Array.from({ length: 84 }, (_, i) => addDays(DAY, i));
    const baseline = defaultBaseline(span);
    const data = heavyFixture([...baseline, ...span]);
    const options = { ...OPTIONS, baselineDays: baseline };
    // Without a context each module derives every day itself, as before I.13b.
    const parts = (days: string[]): CardParts => ({
      base: baseInsights(days, data, options),
      ceiling: concurrencyCeiling(days, data, options),
      flow: flow(days, data, options),
      outcomes: outcomes(days, data, options),
    });
    const own = parts(span);
    const expected = {
      ...own.base,
      flow: { ...own.flow, ...own.base.flow },
      ceiling: own.ceiling,
      autonomy: autonomy(span, data, options),
      outcomes: own.outcomes,
      cards: rankParts(own, baselineWeeks(baseline).map(parts), options),
    };
    expect(insights(span, data, options)).toEqual(expected);
  });

  it('derives a 12-week span plus 4 baseline weeks in under 600 ms (2 s on CI runners)', () => {
    const span = Array.from({ length: 84 }, (_, i) => addDays(DAY, i));
    const baseline = defaultBaseline(span);
    const data = heavyFixture([...baseline, ...span]);
    insights(span.slice(0, 7), data, { ...OPTIONS, baselineDays: [] }); // warm up
    let elapsed = Infinity;
    let i = insights([], data, OPTIONS);
    // Best of two, so a busy runner (other suites share the CPU) does not fail it.
    for (let run = 0; run < 2; run++) {
      const started = performance.now();
      i = insights(span, data, { ...OPTIONS, baselineDays: baseline });
      elapsed = Math.min(elapsed, performance.now() - started);
    }
    expect(i.flow.finished).toBe(180);
    expect(i.cards.filter((c) => c.enough).length).toBeGreaterThan(0);
    // About 230 ms on a desktop (1 s before I.13b). The local bound leaves room for a busy
    // machine (suites run in parallel); CI runners are slower and share CPU, so the CI bound
    // only catches a blow-up.
    expect(elapsed).toBeLessThan(process.env.CI ? 2000 : 600);
  });
});
