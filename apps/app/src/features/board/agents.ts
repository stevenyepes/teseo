/**
 * Agent status per feature for the board, from the latest hook event of each session.
 *
 * Interim rule until the timeline engine (T2.1) owns session linking: a session belongs to
 * a feature when its events carry the feature id, or match the feature's repo and branch.
 */

/** Latest event of one session linked to one feature (see AGENTS_SQL). */
export type AgentSessionRow = {
  feature_id: string;
  session_id: string;
  tool: string | null;
  kind: string | null;
  occurred_at: string;
  /** When this device last opened the feature (feature_views), if ever. */
  seen_at?: string | null;
};

export type AgentStatus = {
  /** An agent stopped and is waiting for input, and the feature wasn't opened since (DESIGN.md rule 4). */
  needsYou: boolean;
  /** Some agent is stopped, whether or not the feature was opened since. */
  stopped: boolean;
  /** Sessions whose agent is busy after a prompt. */
  working: number;
  /** Tool of the session the status line talks about. */
  tool: string | null;
  /** When that session stopped or last got a prompt. */
  since: string;
};

const STOPPED = new Set(['agent_stopped', 'needs_input']);
const WORKING = new Set(['prompt_submitted']);

const TOOL_LABELS: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

export function toolLabel(tool: string | null): string {
  return (tool && TOOL_LABELS[tool]) ?? 'Agent';
}

/**
 * Features with an agent that is stopped or working. Idle and ended sessions are left out.
 *
 * Opening a feature (feature_views.seen_at) clears "Needs you" for stops that happened
 * before the visit; a later stop lights it again. The status line names, in order: an
 * unseen stop, a working agent, a seen stop; the most recent one on ties.
 */
export function summarizeAgents(rows: AgentSessionRow[]): Map<string, AgentStatus> {
  const byFeature = new Map<string, AgentStatus & { rank: number }>();
  for (const row of rows) {
    const stopped = STOPPED.has(row.kind ?? '');
    const working = WORKING.has(row.kind ?? '');
    if (!stopped && !working) continue;
    const unseen = stopped && !(row.seen_at && row.seen_at >= row.occurred_at);
    const rank = unseen ? 0 : working ? 1 : 2;

    const status = byFeature.get(row.feature_id) ?? {
      needsYou: false,
      stopped: false,
      working: 0,
      tool: row.tool,
      since: row.occurred_at,
      rank,
    };
    if (working) status.working += 1;
    if (stopped) status.stopped = true;
    if (unseen) status.needsYou = true;
    if (rank < status.rank || (rank === status.rank && row.occurred_at > status.since)) {
      status.rank = rank;
      status.tool = row.tool;
      status.since = row.occurred_at;
    }
    byFeature.set(row.feature_id, status);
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

/** Status line under a feature title, e.g. "Claude Code · stopped 4 min ago". */
export function agentLine(status: AgentStatus, now: number): string {
  const since = formatSince(status.since, now);
  // A seen stop only leads the line when no agent is working.
  if (status.needsYou || status.working === 0) {
    return `${toolLabel(status.tool)} · stopped ${since === 'just now' ? since : `${since} ago`}`;
  }
  const who = status.working > 1 ? `${status.working} agents` : toolLabel(status.tool);
  return `${who} · working ${since === 'just now' ? 'now' : since}`;
}
