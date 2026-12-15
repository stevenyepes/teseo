import { deriveAgentRuns } from './agents';
import { contextFor, type DerivationContext } from './context';
import type { DayDerivation, Interval, TimelineInputs, TimelineOptions } from './deriveTimeline';
import { addDays } from './metrics';
import { percentile } from './stats';
import { minutes, systemTimeZone, toIso, toMs } from './time';
import type { EventRow, FeatureRow, PullRequestRow } from './types';
import { waitingOnYou } from './waiting';

export type ReviewQueueDay = {
  day: string;
  /** Most items waiting on Steven at one sample that day. */
  maxDepth: number;
  /** Age of the oldest item at any sample that day. */
  oldestMs: number;
};

/** Insights 5 and 6 (flow and the review queue) with their counter-metrics. */
export type Flow = {
  /** Features whose last move to Done is in the span: the n of the throughput and the two rates. */
  finished: number;
  /** Finished features with a cycle start before their Done: the n of the two flow efficiencies. */
  cycles: number;
  /** Time-weighted features in Discovery, Orchestrating or Testing over the span. */
  wipAvg: number | null;
  /** Finished / weeks in span. */
  throughputPerWeek: number | null;
  /** Attention / cycle time, over finished features (median). */
  humanFlowEff: number | null;
  /** union(attention, agent working) / cycle time, over finished features (median). */
  systemFlowEff: number | null;
  /** Bounce-backs on features finished in span / finished. */
  bounceBackRate: number | null;
  /** Finished features with no testing session / finished. */
  untestedShare: number | null;
  /** `waitingOnYou` sampled hourly while present; only days with at least one sample. */
  reviewQueue: ReviewQueueDay[];
  /** Days with at least one review queue sample (`reviewQueue.length`): the n of the queue figures. */
  reviewQueueDays: number;
  /** Last-third mean depth > first-third mean depth by 50%; null under 3 sampled days. */
  reviewQueueGrowing: boolean | null;
};

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
/** `deriveAgentRuns` closes any run silent this long. */
const MAX_SILENCE = minutes(180);
const HOUR = minutes(60);
const ATTENTION = new Set(['discovery', 'testing', 'reviewing', 'steering']);
const IN_PROGRESS = new Set(['discovery', 'orchestrating', 'testing']);

type Move = { at: number; from: string | null; to: string | null };

/**
 * Flow over a span of local days (contract "Engine modules", I.3).
 *
 * - The span is each day up to `now`; days not started yet are left out.
 * - Finished: features whose last move to Done is in the span (as `insights().flow`).
 *   Cycle time runs from the first move to Orchestrating (else out of Idea) to that Done;
 *   finished features without a start are left out of the two flow efficiencies.
 * - Attention for a feature is its Discovery, Testing, Reviewing and Steering stretches
 *   inside its cycle; agent time is its linked sessions' working segments inside its cycle.
 * - Bounce-backs are moves from Testing to Orchestrating at or before the feature's Done.
 *   A feature counts as tested with a testing session that started at or before its Done.
 * - The review queue is sampled at the start of each present stretch (anything but Away)
 *   and every hour after while he stays present. Each sample replays `waitingOnYou` as it
 *   was at that instant: stages, pull request state and feature views from then.
 *
 * `inputs.events` should cover the span plus a few hours before it, and, for the flow
 * efficiencies, the cycles of the features finished in the span. `inputs.stageChanges`
 * should hold each feature's whole history. Pass `context` to share the days with other modules.
 */
