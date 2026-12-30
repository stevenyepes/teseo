import type { TimeState } from '../db/schema';

import { linkWork } from './linkSessions';
import { byTimeThenKind } from './order';
import { localDayBounds, minutes, roundToMinute, systemTimeZone, toIso, toMs } from './time';
import type {
  DayRatingRow,
  EventRow,
  FeatureBranchRow,
  FeatureRow,
  FeatureViewRow,
  OverrideRow,
  ProjectLinks,
  ProjectRow,
  PrEventRow,
  PresenceRow,
  PullRequestRow,
  ReviewSessionRow,
  SessionLinks,
  StageChangeRow,
  TestingSessionRow,
  TokenUsageRow,
} from './types';

/** One stretch of a single state. `end` is exclusive. */
export type Stretch = {
  start: string;
  end: string;
  state: TimeState;
  featureId: string | null;
};

export type TimelineInputs = {
  /** Agent events from a little before the day (a few hours) through its end, so state at midnight is known. */
  events: readonly EventRow[];
  features: readonly FeatureRow[];
  stageChanges: readonly StageChangeRow[];
  testingSessions: readonly TestingSessionRow[];
  overrides: readonly OverrideRow[];
  /** Insights `day_ratings` (I.12), read only by the experiment; empty until the app loads them. */
  dayRatings?: readonly DayRatingRow[];
  projects?: readonly ProjectRow[];
  /** v2 `feature_branches` rows; empty until the app loads them. */
  featureBranches?: readonly FeatureBranchRow[];
  /** Local `feature_views`, for Waiting on you (V2.10). Empty means nothing was opened. */
  featureViews?: readonly FeatureViewRow[];
  /** v2 `pull_requests`, `pr_events` and `review_sessions` (V2.13); empty until the app loads them. */
  pullRequests?: readonly PullRequestRow[];
  prEvents?: readonly PrEventRow[];
  reviewSessions?: readonly ReviewSessionRow[];
  /** v2 `token_usage` rows (V2.16); empty until the app loads them. */
  tokenUsage?: readonly TokenUsageRow[];
  /**
   * Insights `presence_intervals` (I.7 app foreground, I.10 desktop idle) overlapping the
   * range; empty or missing means presence is guessed from hook events everywhere.
   */
  presence?: readonly PresenceRow[];
};

export type TimelineOptions = {
  /** IANA zone that decides where the day starts and ends. Defaults to the device's. */
  timeZone?: string;
  /** Minutes without hook events or the testing toggle before time counts as Away. Default 15. */
  awayThresholdMinutes?: number;
  /**
   * A session silent for longer than this is treated as closed until its next event,
   * so a terminal left open overnight, or an agent that crashed mid-run, does not
   * fill the night with Away or Waiting. Default 180.
   */
  maxSessionGapMinutes?: number;
  /** Nothing is derived after this instant. Defaults to the current time. */
  now?: Date | string;
};

type AgentMode = 'working' | 'idle';

/** A piece of one agent session in which its mode is constant. */
export type Segment = {
  /**
   * The link key of the work the segment belongs to: the agent session id, or a
   * `<session id>#<event id>` piece after a branch switch (see linkWork).
   */
  sessionId: string;
  start: number;
  end: number;
  mode: AgentMode;
  /** When the agent last stopped and started needing Steven (for idle segments). */
  idleSince: number;
  /** When Steven last prompted it. */
  lastPrompt: number;
  /**
   * For idle segments, when the agent signalled that it needs him (`agent_stopped`,
   * `needs_input`, or its last subagent finishing). Null while it is only waiting
   * for a first prompt after `session_start`, which is no signal.
   */
  signalSince: number | null;
};

export type Interval = { start: number; end: number };
type TestingInterval = Interval & { featureId: string | null };
type FocusSession = Pick<TestingSessionRow, 'feature_id' | 'started_at' | 'ended_at'>;
/** A testing or review session with its times parsed (NaN when missing or invalid). */
type ParsedSession = { featureId: string | null; start: number; end: number };

/**
 * What `deriveDay` parses from the inputs that are the same for every day: a span
 * derived day by day (see `createDerivationContext`) parses them once and passes them in.
 */
export type DayPrep = {
  /** Stage change times that parse, ascending. */
  changeTimes: readonly number[];
  testing: readonly ParsedSession[];
  reviewing: readonly ParsedSession[];
};

