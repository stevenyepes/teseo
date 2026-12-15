import type { TimeState } from '../db/schema';

import type { TimelineInputs } from './deriveTimeline';
import { insights, type InsightsOptions } from './insights';
import { addDays, daySlots, type MetricsOptions } from './metrics';
import { localDayBounds, minutes, systemTimeZone, toMs } from './time';
import type { ExperimentDayRow, ExperimentRow } from './types';

export type Condition = 'single' | 'multi';

export type PlanOptions = {
  /** Plan Saturdays and Sundays too. Default false: working days only. */
  weekends?: boolean;
  /**
   * Conditions of the days just before `fromDay`, oldest first, when extending a
   * running plan, so the joint never makes three of the same in a row.
   */
  after?: readonly Condition[];
};

export type ExperimentOptions = InsightsOptions &
  MetricsOptions & {
    /** Seed for the sampled permutation test. Default 1. */
    seed?: number;
  };

export type ExperimentDay = {
  day: string;
  condition: Condition;
  /** Discovery, Testing, Reviewing and Steering, as `insights().attentionMs`. */
  attnMs: number;
  /** Forward stage moves that day (Discovery → Orchestrating → Testing → Done); bounces and moves out of Idea excluded. */
  progress: number;
  /** `(progress + 0.5) / attention hours`; null under 1 attention hour. */
  y: number | null;
  /** Single: share of attended 15-minute slots at features-in-flight 1; multi: share at 2+. Null with no attended slot. */
  compliance: number | null;
  /** Agent ms blocked on him while present, per tracked hour, as `insights().blocked`. */
  blockedPerHour: number | null;
  /** The day's `day_ratings` row, 1 to 5. */
  rating: number | null;
  /** `y !== null && compliance >= 0.7`. */
  valid: boolean;
};

export type ExperimentResult = {
  /** Assigned days of the experiment that are over, in calendar order. */
  days: ExperimentDay[];
  /** Valid days per condition. */
  nSingle: number;
  nMulti: number;
  /** `exp(mean_multi(log y) − mean_single(log y))` over valid days; above 1 means multi got more done per attention hour. */
  ratio: number | null;
  /** Two-sided permutation test over admissible assignments of the valid days. */
  pValue: number | null;
  /** Mean rating multi − single over valid rated days, shown beside the measured ratio, never alone. */
  ratingGap: number | null;
  verdict: 'not_enough' | 'multi_better' | 'single_better' | 'no_difference';
};

/** At most this many admissible assignments are enumerated; past it the test samples. */
export const EXACT_LIMIT = 100_000;
/** Draws for the sampled permutation test. */
export const DRAWS = 20_000;
/** Compliance a day needs to count. */
export const MIN_COMPLIANCE = 0.7;
/** Valid days the experiment needs before any verdict. */
export const MIN_VALID_DAYS = 20;
/** Valid days each condition needs before any verdict. */
export const MIN_PER_CONDITION = 8;
const ALPHA = 0.05;
/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
const HOUR = minutes(60);
const ATTENTION: readonly TimeState[] = ['discovery', 'testing', 'reviewing', 'steering'];
/** Stages a forward move goes through, in order. Idea is not progress. */
const FORWARD = ['discovery', 'orchestrating', 'testing', 'done'];

/**
 * Plans `count` days from `fromDay` (included) with a random condition each:
 * working days only unless `weekends`, never three of the same condition in a row,
 * and counts equal or off by one. Draws uniformly among the plans that satisfy
 * those rules, so the same `random` sequence gives the same plan.
 */
export function planDays(
  fromDay: string,
  count: number,
  random: () => number,
  options: PlanOptions = {},
): { day: string; condition: Condition }[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const days: string[] = [];
  for (let day = fromDay; days.length < n; day = addDays(day, 1)) {
    if (options.weekends || !isWeekend(day)) days.push(day);
  }

  const start = tail(options.after ?? []);
  const half = Math.floor(n / 2);
  let multis = n % 2 === 0 ? half : half + (draw(random) < 0.5 ? 1 : 0);
  const ways = counter(n);
  if (ways(0, multis, start.last, start.run) === 0) multis = n - multis;
  // Only a lopsided `after` with a tiny count can leave no way; balance then wins over the joint.
  const from = ways(0, multis, start.last, start.run) > 0 ? start : NONE;
  const conditions = sample(n, multis, from, ways, random);
  return days.map((day, i) => ({ day, condition: conditions[i] }));
}

/**
 * Insight 11: the randomised single versus multi experiment. Each assigned day that
 * is over is measured; a day counts when it had at least an hour of attention and
 * stuck to its condition. The ratio compares progress per attention hour, and the
 * permutation test asks how often a random admissible assignment of the same valid
 * days would look at least as lopsided.
 *
 * Days assigned at or after their own start are left out: their condition was not
 * random. `inputs.events` should cover the experiment plus a few hours before it;
 * `inputs.dayRatings` holds the ratings.
 */
