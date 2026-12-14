/**
 * API list prices, in USD per million tokens, for the models Steven runs in Claude Code
 * and Codex. Teseo shows dollars only as an "API-price equivalent": he pays for
 * subscriptions, not per token (spec "Tokens", open question 6).
 *
 * Claude: Anthropic's first-party API rates as of 2026-11-03 (claude-api reference,
 * platform.claude.com pricing). Cache reads are 0.025x input on Fable 5.1 / 5.2, 0.05x
 * on Opus 5.5 and Sonnet 5.5, 0.1x elsewhere; cache writes are the 5-minute rate,
 * 1.25x input, which is what Claude Code uses. Haiku 5.5 is priced for prompts up to
 * 100K tokens ($0.50 / $2.50 beyond), since a transcript doesn't say which tier applied.
 *
 * OpenAI: standard-tier rates from developers.openai.com/api/docs/pricing, read
 * 2026-12-14, and for models that page no longer lists, agentping.io's table checked
 * against it on 2026-12-12. OpenAI charges no cache writes, so the write rate is the
 * input rate.
 *
 * Token counts are assumed split the Anthropic way: `input` is uncached input only,
 * with cache reads and writes counted apart.
 */
export const PRICES_AS_OF = '2026-12-14';

export type Price = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

function claude(input: number, output: number, readShare: number): Price {
  return { input, output, cacheRead: round(input * readShare), cacheWrite: round(input * 1.25) };
}

function openai(input: number, cachedInput: number, output: number): Price {
  return { input, output, cacheRead: cachedInput, cacheWrite: input };
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Keyed by model id without a date suffix or provider prefix (see `priceFor`). */
export const PRICES: Readonly<Record<string, Price>> = {
  'claude-fable-5-2': claude(8, 40, 0.025),
  'claude-fable-5-1': claude(10, 50, 0.025),
  'claude-fable-5': claude(10, 50, 0.1),
  'claude-opus-5-5': claude(4, 20, 0.05),
  'claude-opus-5': claude(5, 25, 0.1),
  'claude-opus-4-8': claude(5, 25, 0.1),
  'claude-opus-4-7': claude(5, 25, 0.1),
  'claude-opus-4-6': claude(5, 25, 0.1),
  'claude-sonnet-5-5': claude(2, 10, 0.05),
  'claude-sonnet-5': claude(2, 10, 0.1),
  'claude-sonnet-4-6': claude(3, 15, 0.1),
  'claude-haiku-5-5': claude(0.1, 0.5, 0.1),
  'claude-haiku-4-5': claude(1, 5, 0.1),

  'gpt-6.3-astra': openai(8, 0.4, 40),
  'gpt-6.2-astra': openai(8, 0.4, 40),
  'gpt-6-astra': openai(10, 1, 50),
  'gpt-6.2-sol': openai(2, 0.1, 10),
  'gpt-6.1-sol': openai(2, 0.1, 10),
  'gpt-6-sol': openai(2, 0.2, 10),
  'gpt-6.1-terra': openai(1, 0.05, 5),
  'gpt-6-luna': openai(0.1, 0.01, 0.5),
  'gpt-5.6-sol': openai(5, 0.5, 30),
  'gpt-5.6-terra': openai(2, 0.2, 12),
  'gpt-5.6-luna': openai(0.2, 0.02, 1.2),
  'gpt-5.5': openai(5, 0.5, 30),
  'gpt-5.4': openai(2.5, 0.25, 15),
  'gpt-5.4-mini': openai(0.75, 0.075, 4.5),
  'gpt-5.3-codex': openai(1.75, 0.175, 14),
  'gpt-5.2': openai(1.75, 0.175, 14),
  'gpt-5.1': openai(1.25, 0.125, 10),
  'gpt-5': openai(1.25, 0.125, 10),
  'gpt-5-mini': openai(0.25, 0.025, 2),
};

/**
 * The price of a model as a transcript or hook names it, or null when unknown.
 * Matching is exact after dropping what doesn't change the price: case, a provider
 * prefix (`openai/`, `anthropic.`, `us.anthropic.`), a date (`-20251101`, `@20251101`),
 * a Bedrock version (`-v1:0`) and a Claude Code context tag (`[1m]`). So a new model
 * shows tokens only until it is added here, instead of borrowing a cousin's price.
 */
export function priceFor(model: string | null | undefined): Price | null {
  if (!model) return null;
  const id = model
    .trim()
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/^([a-z]+\.)?anthropic\./, '')
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-v\d+:\d+$/, '')
    .replace(/[-@]\d{8}$/, '');
  return PRICES[id] ?? null;
}
