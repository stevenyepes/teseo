import { describe, expect, it } from '@jest/globals';

import { mergeDirection, piecesOf } from './merge';

describe('mergeDirection', () => {
  const named = { id: 'a', title: 'Idea inbox', title_generated: 0 };
  const auto = { id: 'b', title: 'Project thread 9emzgf', title_generated: 1 };

  it('merges a feature named after its branch into a named one', () => {
    expect(mergeDirection(auto, named)).toEqual({ source: auto, target: named });
    expect(mergeDirection(named, auto)).toEqual({ source: auto, target: named });
  });

  it('otherwise keeps the feature whose page is open', () => {
    const other = { id: 'c', title: 'Week verdict', title_generated: 0 };
    expect(mergeDirection(named, other)).toEqual({ source: other, target: named });
    const otherAuto = { id: 'd', title: 'Fix sync race', title_generated: 1 };
    expect(mergeDirection(auto, otherAuto)).toEqual({ source: otherAuto, target: auto });
  });
});

describe('piecesOf', () => {
  it('lists the link keys of a feature, pieces included', () => {
    const links = new Map<string, string | null>([
      ['s1', 'a'],
      ['s1#e9', 'b'],
      ['s2', 'a'],
      ['s3', null],
    ]);
    expect(piecesOf(links, 'a')).toEqual(['s1', 's2']);
    expect(piecesOf(links, 'b')).toEqual(['s1#e9']);
  });
});
