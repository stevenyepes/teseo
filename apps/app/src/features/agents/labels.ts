import { toolLabel } from '@/features/board/agents';

import type { AgentRun, LiveState, Outcome } from './runs';

export const STATE_LABELS: Record<LiveState, string> = {
  working: 'working',
  needs_you: 'needs you',
  finished_turn: 'finished turn',
  failed: 'failed',
  interrupted: 'interrupted',
  closed: 'closed',
};

export const OUTCOMES: Outcome[] = ['completed', 'interrupted', 'failed', 'abandoned'];

const DETAILS: Record<string, string> = {
  // needs_input (Claude Notification.notification_type, Codex PermissionRequest)
  permission_prompt: 'asks permission for a tool',
  permission: 'asks approval for a tool',
  elicitation_dialog: 'asks you a question',
  // agent_failed (StopFailure.error)
  rate_limit: 'rate limit',
  billing_error: 'billing error',
  server_error: 'server error',
  max_output_tokens: 'hit the output limit',
  authentication_failed: 'sign-in failed',
  // agent_interrupted source
  user: 'you stopped it',
  session: 'session ended it',
  system: 'stopped by the system',
};

/** Plain words for a hook detail code, or the code itself when it is new to the app. */
export function detailLabel(detail: string | null): string | null {
  if (!detail) return null;
  return DETAILS[detail] ?? detail.replace(/_/g, ' ');
}

/** "4m", "1h 12m", "3h". */
export function formatMinutes(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** How long a run has been in its current state, e.g. "needs you · 4m". */
export function stateWithTime(run: AgentRun, now: number): string {
  return `${STATE_LABELS[run.state]} · ${formatMinutes(now - Date.parse(run.stateSince))}`;
}

/** What a closed run came to, e.g. "failed (rate limit)". Live runs say their state. */
export function outcomeLabel(run: AgentRun): string {
  const word = run.outcome ?? STATE_LABELS[run.state];
  const why = run.outcome === 'failed' || run.outcome === 'interrupted' ? detailLabel(run.detail) : null;
  return why ? `${word} (${why})` : word;
}

/** Start to end, or to now for a live run. */
export function runDuration(run: AgentRun, now: number): number {
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  return Math.max(0, end - Date.parse(run.startedAt));
}

/** The last path segment of a worktree, which is how Steven names them. */
export function worktreeName(path: string | null): string | null {
  if (!path) return null;
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;
}

/** "worktree idea-inbox-tests" or the branch, whichever says where the run works. */
export function whereLabel(run: AgentRun): string | null {
  const wt = worktreeName(run.worktreePath);
  if (wt) return `worktree ${wt}`;
  return run.branch;
}

/** "Codex needs you", "Claude Code asks permission for a tool". */
export function needsYouTitle(tool: string | null, detail: string | null): string {
  const what = detail && detail !== 'idle_prompt' ? detailLabel(detail) : null;
  return `${toolLabel(tool)} ${what ?? 'needs you'}`;
}
