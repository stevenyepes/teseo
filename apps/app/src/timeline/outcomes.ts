import { deriveDay, type Interval, type TimelineInputs, type TimelineOptions } from './deriveTimeline';
import { derivePullRequests } from './pullRequests';
import { percentile } from './stats';
import { localDayBounds, minutes, systemTimeZone, toIso, toMs } from './time';

export type OutcomesOptions = TimelineOptions;

/** Insights 8 and 9: whether finished work survived, and how much waiting was permission friction. */
export type Outcomes = {
  /** Features whose last move to Done is in the span (as `insights().flow.finished`). */
  finished: number;
  /** Finished features whose merged PR was reverted, or that left Done, within 14 days of a move to Done in the span. */
  defects: number;
  /** Finished features whose last move to Done is 14+ days before the span ends (or now): the n of the rate. */
  judged: number;
  /** Defects among the judged features / judged. Null with none judged. */
  postDoneDefectRate: number | null;
  /** PRs merged in the span (as `prMetrics().merged`): the n of the PR figures. */
  mergedPrs: number;
  /** Median additions + deletions over merged PRs whose size is known. */
  prSizeP50: number | null;
  /** Mean commits over merged PRs whose count is known. */
  commitsPerPr: number | null;
  /** Mean review comments over merged PRs whose count is known. */
  reviewCommentsPerPr: number | null;
  /** Sessions with an event in the span that carries a `permission_mode`: the n of the share. */
  modeSessions: number;
  /** Sessions whose latest `permission_mode` lets the agent act without asking / sessions with a mode. */
  autoApproveShare: number | null;
  /** Blocked time (as `insights().blocked.totalMs`) that began with a permission request. */
  permissionBlockedMs: number;
};

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
const WINDOW = minutes(14 * 24 * 60);
const AUTO_APPROVE = new Set(['acceptEdits', 'auto', 'bypassPermissions', 'dontAsk']);
const PERMISSION_DETAILS = new Set(['permission_prompt', 'permission']);

/**
 * Outcome numbers for a span of local days. `inputs.stageChanges` should hold each
 * feature's whole history, `inputs.pullRequests` every PR (a revert can land after the
 * span), and `inputs.events` the span plus a few hours before it.
 *
 * A defect is a finished feature that, within 14 days after one of its moves to Done in
 * the span, left Done (any later stage change away from Done) or had one of its merged
 * PRs reverted (a merged PR in the same project whose `reverts_number` is that PR's
 * number, merged in that window). Nothing after `now` counts.
 */
