import { describe, expect, it } from '@jest/globals';

import { branchRows, describeBranch } from './branches';

describe('branchRows', () => {
  const links = [
    { branch: 'idea-inbox-tests', origin: 'auto_branch', created_at: '2026-12-11T10:00:00Z' },
    { branch: 'feat/idea-inbox', origin: 'idea_match', created_at: '2026-12-11T09:00:00Z' },
  ];

  it('lists links oldest first with where agents ran', () => {
    const rows = branchRows(
      links,
      [
        { branch: 'feat/idea-inbox', worktree_path: null, machine: 'STVCloudCachy' },
        { branch: 'feat/idea-inbox', worktree_path: null, machine: 'mac.local' },
        { branch: 'idea-inbox-tests', worktree_path: '/home/s/teseo/.claude/worktrees/idea-inbox-tests' },
        { branch: 'idea-inbox-tests', worktree_path: '/home/s/teseo/.claude/worktrees/idea-inbox-tests' },
        { branch: 'other', worktree_path: null },
      ],
      null,
    );
    expect(rows).toEqual([
      { branch: 'feat/idea-inbox', origin: 'idea_match', mainCheckout: true, worktrees: [], machines: ['STVCloudCachy', 'mac'] },
      {
        branch: 'idea-inbox-tests',
        origin: 'auto_branch',
        mainCheckout: false,
        worktrees: ['/home/s/teseo/.claude/worktrees/idea-inbox-tests'],
        machines: [],
      },
    ]);
    expect(rows.map(describeBranch)).toEqual(['main checkout · STVCloudCachy · mac · matched idea', 'worktree idea-inbox-tests · auto']);
  });

  it('adds a v1 teseo start link once', () => {
    expect(branchRows([], [], 'feat/x').map(describeBranch)).toEqual(['no agent work yet · teseo start']);
    expect(branchRows(links, [], 'feat/idea-inbox')).toHaveLength(2);
  });

  it('counts several worktrees', () => {
    const rows = branchRows(
      [links[0]],
      [
        { branch: 'idea-inbox-tests', worktree_path: '/a/w1' },
        { branch: 'idea-inbox-tests', worktree_path: '/a/w2/' },
        { branch: 'idea-inbox-tests', worktree_path: null },
      ],
      null,
    );
    expect(describeBranch(rows[0])).toBe('main checkout + 2 worktrees · auto');
  });
});
