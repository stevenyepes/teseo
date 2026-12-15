import { type ConcurrencyCeiling, concurrencyCeiling, type ConcurrencyOptions } from './concurrency';
import { contextFor, createDerivationContext, type DerivationContext } from './context';
import type { TimelineInputs } from './deriveTimeline';
import { mulberry32 } from './experiment';
import { type Flow, flow } from './flow';
import { type BaseInsights, baseInsights, type BaseInsightsOptions } from './insightsBase';
import { addDays, daySlots, FLIGHT_LEVELS, type FlightLevel, type MetricsOptions, type Slot } from './metrics';
import { type Outcomes, outcomes } from './outcomes';
import { mad, median, percentile } from './stats';
import { localDayBounds, minutes, systemTimeZone, toMs } from './time';

export type CardKey =
  'blocked' | 'ceiling' | 'switching' | 'projects' | 'flow' | 'reviewQueue' | 'leverage' | 'outcomes' | 'permissions';

export type Direction = 'better' | 'worse' | 'same';

export type RankedCard = {
  key: CardKey;
  /** The card's headline figure over the span (see `CARDS` for each one). */
  value: number | null;
  /** The figure's own n over the span: tracked or attention ms, cycles, sampled days or judged features. */
  n: number;
  /** Median of the same figure over the baseline weeks that have one. */
  baseline: number | null;
  /** Baseline weeks with a value: the n of `baseline`. */
  baselineWeeks: number;
  /** `(value − baseline) / max(MAD, 5% of |baseline|, the card's floor)`. */
  deviation: number | null;
  /** The span figure reached its minimum, and at least `minBaselineWeeks` weeks have a value. */
  enough: boolean;
  /** `same` within `sameWithin` (default 1) of the baseline; else whether this card is better or worse. */
  direction: Direction | null;
  /** A template key for the UI's decision sentence; null unless `enough` and better or worse. */
  decision: string | null;
};

export type RankingOptions = MetricsOptions &
  BaseInsightsOptions & {
    /** Tracked hours the per-hour cards need over the span. Default `verdictMinHours`, else 10. */
    minTrackedHours?: number;
    /** Attention hours the projects and leverage cards need. Default 5. */
    minAttentionHours?: number;
    /** Finished features with a cycle the flow card needs. Default 5 (the Insights screen's `MIN_CYCLES`). */
    minCycles?: number;
    /** Days with review queue samples the review queue card needs. Default 5. */
    minQueueDays?: number;
    /** Judged features the outcomes card needs. Default 5. */
    minJudged?: number;
    /** Baseline weeks with a value a card needs before it can be `enough`. Default 2. */
    minBaselineWeeks?: number;
    /** |deviation| under this is `same`. Default 1. */
    sameWithin?: number;
  };

/** What one stretch of days measured, the inputs of every card. */
export type CardParts = {
  base: BaseInsights;
  ceiling: ConcurrencyCeiling;
  flow: Flow;
  outcomes: Outcomes;
};

type Figure = { value: number | null; n: number; enough: boolean };

type Card = {
  key: CardKey;
  /** Whether a higher figure is better or worse. */
  up: 'better' | 'worse';
  /** Smallest deviation scale, so a flat or zero baseline still gives a finite deviation. */
  floor: number;
  /** The figure for some days; `span` is the span's parts (the ceiling card follows its level). */
  figure: (parts: CardParts, span: CardParts, min: Minimums) => Figure;
  decisions: { better: string; worse: string };
};

type Minimums = {
  trackedMs: number;
  attentionMs: number;
  cycles: number;
  queueDays: number;
  judged: number;
};

const HOUR = minutes(60);
const perTrackedHour = (ms: number, trackedMs: number) => (trackedMs > 0 ? ms / (trackedMs / HOUR) : null);

/**
 * The cards, in the order ties are broken. Each headline figure is a rate, so a span of
 * several weeks compares with single baseline weeks:
 *
 * - blocked: agent ms blocked on him per tracked hour (`insights().blocked`). Up is worse.
 * - ceiling: agent ms blocked per tracked hour at the highest concurrency level with
 *   enough data (else the highest with any), by agents unless the ceiling rule fell back to
 *   features. Baseline weeks are read at the same level. Up is worse.
 * - switching: feature switches per tracked hour. Up is worse.
 * - projects: the top project's share of attention. Up (more concentrated) is better.
 * - flow: median cycle time in ms. Up is worse.
 * - reviewQueue: mean of each sampled day's most items waiting on him. Up is worse.
 * - leverage: agent working hours per attention hour. Up is better.
 * - outcomes: post-Done defect rate over judged features. Up is worse.
 * - permissions: blocked ms that began with a permission request, per tracked hour. Up is worse.
 */
