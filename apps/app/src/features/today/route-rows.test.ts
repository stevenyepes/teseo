import { describe, expect, it } from '@jest/globals';

import type { RouteStretch } from '@/timeline';

import { routeRows, rowHeight } from './route-rows';

const M = 60_000;
const s = (start: number, end: number, state: RouteStretch['state']): RouteStretch => ({
  start: start * M,
  end: end * M,
  state,
  featureId: null,
  sessionIds: [],
});

describe('routeRows', () => {
  it('puts a gap row where nothing was tracked', () => {
    const rows = routeRows([s(0, 30, 'discovery'), s(30, 40, 'waiting'), s(90, 100, 'steering')]);
    expect(rows.map((r) => r.kind)).toEqual(['stretch', 'stretch', 'gap', 'stretch']);
    expect(rows[2]).toMatchObject({ start: 40 * M, end: 90 * M });
  });

  it('keeps row heights within limits', () => {
    expect(rowHeight(0, 1 * M)).toBe(56);
    expect(rowHeight(0, 60 * M)).toBe(88);
    expect(rowHeight(0, 600 * M)).toBe(168);
  });
});