export function flow(
  days: readonly string[],
  inputs: TimelineInputs,
  options: TimelineOptions = {},
  context?: DerivationContext,
): Flow {
  const ctx = contextFor(inputs, context);
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const localDay = localDayIn(timeZone);
  const dayOptions: TimelineOptions = {
    ...options,
    timeZone,
    now: new Date(now),
  };
  const derive = (day: string) => ctx.day(day, dayOptions);

  const span = days.map((day) => ({ day, bounds: ctx.bounds(day, timeZone) })).filter((d) => d.bounds.start < now);
  const windows = span.map((d) => ({
    start: d.bounds.start,
    end: Math.min(d.bounds.end, now),
  }));
  const windowMs = windows.reduce((n, w) => n + w.end - w.start, 0);
  const inSpan = (t: number) => windows.some((w) => t >= w.start && t < w.end);

  const history = moves(inputs, now);
  const stageAt = stageLookup(history);

  // Work in progress, weighted by time.
  let wipMs = 0;
  const ids = new Set([...inputs.features.map((f) => f.id), ...history.keys()]);
  // With the days in order, each stage span only visits the windows it can overlap.
  const ordered = windows.every((w, i) => i === 0 || windows[i - 1].end <= w.start);
  for (const id of ids) {
    for (const s of stageSpans(id, inputs.features, history)) {
      if (!IN_PROGRESS.has(s.stage ?? '')) continue;
      let i = 0;
      if (ordered && !Number.isNaN(s.start) && !Number.isNaN(s.end)) {
        // Windows ending at or before the span's start add nothing.
        let hi = windows.length;
        while (i < hi) {
          const mid = (i + hi) >> 1;
          if (windows[mid].end <= s.start) i = mid + 1;
          else hi = mid;
        }
      }
      for (; i < windows.length; i++) {
        const w = windows[i];
        if (ordered && w.start >= s.end) break;
        wipMs += Math.max(0, Math.min(s.end, w.end) - Math.max(s.start, w.start));
      }
    }
  }

  // Finished features, their cycles and counter-metrics.
  const doneAt = new Map<string, number>();
  for (const [id, list] of history) {
    for (const m of list) if (m.to === 'done' && inSpan(m.at)) doneAt.set(id, Math.max(m.at, doneAt.get(id) ?? 0));
  }
  const human: number[] = [];
  const system: number[] = [];
  let bounces = 0;
  let untested = 0;
  for (const [id, done] of doneAt) {
    const list = history.get(id) ?? [];
    bounces += list.filter((m) => m.from === 'testing' && m.to === 'orchestrating' && m.at <= done).length;
    const tested = inputs.testingSessions.some((s) => s.feature_id === id && toMs(s.started_at) <= done);
    if (!tested) untested += 1;

    const start = (list.find((m) => m.to === 'orchestrating') ?? list.find((m) => m.to && m.to !== 'idea'))?.at;
    if (start === undefined || start >= done) continue;
    const cycle: Interval = { start, end: done };
    const attention: Interval[] = [];
    const agent: Interval[] = [];
    // Each local day of the cycle, from the one it started on to the one with its Done.
    for (let day = localDay(start); ; day = addDays(day, 1)) {
      const d = derive(day);
      for (const s of d.stretches) {
        if (s.featureId === id && ATTENTION.has(s.state)) push(attention, clip(s, cycle));
      }
      const within: Interval = {
        start: Math.max(cycle.start, d.bounds.start),
        end: Math.min(cycle.end, d.bounds.end, now),
      };
      for (const seg of d.segments) {
        if (seg.mode === 'working' && d.links.get(seg.sessionId) === id) push(agent, clip(seg, within));
      }
      if (d.bounds.end > done) break;
    }
    const length = done - start;
    human.push(total(attention) / length);
    system.push(total(union([...attention, ...agent])) / length);
  }
  human.sort((a, b) => a - b);
  system.sort((a, b) => a - b);
  const finished = doneAt.size;

  // The review queue, replayed hourly while he was present.
  const inputsAt = replay(inputs, now, stageAt);
  const reviewQueue: ReviewQueueDay[] = [];
  for (const { day, bounds } of span) {
    const samples = presentStretches(derive(day)).flatMap((p) => {
      const out: number[] = [];
      for (let t = p.start; t < p.end; t += HOUR) out.push(t);
      return out;
    });
    if (samples.length === 0) continue;
    const sessions = bySession(ctx.eventsBetween(bounds.start - MARGIN, bounds.end));
    let maxDepth = 0;
    let oldestMs = 0;
    for (const t of samples) {
      const at = toIso(t);
      const then = inputsAt(t, openSessions(sessions, t));
      const runs = then.events.length > 0 ? deriveAgentRuns(then, at) : [];
      const items = waitingOnYou(runs, then, at);
      maxDepth = Math.max(maxDepth, items.length);
      for (const item of items) oldestMs = Math.max(oldestMs, t - toMs(item.since));
    }
    reviewQueue.push({ day, maxDepth, oldestMs });
  }

  const third = Math.floor(reviewQueue.length / 3);
  const meanDepth = (list: ReviewQueueDay[]) => list.reduce((n, d) => n + d.maxDepth, 0) / list.length;
  const startedDays = span.length;

  return {
    finished,
    cycles: human.length,
    wipAvg: windowMs > 0 ? wipMs / windowMs : null,
    throughputPerWeek: startedDays > 0 ? finished / (startedDays / 7) : null,
    humanFlowEff: percentile(human, 0.5),
    systemFlowEff: percentile(system, 0.5),
    bounceBackRate: finished > 0 ? bounces / finished : null,
    untestedShare: finished > 0 ? untested / finished : null,
    reviewQueue,
    reviewQueueDays: reviewQueue.length,
    reviewQueueGrowing:
      third > 0 ? meanDepth(reviewQueue.slice(-third)) > 1.5 * meanDepth(reviewQueue.slice(0, third)) : null,
  };
}

