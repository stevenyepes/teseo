import type { TimelineInputs, TimelineOptions } from './deriveTimeline';
import { linkWork } from './linkSessions';
import { addDays } from './metrics';
import { byTimeThenKind } from './order';
import { derivePullRequests } from './pullRequests';
import { localDayBounds, minutes, systemTimeZone, toIso, toMs } from './time';
import type { EventRow } from './types';

/** What a run is doing now (contract "Agent runs", spec "Agent state, live"). */
export type LiveState = 'working' | 'needs_you' | 'finished_turn' | 'failed' | 'interrupted' | 'closed';
/** How a run ended, once it is `closed`. */
export type Outcome = 'completed' | 'failed' | 'interrupted' | 'abandoned';

/** One session (main agent) or one subagent inside it. */
export type AgentRun = {
  /** Session id, or `<session id>/<agent id>` for a subagent. */
  key: string;
  sessionId: string;
  agentId: string | null;
  /** Explore, test-runner, ... */
  agentType: string | null;
  /** claude-code | codex */
  tool: string;
  model: string | null;
  machineId: string | null;
  /** Hostname, the fallback when the machine has no name. */
  machine: string | null;
  /** From the phase 1 links: the piece key of the run's last event. */
  featureId: string | null;
  projectId: string | null;
  branch: string | null;
  worktreePath: string | null;
  startedAt: string;
  lastEventAt: string;
  /** Set once closed. */
  endedAt: string | null;
  state: LiveState;
  /** When the current state began. */
  stateSince: string;
  /** Set once closed. */
  outcome: Outcome | null;
  /** Error type, notification type or interrupt source behind the state. */
  detail: string | null;
  /** Background tasks at the last Stop. */
  inFlight: number;
  tasks: { id: string; label: string; done: boolean }[];
  /** Only on main runs. */
  subagents: AgentRun[];
};

export type WaitingItem =
  | { kind: 'agent'; runKey: string; featureId: string | null; projectId: string | null; since: string; detail: string | null }
  | { kind: 'pr'; pullRequestId: string; featureId: string | null; since: string }
  | { kind: 'testing'; featureId: string; since: string };

/** A working run with no event for this long is closed as abandoned. */
const WORKING_SILENCE = minutes(30);
/** Any run with no event for this long is closed (v1 `maxSessionGapMinutes`). */
const MAX_SILENCE = minutes(180);

/** Kinds that only a busy agent sends. */
const WORKING_KINDS = new Set([
  'prompt_submitted',
  'agent_active',
  'subagent_started',
  'git_commit',
  'git_push',
  'pr_created',
  'task_created',
  'task_completed',
  'cwd_changed',
]);

const OUTCOME_OF: Record<Exclude<LiveState, 'closed'>, Outcome> = {
  working: 'abandoned',
  needs_you: 'abandoned',
  finished_turn: 'completed',
  failed: 'failed',
  interrupted: 'interrupted',
};

/** States in which the agent waits on Steven. */
const WAITING_STATES = new Set<LiveState>(['needs_you', 'finished_turn', 'failed', 'interrupted']);

type TimedEvent = EventRow & { at: number };
/** The run's state after one of its events (or the session's, for a main run). */
type Point = { at: number; state: LiveState };

type Builder = {
  run: AgentRun;
  events: TimedEvent[];
  /** The run's own state, before subagents keep a main run working. */
  own: Exclude<LiveState, 'closed'>;
  ownDetail: string | null;
  closed: boolean;
  history: Point[];
};

/**
 * Every agent run in `inputs.events`, newest activity first, each main run with its
 * subagents (oldest first). Live state, from a run's events in order:
 *
 * - `working` after `prompt_submitted`, `agent_active`, `subagent_started`, a git marker,
 *   a task event or `cwd_changed`; after `agent_stopped` with `in_flight > 0`; and, for a
 *   main run, while one of its subagents is working.
 * - `needs_you` after `needs_input`, except `idle_prompt`, which is `finished_turn`.
 * - `finished_turn` after `agent_stopped` with nothing in flight, and after `session_start`
 *   (a fresh session waiting for its first prompt).
 * - `failed` after `agent_failed`, `interrupted` after `agent_interrupted`.
 * - `closed` at `session_end`; or once `now` is 30 minutes past the last event of a
 *   working run, or 180 minutes past the last event of any run, closed at that last
 *   event. A subagent closes at its `subagent_stopped` (outcome `completed`) or with its
 *   parent. An event after a close reopens the run.
 *
 * The outcome maps the state just before closing: `finished_turn` to `completed`,
 * `failed` and `interrupted` to themselves, `needs_you` and `working` to `abandoned`.
 * Subagent events from before V2.1 have no `agent_id`: they only keep the main run working.
 */
