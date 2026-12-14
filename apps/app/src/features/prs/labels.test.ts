import { describe, expect, it } from '@jest/globals';

import type { PrSummary } from '@/timeline';

import { leadPr, offersMarkDone, prsByFeature, statePath } from './labels';

const pr = (over: Partial<PrSummary>): PrSummary => ({
  id: 'p1',
  featureId: 'f1',
  projectId: 'proj',
  number: 1,
  title: 'Add inbox',
  url: 'https://github.com/me/r/pull/1',
  state: 'open',
  stateSince: '2026-12-14T10:00:00Z',
  reviewWaitMs: null,
  checks: null,
  ...over,
});

describe('PR labels', () => {
  it('leads with the PR closest to needing you, then merged ones', () => {
    expect(leadPr([pr({ id: 'a', state: 'merged' }), pr({ id: 'b', state: 'waiting_for_review' })])?.id).toBe('b');
    expect(leadPr([pr({ id: 'a', state: 'closed' }), pr({ id: 'b', state: 'merged' })])?.id).toBe('b');
    expect(leadPr([])).toBeNull();
  });

  it('groups PRs by feature and skips unlinked ones', () => {
    const map = prsByFeature([pr({ id: 'a' }), pr({ id: 'b' }), pr({ id: 'c', featureId: null })]);
    expect(map.get('f1')?.map((p) => p.id)).toEqual(['a', 'b']);
    expect(map.size).toBe(1);
  });

  it('turns events into a short path without comments or repeats', () => {
    const at = (m: number) => `2026-12-14T10:${String(m).padStart(2, '0')}:00Z`;
    expect(
      statePath([
        { kind: 'ready', occurred_at: at(2) },
        { kind: 'opened', occurred_at: at(1) },
        { kind: 'commented', occurred_at: at(3) },
        { kind: 'checks_passed', occurred_at: at(4) },
        { kind: 'checks_passed', occurred_at: at(5) },
      ]),
    ).toEqual(['Opened', 'Ready', 'Checks passed']);
  });

  it('offers Mark done for a merged PR unless the feature is done or being tested', () => {
    const merged = pr({ state: 'merged' });
    expect(offersMarkDone(merged, 'orchestrating', false)).toBe(true);
    expect(offersMarkDone(merged, 'testing', true)).toBe(false);
    expect(offersMarkDone(merged, 'done', false)).toBe(false);
    expect(offersMarkDone(pr({}), 'orchestrating', false)).toBe(false);
  });
});
