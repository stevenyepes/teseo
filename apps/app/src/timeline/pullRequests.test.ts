import { describe, expect, it } from '@jest/globals';

import { deriveAgentRuns } from './agents';
import { waitingOnYou } from './waiting';
import { deriveTimeline, type TimelineInputs } from './deriveTimeline';
import { dayMetrics } from './metrics';
import { derivePullRequests, prMetrics } from './pullRequests';
import type { EventRow, FeatureRow, PrEventRow, PullRequestRow, ReviewSessionRow } from './types';

const TZ = 'America/Bogota';
const DAY = '2026-12-10';
const REPO = '/Users/steven/Projects/teseo';

function at(clock: string): string {
  return new Date(`${DAY}T${clock}:00-05:00`).toISOString();
}

const MIN = 60_000;

const f1: FeatureRow = {
  id: 'f1',
  project_id: 'p',
  slug: null,
  stage: 'orchestrating',
  repo_path: REPO,
  branch: 'feat/one',
  stage_changed_at: '2026-12-01T00:00:00.000Z',
};
const f2: FeatureRow = { ...f1, id: 'f2', branch: 'feat/legacy' };

function pr(fields: Partial<PullRequestRow> = {}): PullRequestRow {
  return {
    id: 'pr1',
    project_id: 'p',
    number: 12,
    url: 'https://github.com/o/r/pull/12',
    title: 'Add the thing',
    head_branch: 'feat/one',
    state: 'open',
    is_draft: 0,
    created_at: at('09:00'),
    ...fields,
  };
}

let n = 0;
function events(prId: string, steps: [string, string][]): PrEventRow[] {
  return steps.map(([clock, kind]) => ({ id: `pe${++n}`, pull_request_id: prId, kind, occurred_at: at(clock) }));
}

function inputs(extra: Partial<TimelineInputs> = {}): TimelineInputs {
  return {
    events: [],
    features: [f1, f2],
    stageChanges: [],
    testingSessions: [],
    overrides: [],
    featureBranches: [{ feature_id: 'f1', project_id: 'p', branch: 'feat/one' }],
    ...extra,
  };
}

function one(row: PullRequestRow, steps: [string, string][], now = '18:00', extra: Partial<TimelineInputs> = {}) {
  const all = derivePullRequests(inputs({ pullRequests: [row], prEvents: events(row.id, steps), ...extra }), at(now));
  expect(all).toHaveLength(1);
  return all[0];
}

const show = (p: { state: string; stateSince: string; checks: string | null }) => [
  p.state,
  new Date(Date.parse(p.stateSince) - 5 * 3_600_000).toISOString().slice(11, 16),
  p.checks,
];