export function deriveAgentRuns(inputs: TimelineInputs, now: string): AgentRun[] {
  return buildRuns(inputs, toMs(now)).map((b) => b.run);
}

function buildRuns(inputs: TimelineInputs, now: number): (Builder & { subs: Builder[] })[] {
  const links = linkWork(inputs.events, inputs.features, inputs.overrides, inputs.projects, inputs.featureBranches);
  const bySession = new Map<string, TimedEvent[]>();
  for (const e of inputs.events) {
    const at = toMs(e.occurred_at);
    if (!e.session_id || !Number.isFinite(at) || at > now) continue;
    const list = bySession.get(e.session_id) ?? [];
    list.push({ ...e, at });
    bySession.set(e.session_id, list);
  }

  const out: (Builder & { subs: Builder[] })[] = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => byTimeThenKind(a, b) || a.id.localeCompare(b.id));
    const main = { ...builder(sessionId, null, list[0]), subs: [] as Builder[] };
    const subs = new Map<string, Builder>();
    let legacySubagents = 0;

    const mainState = (): Exclude<LiveState, 'closed'> =>
      main.own !== 'working' &&
      (legacySubagents > 0 || [...subs.values()].some((s) => !s.closed && s.own === 'working'))
        ? 'working'
        : main.own;
    const mainDetail = () => (mainState() === main.own ? main.ownDetail : null);

    for (const e of list) {
      if (e.agent_id) {
        let sub = subs.get(e.agent_id);
        if (!sub) {
          sub = builder(sessionId, e.agent_id, e);
          subs.set(e.agent_id, sub);
          main.subs.push(sub);
        }
        sub.events.push(e);
        if (e.kind === 'subagent_stopped') {
          sub.own = 'finished_turn';
          sub.ownDetail = null;
          close(sub, e.at, 'completed');
        } else {
          step(sub, e);
          if (sub.closed) reopen(sub, e.at);
          setState(sub, sub.own, sub.ownDetail, e.at);
        }
      } else {
        main.events.push(e);
        if (e.kind === 'subagent_started') legacySubagents += 1;
        else if (e.kind === 'subagent_stopped') legacySubagents = Math.max(0, legacySubagents - 1);
        else if (e.kind !== 'session_end') step(main, e);
        if (e.kind === 'session_start') legacySubagents = 0;
      }

      if (e.kind === 'session_end' && !e.agent_id) {
        legacySubagents = 0;
        const before = mainState();
        for (const sub of subs.values()) if (!sub.closed) close(sub, e.at, OUTCOME_OF[sub.own]);
        main.run.detail = main.ownDetail;
        close(main, e.at, OUTCOME_OF[before]);
      } else {
        if (main.closed) reopen(main, e.at);
        setState(main, mainState(), mainDetail(), e.at);
      }
    }

    // Silence closes what is still open, measured at `now`.
    for (const sub of subs.values()) {
      if (sub.closed) continue;
      const last = sub.events[sub.events.length - 1].at;
      if (sub.own === 'working' && now - last >= WORKING_SILENCE) close(sub, last, 'abandoned');
    }
    if (!main.closed) {
      const last = list[list.length - 1].at;
      const state = mainState();
      if (state !== main.run.state) {
        // A subagent that just timed out no longer keeps the main run working.
        const since = Math.max(toMs(main.run.stateSince), ...main.subs.map((s) => toMs(s.run.endedAt) || -Infinity));
        setState(main, state, mainDetail(), since);
      }
      const silent = now - last;
      if ((state === 'working' && silent >= WORKING_SILENCE) || silent >= MAX_SILENCE) {
        for (const sub of subs.values()) if (!sub.closed) close(sub, last, OUTCOME_OF[sub.own]);
        close(main, last, OUTCOME_OF[state]);
      }
    }

    for (const b of [main, ...main.subs]) describe(b, links);
    main.subs.sort((a, b) => a.run.startedAt.localeCompare(b.run.startedAt) || a.run.key.localeCompare(b.run.key));
    main.run.subagents = main.subs.map((s) => s.run);
    out.push(main);
  }
  return out.sort(
    (a, b) => b.run.lastEventAt.localeCompare(a.run.lastEventAt) || a.run.key.localeCompare(b.run.key),
  );
}