/** `DayPrep` for these inputs; it holds only for inputs with the same stage changes and sessions. */
export function prepareDays(inputs: TimelineInputs): DayPrep {
  const changeTimes = inputs.stageChanges.map((c) => toMs(c.changed_at)).filter((t) => !Number.isNaN(t));
  changeTimes.sort((a, b) => a - b);
  return {
    changeTimes,
    testing: parseSessions(inputs.testingSessions),
    reviewing: parseSessions(inputs.reviewSessions ?? []),
  };
}

function parseSessions(sessions: readonly FocusSession[]): ParsedSession[] {
  return sessions.map((s) => ({ featureId: s.feature_id ?? null, start: toMs(s.started_at), end: toMs(s.ended_at) }));
}
export type Painted = {
  start: number;
  end: number;
  state: TimeState;
  featureId: string | null;
};

/**
 * Turns raw facts into ordered, non-overlapping state stretches for one local day.
 *
 * Rules (spec "Time states" and "Turning events into time"):
 * - An agent is working after `prompt_submitted`, `agent_active` (a tool call,
 *   which also shows a permission prompt was answered), a task event, a git marker
 *   or `cwd_changed`, after an `agent_stopped` with background tasks `in_flight`, and
 *   while any subagent it started (`subagent_started` without its `subagent_stopped`)
 *   is still running, even after its own `agent_stopped`. Otherwise, after
 *   `session_start`, `agent_stopped`, `agent_failed`, `agent_interrupted` or
 *   `needs_input`, it needs Steven.
 * - A session is open from its first event until `session_end`. A working agent
 *   stays open until its next event, for at most `maxSessionGapMinutes`. An agent
 *   that needs Steven stays open until its next event if that comes within
 *   `maxSessionGapMinutes`, else for the away threshold. Time with no open
 *   session and no testing is untracked and gets no stretch.
 * - Steven is present within the away threshold after any hook event or testing
 *   toggle, and for the whole of a testing session.
 * - Where presence is recorded the guess gives way (I.9), per machine: a desktop row
 *   (active or idle) covers its minutes for its own `machine_id` only. Present = desktop
 *   `active` rows, app `active` rows, testing and review sessions, and the guess from
 *   hook events whose machine has no desktop row covering that minute (events with no
 *   `machine_id`, and testing toggles, are never covered). So an idle desktop on one
 *   machine does not hide hook activity on another. App presence makes him present but
 *   assigns no feature, and present time with no open session stays untracked, as before.
 * - Away only when no agent is working and Steven is not present, so a long
 *   agent or subagent run counts as Waiting however quiet it is.
 * - Reviewing comes from `review_sessions` exactly as Testing comes from
 *   `testing_sessions` (V2.13), and is present time the same way.
 * - Priority: Testing, then Reviewing, then Away, then Discovery (an open session linked to a
 *   feature in Discovery at that minute), then Steering (some agent needs him
 *   and he is present), then Waiting (some agent is working).
 * - Testing left on (no `ended_at`) stops at the away threshold after the last
 *   hook event or toggle since it started, or at `now` if that is sooner.
 * - Overrides apply last, oldest first: `set_range` paints a state, `delete_range`
 *   removes time. `reassign_session` changes linking (see linkSessions).
 * - Boundaries are rounded to the nearest minute.
 *
 * Which feature a stretch belongs to: the testing or review session's feature; for Discovery
 * the most recently prompted discovery session; for Steering the agent that has
 * waited longest; for Waiting the most recently prompted agent. Null means
 * Unassigned (or Away).
 */
export function deriveTimeline(day: string, inputs: TimelineInputs, options: TimelineOptions = {}): Stretch[] {
  return deriveDay(day, inputs, options).stretches.map((s) => ({
    start: toIso(s.start),
    end: toIso(s.end),
    state: s.state,
    featureId: s.featureId,
  }));
}

/** What `deriveTimeline` works out for a day, in epoch milliseconds, for the metrics. */
export type DayDerivation = {
  bounds: Interval;
  /** Final stretches after overrides, rounded to the minute, as `deriveTimeline` returns them. */
  stretches: Painted[];
  /** Pieces of each agent session with a constant mode (not clipped to the day). */
  segments: Segment[];
  links: SessionLinks;
  /** Link key to project id, or null outside any known project. */
  projectLinks: ProjectLinks;
  /** Event id to the link key of its piece of work. */
  keys: Map<string, string>;
};