/** Each feature's stage moves up to `now`, oldest first. */
function moves(inputs: TimelineInputs, now: number): Map<string, Move[]> {
  const byFeature = new Map<string, Move[]>();
  for (const c of inputs.stageChanges) {
    const at = toMs(c.changed_at);
    if (!c.feature_id || !Number.isFinite(at) || at > now) continue;
    const list = byFeature.get(c.feature_id) ?? [];
    list.push({ at, from: c.from_stage, to: c.to_stage });
    byFeature.set(c.feature_id, list);
  }
  for (const list of byFeature.values()) list.sort((a, b) => a.at - b.at);
  return byFeature;
}

/**
 * A feature's stage over time. Before its first move it is in that move's `from` stage;
 * a feature with no moves is in its current stage from `stage_changed_at` on.
 */
function stageSpans(
  id: string,
  features: readonly FeatureRow[],
  history: Map<string, Move[]>,
): { start: number; end: number; stage: string | null }[] {
  const list = history.get(id);
  if (!list || list.length === 0) {
    const f = features.find((x) => x.id === id);
    if (!f) return [];
    const since = toMs(f.stage_changed_at);
    return [
      {
        start: Number.isFinite(since) ? since : -Infinity,
        end: Infinity,
        stage: f.stage,
      },
    ];
  }
  const out = [{ start: -Infinity, end: list[0].at, stage: list[0].from ?? list[0].to }];
  list.forEach((m, i) => out.push({ start: m.at, end: list[i + 1]?.at ?? Infinity, stage: m.to }));
  return out;
}

/** A feature's stage at an instant, by the same rules as `stageSpans`. */
function stageLookup(history: Map<string, Move[]>) {
  return (f: FeatureRow, at: number): string | null => {
    const list = history.get(f.id);
    if (!list || list.length === 0) return !(toMs(f.stage_changed_at) > at) ? f.stage : null;
    let stage = list[0].from ?? list[0].to;
    for (const m of list) {
      if (m.at > at) break;
      stage = m.to;
    }
    return stage;
  };
}

/**
 * What `waitingOnYou` would have seen at an instant, given the day's events. Stages,
 * views and pull requests only change at known instants, so samples between the same
 * two of them share one copy.
 */