function builder(sessionId: string, agentId: string | null, first: TimedEvent): Builder {
  const start = toIso(first.at);
  return {
    run: {
      key: agentId ? `${sessionId}/${agentId}` : sessionId,
      sessionId,
      agentId,
      agentType: null,
      tool: first.tool ?? 'unknown',
      model: null,
      machineId: null,
      machine: null,
      featureId: null,
      projectId: null,
      branch: null,
      worktreePath: null,
      startedAt: start,
      lastEventAt: start,
      endedAt: null,
      state: agentId ? 'working' : 'finished_turn',
      stateSince: start,
      outcome: null,
      detail: null,
      inFlight: 0,
      tasks: [],
      subagents: [],
    },
    events: [],
    own: agentId ? 'working' : 'finished_turn',
    ownDetail: null,
    closed: false,
    history: [],
  };
}

/** Applies one of the run's own events to its own state, tasks and in-flight count. */
function step(b: Builder, e: TimedEvent) {
  if (e.kind === 'task_created' || e.kind === 'task_completed') {
    const id = e.detail || e.id;
    let task = b.run.tasks.find((t) => t.id === id);
    if (!task) {
      task = { id, label: e.label ?? '', done: false };
      b.run.tasks.push(task);
    }
    if (e.label) task.label = e.label;
    if (e.kind === 'task_completed') task.done = true;
  }
  if (WORKING_KINDS.has(e.kind ?? '')) {
    b.own = 'working';
    b.ownDetail = null;
    return;
  }
  switch (e.kind) {
    case 'session_start':
      b.own = 'finished_turn';
      b.ownDetail = null;
      break;
    case 'agent_stopped':
      b.run.inFlight = e.in_flight ?? 0;
      b.own = b.run.inFlight > 0 ? 'working' : 'finished_turn';
      b.ownDetail = null;
      break;
    case 'needs_input':
      if (e.detail === 'idle_prompt') {
        // Claude Code's reminder that a finished turn is still waiting: no new state.
        if (b.own !== 'finished_turn') b.ownDetail = null;
        b.own = 'finished_turn';
      } else {
        b.own = 'needs_you';
        b.ownDetail = e.detail ?? null;
      }
      break;
    case 'agent_failed':
      b.own = 'failed';
      b.ownDetail = e.detail ?? null;
      break;
    case 'agent_interrupted':
      b.own = 'interrupted';
      b.ownDetail = e.detail ?? null;
      break;
    // Unknown kinds leave the state as it is.
  }
}

function setState(b: Builder, state: LiveState, detail: string | null, at: number) {
  if (state !== b.run.state) {
    b.run.state = state;
    b.run.stateSince = toIso(at);
  }
  b.run.detail = detail;
  b.history.push({ at, state });
}

function close(b: Builder, at: number, outcome: Outcome) {
  if (b.closed) return;
  b.closed = true;
  b.run.state = 'closed';
  b.run.stateSince = toIso(at);
  b.run.endedAt = toIso(at);
  b.run.outcome = outcome;
  b.history.push({ at, state: 'closed' });
}

function reopen(b: Builder, at: number) {
  b.closed = false;
  b.run.endedAt = null;
  b.run.outcome = null;
  b.run.state = b.own;
  b.run.stateSince = toIso(at);
}

/** Fills in where the run ran and what it is linked to, from its own events. */
function describe(b: Builder, links: ReturnType<typeof linkWork>) {
  const run = b.run;
  const events = b.events;
  if (events.length === 0) return;
  run.startedAt = toIso(Math.min(toMs(run.startedAt), events[0].at));
  run.lastEventAt = toIso(events[events.length - 1].at);
  for (const e of events) {
    run.agentType ??= e.agent_type ?? null;
    if (e.tool) run.tool = e.tool;
    run.model = e.model ?? run.model;
    run.machine = e.machine ?? run.machine;
    run.machineId = e.machine_id ?? run.machineId;
    if (e.branch || e.repo_path || e.repo_key) {
      run.branch = e.branch ?? null;
      run.worktreePath = e.worktree_path ?? null;
    }
  }
  const key = links.keys.get(events[events.length - 1].id);
  if (key) {
    run.featureId = links.features.get(key) ?? null;
    run.projectId = links.projects.get(key) ?? null;
  }
}

/**
 * What waits on Steven: runs that need him (main runs and subagents), then pull requests
 * waiting for review (V2.13), then features in Testing; newest first within each group. A run that needs
 * him drops out once its feature was opened after it began waiting (`feature_views`,
 * DESIGN.md rule 4). Unassigned runs stay until answered.
 */
