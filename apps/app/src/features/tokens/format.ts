import type { TokenCount } from '@/timeline';

/** "950", "41k", "212k", "1.2M": tokens at a glance. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 100_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, '')}M`;
}

/** "$3.42", "$0.08", "<$0.01". */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return `$${usd.toFixed(usd >= 100 ? 0 : 2)}`;
}

/**
 * The secondary dollar line, always labelled as an estimate (Q6: tokens first, dollars
 * only as API-price equivalent). Null with no priced model.
 */
export function costLine(count: TokenCount): string | null {
  if (count.costUsd === null) return count.total > 0 ? 'No list price for these models, so tokens only' : null;
  const unpriced = count.unpricedTokens > 0 ? `, plus ${formatTokens(count.unpricedTokens)} tokens without a price` : '';
  return `${formatUsd(count.costUsd)} API-price equivalent${unpriced}`;
}