function replay(inputs: TimelineInputs, now: number, stageAt: (f: FeatureRow, at: number) => string | null) {
  const changes = inputs.stageChanges
    .map((c) => ({ c, at: toMs(c.changed_at) }))
    .filter((x) => Number.isFinite(x.at) && x.at <= now);
  const views = (inputs.featureViews ?? []).map((v) => ({ v, at: toMs(v.seen_at) }));
  const prs = (inputs.pullRequests ?? []).map((pr) => ({
    pr,
    created: toMs(pr.created_at),
    merged: toMs(pr.merged_at),
    closed: toMs(pr.closed_at),
  }));
  // Stages, views and pull requests each change at their own instants, so each part is
  // rebuilt only once one of its own instants has passed.
  const sortedTimes = (times: number[]) => times.filter(Number.isFinite).sort((x, y) => x - y);
  // A feature with no moves enters its stage at `stage_changed_at` (see `stageLookup`).
  const changeInstants = sortedTimes([
    ...changes.map((x) => x.at),
    ...inputs.features.map((f) => toMs(f.stage_changed_at)),
  ]);
  const viewInstants = sortedTimes(views.map((x) => x.at));
  const prInstants = sortedTimes(prs.flatMap((x) => [x.created, x.merged, x.closed]));
  const part = <T>(instants: number[], build: (t: number) => T) => {
    let cached: { version: number; value: T } | null = null;
    return (t: number): T => {
      const version = countUpTo(instants, t);
      if (cached?.version !== version) cached = { version, value: build(t) };
      return cached.value;
    };
  };

  // Each feature's copy as last replayed, kept while its stage stays the same (nothing changes them).
  const copies = new Map<FeatureRow, FeatureRow>();
  const featureAt = (f: FeatureRow, t: number): FeatureRow => {
    const stage = stageAt(f, t);
    const last = copies.get(f);
    if (last && last.stage === stage) return last;
    const copy = { ...f, stage };
    copies.set(f, copy);
    return copy;
  };

  const stagesAt = part(changeInstants, (t) => ({
    features: inputs.features.map((f) => featureAt(f, t)),
    stageChanges: changes.filter((x) => x.at <= t).map((x) => x.c),
  }));
  const viewsAt = part(viewInstants, (t) => views.filter((x) => x.at <= t).map((x) => x.v));
  // Only PRs open at `t` can wait for review; a merged or closed row stays so.
  const prsAt = part(prInstants, (t) =>
    prs
      .filter((x) => x.created <= t)
      .map((x) => prAt(x, t))
      .filter((pr) => pr.state !== 'merged' && pr.state !== 'closed'),
  );

  return (t: number, events: readonly EventRow[]): TimelineInputs => {
    const { features, stageChanges } = stagesAt(t);
    return {
      features,
      stageChanges,
      testingSessions: [],
      overrides: inputs.overrides,
      projects: inputs.projects,
      featureBranches: inputs.featureBranches,
      featureViews: viewsAt(t),
      pullRequests: prsAt(t),
      prEvents: inputs.prEvents,
      events,
    };
  };
}

/** How many of an ascending list are at or before `t`. */
function countUpTo(sorted: readonly number[], t: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A day's events by session, each oldest first. */
function bySession(events: readonly EventRow[]): { at: number; e: EventRow }[][] {
  const map = new Map<string, { at: number; e: EventRow }[]>();
  for (const e of events) {
    const at = toMs(e.occurred_at);
    if (!e.session_id || !Number.isFinite(at)) continue;
    const list = map.get(e.session_id) ?? [];
    list.push({ at, e });
    map.set(e.session_id, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.at - b.at);
  return [...map.values()];
}

/**
 * Events up to `t` of the sessions still open at `t`. A run silent for 180 minutes is
 * closed (`deriveAgentRuns`), so it cannot be waiting; leaving it out only saves work.
 */
function openSessions(sessions: { at: number; e: EventRow }[][], t: number): EventRow[] {
  const out: EventRow[] = [];
  for (const list of sessions) {
    const upTo = list.filter((x) => x.at <= t);
    const last = upTo[upTo.length - 1];
    if (last && t - last.at < MAX_SILENCE) for (const x of upTo) out.push(x.e);
  }
  return out;
}

/** A pull request row as it stood at `t`: merged or closed only once that happened. */
function prAt({ pr, merged, closed }: { pr: PullRequestRow; merged: number; closed: number }, t: number): PullRequestRow {
  if (pr.state === 'merged' && !(merged <= t)) return { ...pr, state: 'open' };
  if (pr.state === 'closed' && !(closed <= t)) return { ...pr, state: 'open' };
  return pr;
}

/** Present (not Away) time of a day, adjacent stretches merged. */
function presentStretches(d: DayDerivation): Interval[] {
  const out: Interval[] = [];
  for (const s of d.stretches) {
    if (s.state === 'away') continue;
    const last = out[out.length - 1];
    if (last && last.end === s.start) last.end = s.end;
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

function clip(i: Interval, to: Interval): Interval {
  return { start: Math.max(i.start, to.start), end: Math.min(i.end, to.end) };
}

function push(list: Interval[], i: Interval) {
  if (i.end > i.start) list.push(i);
}

function total(list: readonly Interval[]): number {
  return list.reduce((n, i) => n + i.end - i.start, 0);
}

function union(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

/** The local `YYYY-MM-DD` an instant falls on, with one formatter per zone. */
function localDayIn(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (ms) => {
    const parts = format.formatToParts(new Date(ms));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  };
}
