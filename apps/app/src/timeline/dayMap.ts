import type { AgentRun } from './agents';
import { type DayDerivation, type Interval, mergeIntervals, subtractIntervals } from './deriveTimeline';
import { roundToMinute, toMs } from './time';
import type { OverrideRow } from './types';

/** One feature's day. Its intervals are in epoch milliseconds, whole minutes, sorted and apart. */
export type MapLane = {
  /** Null for the one lane that holds all Unassigned work. */
  featureId: string | null;
  /** At least one of its agents was working. */
  running: Interval[];
  /** At least one of its agents had stopped and waited on Steven. May overlap `running`. */
  needed: Interval[];
  /** His attention was here: Discovery, Testing, Reviewing or Steering, as for focus hours. */
  attention: Interval[];
};

export type DayMap = {
  /** In the order work on them began that day. */
  lanes: MapLane[];
  /** Where his attention went, in order. Consecutive entries in one lane are joined when they touch. */
  thread: (Interval & { lane: number })[];
  /** Most lanes with an agent working at the same moment. */
  peak: number;
  /** Time with agents working in two or more lanes at once. */
  parallelMs: number;
  /** The longest single time a lane waited on him, or null when none did. */
  longestWait: (Interval & { lane: number }) | null;
};

const ATTENTION = new Set(['discovery', 'testing', 'reviewing', 'steering']);

/**
 * The day as lanes: which features had agents working side by side, where one waited on
 * Steven, and which one had his attention meanwhile. Built from the same derivation as the
 * route, so removed time is gone here too and an edited stretch moves the thread.
 *
 * The engine closes an unanswered wait after the away threshold, until an answer shows it
 * was longer. Pass the live `runs` for a day still going on: an agent waiting right now
 * then waits until `now`, as in Waiting on you.
 */
export function dayMap(
  { stretches, segments, links }: Pick<DayDerivation, 'stretches' | 'segments' | 'links'>,
  overrides: readonly OverrideRow[] = [],
  live?: { runs: readonly AgentRun[]; now: number; dayStart: number },
): DayMap {
  const byFeature = new Map<string | null, MapLane>();
  const laneOf = (featureId: string | null) => {
    let lane = byFeature.get(featureId);
    if (!lane) byFeature.set(featureId, (lane = { featureId, running: [], needed: [], attention: [] }));
    return lane;
  };

  // Every minute with an open session has a stretch, unless he removed it.
  const kept = mergeIntervals(stretches);
  for (const seg of segments) {
    const lane = laneOf(links.get(seg.sessionId) ?? null);
    const piece = { start: roundToMinute(seg.start), end: roundToMinute(seg.end) };
    if (seg.mode === 'working') lane.running.push(piece);
    else if (seg.signalSince !== null) lane.needed.push(piece);
  }
  for (const lane of byFeature.values()) {
    lane.running = intersect(lane.running, kept);
    lane.needed = intersect(lane.needed, kept);
  }

  if (live) {
    const removed = mergeIntervals(
      overrides
        .filter((o) => o.kind === 'delete_range')
        .map((o) => ({ start: toMs(o.starts_at), end: toMs(o.ends_at) }))
        .filter((i) => i.end > i.start),
    );
    for (const run of live.runs) {
      if (!waitsNow(run)) continue;
      const wait = {
        start: roundToMinute(Math.max(toMs(run.stateSince), live.dayStart)),
        end: roundToMinute(live.now),
      };
      if (wait.end <= wait.start) continue;
      const lane = laneOf(run.featureId);
      lane.needed = mergeIntervals([...lane.needed, ...subtractIntervals([wait], removed)]);
    }
  }

  const focus = stretches.filter((s) => ATTENTION.has(s.state));
  for (const s of focus) laneOf(s.featureId).attention.push({ start: s.start, end: s.end });

  const lanes = [...byFeature.values()]
    .map((lane) => ({ ...lane, attention: mergeIntervals(lane.attention) }))
    .filter((lane) => lane.running.length + lane.needed.length + lane.attention.length > 0)
    .sort((a, b) => firstStart(a) - firstStart(b));
  const indexOf = new Map(lanes.map((lane, i) => [lane.featureId, i]));

  const thread: DayMap['thread'] = [];
  for (const s of focus) {
    const lane = indexOf.get(s.featureId)!;
    const last = thread.at(-1);
    if (last && last.lane === lane && last.end >= s.start) last.end = s.end;
    else thread.push({ start: s.start, end: s.end, lane });
  }

  let longestWait: DayMap['longestWait'] = null;
  lanes.forEach((l, lane) => {
    for (const w of l.needed)
      if (!longestWait || w.end - w.start > longestWait.end - longestWait.start) longestWait = { ...w, lane };
  });

  return { lanes, thread, ...parallel(lanes), longestWait };
}

/** An open main run whose agent stopped. A session nobody prompted yet asks for nothing. */
function waitsNow(run: AgentRun): boolean {
  if (run.state === 'working' || run.state === 'closed') return false;
  return !(run.state === 'finished_turn' && run.stateSince === run.startedAt);
}

function firstStart(lane: MapLane): number {
  return Math.min(...[lane.running, lane.needed, lane.attention].map((list) => list[0]?.start ?? Infinity));
}

function intersect(list: Interval[], within: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const i of list)
    for (const w of within) {
      const start = Math.max(i.start, w.start);
      const end = Math.min(i.end, w.end);
      if (end > start) out.push({ start, end });
    }
  return mergeIntervals(out);
}

function parallel(lanes: MapLane[]): Pick<DayMap, 'peak' | 'parallelMs'> {
  // Ends before starts, so work that only touches never counts as side by side.
  const edges = lanes
    .flatMap((l) => l.running.flatMap((i) => [{ at: i.start, by: 1 }, { at: i.end, by: -1 }]))
    .sort((a, b) => a.at - b.at || a.by - b.by);
  let open = 0;
  let peak = 0;
  let parallelMs = 0;
  edges.forEach((e, i) => {
    if (open >= 2) parallelMs += e.at - edges[i - 1].at;
    open += e.by;
    peak = Math.max(peak, open);
  });
  return { peak, parallelMs };
}