export function outcomes(days: readonly string[], inputs: TimelineInputs, options: OutcomesOptions = {}): Outcomes {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const dayBounds = days.map((d) => localDayBounds(d, timeZone));
  const first = dayBounds[0]?.start ?? 0;
  const last = dayBounds[dayBounds.length - 1]?.end ?? 0;
  const inSpan = (t: number) => Number.isFinite(t) && t <= now && dayBounds.some((b) => t >= b.start && t < b.end);

  // Survival.
  const changesOf = new Map<string, { at: number; to: string | null }[]>();
  for (const c of inputs.stageChanges) {
    const at = toMs(c.changed_at);
    if (!c.feature_id || !Number.isFinite(at) || at > now) continue;
    const list = changesOf.get(c.feature_id) ?? [];
    list.push({ at, to: c.to_stage });
    changesOf.set(c.feature_id, list);
  }

  const prs = derivePullRequests(inputs, toIso(now));
  const rowOf = new Map((inputs.pullRequests ?? []).map((p) => [p.id, p]));
  const mergedAt = (id: string) => {
    const pr = prs.find((p) => p.id === id);
    return pr && pr.state === 'merged' ? toMs(pr.stateSince) : NaN;
  };
  // Feature id to the times its merged PRs were reverted.
  const revertsOf = new Map<string, number[]>();
  for (const revert of prs) {
    const target = rowOf.get(revert.id)?.reverts_number;
    const at = mergedAt(revert.id);
    if (target == null || !Number.isFinite(at)) continue;
    for (const pr of prs) {
      if (pr.projectId !== revert.projectId || pr.number !== target || !pr.featureId) continue;
      if (!Number.isFinite(mergedAt(pr.id))) continue;
      const list = revertsOf.get(pr.featureId) ?? [];
      list.push(at);
      revertsOf.set(pr.featureId, list);
    }
  }

  const judgeUntil = Math.min(last, now);
  let finished = 0;
  let defects = 0;
  let judged = 0;
  let judgedDefects = 0;
  for (const [featureId, list] of changesOf) {
    list.sort((a, b) => a.at - b.at);
    const doneMoves = list.filter((c) => c.to === 'done' && c.at >= first && c.at < last && inSpan(c.at)).map((c) => c.at);
    if (doneMoves.length === 0) continue;
    finished += 1;
    const leftDone = doneMoves.some((d) => {
      const next = list.find((c) => c.at > d);
      return next !== undefined && next.to !== 'done' && next.at - d <= WINDOW;
    });
    const reverted = (revertsOf.get(featureId) ?? []).some((r) => doneMoves.some((d) => r >= d && r - d <= WINDOW));
    const defect = leftDone || reverted;
    if (defect) defects += 1;
    if (doneMoves[doneMoves.length - 1] + WINDOW <= judgeUntil) {
      judged += 1;
      if (defect) judgedDefects += 1;
    }
  }

  // Pull request size and review.
  const merged = prs.filter((p) => p.state === 'merged' && inSpan(toMs(p.stateSince))).map((p) => rowOf.get(p.id));
  const sizes = merged
    .filter((p) => p?.additions != null && p.deletions != null)
    .map((p) => (p?.additions ?? 0) + (p?.deletions ?? 0))
    .sort((a, b) => a - b);
  const mean = (values: (number | null | undefined)[]) => {
    const known = values.filter((v): v is number => v != null);
    return known.length > 0 ? known.reduce((n, v) => n + v, 0) / known.length : null;
  };

  // Permission modes: the latest mode each session reported in the span.
  const modes = new Map<string, { at: number; mode: string }>();
  for (const e of inputs.events) {
    const at = toMs(e.occurred_at);
    if (!e.session_id || !e.permission_mode || !inSpan(at)) continue;
    const seen = modes.get(e.session_id);
    if (!seen || at >= seen.at) modes.set(e.session_id, { at, mode: e.permission_mode });
  }
  const autoApproved = [...modes.values()].filter((m) => AUTO_APPROVE.has(m.mode)).length;

  return {
    finished,
    defects,
    judged,
    postDoneDefectRate: judged > 0 ? judgedDefects / judged : null,
    mergedPrs: merged.length,
    prSizeP50: percentile(sizes, 0.5),
    commitsPerPr: mean(merged.map((p) => p?.commits)),
    reviewCommentsPerPr: mean(merged.map((p) => p?.review_comments)),
    modeSessions: modes.size,
    autoApproveShare: modes.size > 0 ? autoApproved / modes.size : null,
    permissionBlockedMs: permissionBlocked(days, dayBounds, inputs, options, now),
  };
}

/**
 * Blocked time counted exactly as `insights()` counts it (an agent stopped and signalled
 * him while he was present, clipped to each day and to now), kept only where the signal
 * that started the wait was `needs_input` asking for a permission.
 */
function permissionBlocked(
  days: readonly string[],
  dayBounds: readonly Interval[],
  inputs: TimelineInputs,
  options: OutcomesOptions,
  now: number,
): number {
  const timed = inputs.events.map((e) => ({ e, at: toMs(e.occurred_at) }));
  const permissionAsks = new Set(
    timed
      .filter((t) => t.e.kind === 'needs_input' && PERMISSION_DETAILS.has(t.e.detail ?? '') && Number.isFinite(t.at))
      .map((t) => `${t.e.session_id}|${t.at}`),
  );
  if (permissionAsks.size === 0) return 0;

  let total = 0;
  days.forEach((day, index) => {
    const bounds = dayBounds[index];
    if (bounds.start > now) return;
    const events = timed.filter((t) => t.at >= bounds.start - MARGIN && t.at < bounds.end + MARGIN).map((t) => t.e);
    const derived = deriveDay(day, { ...inputs, events }, options);
    const end = Math.min(bounds.end, now);
    const present = derived.stretches.filter((s) => s.state !== 'away');
    for (const seg of derived.segments) {
      if (seg.mode === 'working' || seg.signalSince === null) continue;
      if (!permissionAsks.has(`${seg.sessionId.split('#')[0]}|${seg.signalSince}`)) continue;
      const from = Math.max(seg.start, bounds.start);
      const to = Math.min(seg.end, end);
      for (const here of present) {
        const s = Math.max(from, here.start);
        const e = Math.min(to, here.end);
        if (e > s) total += e - s;
      }
    }
  });
  return total;
}
