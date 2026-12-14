import { priceFor } from './prices';
import type { TokenUsageRow } from './types';

/** Token counts for a run, feature, day or span. `total` is all four added up. */
export type TokenTotals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
};

/** Totals with their API-price equivalent. */
export type TokenCount = TokenTotals & {
  /** USD for the tokens of priced models; null when no model in it has a price. */
  costUsd: number | null;
  /** Tokens of models with no price, which `costUsd` leaves out. */
  unpricedTokens: number;
};

/** The run key a `token_usage` row belongs to (see AgentRun.key). */
export function tokenRunKey(row: Pick<TokenUsageRow, 'session_id' | 'agent_id'>): string {
  return row.agent_id ? `${row.session_id}/${row.agent_id}` : (row.session_id ?? '');
}

/**
 * The API-price equivalent of `totals` in USD at `model`'s list price (`prices.ts`), or
 * null when the model has no price; the app then shows tokens only.
 */
export function estimateCost(totals: Omit<TokenTotals, 'total'>, model: string | null | undefined): number | null {
  const price = priceFor(model);
  if (!price) return null;
  return (
    (totals.input * price.input +
      totals.output * price.output +
      totals.cacheRead * price.cacheRead +
      totals.cacheWrite * price.cacheWrite) /
    1_000_000
  );
}

/** Sums rows per model, so each model is priced at its own rate. */
export class Acc {
  private byModel = new Map<string, Omit<TokenTotals, 'total'>>();

  add(row: TokenUsageRow) {
    const model = row.model ?? '';
    const t = this.byModel.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    t.input += row.input_tokens ?? 0;
    t.output += row.output_tokens ?? 0;
    t.cacheRead += row.cache_read_tokens ?? 0;
    t.cacheWrite += row.cache_write_tokens ?? 0;
    this.byModel.set(model, t);
  }

  count(): TokenCount {
    const out: TokenCount = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: null, unpricedTokens: 0 };
    for (const [model, t] of this.byModel) {
      const total = t.input + t.output + t.cacheRead + t.cacheWrite;
      out.input += t.input;
      out.output += t.output;
      out.cacheRead += t.cacheRead;
      out.cacheWrite += t.cacheWrite;
      out.total += total;
      const cost = estimateCost(t, model);
      if (cost === null) out.unpricedTokens += total;
      else out.costUsd = (out.costUsd ?? 0) + cost;
    }
    return out;
  }
}

/** Sums `TokenCount`s, e.g. a main run and its subagents. */
export function addTokenCounts(counts: readonly TokenCount[]): TokenCount {
  const out: TokenCount = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: null, unpricedTokens: 0 };
  for (const c of counts) {
    out.input += c.input;
    out.output += c.output;
    out.cacheRead += c.cacheRead;
    out.cacheWrite += c.cacheWrite;
    out.total += c.total;
    out.unpricedTokens += c.unpricedTokens;
    if (c.costUsd !== null) out.costUsd = (out.costUsd ?? 0) + c.costUsd;
  }
  return out;
}
