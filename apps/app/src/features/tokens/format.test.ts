import { describe, expect, it } from '@jest/globals';

import { costLine, formatTokens, formatUsd } from './format';

const count = (over = {}) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: null, unpricedTokens: 0, ...over });

describe('token formatting', () => {
  it('shortens counts', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(1500)).toBe('1.5k');
    expect(formatTokens(41_200)).toBe('41k');
    expect(formatTokens(212_400)).toBe('212k');
    expect(formatTokens(1_240_000)).toBe('1.2M');
    expect(formatTokens(38_000_000)).toBe('38M');
  });

  it('formats dollars', () => {
    expect(formatUsd(3.416)).toBe('$3.42');
    expect(formatUsd(0.004)).toBe('<$0.01');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('labels the dollar figure as an estimate and names unpriced tokens', () => {
    expect(costLine(count({ total: 10, costUsd: 1.5 }))).toBe('$1.50 API-price equivalent');
    expect(costLine(count({ total: 10, costUsd: 1.5, unpricedTokens: 2000 }))).toBe(
      '$1.50 API-price equivalent, plus 2k tokens without a price',
    );
    expect(costLine(count({ total: 10 }))).toBe('No list price for these models, so tokens only');
    expect(costLine(count())).toBeNull();
  });
});
