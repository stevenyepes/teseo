import type { TimeState } from '../db/schema';

import { type DayDerivation, deriveDay, type Interval, type TimelineInputs, type TimelineOptions } from './deriveTimeline';
import { localDayBounds, minutes, toMs } from './time';

/** Features in flight in a 15-minute slot: 1, 2, 3, or 4 meaning 4 or more. */
export type FlightLevel = 1 | 2 | 3 | 4;
export const FLIGHT_LEVELS: readonly FlightLevel[] = [1, 2, 3, 4];

export type MetricsOptions = TimelineOptions & {
  /** Minutes an agent may sit stopped before the rest counts as a missed signal. Default 2. */
  missedSignalGraceMinutes?: number;
  /** Tracked hours a level needs before the week view may draw a verdict from it. Default 10. */
  verdictMinHours?: number;
};

/** Attention totals for a span of time. Hours are unrounded; screens round. */
export type AttentionTotals = {
  /** Discovery, Testing, Reviewing, Steering and Waiting together. Away is not tracked time. */
  trackedHours: number;
  /** Discovery, Testing and Reviewing. */
  focusHours: number;
  discoveryHours: number;
  testingHours: number;
  reviewingHours: number;
  steeringHours: number;
  waitingHours: number;
  /** Waiting over tracked time, 0 to 1, or null with no tracked time. */
  waitingShare: number | null;
  /**
   * Agent-minutes an agent sat stopped (after `agent_stopped` or `needs_input`)
   * beyond the grace period before he answered, counted only while he was
   * present. Two agents ignored at once count twice.
   */
  missedSignalMinutes: number;
};

export type Metrics = AttentionTotals & {
  /** Distinct features moved to Done in the span. */
  featuresFinished: number;
  /** Testing back to Orchestrating moves in the span. */
  bounceBacks: number;
};

export type LevelMetrics = Metrics & {
  level: FlightLevel;
  /** '1', '2', '3' or '4+'. */
  label: string;
  /**
   * Finished features are shared between levels by where their tracked time in
   * the span went, so this can be fractional. A finished feature with no tracked
   * time in the span counts at the level of the slot where it was marked Done.
   */
  featuresFinished: number;
  /** Features with tracked time at this level. */
  featuresWorked: number;
  finishedPerFocusHour: number | null;
  missedSignalMinutesPerHour: number | null;
  bounceBacksPerFeature: number | null;
  /** True once the level has at least `verdictMinHours` tracked hours. */
  hasEnoughData: boolean;
};

export type DayMetrics = Metrics & { day: string; levels: LevelMetrics[] };
export type WeekMetrics = Metrics & {
  weekStart: string;
  days: DayMetrics[];
  levels: LevelMetrics[];
};

const SLOT = minutes(15);
const HOUR = minutes(60);
const TRACKED: readonly TimeState[] = ['discovery', 'testing', 'reviewing', 'steering', 'waiting'];

type StateMs = Record<TimeState, number>;

/** One 15-minute slot of a day. */
export type Slot = {
  start: number;
  end: number;
  /** Null when nothing was tracked in the slot. */
  level: FlightLevel | null;
  ms: StateMs;
  missedMs: number;
  /** Tracked milliseconds per feature (stretches with a feature). */
  featureMs: Map<string, number>;
};

export type DaySlots = { day: string; bounds: Interval; slots: Slot[] };

/**
 * Numbers for one local day (spec "Metrics and the multitasking question").
 * `inputs` should cover the day plus a few hours before it, as for `deriveTimeline`.
 */
export function dayMetrics(day: string, inputs: TimelineInputs, options: MetricsOptions = {}): DayMetrics {
  const slots = daySlots(day, inputs, options);
  return { day, ...summarize([slots], inputs, options) };
}

/**
 * Numbers for the seven local days starting at `weekStart` (`YYYY-MM-DD`), with
 * each day's numbers and the per-level breakdown for the whole week.
 */
export function weekMetrics(weekStart: string, inputs: TimelineInputs, options: MetricsOptions = {}): WeekMetrics {
  const days = Array.from({ length: 7 }, (_, i) => daySlots(addDays(weekStart, i), inputs, options));
  return {
    weekStart,
    days: days.map((d) => ({ day: d.day, ...summarize([d], inputs, options) })),
    ...summarize(days, inputs, options),
  };
}