export function deriveDay(
  day: string,
  inputs: TimelineInputs,
  options: TimelineOptions = {},
  prep: DayPrep = prepareDays(inputs),
): DayDerivation {
  const timeZone = options.timeZone ?? systemTimeZone();
  const away = minutes(options.awayThresholdMinutes ?? 15);
  const maxGap = minutes(options.maxSessionGapMinutes ?? 180);
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const bounds = localDayBounds(day, timeZone);
  const windowEnd = Math.min(bounds.end, now);

  const linked = linkWork(inputs.events, inputs.features, inputs.overrides, inputs.projects, inputs.featureBranches);
  const links = linked.features;
  const events = inputs.events
    .map((e) => ({ ...e, at: toMs(e.occurred_at), key: linked.keys.get(e.id) ?? (e.session_id as string) }))
    .filter((e) => Number.isFinite(e.at) && e.session_id)
    .sort(byTimeThenKind);

  const segments = buildSegments(events, away, maxGap);
  const testing = testingIntervals(prep.testing, events, away, now);
  const reviewing = testingIntervals(prep.reviewing, events, away, now);
  const presence = presenceIntervals(
    events,
    [...prep.testing, ...prep.reviewing],
    [...testing, ...reviewing],
    away,
    inputs.presence ?? [],
  );
  const stageAt = stageLookup(inputs.features, inputs.stageChanges);

  const cuts = new Set<number>([bounds.start, windowEnd]);
  for (const i of [...segments, ...testing, ...reviewing, ...presence]) cuts.add(i.start).add(i.end);
  // Stage changes cut only inside the window; the rest would be filtered out below anyway.
  const changes = prep.changeTimes;
  for (let i = firstAtOrAfter(changes, bounds.start); i < changes.length && changes[i] <= windowEnd; i++)
    cuts.add(changes[i]);
  const points = [...cuts].filter((t) => t >= bounds.start && t <= windowEnd).sort((a, b) => a - b);

  const painted: Painted[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [start, end] = [points[i], points[i + 1]];
    const state = stateAt(start, {
      segments,
      testing,
      reviewing,
      presence,
      links,
      stageAt,
    });
    if (state) push(painted, { start, end, ...state });
  }

  const withOverrides = applyOverrides(painted, inputs.overrides, bounds);
  return {
    bounds,
    stretches: finish(withOverrides),
    segments,
    links,
    projectLinks: linked.projects,
    keys: linked.keys,
  };
}

type TimedEvent = EventRow & { at: number; key: string };

/**
 * Modes follow the whole agent session, so a branch switch does not reset them, and
 * each segment belongs to the piece of work of the event that starts it.
 */
function buildSegments(events: TimedEvent[], away: number, maxGap: number): Segment[] {
  const bySession = new Map<string, TimedEvent[]>();
  for (const e of events) {
    const list = bySession.get(e.session_id as string) ?? [];
    list.push(e);
    bySession.set(e.session_id as string, list);
  }

  const segments: Segment[] = [];
  for (const list of bySession.values()) {
    let main: AgentMode = 'idle';
    let subagents = 0;
    let mode: AgentMode | null = null;
    let idleSince = list[0].at;
    let signalSince: number | null = null;
    let lastPrompt = -Infinity;
    list.forEach((e, i) => {
      switch (e.kind) {
        case 'session_end':
          subagents = 0;
          return;
        case 'session_start':
          subagents = 0;
          main = 'idle';
          break;
        case 'prompt_submitted':
          main = 'working';
          lastPrompt = e.at;
          break;
        case 'agent_active':
        case 'cwd_changed':
        case 'task_created':
        case 'task_completed':
        case 'git_commit':
        case 'git_push':
        case 'pr_created':
          // Only a working agent creates tasks, commits, pushes or opens PRs.
          main = 'working';
          break;
        case 'subagent_started':
          subagents += 1;
          break;
        case 'subagent_stopped':
          subagents = Math.max(0, subagents - 1);
          break;
        default:
          // agent_stopped, agent_failed, agent_interrupted, needs_input: the agent now needs him.
          // A Stop with background tasks still running keeps it working (V2.10).
          main = e.kind === 'agent_stopped' && (e.in_flight ?? 0) > 0 ? 'working' : 'idle';
      }
      const effective: AgentMode = main === 'working' || subagents > 0 ? 'working' : 'idle';
      if (effective === 'idle' && mode !== 'idle') {
        idleSince = e.at;
        signalSince = null;
      }
      if (effective === 'idle' && signalSince === null && e.kind !== 'session_start') signalSince = e.at;
      mode = effective;

      const next = list[i + 1];
      const gap = next ? next.at - e.at : Infinity;
      let end: number;
      if (mode === 'working') end = e.at + Math.min(gap, maxGap);
      else end = next && gap <= maxGap ? next.at : e.at + away;
      if (end > e.at)
        segments.push({
          sessionId: e.key,
          start: e.at,
          end,
          mode,
          idleSince,
          lastPrompt,
          signalSince: mode === 'idle' ? signalSince : null,
        });
    });
  }
  return segments;
}

