import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs } from './deriveTimeline';
import { insights } from './insights';
import { addDays } from './metrics';
import { outcomes, type OutcomesOptions } from './outcomes';
import type { EventRow, FeatureBranchRow, FeatureRow, PullRequestRow, StageChangeRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const OPTIONS: OutcomesOptions = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };
const REPO = '/Users/steven/Projects/teseo';
const MIN = 60_000;
/** Four weeks, 2026-11-02 through 2026-11-29. */
const SPAN = Array.from({ length: 28 }, (_, i) => addDays('2026-11-02', i));

function at(day: string, clock = '12:00'): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function feature(id: string): FeatureRow {
  return { id, project_id: 'p1', slug: id, stage: 'done', repo_path: REPO, branch: `feat/${id}`, stage_changed_at: null };
}

function change(featureId: string, from: string, to: string, day: string): StageChangeRow {
  return { feature_id: featureId, from_stage: from, to_stage: to, changed_at: at(day) };
}

function branch(featureId: string): FeatureBranchRow {
  return { feature_id: featureId, project_id: 'p1', branch: `feat/${featureId}` };
}

function pr(id: string, number: number, head: string, mergedDay: string | null, extra: Partial<PullRequestRow> = {}): PullRequestRow {
  return {
    id,
    project_id: 'p1',
    number,
    url: `https://example.test/pr/${number}`,
    title: id,
    head_branch: head,
    state: mergedDay ? 'merged' : 'open',
    is_draft: 0,
    created_at: at('2026-11-01'),
    merged_at: mergedDay ? at(mergedDay) : null,
    ...extra,
  };
}

let n = 0;
function events(session: string, day: string, steps: [string, string, Partial<EventRow>?][]): EventRow[] {
  return steps.map(([clock, kind, extra]) => ({
    id: `e${++n}`,
    kind,
    session_id: session,
    repo_path: REPO,
    branch: 'feat/a',
    occurred_at: at(day, clock),
    ...extra,
  }));
}

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: [], stageChanges: [], testingSessions: [], overrides: [], ...partial };
}

/** Feature finished on `doneDay`, its PR #`number` merged the same day. */
function shipped(id: string, number: number, doneDay: string) {
  return {
    feature: feature(id),
    changes: [change(id, 'idea', 'orchestrating', '2026-11-01'), change(id, 'testing', 'done', doneDay)],
    branch: branch(id),
    pr: pr(`pr-${id}`, number, `feat/${id}`, doneDay),
  };
}

function build(items: ReturnType<typeof shipped>[], more: Partial<TimelineInputs> = {}): TimelineInputs {
  return inputs({
    features: items.map((i) => i.feature),
    stageChanges: [...items.flatMap((i) => i.changes), ...(more.stageChanges ?? [])],
    featureBranches: items.map((i) => i.branch),
    pullRequests: [...items.map((i) => i.pr), ...(more.pullRequests ?? [])],
    events: more.events ?? [],
  });
}

describe('outcomes: survival', () => {
  it('counts a revert merged within 14 days as a defect, and one after 14 days not', () => {
    const a = shipped('a', 1, '2026-11-03');
    const b = shipped('b', 2, '2026-11-03');
    const revertA = pr('rev-a', 10, 'revert-1', '2026-11-10', { reverts_number: 1 });
    const revertB = pr('rev-b', 11, 'revert-2', '2026-11-20', { reverts_number: 2 });
    const o = outcomes(SPAN, build([a, b], { pullRequests: [revertA, revertB] }), OPTIONS);
    expect(o.finished).toBe(2);
    expect(o.defects).toBe(1);
    expect(o.judged).toBe(2);
    expect(o.postDoneDefectRate).toBe(0.5);
  });

  it('ignores a revert that is not merged, or that reverts a PR of another project', () => {
    const a = shipped('a', 1, '2026-11-03');
    const open = pr('rev-open', 10, 'revert-1', null, { reverts_number: 1 });
    const elsewhere = pr('rev-other', 11, 'revert-1b', '2026-11-05', { reverts_number: 1, project_id: 'p2' });
    const o = outcomes(SPAN, build([a], { pullRequests: [open, elsewhere] }), OPTIONS);
    expect(o.defects).toBe(0);
    expect(o.postDoneDefectRate).toBe(0);
  });

  it('counts a feature that left Done within 14 days, even after it was finished again', () => {
    const a = shipped('a', 1, '2026-11-03');
    const back = [change('a', 'done', 'testing', '2026-11-06'), change('a', 'testing', 'done', '2026-11-08')];
    const b = shipped('b', 2, '2026-11-03');
    const late = [change('b', 'done', 'testing', '2026-11-25')];
    const o = outcomes(SPAN, build([a, b], { stageChanges: [...back, ...late] }), OPTIONS);
    expect(o.finished).toBe(2); // a within 3 days, b only after 22
    expect(o.defects).toBe(1);
  });

  it('leaves features finished under 14 days before the span ends out of the rate', () => {
    const old = shipped('old', 1, '2026-11-05');
    const recent = shipped('recent', 2, '2026-11-25');
    const back = [change('recent', 'done', 'testing', '2026-11-27')];
    const o = outcomes(SPAN, build([old, recent], { stageChanges: back }), OPTIONS);
    expect(o.finished).toBe(2);
    expect(o.defects).toBe(1);
    expect(o.judged).toBe(1);
    expect(o.postDoneDefectRate).toBe(0);
  });

  it('judges against now when the span ends in the future', () => {
    const a = shipped('a', 1, '2026-11-20');
    const o = outcomes(SPAN, build([a]), { ...OPTIONS, now: at('2026-11-28') });
    expect(o.finished).toBe(1);
    expect(o.judged).toBe(0);
    expect(o.postDoneDefectRate).toBeNull();
  });

  it('returns nulls with nothing finished', () => {
    const o = outcomes(SPAN, inputs({}), OPTIONS);
    expect(o).toEqual({
      finished: 0,
      defects: 0,
      judged: 0,
      postDoneDefectRate: null,
      mergedPrs: 0,
      prSizeP50: null,
      commitsPerPr: null,
      reviewCommentsPerPr: null,
      modeSessions: 0,
      autoApproveShare: null,
      permissionBlockedMs: 0,
    });
  });
});

