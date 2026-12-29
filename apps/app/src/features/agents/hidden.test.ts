import { describe, expect, it } from '@jest/globals';

import type { WaitingItem } from '@/timeline';

import { withoutHidden } from './hidden';

const since = '2026-12-29T15:00:00Z';
const agent = (runKey: string, featureId: string | null, projectId: string | null): WaitingItem => ({
  kind: 'agent',
  runKey,
  featureId,
  projectId,
  since,
  detail: null,
});
const features = [
  { id: 'f-shown', project_id: 'shown' },
  { id: 'f-hidden', project_id: 'hidden' },
];
const prs = [
  { id: 'pr-shown', projectId: 'shown' },
  { id: 'pr-hidden', projectId: 'hidden' },
];
const projects = [
  { id: 'shown', hidden: null },
  { id: 'hidden', hidden: 1 },
];

describe('withoutHidden', () => {
  it('drops agents, pull requests and testing of hidden projects', () => {
    const kept: WaitingItem[] = [
      agent('a', 'f-shown', 'shown'),
      { kind: 'pr', pullRequestId: 'pr-shown', featureId: null, since },
      { kind: 'testing', featureId: 'f-shown', since },
    ];
    const dropped: WaitingItem[] = [
      agent('b', 'f-hidden', 'hidden'),
      agent('c', null, 'hidden'),
      { kind: 'pr', pullRequestId: 'pr-hidden', featureId: null, since },
      { kind: 'testing', featureId: 'f-hidden', since },
    ];
    expect(withoutHidden([...dropped, ...kept], projects, features, prs)).toEqual(kept);
  });

  it('keeps runs outside any project', () => {
    const items = [agent('a', null, null)];
    expect(withoutHidden(items, projects, features, prs)).toEqual(items);
  });

  it("goes by the feature's project when a run was reassigned", () => {
    const items = [agent('a', 'f-shown', 'hidden')];
    expect(withoutHidden(items, projects, features, prs)).toEqual(items);
  });

  it('returns the items untouched when nothing is hidden', () => {
    const items = [agent('a', 'f-hidden', 'hidden')];
    expect(withoutHidden(items, [{ id: 'hidden', hidden: 0 }], features, prs)).toBe(items);
  });
});
