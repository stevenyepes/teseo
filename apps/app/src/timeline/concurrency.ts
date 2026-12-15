import type { TimeState } from '../db/schema';

import { type DayDerivation, deriveDay, type Interval, type TimelineInputs } from './deriveTimeline';
import { daySlots, FLIGHT_LEVELS, type FlightLevel, type MetricsOptions, missedSignal } from './metrics';
import { localDayBounds, minutes, systemTimeZone, toMs } from './time';

export type ConcurrencyOptions = MetricsOptions;

export type CeilingLevel = {
  /** 4 means 4 or more. */
  level: FlightLevel;
  /** Tracked time (everything but Away) at this level: the level's `n`. */
  trackedMs: number;
  /** Agent milliseconds blocked on him while present, per tracked hour, as `insights().blocked`. */
  blockedPerHour: number | null;
  /** Missed signal minutes (as the week view's) per tracked hour. */
  missedSignalMinPerHour: number | null;
  /** Testing back to Orchestrating moves at this level, per feature worked at this level. */
  bounceBacksPerFeature: number | null;
  /** Finished features, shared between levels by tracked time, per attention hour at this level. */
  finishedPerAttnHour: number | null;
  /** `trackedMs` reaches `verdictMinHours` (default 10). */
  enough: boolean;
};

export type ConcurrencyCeiling = {
  /** Levels from the 15-minute features-in-flight slots of the week view. */
  byFeatures: CeilingLevel[];
  /** Levels from main agent runs working or blocked on him at the same moment. */
  byAgents: CeilingLevel[];
  /** The lowest level where blocked time or missed signal jumps (see `ceilingOf`), agents first. */
  ceiling: { by: 'features' | 'agents'; level: FlightLevel } | null;
};

/** A stretch of time with one level, and what happened in it. */
type Unit = {
  start: number;
  end: number;
  /** Null when nothing was tracked in it. */
  level: FlightLevel | null;
  trackedMs: number;
  attentionMs: number;
  blockedMs: number;
  missedMs: number;
  featureMs: Map<string, number>;
};

type DayUnits = { bounds: Interval; features: Unit[]; agents: Unit[] };

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
const HOUR = minutes(60);
const ATTENTION = new Set<TimeState>(['discovery', 'testing', 'reviewing', 'steering']);
const TRACKED: readonly TimeState[] = ['discovery', 'testing', 'reviewing', 'steering', 'waiting'];
/** A level counts as a jump when blocked time or missed signal is at least this times the level below ... */
const JUMP = 1.5;
/** ... and at least this much higher in absolute terms: 5 blocked minutes per tracked hour ... */
const MIN_BLOCKED_RISE = minutes(5);
/** ... or 2 missed-signal minutes per tracked hour. */
const MIN_MISSED_RISE = 2;

/**
 * Insight 2, "your concurrency ceiling": blocked time, missed signal, bounce-backs and
 * throughput at each level of concurrency, measured two ways. By features, each
 * 15-minute slot takes its features-in-flight level, as in the week view. By agents,
 * each moment takes the number of main runs (sessions) that are working or stopped
 * with a signal for him; tracked time with none counts as level 1. A fresh session not
 * yet prompted is no signal and does not count.
 *
 * Correlational only: busy days may simply be harder days.
 * `inputs.events` should cover the span plus a few hours before it.
 */