const CARDS: readonly Card[] = [
  {
    key: 'blocked',
    up: 'worse',
    floor: minutes(1),
    figure: ({ base }, _, min) => ({
      value: perTrackedHour(base.blocked.totalMs, base.trackedMs),
      n: base.trackedMs,
      enough: base.trackedMs >= min.trackedMs,
    }),
    decisions: { worse: 'answer_faster', better: 'keep_answering' },
  },
  {
    key: 'ceiling',
    up: 'worse',
    floor: minutes(1),
    figure: ({ ceiling }, span) => {
      const by = span.ceiling.ceiling?.by ?? 'agents';
      const level = ceilingLevel(by === 'features' ? span.ceiling.byFeatures : span.ceiling.byAgents);
      const here = (by === 'features' ? ceiling.byFeatures : ceiling.byAgents).find((l) => l.level === level);
      return here
        ? { value: here.blockedPerHour, n: here.trackedMs, enough: here.enough }
        : { value: null, n: 0, enough: false };
    },
    decisions: { worse: 'cap_agents', better: 'keep_agent_count' },
  },
  {
    key: 'switching',
    up: 'worse',
    floor: 0.1,
    figure: ({ base }, _, min) => ({
      value: base.switching.perTrackedHour,
      n: base.trackedMs,
      enough: base.trackedMs >= min.trackedMs,
    }),
    decisions: { worse: 'batch_switches', better: 'keep_focus' },
  },
  {
    key: 'projects',
    up: 'better',
    floor: 0.02,
    figure: ({ base }, _, min) => {
      const top = Math.max(0, ...base.projects.map((p) => p.attentionMs));
      return {
        value: base.attentionMs > 0 ? top / base.attentionMs : null,
        n: base.attentionMs,
        enough: base.attentionMs >= min.attentionMs,
      };
    },
    decisions: { worse: 'narrow_projects', better: 'keep_project_focus' },
  },
  {
    key: 'flow',
    up: 'worse',
    floor: HOUR,
    figure: ({ base }, _, min) => ({
      value: base.flow.cycleMedianMs,
      n: base.flow.cycles,
      enough: base.flow.cycles >= min.cycles,
    }),
    decisions: { worse: 'limit_wip_tomorrow', better: 'keep_wip' },
  },
  {
    key: 'reviewQueue',
    up: 'worse',
    floor: 0.25,
    figure: ({ flow: f }, _, min) => ({
      value: f.reviewQueueDays > 0 ? f.reviewQueue.reduce((n, d) => n + d.maxDepth, 0) / f.reviewQueueDays : null,
      n: f.reviewQueueDays,
      enough: f.reviewQueueDays >= min.queueDays,
    }),
    decisions: { worse: 'review_queue', better: 'keep_reviewing' },
  },
  {
    key: 'leverage',
    up: 'better',
    floor: 0.1,
    figure: ({ base }, _, min) => ({
      value: base.leverage,
      n: base.attentionMs,
      enough: base.attentionMs >= min.attentionMs,
    }),
    decisions: { worse: 'delegate_longer_turns', better: 'keep_delegating' },
  },
  {
    key: 'outcomes',
    up: 'worse',
    floor: 0.02,
    figure: ({ outcomes: o }, _, min) => ({
      value: o.postDoneDefectRate,
      n: o.judged,
      enough: o.judged >= min.judged,
    }),
    decisions: { worse: 'test_before_done', better: 'keep_testing' },
  },
  {
    key: 'permissions',
    up: 'worse',
    floor: minutes(1),
    figure: ({ base, outcomes: o }, _, min) => ({
      value: perTrackedHour(o.permissionBlockedMs, base.trackedMs),
      n: base.trackedMs,
      enough: base.trackedMs >= min.trackedMs,
    }),
    decisions: { worse: 'allow_safe_tools', better: 'keep_permissions' },
  },
];

/** The highest level with enough data, else the highest with any tracked time. */
function ceilingLevel(levels: ConcurrencyCeiling['byAgents']): FlightLevel | null {
  const enough = levels.filter((l) => l.enough);
  const tracked = levels.filter((l) => l.trackedMs > 0);
  return (enough[enough.length - 1] ?? tracked[tracked.length - 1])?.level ?? null;
}