describe('derivePullRequests review state', () => {
  it('is open with no events, and links to the feature through feature_branches', () => {
    const p = one(pr(), []);
    expect(show(p)).toEqual(['open', '09:00', null]);
    expect([p.featureId, p.projectId, p.number, p.title]).toEqual(['f1', 'p', 12, 'Add the thing']);
    expect(p.reviewWaitMs).toBeNull();
  });

  it('falls back to the v1 feature branch', () => {
    expect(one(pr({ head_branch: 'feat/legacy' }), []).featureId).toBe('f2');
    expect(one(pr({ head_branch: 'feat/nobody' }), []).featureId).toBeNull();
  });

  it('starts as a draft when opened as one, and goes to review once ready with passing checks', () => {
    const p = one(pr({ is_draft: 0 }), [
      ['09:00', 'opened'],
      ['09:05', 'checks_passed'],
      ['10:00', 'ready'],
    ]);
    expect(show(p)).toEqual(['waiting_for_review', '10:00', 'passed']);
    expect(show(one(pr({ is_draft: 1 }), [['09:05', 'checks_passed']]))).toEqual(['draft', '09:00', 'passed']);
  });

  it('waits for review when checks pass, and goes back to open when they fail', () => {
    expect(show(one(pr(), [['09:10', 'checks_passed']]))).toEqual(['waiting_for_review', '09:10', 'passed']);
    expect(show(one(pr(), [['09:10', 'checks_passed'], ['09:40', 'checks_failed']]))).toEqual([
      'open',
      '09:40',
      'failed',
    ]);
  });

  it('goes back to draft when converted', () => {
    expect(show(one(pr(), [['09:10', 'checks_passed'], ['09:20', 'converted_to_draft']]))[0]).toBe('draft');
  });

  it('records approval and requested changes, and a passing fix returns to review', () => {
    expect(show(one(pr(), [['09:10', 'checks_passed'], ['11:10', 'approved']]))).toEqual([
      'approved',
      '11:10',
      'passed',
    ]);
    const p = one(pr(), [
      ['09:10', 'checks_passed'],
      ['10:10', 'changes_requested'],
      ['10:40', 'checks_passed'],
    ]);
    expect(show(p)).toEqual(['waiting_for_review', '10:40', 'passed']);
    expect(p.reviewWaitMs).toBe(60 * MIN);
  });

  it('ends merged or closed, and reopens', () => {
    expect(show(one(pr({ state: 'merged' }), [['09:10', 'checks_passed'], ['12:00', 'merged']]))[0]).toBe('merged');
    expect(show(one(pr({ state: 'closed' }), [['12:00', 'closed']]))[0]).toBe('closed');
    expect(show(one(pr(), [['09:10', 'checks_passed'], ['12:00', 'closed'], ['13:00', 'reopened']]))).toEqual([
      'waiting_for_review',
      '13:00',
      'passed',
    ]);
  });

  it("uses the row's merged_at when no merged event arrived", () => {
    const p = one(pr({ state: 'merged', merged_at: at('15:00') }), [['09:10', 'checks_passed']]);
    expect(show(p)).toEqual(['merged', '15:00', 'passed']);
    expect(p.reviewWaitMs).toBe((15 * 60 - (9 * 60 + 10)) * MIN);
  });

  it('measures the first review wait only, and only once it ends', () => {
    expect(one(pr(), [['09:10', 'checks_passed']]).reviewWaitMs).toBeNull();
    const p = one(pr(), [
      ['09:10', 'checks_passed'],
      ['09:30', 'commented'],
      ['10:10', 'approved'],
      ['10:30', 'checks_failed'],
      ['11:00', 'checks_passed'],
      ['12:00', 'merged'],
    ]);
    expect(p.reviewWaitMs).toBe(60 * MIN);
    expect(p.state).toBe('merged');
  });

  it('shows checks pending after the agent pushes the head branch', () => {
    const push: EventRow = {
      id: 'g1',
      kind: 'git_push',
      session_id: 's',
      repo_path: REPO,
      branch: 'feat/one',
      occurred_at: at('10:00'),
    };
    expect(one(pr(), [['09:10', 'checks_passed']], '18:00', { events: [push] }).checks).toBe('pending');
    expect(one(pr(), [['10:30', 'checks_passed']], '18:00', { events: [push] }).checks).toBe('passed');
  });

  it('ignores events after now, and orders PRs newest first', () => {
    expect(one(pr(), [['12:00', 'checks_passed']], '11:00').state).toBe('open');
    const all = derivePullRequests(
      inputs({ pullRequests: [pr(), pr({ id: 'pr2', number: 13, created_at: at('10:00') })] }),
      at('18:00'),
    );
    expect(all.map((p) => p.number)).toEqual([13, 12]);
  });
});

describe('waitingOnYou with pull requests', () => {
  it('lists PRs waiting for review after agents and before Testing', () => {
    const testing: FeatureRow = { ...f1, id: 'ft', stage: 'testing', branch: 'feat/t', stage_changed_at: at('08:00') };
    const ev: EventRow[] = [
      { id: 'a1', kind: 'prompt_submitted', session_id: 's', repo_path: REPO, branch: 'feat/one', occurred_at: at('09:00') },
      { id: 'a2', kind: 'needs_input', session_id: 's', repo_path: REPO, branch: 'feat/one', occurred_at: at('09:05'), detail: 'permission_prompt' },
    ];
    const ins = inputs({
      events: ev,
      features: [f1, f2, testing],
      pullRequests: [pr(), pr({ id: 'pr2', number: 13 }), pr({ id: 'pr3', number: 14 })],
      prEvents: [
        ...events('pr1', [['09:10', 'checks_passed']]),
        ...events('pr2', [['09:20', 'checks_passed']]),
        ...events('pr3', [['09:15', 'checks_passed'], ['09:30', 'approved']]),
      ],
    });
    const items = waitingOnYou(deriveAgentRuns(ins, at('09:40')), ins, at('09:40'));
    expect(items.map((i) => [i.kind, i.since])).toEqual([
      ['agent', at('09:05')],
      ['pr', at('09:20')],
      ['pr', at('09:10')],
      ['testing', at('08:00')],
    ]);
    expect(items[1]).toEqual({ kind: 'pr', pullRequestId: 'pr2', featureId: 'f1', since: at('09:20') });
  });
});

