import type { PrState, PrSummary } from '@/timeline';

/** Short badge words for a board card (mockups: "PR · review", "Merged"). */
export const PR_BADGE: Record<PrState, string> = {
  draft: 'PR · draft',
  open: 'PR · open',
  waiting_for_review: 'PR · review',
  changes_requested: 'PR · changes',
  approved: 'PR · approved',
  merged: 'Merged',
  closed: 'PR · closed',
};

/** Longer words for the Feature detail pill. */
export const PR_STATE_LABELS: Record<PrState, string> = {
  draft: 'Draft',
  open: 'Open',
  waiting_for_review: 'Waiting for you',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  merged: 'Merged',
  closed: 'Closed',
};

const LIVE: PrState[] = ['waiting_for_review', 'changes_requested', 'approved', 'open', 'draft'];

/**
 * The PR a board card talks about: the open one closest to needing Steven, newest first;
 * else the latest merged one; a closed PR only when there is nothing else.
 */
export function leadPr(prs: readonly PrSummary[]): PrSummary | null {
  const rank = (p: PrSummary) => {
    const live = LIVE.indexOf(p.state);
    if (live >= 0) return live;
    return p.state === 'merged' ? LIVE.length : LIVE.length + 1;
  };
  return [...prs].sort((a, b) => rank(a) - rank(b) || b.stateSince.localeCompare(a.stateSince))[0] ?? null;
}

/** PRs by feature id, for the board. */
export function prsByFeature(prs: readonly PrSummary[]): Map<string, PrSummary[]> {
  const out = new Map<string, PrSummary[]>();
  for (const pr of prs) {
    if (!pr.featureId) continue;
    out.set(pr.featureId, [...(out.get(pr.featureId) ?? []), pr]);
  }
  return out;
}

const STEP_LABELS: Record<string, string> = {
  opened: 'Opened',
  converted_to_draft: 'Draft',
  ready: 'Ready',
  reopened: 'Reopened',
  review_requested: 'Review requested',
  checks_failed: 'Checks failed',
  checks_passed: 'Checks passed',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  merged: 'Merged',
  closed: 'Closed',
};

/**
 * The PR's history as a short path, e.g. Opened › Ready › Checks passed, from its events
 * oldest first. Comments are left out and repeats collapse, so a busy PR stays one line.
 */
export function statePath(events: readonly { kind: string | null; occurred_at: string | null }[]): string[] {
  const steps: string[] = [];
  const sorted = [...events].sort((a, b) => (a.occurred_at ?? '').localeCompare(b.occurred_at ?? ''));
  for (const e of sorted) {
    const label = e.kind ? STEP_LABELS[e.kind] : undefined;
    if (!label || steps.at(-1) === label) continue;
    steps.push(label);
  }
  return steps.length > 5 ? [steps[0], '…', ...steps.slice(-3)] : steps;
}

/** Whether a merged PR should offer "Mark done": the feature isn't Done, and nobody is testing it. */
export function offersMarkDone(pr: PrSummary | null, stage: string | null, testingActive: boolean): boolean {
  return pr?.state === 'merged' && stage !== 'done' && !testingActive;
}