/** Every card's inputs for a stretch of days. Pass `context` to share derived days between calls. */
export function cardParts(
  days: readonly string[],
  inputs: TimelineInputs,
  options: ConcurrencyOptions & BaseInsightsOptions = {},
  context?: DerivationContext,
): CardParts {
  const ctx = contextFor(inputs, context);
  return {
    base: baseInsights(days, inputs, options, ctx),
    ceiling: concurrencyCeiling(days, inputs, options, ctx),
    flow: flow(days, inputs, options, ctx),
    outcomes: outcomes(days, inputs, options, ctx),
  };
}

/** Baseline days in consecutive weeks of 7 (a shorter last chunk stays a week of its own). */
export function baselineWeeks(days: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
  return out;
}

/** The 28 days before a span: the default baseline. */
export function defaultBaseline(span: readonly string[]): string[] {
  if (span.length === 0) return [];
  return Array.from({ length: 28 }, (_, i) => addDays(span[0], i - 28));
}

/**
 * Which card leads (contract I.13): each card's headline figure over the span against
 * the median of the same figure in each baseline week (`baseline` is cut into weeks of
 * 7 days). Cards with enough data come first, then by |deviation|, largest first; cards
 * with no deviation come last, and ties keep `CARDS` order.
 */
export function rankCards(
  span: readonly string[],
  baseline: readonly string[],
  inputs: TimelineInputs,
  options: RankingOptions = {},
): RankedCard[] {
  const resolved = { ...options, now: options.now ?? new Date() };
  const context = createDerivationContext(inputs);
  return rankParts(
    cardParts(span, inputs, resolved, context),
    baselineWeeks(baseline).map((week) => cardParts(week, inputs, resolved, context)),
    resolved,
  );
}

/** `rankCards` from parts already worked out (so `insights()` derives the span once). */
export function rankParts(span: CardParts, weeks: readonly CardParts[], options: RankingOptions = {}): RankedCard[] {
  const min: Minimums = {
    trackedMs: (options.minTrackedHours ?? options.verdictMinHours ?? 10) * HOUR,
    attentionMs: (options.minAttentionHours ?? 5) * HOUR,
    cycles: options.minCycles ?? 5,
    queueDays: options.minQueueDays ?? 5,
    judged: options.minJudged ?? 5,
  };
  const minWeeks = options.minBaselineWeeks ?? 2;
  const sameWithin = options.sameWithin ?? 1;

  const cards = CARDS.map((card): RankedCard => {
    const here = card.figure(span, span, min);
    const weekly = weeks.map((w) => card.figure(w, span, min).value).filter((v): v is number => v !== null);
    const base = median(weekly);
    const spread = mad(weekly) ?? 0;
    let deviation: number | null = null;
    if (here.value !== null && base !== null) {
      const scale = Math.max(spread, 0.05 * Math.abs(base), card.floor);
      deviation = (here.value - base) / scale;
    }
    const enough = here.enough && here.value !== null && weekly.length >= minWeeks;
    let direction: Direction | null = null;
    if (deviation !== null) {
      if (Math.abs(deviation) < sameWithin) direction = 'same';
      else direction = deviation > 0 === (card.up === 'better') ? 'better' : 'worse';
    }
    return {
      key: card.key,
      value: here.value,
      n: here.n,
      baseline: base,
      baselineWeeks: weekly.length,
      deviation,
      enough,
      direction,
      decision: enough && (direction === 'better' || direction === 'worse') ? card.decisions[direction] : null,
    };
  });

  const order = new Map(CARDS.map((c, i) => [c.key, i]));
  return cards.sort(
    (a, b) =>
      Number(b.enough) - Number(a.enough) ||
      Math.abs(b.deviation ?? -1) - Math.abs(a.deviation ?? -1) ||
      (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0),
  );
}

export type LevelInterval = {
  level: FlightLevel;
  /** Finished per focus hour at this level over the days, as the week view's `finishedPerFocusHour`. */
  estimate: number;
  /** 5th and 95th percentiles of the bootstrap, widened to contain `estimate` if needed. */
  low: number;
  high: number;
  /** Days with focus time at this level: the n of the interval. */
  days: number;
};

export type LevelIntervalOptions = MetricsOptions & {
  /** Seed of the bootstrap's generator. Default 1. */
  seed?: number;
  /** Bootstrap resamples. Default 2000. */
  draws?: number;
};

/**
 * A 90% interval for finished per focus hour at each flight level over a week (the
 * Week verdict's figure), by bootstrap over days: days are drawn with replacement and
 * each draw's level figure is its finished features over its focus hours. A finished
 * feature is shared between levels as in the week view, by its tracked time at each
 * level, and here also between the days that time fell on, so the shares add up to the
 * week's figure. Only levels with focus time are returned. Deterministic for a seed.
 */