/** The day's 15-minute slots. Pass `derived` when the caller already has the day's derivation. */
export function daySlots(
  day: string,
  inputs: TimelineInputs,
  options: MetricsOptions,
  derived: DayDerivation = deriveDay(day, inputs, options),
): DaySlots {
  const { bounds, stretches, segments, links } = derived;
  const missed = missedSignal(derived, options);
  // Each slot only looks at what may overlap it, in the original order, so sums match.
  const stretchesIn = bucketBySlot(bounds, stretches);
  const segmentsIn = bucketBySlot(bounds, segments);
  const missedIn = bucketBySlot(bounds, missed);

  const slots: Slot[] = [];
  for (let start = bounds.start, k = 0; start < bounds.end; start += SLOT, k++) {
    const end = Math.min(start + SLOT, bounds.end);
    const ms: StateMs = { discovery: 0, testing: 0, reviewing: 0, steering: 0, waiting: 0, away: 0 };
    const featureMs = new Map<string, number>();
    const inFlight = new Set<string>();

    for (const s of stretchesIn[k]) {
      const overlap = Math.min(end, s.end) - Math.max(start, s.start);
      if (overlap <= 0) continue;
      ms[s.state] += overlap;
      if (s.state !== 'away' && s.featureId) {
        featureMs.set(s.featureId, (featureMs.get(s.featureId) ?? 0) + overlap);
        inFlight.add(s.featureId);
      }
    }
    // Features with an open agent session in the slot. An Unassigned session counts as one unknown feature.
    for (const seg of segmentsIn[k]) {
      if (seg.start < end && seg.end > start) inFlight.add(links.get(seg.sessionId) ?? `session:${seg.sessionId}`);
    }

    const tracked = TRACKED.reduce((sum, state) => sum + ms[state], 0);
    const missedMs = missedIn[k].reduce((sum, i) => sum + Math.max(0, Math.min(end, i.end) - Math.max(start, i.start)), 0);
    const level = tracked > 0 ? (Math.min(4, Math.max(1, inFlight.size)) as FlightLevel) : null;
    slots.push({ start, end, level, ms, missedMs, featureMs });
  }
  return { day, bounds, slots };
}

/**
 * For each 15-minute slot of the day, the intervals that may overlap it (a slot either
 * side too), in their order in `list`. Callers still test the overlap; leaving out
 * intervals that cannot overlap only adds fewer zeros, so totals are unchanged.
 */
export function bucketBySlot<T extends Interval>(bounds: Interval, list: readonly T[]): T[][] {
  const count = Math.max(0, Math.ceil((bounds.end - bounds.start) / SLOT));
  const out: T[][] = Array.from({ length: count }, () => []);
  for (const i of list) {
    if (!Number.isFinite(i.start) || !Number.isFinite(i.end)) {
      // Odd values compare as the plain loop would compare them.
      for (const slot of out) slot.push(i);
      continue;
    }
    const first = Math.max(0, Math.floor((i.start - bounds.start) / SLOT) - 1);
    const last = Math.min(count - 1, Math.ceil((i.end - bounds.start) / SLOT));
    for (let k = first; k <= last; k++) out[k].push(i);
  }
  return out;
}

function summarize(
  days: DaySlots[],
  inputs: TimelineInputs,
  options: MetricsOptions,
): Metrics & { levels: LevelMetrics[] } {
  const minHours = options.verdictMinHours ?? 10;
  const slots = days.flatMap((d) => d.slots);
  const inSpan = (t: number) => days.some((d) => t >= d.bounds.start && t < d.bounds.end);
  const slotAt = (t: number) => attributionSlot(days, t);

  // Finished: the last move to Done in the span, per feature.
  const doneAt = new Map<string, number>();
  const bounces: number[] = [];
  for (const c of inputs.stageChanges) {
    const t = toMs(c.changed_at);
    if (!c.feature_id || !inSpan(t)) continue;
    if (c.to_stage === 'done') doneAt.set(c.feature_id, Math.max(t, doneAt.get(c.feature_id) ?? -Infinity));
    if (c.from_stage === 'testing' && c.to_stage === 'orchestrating') bounces.push(t);
  }

  const levelSlots = new Map<FlightLevel, Slot[]>(FLIGHT_LEVELS.map((l) => [l, []]));
  for (const s of slots) if (s.level) levelSlots.get(s.level)?.push(s);

  // Share each finished feature between levels by its tracked time.
  const finishedAt = new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0]));
  for (const [featureId, t] of doneAt) {
    const perLevel = FLIGHT_LEVELS.map((l) => sumFeature(levelSlots.get(l) ?? [], featureId));
    const total = perLevel.reduce((a, b) => a + b, 0);
    if (total > 0) {
      FLIGHT_LEVELS.forEach((l, i) => finishedAt.set(l, (finishedAt.get(l) ?? 0) + perLevel[i] / total));
    } else {
      const level = slotAt(t)?.level;
      if (level) finishedAt.set(level, (finishedAt.get(level) ?? 0) + 1);
    }
  }

  const bouncesAt = new Map<FlightLevel, number>(FLIGHT_LEVELS.map((l) => [l, 0]));
  for (const t of bounces) {
    const level = slotAt(t)?.level;
    if (level) bouncesAt.set(level, (bouncesAt.get(level) ?? 0) + 1);
  }

  const levels: LevelMetrics[] = FLIGHT_LEVELS.map((level) => {
    const group = levelSlots.get(level) ?? [];
    const totals = attention(group);
    const featuresFinished = finishedAt.get(level) ?? 0;
    const bounceBacks = bouncesAt.get(level) ?? 0;
    const featuresWorked = new Set(group.flatMap((s) => [...s.featureMs.keys()])).size;
    return {
      level,
      label: level === 4 ? '4+' : String(level),
      ...totals,
      featuresFinished,
      bounceBacks,
      featuresWorked,
      finishedPerFocusHour: totals.focusHours > 0 ? featuresFinished / totals.focusHours : null,
      missedSignalMinutesPerHour: totals.trackedHours > 0 ? totals.missedSignalMinutes / totals.trackedHours : null,
      bounceBacksPerFeature: featuresWorked > 0 ? bounceBacks / featuresWorked : null,
      hasEnoughData: totals.trackedHours >= minHours,
    };
  });

  return {
    ...attention(slots),
    featuresFinished: doneAt.size,
    bounceBacks: bounces.length,
    levels,
  };
}