export function experimentResult(
  experiment: ExperimentRow,
  rows: readonly ExperimentDayRow[],
  inputs: TimelineInputs,
  options: ExperimentOptions = {},
): ExperimentResult {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const opts: ExperimentOptions = { ...options, now: new Date(now), timeZone };

  const byDay = new Map<string, { day: string; condition: Condition; start: number; end: number }>();
  for (const { experiment_id, day, condition, assigned_at } of rows) {
    if (experiment_id !== experiment.id || !day || byDay.has(day)) continue;
    if (condition !== 'single' && condition !== 'multi') continue;
    if (experiment.started_on && day < experiment.started_on) continue;
    if (experiment.ended_on && day > experiment.ended_on) continue;
    const bounds = localDayBounds(day, timeZone);
    if (bounds.end > now || !(toMs(assigned_at) < bounds.start)) continue;
    byDay.set(day, { day, condition, ...bounds });
  }
  const assigned = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const dayList = assigned.map((a) => a.day);
  const totals = insights(dayList, inputs, opts).byDay;
  const ratings = new Map((inputs.dayRatings ?? []).map((r) => [r.day, r.rating]));
  const timed = inputs.events.map((e) => ({ e, at: toMs(e.occurred_at) }));
  const changes = inputs.stageChanges.map((c) => ({
    c,
    at: toMs(c.changed_at),
  }));

  const days: ExperimentDay[] = assigned.map(({ day, condition, start, end }, i) => {
    const { attentionMs, trackedMs, blockedMs } = totals[i];
    const events = timed.filter((t) => t.at >= start - MARGIN && t.at < end + MARGIN).map((t) => t.e);
    const { slots } = daySlots(day, { ...inputs, events }, opts);
    let attended = 0;
    let complying = 0;
    for (const s of slots) {
      if (s.level === null || ATTENTION.every((state) => s.ms[state] === 0)) continue;
      attended += 1;
      if (condition === 'single' ? s.level === 1 : s.level >= 2) complying += 1;
    }
    const progress = changes.filter(
      ({ c, at }) => at >= start && at < end && isForward(c.from_stage, c.to_stage),
    ).length;
    const hours = attentionMs / HOUR;
    const y = hours >= 1 ? (progress + 0.5) / hours : null;
    const compliance = attended > 0 ? complying / attended : null;
    return {
      day,
      condition,
      attnMs: attentionMs,
      progress,
      y,
      compliance,
      blockedPerHour: trackedMs > 0 ? blockedMs / (trackedMs / HOUR) : null,
      rating: ratings.get(day) ?? null,
      valid: y !== null && compliance !== null && compliance >= MIN_COMPLIANCE,
    };
  });

  const valid = days.filter((d) => d.valid);
  const logs = valid.map((d) => Math.log(d.y as number));
  const conditions = valid.map((d) => d.condition);
  const nSingle = conditions.filter((c) => c === 'single').length;
  const nMulti = valid.length - nSingle;
  const both = nSingle > 0 && nMulti > 0;
  const ratio = both ? Math.exp(difference(conditions, logs)) : null;
  const pValue = both ? permutationPValue(conditions, logs, { seed: options.seed }) : null;

  const rated = valid.filter((d) => d.rating !== null);
  const meanRating = (c: Condition) => mean(rated.filter((d) => d.condition === c).map((d) => d.rating as number));
  const [multiRating, singleRating] = [meanRating('multi'), meanRating('single')];

  let verdict: ExperimentResult['verdict'] = 'not_enough';
  if (valid.length >= MIN_VALID_DAYS && nSingle >= MIN_PER_CONDITION && nMulti >= MIN_PER_CONDITION) {
    if (pValue !== null && ratio !== null && pValue < ALPHA && ratio !== 1) {
      verdict = ratio > 1 ? 'multi_better' : 'single_better';
    } else verdict = 'no_difference';
  }

  return {
    days,
    nSingle,
    nMulti,
    ratio,
    pValue,
    ratingGap: multiRating !== null && singleRating !== null ? multiRating - singleRating : null,
    verdict,
  };
}

/**
 * Two-sided permutation p-value for `mean_multi(values) − mean_single(values)`, over the
 * assignments of the same days (in calendar order) with the same number of each
 * condition and never three of the same in a row. Exact when there are at most
 * `exactLimit` such assignments (the observed one counts once even if it breaks the
 * rule), else `draws` uniform draws from a seeded generator, as `(hits + 1) / (draws + 1)`.
 */
