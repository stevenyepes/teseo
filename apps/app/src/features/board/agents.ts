/**
 * Agent status per feature for the board and Feature detail, from the engine's agent runs
 * (V2.10 contract; see `@/features/agents/runs`).
 */
import type { AgentRun } from '@/features/agents/runs';

export type AgentStatus = {
  /** An agent needs Steven, and the feature wasn't opened since it started waiting (DESIGN.md rule 4). */
  needsYou: boolean;
  /** Some agent is stopped (needs you, finished its turn, failed or was interrupted). */
  stopped: boolean;
  /** Runs whose agent, or one of its subagents, is busy. */
  working: number;
  /** Tool of the run the status line talks about. */
  tool: string | null;
  /** When that run entered its current state. */
  since: string;
};

const TOOL_LABELS: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

export function toolLabel(tool: string | null): string {
  return (tool && TOOL_LABELS[tool]) ?? 'Agent';
}

/**
 * Features with a live agent run. Closed runs are left out.
 *
 * Opening a feature (`feature_views.seen_at`, by feature id in `seen`) clears "Needs you"
 * for runs that began waiting before the visit; a later wait lights it again. The status
 * line names, in order: an unseen wait, a working agent, any other stop; the most recent
 * one on ties.
 */
export function summarizeRuns(
  runs: readonly AgentRun[],
  seen: ReadonlyMap<string, string | null> = new Map(),
): Map<string, AgentStatus> {
  const byFeature = new Map<string, AgentStatus & { rank: number }>();
  for (const run of runs) {
    if (!run.featureId || run.state === 'closed') continue;
    const working = run.state === 'working';
    const seenAt = seen.get(run.featureId);
    const unseen = run.state === 'needs_you' && !(seenAt && seenAt >= run.stateSince);
    const rank = unseen ? 0 : working ? 1 : 2;

    const status = byFeature.get(run.featureId) ?? {
      needsYou: false,
      stopped: false,
      working: 0,
      tool: run.tool,
      since: run.stateSince,
      rank,
    };
    if (working) status.working += 1;
    else status.stopped = true;
    if (unseen) status.needsYou = true;
    if (rank < status.rank || (rank === status.rank && run.stateSince > status.since)) {
      status.rank = rank;
      status.tool = run.tool;
      status.since = run.stateSince;
    }
    byFeature.set(run.featureId, status);
  }
  return new Map(
    [...byFeature].map(([id, { rank: _rank, ...status }]) => [id, status satisfies AgentStatus]),
  );
}

/** Needs you first, then features with working agents; otherwise keep the given order. */
export function byAgentAttention<T extends { id: string }>(
  features: T[],
  agents: Map<string, AgentStatus>,
): T[] {
  const rank = (f: T) => {
    const a = agents.get(f.id);
    return a?.needsYou ? 0 : a ? 1 : 2;
  };
  return features
    .map((f, i) => ({ f, i, r: rank(f) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ f }) => f);
}

/** "4 min", "2 h", "just now". */
export function formatSince(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

/** Status line under a feature title, e.g. "Codex · needs you 4 min" or "Claude Code · stopped 4 min ago". */
export function agentLine(status: AgentStatus, now: number): string {
  const since = formatSince(status.since, now);
  if (status.needsYou) return `${toolLabel(status.tool)} · needs you ${since === 'just now' ? 'now' : since}`;
  // A seen stop only leads the line when no agent is working.
  if (status.working === 0) {
    return `${toolLabel(status.tool)} · stopped ${since === 'just now' ? since : `${since} ago`}`;
  }
  const who = status.working > 1 ? `${status.working} agents` : toolLabel(status.tool);
  return `${who} · working ${since === 'just now' ? 'now' : since}`;
}
