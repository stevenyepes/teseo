import { describe, expect, it } from '@jest/globals';

import { isBounce, STAGE_LABELS } from './stages';

describe('isBounce', () => {
  it('counts testing back to orchestrating as a bounce-back', () => {
    expect(isBounce('testing', 'orchestrating')).toBe(true);
  });

  it('ignores forward moves and moves from other stages', () => {
    expect(isBounce('orchestrating', 'testing')).toBe(false);
    expect(isBounce('discovery', 'orchestrating')).toBe(false);
    expect(isBounce(null, 'orchestrating')).toBe(false);
  });
});

describe('STAGE_LABELS', () => {
  it('labels every stage', () => {
    expect(Object.keys(STAGE_LABELS)).toEqual(['idea', 'discovery', 'orchestrating', 'testing', 'done']);
  });
});