export function levelInterval(
  weekDays: readonly string[],
  inputs: TimelineInputs,
  options: LevelIntervalOptions = {},
): LevelInterval[] {
  const timeZone = options.timeZone ?? systemTimeZone();
  const slotDays = weekDays.map((day) => daySlots(day, inputs, { ...options, timeZone }));
  const dayBounds = weekDays.map((day) => localDayBounds(day, timeZone));
  const dayOf = (t: number) => dayBounds.findIndex((b) => t >= b.start && t < b.end);

  // Per day and level: focus ms and finished shares.
  const focus = slotDays.map(() => new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0])));
  const finished = slotDays.map(() => new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0])));
  slotDays.forEach((d, i) => {
    for (const s of d.slots) {
      if (s.level) focus[i].set(s.level, (focus[i].get(s.level) ?? 0) + s.ms.discovery + s.ms.testing + s.ms.reviewing);
    }
  });

  const doneAt = new Map<string, number>();
  for (const c of inputs.stageChanges) {
    const t = toMs(c.changed_at);
    if (!c.feature_id || c.to_stage !== 'done' || dayOf(t) < 0) continue;
    doneAt.set(c.feature_id, Math.max(t, doneAt.get(c.feature_id) ?? -Infinity));
  }
  for (const [featureId, t] of doneAt) {
    const shares: { day: number; level: FlightLevel; ms: number }[] = [];
    slotDays.forEach((d, i) => {
      for (const s of d.slots) {
        const ms = s.featureMs.get(featureId) ?? 0;
        if (s.level && ms > 0) shares.push({ day: i, level: s.level, ms });
      }
    });
    const total = shares.reduce((n, x) => n + x.ms, 0);
    if (total > 0) {
      for (const x of shares) finished[x.day].set(x.level, (finished[x.day].get(x.level) ?? 0) + x.ms / total);
    } else {
      const i = dayOf(t);
      const slot = attributionSlot(slotDays[i].slots, t);
      if (slot?.level) finished[i].set(slot.level, (finished[i].get(slot.level) ?? 0) + 1);
    }
  }

  // Days with anything at any level are the units drawn.
  const active = slotDays
    .map((_, i) => i)
    .filter((i) => FLIGHT_LEVELS.some((l) => (focus[i].get(l) ?? 0) > 0 || (finished[i].get(l) ?? 0) > 0));
  const out: LevelInterval[] = [];
  for (const level of FLIGHT_LEVELS) {
    const units = active.map((i) => ({
      num: finished[i].get(level) ?? 0,
      den: (focus[i].get(level) ?? 0) / HOUR,
    }));
    const den = units.reduce((n, u) => n + u.den, 0);
    if (den <= 0) continue;
    const estimate = units.reduce((n, u) => n + u.num, 0) / den;
    const { low, high } = bootstrapRatio(units, {
      seed: options.seed,
      draws: options.draws,
    }) ?? { low: estimate, high: estimate };
    out.push({
      level,
      estimate,
      low: Math.min(low, estimate),
      high: Math.max(high, estimate),
      days: units.filter((u) => u.den > 0).length,
    });
  }
  return out;
}

/**
 * Percentile bootstrap of Σnum / Σden over units drawn with replacement, seeded
 * (mulberry32). Draws whose Σden is 0 are skipped; null when every draw is.
 */
export function bootstrapRatio(
  units: readonly { num: number; den: number }[],
  options: { seed?: number; draws?: number; level?: number } = {},
): { low: number; high: number } | null {
  if (units.length === 0) return null;
  const random = mulberry32(options.seed ?? 1);
  const draws = options.draws ?? 2000;
  const tail = (1 - (options.level ?? 0.9)) / 2;
  const ratios: number[] = [];
  for (let d = 0; d < draws; d++) {
    let num = 0;
    let den = 0;
    for (let k = 0; k < units.length; k++) {
      const u = units[Math.floor(random() * units.length)];
      num += u.num;
      den += u.den;
    }
    if (den > 0) ratios.push(num / den);
  }
  ratios.sort((a, b) => a - b);
  const low = percentile(ratios, tail);
  const high = percentile(ratios, 1 - tail);
  return low === null || high === null ? null : { low, high };
}

/** The slot an instant counts in: its own when tracked, else the latest earlier tracked slot that day. */
function attributionSlot(slots: readonly Slot[], t: number): Slot | null {
  let found: Slot | null = null;
  for (const s of slots) {
    if (s.start > t) break;
    if (s.level) found = s;
  }
  return found;
}
