import { deriveAgentRuns } from './agents';
import type { TimelineInputs, TimelineOptions } from './deriveTimeline';
import { localDayBounds, systemTimeZone, toIso, toMs } from './time';
import type { PullRequestRow } from './types';

/** Where a pull request is in review (contract "Pull requests"). */
export type PrState = 'draft' | 'open' | 'waiting_for_review' | 'changes_requested' | 'approved' | 'merged' | 'closed';

export type PrSummary = {
  id: string;
  featureId: string | null;
  projectId: string;
  number: number;
  title: string;
  url: string;
  state: PrState;
  stateSince: string;
  /** From first entering `waiting_for_review` to the first review, merge or close after it; null until then. */
  reviewWaitMs: number | null;
  checks: 'passed' | 'failed' | 'pending' | null;
};

type Step = { at: number; kind: string };

/** Kinds that end a review wait. */
const REVIEW_ENDS = new Set(['approved', 'changes_requested', 'merged', 'closed']);
/** Same-instant order, so a PR's story reads open to close. */
const KIND_ORDER = [
  'opened',
  'converted_to_draft',
  'ready',
  'reopened',
  'review_requested',
  'checks_failed',
  'checks_passed',
  'commented',
  'changes_requested',
  'approved',
  'merged',
  'closed',
];

/**
 * Every pull request in `inputs.pullRequests` with its review state, newest first.
 *
 * State, from the PR's `pr_events` in order: it starts `draft` when it was opened as one
 * (its first draft event is `ready`, or the row is a draft with no draft events), else
 * `open`. `converted_to_draft` makes it `draft`, `ready` and `reopened` make it `open`.
 * An open PR whose latest checks event is `checks_passed` is `waiting_for_review`;
 * `checks_failed` sends it back to `open`, and `checks_passed` after `changes_requested`
 * (the fix was pushed) puts it back in review. `approved` and `changes_requested` set
 * those states, `merged` and `closed` end it. When the row says merged or closed but no
 * event does, its `merged_at` / `closed_at` stands in.
 *
 * Checks: the latest checks event, or `pending` when the agent pushed the head branch
 * (`git_push`) after it; null with neither.
 *
 * Feature: the feature whose `feature_branches` row has the PR's project and head branch,
 * else the feature whose v1 `branch` is the head branch (same project first).
 */
export function derivePullRequests(inputs: TimelineInputs, now: string): PrSummary[] {
  return derive(inputs, toMs(now)).map((p) => p.summary);
}

function derive(inputs: TimelineInputs, nowMs: number) {
  const prs = inputs.pullRequests ?? [];
  const byPr = new Map<string, Step[]>();
  for (const e of inputs.prEvents ?? []) {
    const at = toMs(e.occurred_at);
    if (!e.pull_request_id || !e.kind || !Number.isFinite(at) || at > nowMs) continue;
    const list = byPr.get(e.pull_request_id) ?? [];
    list.push({ at, kind: e.kind });
    byPr.set(e.pull_request_id, list);
  }

  const known = knownFeatures(inputs);
  return prs
    .filter((pr) => Number.isFinite(toMs(pr.created_at)))
    .map((pr) => summarize(pr, byPr.get(pr.id) ?? [], inputs, nowMs, known))
    .sort((a, b) => b.createdAt - a.createdAt || a.summary.id.localeCompare(b.summary.id));
}