export function waitingOnYou(runs: AgentRun[], inputs: TimelineInputs, now: string): WaitingItem[] {
  const nowMs = toMs(now);
  const seen = new Map((inputs.featureViews ?? []).map((v) => [v.id, toMs(v.seen_at)]));
  const agents: WaitingItem[] = [];
  for (const run of runs.flatMap((r) => [r, ...r.subagents])) {
    if (run.state !== 'needs_you' || toMs(run.stateSince) > nowMs) continue;
    if (run.featureId && (seen.get(run.featureId) ?? -Infinity) >= toMs(run.stateSince)) continue;
    agents.push({
      kind: 'agent',
      runKey: run.key,
      featureId: run.featureId,
      projectId: run.projectId,
      since: run.stateSince,
      detail: run.detail,
    });
  }

  const prs: WaitingItem[] = derivePullRequests(inputs, now)
    .filter((pr) => pr.state === 'waiting_for_review')
    .map((pr) => ({ kind: 'pr', pullRequestId: pr.id, featureId: pr.featureId, since: pr.stateSince }));

  const testing: WaitingItem[] = [];
  for (const f of inputs.features) {
    if (f.stage !== 'testing') continue;
    const moved = inputs.stageChanges
      .filter((c) => c.feature_id === f.id && c.to_stage === 'testing')
      .map((c) => c.changed_at ?? '')
      .sort()
      .pop();
    const since = moved || f.stage_changed_at;
    if (since) testing.push({ kind: 'testing', featureId: f.id, since });
  }

  const newestFirst = (a: WaitingItem, b: WaitingItem) => b.since.localeCompare(a.since);
  return [...agents.sort(newestFirst), ...prs.sort(newestFirst), ...testing.sort(newestFirst)];
}

export type AgentMetrics = {
  /** Main runs that closed in the span, by outcome. */
  runsByOutcome: Record<Outcome, number>;
  /** Subagent runs started in the span, by type (`unknown` without one), most run time first. */
  subagentsByType: { agentType: string; runs: number; runMs: number }[];
  /**
   * Time main runs spent waiting on Steven (needs you, finished turn, failed or interrupted
   * while open) in the span, per project (null outside any known project), most first.
   * A wait counts until the run's next event, for at most 180 minutes.
   */
  agentWaitByProject: { projectId: string | null; waitMs: number }[];
};

/**
 * Agent numbers for a span of local days (one day for Today, seven for Week).
 * `inputs` should cover the span plus a few hours before it.
 */
export function agentMetrics(
  days: readonly string[],
  inputs: TimelineInputs,
  options: TimelineOptions = {},
): AgentMetrics {
  const timeZone = options.timeZone ?? systemTimeZone();
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const spans = days.map((d) => localDayBounds(d, timeZone));
  const inSpan = (t: number) => spans.some((s) => t >= s.start && t < s.end);
  const overlap = (start: number, end: number) =>
    spans.reduce((sum, s) => sum + Math.max(0, Math.min(end, s.end) - Math.max(start, s.start)), 0);

  const runsByOutcome: Record<Outcome, number> = { completed: 0, failed: 0, interrupted: 0, abandoned: 0 };
  const types = new Map<string, { runs: number; runMs: number }>();
  const waits = new Map<string | null, number>();

  for (const main of buildRuns(inputs, now)) {
    const { run } = main;
    if (run.outcome && inSpan(toMs(run.endedAt))) runsByOutcome[run.outcome] += 1;

    for (const sub of main.subs) {
      const start = toMs(sub.run.startedAt);
      if (!inSpan(start)) continue;
      const type = sub.run.agentType ?? 'unknown';
      const t = types.get(type) ?? { runs: 0, runMs: 0 };
      t.runs += 1;
      t.runMs += Math.max(0, (toMs(sub.run.endedAt) || now) - start);
      types.set(type, t);
    }

    const points = main.history;
    let waited = 0;
    points.forEach((p, i) => {
      if (!WAITING_STATES.has(p.state)) return;
      const end = Math.min(points[i + 1]?.at ?? now, p.at + MAX_SILENCE);
      waited += overlap(p.at, end);
    });
    if (waited > 0) waits.set(run.projectId, (waits.get(run.projectId) ?? 0) + waited);
  }

  return {
    runsByOutcome,
    subagentsByType: [...types]
      .map(([agentType, t]) => ({ agentType, ...t }))
      .sort((a, b) => b.runMs - a.runMs || a.agentType.localeCompare(b.agentType)),
    agentWaitByProject: [...waits]
      .map(([projectId, waitMs]) => ({ projectId, waitMs }))
      .sort((a, b) => b.waitMs - a.waitMs),
  };
}

/** The `YYYY-MM-DD` days of a week, for `agentMetrics`. */
export function weekDays(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}
