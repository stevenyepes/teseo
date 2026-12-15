import type { AgentRun, WaitingItem } from './agents';
import type { TimelineInputs } from './deriveTimeline';
import { derivePullRequests } from './pullRequests';
import { toMs } from './time';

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
  // Each feature's latest move into Testing, worked out once and only when one is there.
  let movedAt: Map<string, string> | null = null;
  const lastMove = () => {
    if (movedAt) return movedAt;
    movedAt = new Map();
    for (const c of inputs.stageChanges) {
      if (c.feature_id == null || c.to_stage !== 'testing') continue;
      const at = c.changed_at ?? '';
      const seen = movedAt.get(c.feature_id);
      if (seen === undefined || at > seen) movedAt.set(c.feature_id, at);
    }
    return movedAt;
  };
  for (const f of inputs.features) {
    if (f.stage !== 'testing') continue;
    const moved = lastMove().get(f.id);
    const since = moved || f.stage_changed_at;
    if (since) testing.push({ kind: 'testing', featureId: f.id, since });
  }

  const newestFirst = (a: WaitingItem, b: WaitingItem) => b.since.localeCompare(a.since);
  return [...agents.sort(newestFirst), ...prs.sort(newestFirst), ...testing.sort(newestFirst)];
}