export function concurrencyCeiling(
  days: readonly string[],
  inputs: TimelineInputs,
  options: ConcurrencyOptions = {},
): ConcurrencyCeiling {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const minMs = (options.verdictMinHours ?? 10) * HOUR;
  const timed = inputs.events.map((e) => ({ e, at: toMs(e.occurred_at) }));

  const perDay: DayUnits[] = [];
  for (const day of days) {
    const bounds = localDayBounds(day, timeZone);
    if (bounds.start > now) continue;
    const events = timed.filter((t) => t.at >= bounds.start - MARGIN && t.at < bounds.end + MARGIN).map((t) => t.e);
    const dayInputs = { ...inputs, events };
    const derived = deriveDay(day, dayInputs, options);
    const blocked = blockedIntervals(derived, Math.min(bounds.end, now));
    perDay.push({
      bounds,
      features: featureUnits(day, dayInputs, options, derived, blocked),
      agents: agentUnits(derived, blocked, options),
    });
  }

  // Finished features (last move to Done in the span) and bounce-backs, as in the week view.
  const inSpan = (t: number) => t <= now && perDay.some((d) => t >= d.bounds.start && t < d.bounds.end);
  const doneAt = new Map<string, number>();
  const bounces: number[] = [];
  for (const c of inputs.stageChanges) {
    const t = toMs(c.changed_at);
    if (!c.feature_id || !inSpan(t)) continue;
    if (c.to_stage === 'done') doneAt.set(c.feature_id, Math.max(t, doneAt.get(c.feature_id) ?? -Infinity));
    if (c.from_stage === 'testing' && c.to_stage === 'orchestrating') bounces.push(t);
  }

  const byFeatures = levels(
    perDay.map((d) => ({ bounds: d.bounds, units: d.features })),
    doneAt,
    bounces,
    minMs,
  );
  const byAgents = levels(
    perDay.map((d) => ({ bounds: d.bounds, units: d.agents })),
    doneAt,
    bounces,
    minMs,
  );
  const agentsLevel = ceilingOf(byAgents);
  const featuresLevel = ceilingOf(byFeatures);
  return {
    byFeatures,
    byAgents,
    ceiling:
      agentsLevel !== null
        ? { by: 'agents', level: agentsLevel }
        : featuresLevel !== null
          ? { by: 'features', level: featuresLevel }
          : null,
  };
}

/**
 * The lowest level L with enough data whose blocked time or missed signal per hour is
 * at least 1.5 times level L−1's and also higher by a minimum absolute rise (5 blocked
 * minutes or 2 missed-signal minutes per tracked hour), when L−1 has enough data too.
 * So zero to a few seconds per hour names no ceiling.
 */
function ceilingOf(levels: readonly CeilingLevel[]): FlightLevel | null {
  const jumped = (now: number | null, before: number | null, minRise: number) =>
    now !== null && before !== null && now >= JUMP * before && now - before >= minRise;
  for (let i = 1; i < levels.length; i++) {
    const [below, here] = [levels[i - 1], levels[i]];
    if (!below.enough || !here.enough) continue;
    if (
      jumped(here.blockedPerHour, below.blockedPerHour, MIN_BLOCKED_RISE) ||
      jumped(here.missedSignalMinPerHour, below.missedSignalMinPerHour, MIN_MISSED_RISE)
    ) {
      return here.level;
    }
  }
  return null;
}

function levels(
  days: { bounds: Interval; units: Unit[] }[],
  doneAt: Map<string, number>,
  bounces: readonly number[],
  minMs: number,
): CeilingLevel[] {
  const byLevel = new Map<FlightLevel, Unit[]>(FLIGHT_LEVELS.map((l) => [l, []]));
  for (const d of days) for (const u of d.units) if (u.level) byLevel.get(u.level)?.push(u);

  // A moment belongs to its own unit when something was tracked there, else to the
  // latest earlier tracked unit that day (a Done or a bounce often lands just after).
  const levelAt = (t: number): FlightLevel | null => {
    const day = days.find((d) => t >= d.bounds.start && t < d.bounds.end);
    let found: FlightLevel | null = null;
    for (const u of day?.units ?? []) {
      if (u.start > t) break;
      if (u.level) found = u.level;
    }
    return found;
  };

  const finished = new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0]));
  for (const [featureId, t] of doneAt) {
    const perLevel = FLIGHT_LEVELS.map((l) =>
      (byLevel.get(l) ?? []).reduce((sum, u) => sum + (u.featureMs.get(featureId) ?? 0), 0),
    );
    const total = perLevel.reduce((a, b) => a + b, 0);
    if (total > 0) {
      FLIGHT_LEVELS.forEach((l, i) => finished.set(l, (finished.get(l) ?? 0) + perLevel[i] / total));
    } else {
      const level = levelAt(t);
      if (level) finished.set(level, (finished.get(level) ?? 0) + 1);
    }
  }
  const bouncesAt = new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0]));
  for (const t of bounces) {
    const level = levelAt(t);
    if (level) bouncesAt.set(level, (bouncesAt.get(level) ?? 0) + 1);
  }

  return FLIGHT_LEVELS.map((level) => {
    const units = byLevel.get(level) ?? [];
    const sum = (pick: (u: Unit) => number) => units.reduce((n, u) => n + pick(u), 0);
    const trackedMs = sum((u) => u.trackedMs);
    const attentionMs = sum((u) => u.attentionMs);
    const hours = trackedMs / HOUR;
    const worked = new Set(units.flatMap((u) => [...u.featureMs.keys()])).size;
    return {
      level,
      trackedMs,
      blockedPerHour: trackedMs > 0 ? sum((u) => u.blockedMs) / hours : null,
      missedSignalMinPerHour: trackedMs > 0 ? sum((u) => u.missedMs) / minutes(1) / hours : null,
      bounceBacksPerFeature: worked > 0 ? (bouncesAt.get(level) ?? 0) / worked : null,
      finishedPerAttnHour: attentionMs > 0 ? (finished.get(level) ?? 0) / (attentionMs / HOUR) : null,
      enough: trackedMs >= minMs,
    };
  });
}

