import { type AgentRun, deriveAgentRuns } from './agents';
import {
  type DayDerivation,
  type DayPrep,
  deriveDay,
  type Interval,
  prepareDays,
  type TimelineInputs,
  type TimelineOptions,
} from './deriveTimeline';
import { linkWork, type WorkLinks } from './linkSessions';
import { type DaySlots, daySlots, type MetricsOptions } from './metrics';
import { derivePullRequests, type PrSummary } from './pullRequests';
import { localDayBounds, minutes, systemTimeZone, toMs } from './time';
import type { EventRow } from './types';

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);

/**
 * Work shared by the modules of one `insights()` call (or any caller that runs several
 * modules over the same inputs): each day is derived once, not once per module, and the
 * whole-input derivations (agent runs, pull requests, links) once per `now`.
 *
 * It memoises for one set of `inputs` only and lives as long as the caller keeps it, so
 * it is never global: inputs change between calls. Every answer is exactly what the
 * plain function returns for the same arguments; the modules take a context as an
 * optional last parameter and make their own when they get none (or one for other inputs).
 * Callers must not change what it returns.
 */
export type DerivationContext = {
  readonly inputs: TimelineInputs;
  /** `localDayBounds(day, timeZone)`. */
  bounds(day: string, timeZone: string): Interval;
  /** Events with `from <= occurred_at < to`, in their order in `inputs.events`. */
  eventsBetween(from: number, to: number): readonly EventRow[];
  /** `deriveDay` from the day's events and the 180 minutes either side, as every module derives a day. */
  day(day: string, options: TimelineOptions): DayDerivation;
  /** `daySlots` over `day(day, options)`. */
  slots(day: string, options: MetricsOptions): DaySlots;
  /** `deriveAgentRuns(inputs, now)`. */
  agentRuns(now: string): AgentRun[];
  /** `derivePullRequests(inputs, now)`. */
  pullRequests(now: string): PrSummary[];
  /** `linkWork` over all of `inputs`. */
  links(): WorkLinks;
};

/** A new context for `inputs`. Keep it for one call; make a new one when the inputs change. */
export function createDerivationContext(inputs: TimelineInputs): DerivationContext {
  // Events with a valid time, ordered by it, each with its index in `inputs.events`.
  let sorted: { at: number; index: number }[] | null = null;
  const timeline = () => {
    if (!sorted) {
      sorted = [];
      inputs.events.forEach((e, index) => {
        const at = toMs(e.occurred_at);
        if (!Number.isNaN(at)) sorted?.push({ at, index });
      });
      sorted.sort((a, b) => a.at - b.at || a.index - b.index);
    }
    return sorted;
  };
  /** First position in `list` whose time is at least `t`. */
  const lowerBound = (list: { at: number }[], t: number) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].at < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const boundsMemo = new Map<string, Interval>();
  const windows = new Map<string, readonly EventRow[]>();
  const days = new Map<string, DayDerivation>();
  const slotDays = new Map<string, DaySlots>();
  const runs = new Map<string, AgentRun[]>();
  const prs = new Map<string, PrSummary[]>();
  let linked: WorkLinks | null = null;
  let prep: DayPrep | null = null;
  const derive = (day: string, options: TimelineOptions) =>
    deriveDay(day, dayInputs(day, options), options, (prep ??= prepareDays(inputs)));

  const context: DerivationContext = {
    inputs,
    bounds(day, timeZone) {
      const key = `${day}|${timeZone}`;
      let b = boundsMemo.get(key);
      if (!b) boundsMemo.set(key, (b = localDayBounds(day, timeZone)));
      return { start: b.start, end: b.end };
    },
    eventsBetween(from, to) {
      const key = `${from}|${to}`;
      let out = windows.get(key);
      if (!out) {
        const list = timeline();
        const indices: number[] = [];
        for (let i = lowerBound(list, from); i < list.length && list[i].at < to; i++) indices.push(list[i].index);
        indices.sort((a, b) => a - b);
        windows.set(key, (out = indices.map((i) => inputs.events[i])));
      }
      return out;
    },
    day(day, options) {
      const key = dayKey(day, options);
      // Without a fixed `now` the answer depends on the clock, so it is not kept.
      if (key === null) return derive(day, options);
      let d = days.get(key);
      if (!d) days.set(key, (d = derive(day, options)));
      return d;
    },
    slots(day, options) {
      const key = dayKey(day, options);
      const grace = options.missedSignalGraceMinutes ?? 2;
      if (key === null) return daySlots(day, dayInputs(day, options), options, context.day(day, options));
      const slotKey = `${key}|${grace}`;
      let s = slotDays.get(slotKey);
      if (!s) slotDays.set(slotKey, (s = daySlots(day, dayInputs(day, options), options, context.day(day, options))));
      return s;
    },
    agentRuns(now) {
      let r = runs.get(now);
      if (!r) runs.set(now, (r = deriveAgentRuns(inputs, now)));
      return r;
    },
    pullRequests(now) {
      let p = prs.get(now);
      if (!p) prs.set(now, (p = derivePullRequests(inputs, now)));
      return p;
    },
    links() {
      linked ??= linkWork(inputs.events, inputs.features, inputs.overrides, inputs.projects, inputs.featureBranches);
      return linked;
    },
  };

  /** The inputs a module derives one day from: the day's events and the margin either side. */
  const dayInputs = (day: string, options: TimelineOptions): TimelineInputs => {
    const b = context.bounds(day, options.timeZone ?? systemTimeZone());
    return { ...inputs, events: context.eventsBetween(b.start - MARGIN, b.end + MARGIN) };
  };

  return context;
}

/** `context` when it was made for these inputs, else a new one. */
export function contextFor(inputs: TimelineInputs, context?: DerivationContext): DerivationContext {
  return context && context.inputs === inputs ? context : createDerivationContext(inputs);
}

/** What `deriveDay` reads from the options, or null when `now` is the clock. */
function dayKey(day: string, options: TimelineOptions): string | null {
  if (options.now === undefined) return null;
  const now = new Date(options.now).getTime();
  return [
    day,
    options.timeZone ?? systemTimeZone(),
    options.awayThresholdMinutes ?? 15,
    options.maxSessionGapMinutes ?? 180,
    now,
  ].join('|');
}