/** Testing or Reviewing sessions as intervals; one left on stops at the away threshold after the last signal. */
function testingIntervals(
  sessions: readonly ParsedSession[],
  events: { at: number }[],
  away: number,
  now: number,
): TestingInterval[] {
  const out: TestingInterval[] = [];
  for (const s of sessions) {
    const start = s.start;
    if (!Number.isFinite(start)) continue;
    let end = s.end;
    if (!Number.isFinite(end)) {
      const lastSignal = events.reduce(
        (last, e) => (e.at >= start && e.at <= now ? Math.max(last, e.at) : last),
        start,
      );
      end = Math.min(now, lastSignal + away);
    }
    if (end > start) out.push({ start, end, featureId: s.featureId });
  }
  return out;
}

function presenceIntervals(
  events: { at: number; machine_id?: string | null }[],
  sessions: readonly ParsedSession[],
  testing: TestingInterval[],
  away: number,
  rows: readonly PresenceRow[],
): Interval[] {
  // Recorded presence: what each machine's desktop rows cover, and every active row.
  const coveredBy = new Map<string, Interval[]>();
  const active: Interval[] = [];
  for (const r of rows) {
    if (r.source !== 'desktop' && r.source !== 'app') continue;
    const start = toMs(r.started_at);
    const end = toMs(r.ended_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) continue;
    if (r.state === 'active') active.push({ start, end });
    if (r.source === 'desktop' && r.machine_id) {
      const list = coveredBy.get(r.machine_id) ?? [];
      list.push({ start, end });
      coveredBy.set(r.machine_id, list);
    }
  }
  const covered = new Map([...coveredBy].map(([machine, list]) => [machine, mergeIntervals(list)]));

  // The guess: within the away threshold of a hook event its machine does not cover, or a toggle.
  const raw: Interval[] = [];
  for (const e of events) {
    if (!Number.isFinite(e.at)) continue;
    const guess = { start: e.at, end: e.at + away };
    const cover = e.machine_id ? covered.get(e.machine_id) : undefined;
    raw.push(...(cover ? subtractIntervals([guess], cover) : [guess]));
  }
  for (const s of sessions)
    for (const t of [s.start, s.end]) if (Number.isFinite(t)) raw.push({ start: t, end: t + away });
  raw.push(...testing.map(({ start, end }) => ({ start, end })), ...active);
  return mergeIntervals(raw);
}

/** First index of an ascending list whose value is at least `t`. */
function firstAtOrAfter(sorted: readonly number[], t: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorted, non-overlapping union; touching intervals join. */
export function mergeIntervals(list: readonly Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const i of sorted) {
    const last = merged[merged.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else merged.push({ start: i.start, end: i.end });
  }
  return merged;
}

/** `from` minus `remove`, where `remove` is merged and sorted. */
export function subtractIntervals(from: Interval[], remove: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const i of from) {
    let start = i.start;
    for (const r of remove) {
      if (r.end <= start) continue;
      if (r.start >= i.end) break;
      if (r.start > start) out.push({ start, end: r.start });
      start = Math.max(start, r.end);
      if (start >= i.end) break;
    }
    if (start < i.end) out.push({ start, end: i.end });
  }
  return out;
}

type StageMove = { at: number; from: string | null; to: string | null };

/**
 * Stage changes by feature, oldest first, kept per changes array: a span of weeks derives
 * every day from the same array, so it is parsed once, not once per day. Rows and
 * arrays from the database are never changed in place.
 */
const movesByArray = new WeakMap<readonly StageChangeRow[], Map<string, StageMove[]>>();

function movesByFeature(changes: readonly StageChangeRow[]): Map<string, StageMove[]> {
  const cached = movesByArray.get(changes);
  if (cached) return cached;
  const byFeature = new Map<string, StageMove[]>();
  for (const c of changes) {
    if (!c.feature_id) continue;
    const list = byFeature.get(c.feature_id) ?? [];
    list.push({ at: toMs(c.changed_at), from: c.from_stage, to: c.to_stage });
    byFeature.set(c.feature_id, list);
  }
  for (const list of byFeature.values()) list.sort((a, b) => a.at - b.at);
  movesByArray.set(changes, byFeature);
  return byFeature;
}

