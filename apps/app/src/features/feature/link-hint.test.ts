import { describe, expect, it } from '@jest/globals';

import { linkHint, startCommand } from './link-hint';

const base = {
  stage: 'orchestrating' as const,
  title: 'Idea 1',
  slug: 'idea-1',
  repo_path: null,
  branch: null,
  repo_name: 'test',
  agentHours: 0,
};

describe('linkHint', () => {
  it('explains an unlinked feature with no agent time', () => {
    expect(linkHint(base)).toEqual({ command: 'teseo start idea-1', repoName: 'test' });
  });

  it('stays quiet once repo and branch are set', () => {
    expect(linkHint({ ...base, repo_path: '/home/me/test', branch: 'feat/idea-1' })).toBeNull();
  });

  it('still explains a half filled link', () => {
    expect(linkHint({ ...base, repo_path: '/home/me/test', branch: '  ' })).not.toBeNull();
  });

  it('stays quiet when agent time already links another way', () => {
    expect(linkHint({ ...base, agentHours: 0.5 })).toBeNull();
  });

  it('stays quiet for done features', () => {
    expect(linkHint({ ...base, stage: 'done' })).toBeNull();
  });

  it('leaves out an empty repo name', () => {
    expect(linkHint({ ...base, repo_name: ' ' })?.repoName).toBeNull();
  });
});

describe('startCommand', () => {
  it('uses the slug', () => {
    expect(startCommand(' idea-1 ', 'Idea 1')).toBe('teseo start idea-1');
  });

  it('falls back to the quoted title without shell specials', () => {
    expect(startCommand(null, 'Say "hi" $now')).toBe('teseo start "Say hi now"');
  });
});