describe('outcomes: pull requests', () => {
  it('measures size, commits and review comments over PRs merged in the span', () => {
    const prs = [
      pr('p1', 1, 'a', '2026-11-03', { additions: 100, deletions: 20, commits: 3, review_comments: 2 }),
      pr('p2', 2, 'b', '2026-11-04', { additions: 10, deletions: 5, commits: 1, review_comments: 0 }),
      pr('p3', 3, 'c', '2026-11-05', { additions: 400, deletions: 100, commits: 8, review_comments: 4 }),
      pr('p4', 4, 'd', '2026-11-06'), // stats not read yet
      pr('p5', 5, 'e', '2026-10-20', { additions: 9999, deletions: 0, commits: 99, review_comments: 99 }), // before the span
      pr('p6', 6, 'f', null, { additions: 9999, deletions: 0, commits: 99, review_comments: 99 }), // still open
    ];
    const o = outcomes(SPAN, inputs({ pullRequests: prs }), OPTIONS);
    expect(o.mergedPrs).toBe(4);
    expect(o.prSizeP50).toBe(120);
    expect(o.commitsPerPr).toBe(4);
    expect(o.reviewCommentsPerPr).toBe(2);
  });
});

describe('outcomes: permission friction', () => {
  const DAY = '2026-11-10';

  it('shares out sessions by their latest permission mode, skipping sessions with none', () => {
    const evs = [
      ...events('s1', DAY, [
        ['09:00', 'prompt_submitted', { permission_mode: 'default' }],
        ['09:10', 'agent_stopped', { permission_mode: 'acceptEdits' }],
      ]),
      ...events('s2', DAY, [['10:00', 'prompt_submitted', { permission_mode: 'bypassPermissions' }]]),
      ...events('s3', DAY, [
        ['11:00', 'prompt_submitted', { permission_mode: 'acceptEdits' }],
        ['11:10', 'agent_stopped', { permission_mode: 'plan' }],
      ]),
      ...events('s4', DAY, [['12:00', 'prompt_submitted']]),
      ...events('s5', '2026-10-01', [['12:00', 'prompt_submitted', { permission_mode: 'auto' }]]), // before the span
    ];
    const o = outcomes(SPAN, inputs({ events: evs }), OPTIONS);
    expect(o.modeSessions).toBe(3);
    expect(o.autoApproveShare).toBeCloseTo(2 / 3);
  });

  it('counts blocked time that began with a permission request, not other waits', () => {
    const evs = [
      ...events('s1', DAY, [
        ['09:00', 'prompt_submitted'],
        ['09:10', 'needs_input', { detail: 'permission_prompt' }],
        ['09:14', 'agent_active'],
        ['09:20', 'needs_input', { detail: 'idle_prompt' }],
        ['09:25', 'prompt_submitted'],
        ['09:30', 'needs_input', { detail: 'permission' }],
        ['09:32', 'agent_active'],
        ['09:40', 'agent_stopped'],
        ['09:45', 'prompt_submitted'],
        ['09:50', 'session_end'],
      ]),
    ];
    const all = inputs({ events: evs });
    const o = outcomes([DAY], all, OPTIONS);
    expect(o.permissionBlockedMs).toBe(6 * MIN);
    expect(insights([DAY], all, OPTIONS).blocked.totalMs).toBe(16 * MIN);
  });

  it('matches insights() blocked time when every wait is a permission request, and skips away time', () => {
    const evs = events('s1', DAY, [
      ['09:00', 'prompt_submitted'],
      ['09:10', 'needs_input', { detail: 'permission_prompt' }],
      ['10:00', 'agent_active'],
      ['10:10', 'session_end'],
    ]);
    const all = inputs({ events: evs });
    const blocked = insights([DAY], all, OPTIONS).blocked.totalMs;
    expect(blocked).toBe(15 * MIN);
    expect(outcomes([DAY], all, OPTIONS).permissionBlockedMs).toBe(blocked);
  });
});
