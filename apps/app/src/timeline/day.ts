import type { TimeState } from '../db/schema';

import { agentMetrics, type AgentMetrics, deriveAgentRuns } from './agents';
import { dayMap, type DayMap } from './dayMap';
import { deriveDay, type Interval, type TimelineInputs } from './deriveTimeline';
import { dayMetrics, type DayMetrics, type MetricsOptions } from './metrics';
import { prMetrics, type PrMetrics } from './pullRequests';
import { type TokenCount, tokenTotals } from './tokens';
import { systemTimeZone, toIso, toMs } from './time';
import type { OverrideRow } from './types';

/**
 * One agent session as Today shows it: where it ran, what it is linked to, when it was
 * open that day. A session that switched branch shows once per branch it worked on.
 */
export type DaySession = Interval & {
  /** Link key: the agent session id, or `<session id>#<event id>` for a later piece (see linkWork). */
  sessionId: string;
  repoPath: string | null;
  branch: string | null;
  /** Hostname of the machine its latest event came from. */
  machine: string | null;
  /** That machine's stable id (machines.id), null for events older than V2.7. */
  machineId: string | null;
  /** Null for Unassigned. */
  featureId: string | null;
  /** Null outside any known project. With no feature, this is "Unassigned in <project>". */
  projectId: string | null;
};

/** A stretch of the day's route, in epoch milliseconds. */
export type RouteStretch = Interval & {
  state: TimeState;
  featureId: string | null;
  /**
   * Agent sessions open in the stretch that belong to its feature (or that are
   * Unassigned, for a stretch with no feature). These are what Assign changes.
   */
  sessionIds: string[];
};

export type DayView = {
  day: string;
  bounds: Interval;
  stretches: RouteStretch[];
  sessions: DaySession[];
  metrics: DayMetrics;
  /** Features side by side, where one waited on him, and where his attention went (V2.21). */
  map: DayMap;
  /** Runs by outcome, subagents by type and agent wait per project for the day (V2.10). */
  agents: AgentMetrics;
  /** PRs opened and merged, median review wait and runs delivered for the day (V2.13). */
  prs: PrMetrics;
  /** Tokens used that day, split input, output and cache, with the API-price equivalent (V2.16). */
  tokens: TokenCount;
  /** The newest override that changes this day, for Undo. */
  lastOverride: OverrideRow | null;
};

/**
 * Everything Today draws for one local day: the stretches from `deriveTimeline`, the
 * agent sessions behind them, the day's metrics, and the override Undo would remove.
 * `inputs` should cover the day plus a few hours before it.
 */
export function dayView(day: string, inputs: TimelineInputs, options: MetricsOptions = {}): DayView {
  const derived = deriveDay(day, inputs, options);
  const { bounds, stretches, segments, links, projectLinks, keys } = derived;
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const isLive = now > bounds.start && now < bounds.end;

  const byId = new Map<string, DaySession>();
  for (const seg of segments) {
    const start = Math.max(seg.start, bounds.start);
    const end = Math.min(seg.end, bounds.end);
    if (end <= start) continue;
    const s = byId.get(seg.sessionId);
    if (s) {
      s.start = Math.min(s.start, start);
      s.end = Math.max(s.end, end);
    } else {
      byId.set(seg.sessionId, {
        sessionId: seg.sessionId,
        start,
        end,
        repoPath: null,
        branch: null,
        machine: null,
        machineId: null,
        featureId: links.get(seg.sessionId) ?? null,
        projectId: projectLinks.get(seg.sessionId) ?? null,
      });
    }
  }
  // Where each session ran: its latest event's repo, branch and machine.
  const latest = new Map<string, number>();
  const rawIds = new Set<string>();
  for (const e of inputs.events) {
    const key = keys.get(e.id);
    const s = key ? byId.get(key) : undefined;
    if (s && e.session_id) rawIds.add(e.session_id);
    const at = toMs(e.occurred_at);
    if (!s || !(at >= (latest.get(s.sessionId) ?? -Infinity))) continue;
    latest.set(s.sessionId, at);
    s.repoPath = e.repo_path ?? s.repoPath;
    s.branch = e.branch ?? s.branch;
    s.machine = e.machine ?? s.machine;
    s.machineId = e.machine_id ?? s.machineId;
  }
  const sessions = [...byId.values()].sort((a, b) => a.start - b.start);

  const route: RouteStretch[] = stretches.map((s) => {
    const ids = new Set<string>();
    if (s.state !== 'away') {
      for (const seg of segments) {
        if (seg.start < s.end && seg.end > s.start && (links.get(seg.sessionId) ?? null) === s.featureId) {
          ids.add(seg.sessionId);
        }
      }
    }
    return { start: s.start, end: s.end, state: s.state, featureId: s.featureId, sessionIds: [...ids] };
  });

  return {
    day,
    bounds,
    stretches: route,
    sessions,
    metrics: dayMetrics(day, inputs, options),
    map: dayMap(
      derived,
      inputs.overrides,
      isLive ? { runs: deriveAgentRuns(inputs, toIso(now)), now, dayStart: bounds.start } : undefined,
    ),
    agents: agentMetrics([day], inputs, options),
    prs: prMetrics([day], inputs, options),
    tokens: tokenTotals(inputs, {
      from: toIso(bounds.start),
      to: toIso(bounds.end),
      timeZone: options.timeZone ?? systemTimeZone(),
    }).all,
    lastOverride: lastOverrideFor(inputs.overrides, bounds, (id) => byId.has(id) || rawIds.has(id)),
  };
}

function lastOverrideFor(
  overrides: readonly OverrideRow[],
  bounds: Interval,
  hasSession: (id: string) => boolean,
): OverrideRow | null {
  let found: OverrideRow | null = null;
  for (const o of overrides) {
    const touches =
      o.kind === 'reassign_session'
        ? !!o.session_id && hasSession(o.session_id)
        : toMs(o.starts_at) < bounds.end && toMs(o.ends_at) > bounds.start;
    if (touches && (!found || (o.created_at ?? '') > (found.created_at ?? ''))) found = o;
  }
  return found;
}