function summarize(
  pr: PullRequestRow,
  events: Step[],
  inputs: TimelineInputs,
  now: number,
  known: () => Set<string>,
) {
  const createdAt = toMs(pr.created_at);
  const steps = [...events];
  const has = (kind: string) => steps.some((s) => s.kind === kind);
  if (pr.state === 'merged' && !has('merged') && Number.isFinite(toMs(pr.merged_at)))
    steps.push({ at: toMs(pr.merged_at), kind: 'merged' });
  if (pr.state === 'closed' && !has('closed') && Number.isFinite(toMs(pr.closed_at)))
    steps.push({ at: toMs(pr.closed_at), kind: 'closed' });
  steps.sort((a, b) => a.at - b.at || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

  const firstDraftEvent = steps.find((s) => s.kind === 'converted_to_draft' || s.kind === 'ready');
  const startsDraft = firstDraftEvent ? firstDraftEvent.kind === 'ready' : !!pr.is_draft;

  // Widened on purpose: `set` changes it inside the loop, which narrowing can't see.
  let state = (startsDraft ? 'draft' : 'open') as PrState;
  let since = createdAt;
  let checks: 'passed' | 'failed' | null = null;
  let checksAt = -Infinity;
  let waitStart: number | null = null;
  let reviewWaitMs: number | null = null;

  const set = (next: PrState, at: number) => {
    if (next === state) return;
    state = next;
    since = at;
    if (next === 'waiting_for_review' && waitStart === null) waitStart = at;
  };
  const inReview = () => (checks === 'passed' ? 'waiting_for_review' : 'open');

  for (const s of steps) {
    if (s.at < createdAt) continue;
    if (state === 'merged') break;
    switch (s.kind) {
      case 'converted_to_draft':
        if (state !== 'closed') set('draft', s.at);
        break;
      case 'ready':
        if (state === 'draft') set(inReview(), s.at);
        break;
      case 'reopened':
        if (state === 'closed') set(inReview(), s.at);
        break;
      case 'checks_passed':
        checks = 'passed';
        checksAt = s.at;
        if (state === 'open' || state === 'changes_requested') set('waiting_for_review', s.at);
        break;
      case 'checks_failed':
        checks = 'failed';
        checksAt = s.at;
        if (state === 'waiting_for_review') set('open', s.at);
        break;
      case 'approved':
      case 'changes_requested':
        if (state !== 'closed') set(s.kind, s.at);
        break;
      case 'merged':
      case 'closed':
        set(s.kind, s.at);
        break;
      // opened, review_requested and commented don't change the state.
    }
    if (waitStart !== null && reviewWaitMs === null && REVIEW_ENDS.has(s.kind) && s.at >= waitStart)
      reviewWaitMs = s.at - waitStart;
  }

  const pushedAfter = inputs.events.some(
    (e) =>
      e.kind === 'git_push' &&
      e.branch === pr.head_branch &&
      toMs(e.occurred_at) > Math.max(checksAt, createdAt) &&
      toMs(e.occurred_at) <= now,
  );
  const open = state !== 'merged' && state !== 'closed';

  const summary: PrSummary = {
    id: pr.id,
    featureId: featureOf(pr, inputs, known),
    projectId: pr.project_id ?? '',
    number: pr.number ?? 0,
    title: pr.title ?? '',
    url: pr.url ?? '',
    state,
    stateSince: toIso(since),
    reviewWaitMs,
    checks: open && pushedAfter ? 'pending' : checks,
  };
  return { summary, createdAt, waitStart };
}

/** The ids of `inputs.features`, worked out once per call and only when needed. */
function knownFeatures(inputs: TimelineInputs): () => Set<string> {
  let known: Set<string> | null = null;
  return () => (known ??= new Set(inputs.features.map((f) => f.id)));
}

function featureOf(pr: PullRequestRow, inputs: TimelineInputs, known: () => Set<string>): string | null {
  if (!pr.head_branch) return null;
  const link = (inputs.featureBranches ?? [])
    .filter(
      (l) => l.project_id === pr.project_id && l.branch === pr.head_branch && l.feature_id && known().has(l.feature_id),
    )
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
  if (link?.feature_id) return link.feature_id;
  const v1 = inputs.features
    .filter((f) => f.branch === pr.head_branch)
    .sort(
      (a, b) =>
        Number(b.project_id === pr.project_id) - Number(a.project_id === pr.project_id) || a.id.localeCompare(b.id),
    )[0];
  return v1?.id ?? null;
}

export type PrMetrics = {
  /** PRs created in the span. */
  opened: number;
  /** PRs merged in the span. */
  merged: number;
  /** Median review wait of the waits that ended in the span; null with none. */
  medianReviewWaitMs: number | null;
  /** Main agent runs that closed in the span and whose feature has a merged PR. */
  runsDelivered: number;
};

/**
 * Pull request numbers for a span of local days (one for Today, seven for Week).
 * `inputs` should cover the span plus a few hours before it.
 */
export function prMetrics(days: readonly string[], inputs: TimelineInputs, options: TimelineOptions = {}): PrMetrics {
  const timeZone = options.timeZone ?? systemTimeZone();
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const nowIso = toIso(now);
  const spans = days.map((d) => localDayBounds(d, timeZone));
  const inSpan = (t: number | null) => t !== null && spans.some((s) => t >= s.start && t < s.end);

  let opened = 0;
  let merged = 0;
  const waits: number[] = [];
  const deliveredFeatures = new Set<string>();
  for (const { summary: pr, createdAt, waitStart } of derive(inputs, now)) {
    if (inSpan(createdAt)) opened += 1;
    if (pr.state === 'merged') {
      if (inSpan(toMs(pr.stateSince))) merged += 1;
      if (pr.featureId) deliveredFeatures.add(pr.featureId);
    }
    if (pr.reviewWaitMs !== null && waitStart !== null && inSpan(waitStart + pr.reviewWaitMs))
      waits.push(pr.reviewWaitMs);
  }

  const runsDelivered = deriveAgentRuns(inputs, nowIso).filter(
    (r) => r.featureId && deliveredFeatures.has(r.featureId) && inSpan(toMs(r.endedAt)),
  ).length;

  return { opened, merged, medianReviewWaitMs: median(waits), runsDelivered };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