/** Agent time stopped with a signal for him while he was present, as `insights().blocked`. */
function blockedIntervals(derived: DayDerivation, end: number): Interval[] {
  const present = derived.stretches.filter((s) => s.state !== 'away');
  const out: Interval[] = [];
  for (const seg of derived.segments) {
    if (seg.mode !== 'idle' || seg.signalSince === null) continue;
    const from = Math.max(seg.start, derived.bounds.start);
    const to = Math.min(seg.end, end);
    for (const p of present) {
      const s = Math.max(from, p.start);
      const e = Math.min(to, p.end);
      if (e > s) out.push({ start: s, end: e });
    }
  }
  return out;
}

/** Overlap of `[start, end)` with each interval, summed (two intervals at once count twice). */
function overlap(intervals: readonly Interval[], start: number, end: number): number {
  return intervals.reduce((sum, i) => sum + Math.max(0, Math.min(end, i.end) - Math.max(start, i.start)), 0);
}

function featureUnits(
  day: string,
  inputs: TimelineInputs,
  options: ConcurrencyOptions,
  derived: DayDerivation,
  blocked: readonly Interval[],
): Unit[] {
  return daySlots(day, inputs, options, derived).slots.map((s) => ({
    start: s.start,
    end: s.end,
    level: s.level,
    trackedMs: TRACKED.reduce((sum, state) => sum + s.ms[state], 0),
    attentionMs: [...ATTENTION].reduce((sum, state) => sum + s.ms[state], 0),
    blockedMs: overlap(blocked, s.start, s.end),
    missedMs: s.missedMs,
    featureMs: s.featureMs,
  }));
}

/**
 * The day cut wherever a stretch, an agent segment, blocked time or missed signal
 * starts or ends, so each piece has one level: the main runs working or stopped with a
 * signal in it.
 */
function agentUnits(derived: DayDerivation, blocked: readonly Interval[], options: ConcurrencyOptions): Unit[] {
  const { bounds, stretches, segments } = derived;
  const missed = missedSignal(derived, options);
  const busy = segments
    .filter((s) => s.mode === 'working' || s.signalSince !== null)
    .map((s) => ({ start: s.start, end: s.end, run: s.sessionId.split('#')[0] }));

  const cuts = new Set<number>();
  for (const i of [...stretches, ...busy, ...blocked, ...missed]) cuts.add(i.start).add(i.end);
  const points = [...cuts].filter((t) => t >= bounds.start && t <= bounds.end).sort((a, b) => a - b);

  const units: Unit[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [start, end] = [points[i], points[i + 1]];
    const stretch = stretches.find((s) => s.start <= start && s.end >= end);
    if (!stretch || stretch.state === 'away') continue;
    const runs = new Set(busy.filter((b) => b.start <= start && b.end >= end).map((b) => b.run));
    const length = end - start;
    units.push({
      start,
      end,
      level: Math.min(4, Math.max(1, runs.size)) as FlightLevel,
      trackedMs: length,
      attentionMs: ATTENTION.has(stretch.state) ? length : 0,
      blockedMs: overlap(blocked, start, end),
      missedMs: overlap(missed, start, end),
      featureMs: new Map(stretch.featureId ? [[stretch.featureId, length]] : []),
    });
  }
  return units;
}