export function permutationPValue(
  conditions: readonly Condition[],
  values: readonly number[],
  options: { seed?: number; exactLimit?: number; draws?: number } = {},
): number | null {
  const n = conditions.length;
  const k = conditions.filter((c) => c === 'multi').length;
  if (k === 0 || k === n || values.length !== n) return null;
  const total = values.reduce((a, b) => a + b, 0);
  const stat = (sumMulti: number) => Math.abs(sumMulti / k - (total - sumMulti) / (n - k));
  const observed = stat(conditions.reduce((sum, c, i) => sum + (c === 'multi' ? values[i] : 0), 0));
  const threshold = observed - 1e-9 * Math.max(1, observed);

  const ways = counter(n);
  const count = ways(0, k, NONE.last, NONE.run);
  if (count <= (options.exactLimit ?? EXACT_LIMIT)) {
    let hits = 0;
    const walk = (pos: number, left: number, last: number, run: number, sumMulti: number) => {
      if (ways(pos, left, last, run) === 0) return;
      if (pos === n) {
        if (stat(sumMulti) >= threshold) hits += 1;
        return;
      }
      walk(pos + 1, left, SINGLE, last === SINGLE ? run + 1 : 1, sumMulti);
      walk(pos + 1, left - 1, MULTI, last === MULTI ? run + 1 : 1, sumMulti + values[pos]);
    };
    walk(0, k, NONE.last, NONE.run, 0);
    const extra = admissible(conditions) ? 0 : 1;
    return (hits + extra) / (count + extra);
  }

  const random = mulberry32(options.seed ?? 1);
  const draws = options.draws ?? DRAWS;
  let hits = 0;
  for (let i = 0; i < draws; i++) {
    const assignment = sample(n, k, NONE, ways, random);
    const sumMulti = assignment.reduce((sum, c, j) => sum + (c === 'multi' ? values[j] : 0), 0);
    if (stat(sumMulti) >= threshold) hits += 1;
  }
  return (hits + 1) / (draws + 1);
}

/** Small seeded generator (mulberry32), uniform in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** True when no three neighbours share a condition. */
export function admissible(conditions: readonly Condition[]): boolean {
  for (let i = 2; i < conditions.length; i++) {
    if (conditions[i] === conditions[i - 1] && conditions[i] === conditions[i - 2]) return false;
  }
  return true;
}

// Condition codes for the counting tables. `run` is how many of `last` end the sequence so far.
const SINGLE = 1;
const MULTI = 2;
type State = { last: number; run: number };
const NONE: State = { last: 0, run: 0 };

type Ways = (pos: number, left: number, last: number, run: number) => number;

/**
 * Number of ways to fill positions `pos` to `n − 1` with exactly `left` multi days and
 * never three in a row, given what came before. Memoised; floats, which only matter
 * past 2^53 ways, where they are used as sampling weights.
 */
function counter(n: number): Ways {
  const memo = new Map<number, number>();
  const ways: Ways = (pos, left, last, run) => {
    if (run > 2 || left < 0 || left > n - pos) return 0;
    if (pos === n) return left === 0 ? 1 : 0;
    const key = ((pos * (n + 1) + left) * 3 + last) * 3 + run;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let total = 0;
    for (const c of [SINGLE, MULTI]) {
      if (c === last && run >= 2) continue;
      total += ways(pos + 1, c === MULTI ? left - 1 : left, c, c === last ? run + 1 : 1);
    }
    memo.set(key, total);
    return total;
  };
  return ways;
}

/** One assignment drawn uniformly among the admissible ones, `n` random numbers used. */
function sample(n: number, multis: number, start: State, ways: Ways, random: () => number): Condition[] {
  const out: Condition[] = [];
  let { last, run } = start;
  let left = multis;
  for (let pos = 0; pos < n; pos++) {
    const single = last === SINGLE && run >= 2 ? 0 : ways(pos + 1, left, SINGLE, last === SINGLE ? run + 1 : 1);
    const multi = last === MULTI && run >= 2 ? 0 : ways(pos + 1, left - 1, MULTI, last === MULTI ? run + 1 : 1);
    const pick = draw(random) * (single + multi) < single ? SINGLE : MULTI;
    run = pick === last ? run + 1 : 1;
    last = pick;
    if (pick === MULTI) left -= 1;
    out.push(pick === MULTI ? 'multi' : 'single');
  }
  return out;
}

function tail(conditions: readonly Condition[]): State {
  if (conditions.length === 0) return NONE;
  const lastCondition = conditions[conditions.length - 1];
  let run = 0;
  for (let i = conditions.length - 1; i >= 0 && conditions[i] === lastCondition && run < 2; i--) run += 1;
  return { last: lastCondition === 'multi' ? MULTI : SINGLE, run };
}

/** `random()` clamped into [0, 1), so a careless source cannot break the draw. */
function draw(random: () => number): number {
  const r = random();
  return Number.isFinite(r) ? Math.min(Math.max(r, 0), 1 - Number.EPSILON) : 0;
}

function difference(conditions: readonly Condition[], values: readonly number[]): number {
  const of = (c: Condition) => mean(values.filter((_, i) => conditions[i] === c)) ?? 0;
  return of('multi') - of('single');
}

function mean(values: readonly number[]): number | null {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function isForward(from: string | null, to: string | null): boolean {
  const a = FORWARD.indexOf(from ?? '');
  const b = FORWARD.indexOf(to ?? '');
  return a >= 0 && b > a;
}

function isWeekend(day: string): boolean {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return weekday === 0 || weekday === 6;
}
