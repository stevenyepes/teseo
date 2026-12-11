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
};

export type AgentStatus = {
  /** An agent stopped and is waiting for input (DESIGN.md rule 4). */
  needsYou: boolean;
  /** Sessions whose agent is busy after a prompt. */
  working: number;
  /** Tool of the session the status line talks about. */
  tool: string | null;
  /** When that session stopped (needs you) or last got a prompt (working). */
  since: string;
};

const STOPPED = new Set(['agent_stopped', 'needs_input']);
const WORKING = new Set(['prompt_submitted']);

const TOOL_LABELS: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

export function toolLabel(tool: string | null): string {
  return (tool && TOOL_LABELS[tool]) ?? 'Agent';
}

/** Features with an agent that needs you or is working. Idle and ended sessions are left out. */
export function summarizeAgents(rows: AgentSessionRow[]): Map<string, AgentStatus> {
  const byFeature = new Map<string, AgentStatus>();
  for (const row of rows) {
    const stopped = STOPPED.has(row.kind ?? '');
    const working = WORKING.has(row.kind ?? '');
    if (!stopped && !working) continue;

    const prev = byFeature.get(row.feature_id);
    const status: AgentStatus = prev ?? {
      needsYou: false,
      working: 0,
      tool: row.tool,
      since: row.occurred_at,
    };
    if (working) status.working += 1;

    // The line names the most recent stop; without one, the most recent prompt.
    const leads = stopped
      ? !status.needsYou || row.occurred_at > status.since
      : !status.needsYou && (!prev || row.occurred_at > status.since);
    if (leads) {
      status.tool = row.tool;
      status.since = row.occurred_at;
    }
    if (stopped) status.needsYou = true;
    byFeature.set(row.feature_id, status);
  }
  return byFeature;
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
  if (status.needsYou) {
    return `${toolLabel(status.tool)} · stopped ${since === 'just now' ? since : `${since} ago`}`;
  }
  const who = status.working > 1 ? `${status.working} agents` : toolLabel(status.tool);
  return `${who} · working ${since === 'just now' ? 'now' : since}`;
}