/**
 * Missed signal: the part of each stopped stretch past the grace period, while he was
 * present. Tagged with the session, so a feature's share can be picked out.
 */
export function missedSignal(derived: DayDerivation, options: MetricsOptions): (Interval & { sessionId: string })[] {
  const { bounds, stretches, segments } = derived;
  const grace = minutes(options.missedSignalGraceMinutes ?? 2);
  const present = stretches.filter((s) => s.state !== 'away');
  const missed: (Interval & { sessionId: string })[] = [];
  for (const seg of segments) {
    if (seg.mode !== 'idle' || seg.signalSince === null) continue;
    const start = Math.max(seg.start, seg.signalSince + grace, bounds.start);
    const end = Math.min(seg.end, bounds.end);
    for (const p of present) {
      const s = Math.max(start, p.start);
      const e = Math.min(end, p.end);
      if (e > s) missed.push({ start: s, end: e, sessionId: seg.sessionId });
    }
  }
  return missed;
}

/**
 * Attention totals for one feature over the given local days: the stretches the
 * timeline attributes to it, and missed signal on the agent sessions linked to it
 * (spec J5, "the feature's totals"). Overrides apply as on Today.
 * `inputs` should cover the days plus a few hours before the first.
 */
export function featureAttention(
  featureId: string,
  days: readonly string[],
  inputs: TimelineInputs,
  options: MetricsOptions = {},
): AttentionTotals {
  const ms: StateMs = { discovery: 0, testing: 0, reviewing: 0, steering: 0, waiting: 0, away: 0 };
  let missedMs = 0;
  for (const day of days) {
    const derived = deriveDay(day, inputs, options);
    for (const s of derived.stretches) {
      if (s.featureId === featureId) ms[s.state] += s.end - s.start;
    }
    for (const m of missedSignal(derived, options)) {
      if (derived.links.get(m.sessionId) === featureId) missedMs += m.end - m.start;
    }
  }
  return attention([{ ms, missedMs }]);
}

function attention(slots: Pick<Slot, 'ms' | 'missedMs'>[]): AttentionTotals {
  const total = (state: TimeState) => slots.reduce((sum, s) => sum + s.ms[state], 0) / HOUR;
  const discoveryHours = total('discovery');
  const testingHours = total('testing');
  const reviewingHours = total('reviewing');
  const steeringHours = total('steering');
  const waitingHours = total('waiting');
  const trackedHours = discoveryHours + testingHours + reviewingHours + steeringHours + waitingHours;
  return {
    trackedHours,
    focusHours: discoveryHours + testingHours + reviewingHours,
    discoveryHours,
    testingHours,
    reviewingHours,
    steeringHours,
    waitingHours,
    waitingShare: trackedHours > 0 ? waitingHours / trackedHours : null,
    missedSignalMinutes: slots.reduce((sum, s) => sum + s.missedMs, 0) / minutes(1),
  };
}

function sumFeature(slots: Slot[], featureId: string): number {
  return slots.reduce((sum, s) => sum + (s.featureMs.get(featureId) ?? 0), 0);
}

/**
 * The slot an instant belongs to for levels: its own slot when something was
 * tracked there, else the latest earlier tracked slot that day (a Done or a
 * bounce often lands just after testing stops).
 */
function attributionSlot(days: DaySlots[], t: number): Slot | null {
  const day = days.find((d) => t >= d.bounds.start && t < d.bounds.end);
  if (!day) return null;
  let found: Slot | null = null;
  for (const s of day.slots) {
    if (s.start > t) break;
    if (s.level) found = s;
  }
  return found;
}

/** `YYYY-MM-DD` plus `n` calendar days. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Start and end (exclusive) of the seven local days from `weekStart`, for bounding queries. */
export function weekBounds(weekStart: string, timeZone: string): Interval {
  return {
    start: localDayBounds(weekStart, timeZone).start,
    end: localDayBounds(addDays(weekStart, 6), timeZone).end,
  };
}