describe('Reviewing', () => {
  const review = (start: string, end: string | null): ReviewSessionRow => ({
    id: `r${++n}`,
    feature_id: 'f1',
    pull_request_id: 'pr1',
    started_at: at(start),
    ended_at: end ? at(end) : null,
  });
  const clock = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(11, 16);

  it('comes from review sessions like Testing, and counts as focus', () => {
    const ins = inputs({ reviewSessions: [review('10:00', '10:30')] });
    const stretches = deriveTimeline(DAY, ins, { timeZone: TZ, now: at('18:00') });
    expect(stretches.map((s) => `${clock(s.start)}-${clock(s.end)} ${s.state} ${s.featureId}`)).toEqual([
      '10:00-10:30 reviewing f1',
    ]);
    const m = dayMetrics(DAY, ins, { timeZone: TZ, now: at('18:00') });
    expect([m.reviewingHours, m.focusHours, m.trackedHours]).toEqual([0.5, 0.5, 0.5]);
  });

  it('stops a review left on at the away threshold, and loses to Testing', () => {
    const left = deriveTimeline(DAY, inputs({ reviewSessions: [review('10:00', null)] }), {
      timeZone: TZ,
      now: at('18:00'),
    });
    expect(left.map((s) => `${clock(s.start)}-${clock(s.end)} ${s.state}`)).toEqual(['10:00-10:15 reviewing']);
    const both = deriveTimeline(
      DAY,
      inputs({
        reviewSessions: [review('10:00', '11:00')],
        testingSessions: [{ id: 't', feature_id: 'f1', started_at: at('10:20'), ended_at: at('10:40') }],
      }),
      { timeZone: TZ, now: at('18:00') },
    );
    expect(both.map((s) => `${clock(s.start)}-${clock(s.end)} ${s.state}`)).toEqual([
      '10:00-10:20 reviewing',
      '10:20-10:40 testing',
      '10:40-11:00 reviewing',
    ]);
  });

  it('can be painted with a set_range override', () => {
    const stretches = deriveTimeline(
      DAY,
      inputs({
        overrides: [
          {
            id: 'o',
            kind: 'set_range',
            session_id: null,
            feature_id: 'f1',
            state: 'reviewing',
            starts_at: at('14:00'),
            ends_at: at('14:20'),
            created_at: at('15:00'),
          },
        ],
      }),
      { timeZone: TZ, now: at('18:00') },
    );
    expect(stretches.map((s) => s.state)).toEqual(['reviewing']);
  });
});

describe('prMetrics', () => {
  it('counts opened and merged PRs, the median review wait and runs delivered', () => {
    const ev: EventRow[] = [
      { id: 'a1', kind: 'prompt_submitted', session_id: 's1', repo_path: REPO, branch: 'feat/one', occurred_at: at('08:00') },
      { id: 'a2', kind: 'session_end', session_id: 's1', repo_path: REPO, branch: 'feat/one', occurred_at: at('08:50') },
      { id: 'b1', kind: 'prompt_submitted', session_id: 's2', repo_path: REPO, branch: 'feat/legacy', occurred_at: at('08:00') },
      { id: 'b2', kind: 'session_end', session_id: 's2', repo_path: REPO, branch: 'feat/legacy', occurred_at: at('08:50') },
    ];
    const ins = inputs({
      events: ev,
      pullRequests: [
        pr({ state: 'merged' }),
        pr({ id: 'pr2', number: 13, head_branch: 'feat/legacy', created_at: at('09:30') }),
        pr({ id: 'pr3', number: 14, head_branch: 'feat/x', created_at: '2026-12-08T12:00:00.000Z' }),
      ],
      prEvents: [
        ...events('pr1', [['09:10', 'checks_passed'], ['10:10', 'approved'], ['11:00', 'merged']]),
        ...events('pr2', [['09:40', 'checks_passed'], ['12:40', 'changes_requested']]),
        ...events('pr3', [['09:00', 'checks_passed'], ['09:20', 'approved']]),
      ],
    });
    // pr3 was opened two days before, so it isn't counted as opened, but its review wait ended today.
    const m = prMetrics([DAY], ins, { timeZone: TZ, now: at('18:00') });
    expect(m.opened).toBe(2);
    expect(m.merged).toBe(1);
    expect(m.runsDelivered).toBe(1);
    const pr3Wait = Date.parse(at('09:20')) - Date.parse(at('09:00'));
    expect(m.medianReviewWaitMs).toBe([pr3Wait, 60 * MIN, 180 * MIN].sort((a, b) => a - b)[1]);
  });

  it('has no median without finished waits', () => {
    expect(prMetrics([DAY], inputs(), { timeZone: TZ, now: at('18:00') })).toEqual({
      opened: 0,
      merged: 0,
      medianReviewWaitMs: null,
      runsDelivered: 0,
    });
  });
});
