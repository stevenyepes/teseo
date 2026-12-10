import { describe, expect, it } from '@jest/globals';

import { pickProject } from './pick-project';

const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('pickProject', () => {
  it('prefers the project last captured into', () => {
    expect(pickProject(projects, 'a', 'b')?.id).toBe('a');
  });

  it('falls back to the board project when the remembered one is gone', () => {
    expect(pickProject(projects, 'gone', 'b')?.id).toBe('b');
  });

  it('falls back to the most recent project', () => {
    expect(pickProject(projects, null, undefined)?.id).toBe('c');
  });

  it('returns nothing without projects', () => {
    expect(pickProject([], 'a', 'b')).toBeUndefined();
  });
});