/** Stage of a feature at an instant, from its stage changes, else its current stage. */
function stageLookup(features: readonly FeatureRow[], changes: readonly StageChangeRow[]) {
  const current = new Map(features.map((f) => [f.id, f.stage]));
  const byFeature = movesByFeature(changes);

  return (featureId: string, at: number): string | null => {
    const list = byFeature.get(featureId);
    if (!list || list.length === 0) return current.get(featureId) ?? null;
    let stage = list[0].from ?? list[0].to;
    for (const c of list) if (c.at <= at) stage = c.to;
    return stage;
  };
}

function stateAt(
  t: number,
  ctx: {
    segments: Segment[];
    testing: TestingInterval[];
    reviewing: TestingInterval[];
    presence: Interval[];
    links: SessionLinks;
    stageAt: (featureId: string, at: number) => string | null;
  },
): { state: TimeState; featureId: string | null } | null {
  const inside = (i: Interval) => i.start <= t && t < i.end;

  const tests = ctx.testing.filter(inside).sort((a, b) => b.start - a.start);
  if (tests.length > 0) return { state: 'testing', featureId: tests[0].featureId };
  const reviews = ctx.reviewing.filter(inside).sort((a, b) => b.start - a.start);
  if (reviews.length > 0) return { state: 'reviewing', featureId: reviews[0].featureId };

  const all = ctx.segments.filter(inside);
  if (all.length === 0) return null;
  const present = ctx.presence.some(inside);
  // An agent that needs Steven only counts while he is around to answer it.
  const open = present ? all : all.filter((s) => s.mode === 'working');
  if (open.length === 0) return { state: 'away', featureId: null };

  const feature = (s: Segment) => ctx.links.get(s.sessionId) ?? null;
  const byLatestPrompt = (a: Segment, b: Segment) => b.lastPrompt - a.lastPrompt || b.start - a.start;

  const discovery = open.filter((s) => {
    const f = feature(s);
    return f !== null && ctx.stageAt(f, t) === 'discovery';
  });
  if (discovery.length > 0)
    return {
      state: 'discovery',
      featureId: feature(discovery.sort(byLatestPrompt)[0]),
    };

  const idle = open.filter((s) => s.mode === 'idle').sort((a, b) => a.idleSince - b.idleSince);
  if (idle.length > 0) return { state: 'steering', featureId: feature(idle[0]) };

  return { state: 'waiting', featureId: feature(open.sort(byLatestPrompt)[0]) };
}

function applyOverrides(base: Painted[], overrides: readonly OverrideRow[], bounds: Interval): Painted[] {
  let out = base;
  const ranged = overrides
    .filter((o) => o.kind === 'set_range' || o.kind === 'delete_range')
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  for (const o of ranged) {
    const start = Math.max(toMs(o.starts_at), bounds.start);
    const end = Math.min(toMs(o.ends_at), bounds.end);
    if (!(end > start)) continue;
    out = cut(out, start, end);
    if (o.kind === 'set_range' && o.state) {
      out.push({
        start,
        end,
        state: o.state as TimeState,
        featureId: o.feature_id ?? null,
      });
      out.sort((a, b) => a.start - b.start);
    }
  }
  return out;
}

/** Removes [start, end) from every stretch, splitting the ones that straddle it. */
function cut(stretches: Painted[], start: number, end: number): Painted[] {
  const out: Painted[] = [];
  for (const s of stretches) {
    if (s.end <= start || s.start >= end) out.push(s);
    else {
      if (s.start < start) out.push({ ...s, end: start });
      if (s.end > end) out.push({ ...s, start: end });
    }
  }
  return out;
}

function push(list: Painted[], next: Painted) {
  const last = list[list.length - 1];
  if (last && last.end === next.start && last.state === next.state && last.featureId === next.featureId) {
    last.end = next.end;
  } else list.push(next);
}

function finish(stretches: Painted[]): Painted[] {
  const rounded: Painted[] = [];
  for (const s of stretches) {
    const r = {
      ...s,
      start: roundToMinute(s.start),
      end: roundToMinute(s.end),
    };
    if (r.end > r.start) push(rounded, r);
  }
  return rounded;
}
