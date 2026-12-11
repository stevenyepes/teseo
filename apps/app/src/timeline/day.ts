import type { TimeState } from '../db/schema';

import { deriveDay, type Interval, type TimelineInputs } from './deriveTimeline';
import { dayMetrics, type DayMetrics, type MetricsOptions } from './metrics';
import { toMs } from './time';
import type { OverrideRow } from './types';

/** One agent session as Today shows it: where it ran, what it is linked to, when it was open that day. */
export type DaySession = Interval & {
  sessionId: string;
  repoPath: string | null;
  branch: string | null;
  /** Null for Unassigned. */
  featureId: string | null;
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
  /** The newest override that changes this day, for Undo. */
  lastOverride: OverrideRow | null;
};

/**
 * Everything Today draws for one local day: the stretches from `deriveTimeline`, the
 * agent sessions behind them, the day's metrics, and the override Undo would remove.
 * `inputs` should cover the day plus a few hours before it.
 */
export function dayView(day: string, inputs: TimelineInputs, options: MetricsOptions = {}): DayView {
  const { bounds, stretches, segments, links } = deriveDay(day, inputs, options);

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
        featureId: links.get(seg.sessionId) ?? null,
      });
    }
  }
  // Where each session ran: its latest event's repo and branch.
  const latest = new Map<string, number>();
  for (const e of inputs.events) {
    const s = e.session_id ? byId.get(e.session_id) : undefined;
    const at = toMs(e.occurred_at);
    if (!s || !(at >= (latest.get(s.sessionId) ?? -Infinity))) continue;
    latest.set(s.sessionId, at);
    s.repoPath = e.repo_path ?? s.repoPath;
    s.branch = e.branch ?? s.branch;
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
    lastOverride: lastOverrideFor(inputs.overrides, bounds, byId),
  };
}

function lastOverrideFor(
  overrides: readonly OverrideRow[],
  bounds: Interval,
  sessions: Map<string, DaySession>,
): OverrideRow | null {
  let found: OverrideRow | null = null;
  for (const o of overrides) {
    const touches =
      o.kind === 'reassign_session'
        ? !!o.session_id && sessions.has(o.session_id)
        : toMs(o.starts_at) < bounds.end && toMs(o.ends_at) > bounds.start;
    if (touches && (!found || (o.created_at ?? '') > (found.created_at ?? ''))) found = o;
  }
  return found;
}
