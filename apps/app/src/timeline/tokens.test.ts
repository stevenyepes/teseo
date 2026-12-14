import { describe, expect, it } from '@jest/globals';

import { deriveAgentRuns } from './agents';
import { dayView } from './day';
import type { TimelineInputs } from './deriveTimeline';
import { PRICES, priceFor } from './prices';
import { estimateCost, tokenTotals } from './tokens';
import type { EventRow, FeatureRow, TokenUsageRow } from './types';

const TZ = 'America/Bogota';
const DAY = '2026-12-10';
const REPO = '/Users/steven/Projects/teseo';

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

const f1: FeatureRow = {
  id: 'f1',
  project_id: 'p',
  slug: null,
  stage: 'orchestrating',
  repo_path: REPO,
  branch: 'feat/one',
  stage_changed_at: '2026-12-01T00:00:00.000Z',
};

let n = 0;
function usage(fields: Partial<TokenUsageRow> & Pick<TokenUsageRow, 'session_id' | 'occurred_at'>): TokenUsageRow {
  return {
    id: `u${++n}`,
    agent_id: null,
    model: 'claude-opus-5-5',
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    ...fields,
  };
}

function event(id: string, session: string, clock: string, kind: string, extra: Partial<EventRow> = {}): EventRow {
  return { id, kind, session_id: session, repo_path: REPO, branch: 'feat/one', occurred_at: at(clock), ...extra };
}

function inputs(extra: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: [f1], stageChanges: [], testingSessions: [], overrides: [], ...extra };
}

describe('priceFor', () => {
  it('finds a model by its id, ignoring dates, provider prefixes and context tags', () => {
    const opus = PRICES['claude-opus-5-5'];
    expect(priceFor('claude-opus-5-5')).toBe(opus);
    expect(priceFor('claude-opus-5-5[1m]')).toBe(opus);
    expect(priceFor('us.anthropic.claude-opus-5-5-v1:0')).toBe(opus);
    expect(priceFor('claude-haiku-4-5-20251001')).toBe(PRICES['claude-haiku-4-5']);
    expect(priceFor('openai/gpt-6.1-sol-20260929')).toBe(PRICES['gpt-6.1-sol']);
  });

  it('gives no price to unknown models instead of a near match', () => {
    expect(priceFor('claude-opus-5-7')).toBeNull();
    expect(priceFor('gpt-6.4-astra')).toBeNull();
    expect(priceFor(null)).toBeNull();
  });

  it('prices Claude cache reads and writes from the input rate', () => {
    expect(PRICES['claude-opus-5-5']).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
    expect(PRICES['claude-fable-5-2']).toEqual({ input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 });
    expect(PRICES['claude-sonnet-4-6'].cacheRead).toBe(0.3);
    expect(PRICES['gpt-6.2-sol']).toEqual({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2 });
  });
});

describe('estimateCost', () => {
  it('prices each kind of token at its rate, in USD', () => {
    const totals = { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 200_000 };
    // 4 + 2 + 2 + 1
    expect(estimateCost(totals, 'claude-opus-5-5')).toBeCloseTo(9, 10);
  });

  it('is null for a model without a price', () => {
    expect(estimateCost({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, 'mystery-model')).toBeNull();
  });
});

describe('tokenTotals', () => {
  const events = [
    event('e1', 's1', '09:00', 'prompt_submitted'),
    event('e2', 's1', '09:05', 'subagent_started', { agent_id: 'a1', agent_type: 'Explore' }),
    event('e3', 's2', '10:00', 'prompt_submitted', { branch: 'main' }),
  ];
  const rows = [
    usage({ session_id: 's1', occurred_at: at('09:10'), input_tokens: 1000, output_tokens: 500, cache_read_tokens: 20_000 }),
    usage({ session_id: 's1', agent_id: 'a1', occurred_at: at('09:20'), model: 'claude-haiku-5-5', input_tokens: 4000, output_tokens: 1000 }),
    usage({ session_id: 's2', occurred_at: at('10:30'), model: 'gpt-6.2-sol', input_tokens: 2000, output_tokens: 300, cache_read_tokens: 6000 }),
    usage({ session_id: 's2', occurred_at: at('10:40'), model: 'mystery-model', input_tokens: 10, output_tokens: 5 }),
    usage({ session_id: 's1', occurred_at: at('09:00', '2026-12-11'), input_tokens: 99 }),
  ];
  const range = { from: at('00:00'), to: at('00:00', '2026-12-11'), timeZone: TZ };

  it('sums the range by run, feature and day, split input, output and cache', () => {
    const t = tokenTotals(inputs({ events, tokenUsage: rows }), range);
    expect(t.all).toMatchObject({ input: 7010, output: 1805, cacheRead: 26_000, cacheWrite: 0, total: 34_815, unpricedTokens: 15 });
    expect([...t.byRun.keys()].sort()).toEqual(['s1', 's1/a1', 's2']);
    expect(t.byRun.get('s1')?.total).toBe(21_500);
    expect(t.byRun.get('s1/a1')?.total).toBe(5000);
    expect(t.byFeature.get('f1')?.total).toBe(26_500);
    expect(t.byFeature.get(null)?.total).toBe(8315);
    expect([...t.byDay.keys()]).toEqual([DAY]);
  });

  it('prices each model at its own rate and leaves unpriced models out of the cost', () => {
    const t = tokenTotals(inputs({ events, tokenUsage: rows }), range);
    const opus = (1000 * 4 + 500 * 20 + 20_000 * 0.2) / 1e6;
    const haiku = (4000 * 0.1 + 1000 * 0.5) / 1e6;
    const gpt = (2000 * 2 + 300 * 10 + 6000 * 0.1) / 1e6;
    expect(t.all.costUsd).toBeCloseTo(opus + haiku + gpt, 12);
    expect(t.byRun.get('s2')).toMatchObject({ unpricedTokens: 15 });
    expect(t.byRun.get('s2')?.costUsd).toBeCloseTo(gpt, 12);
  });

  it('has no cost when nothing in it is priced', () => {
    const t = tokenTotals(inputs({ tokenUsage: [rows[3]] }), range);
    expect(t.all).toMatchObject({ total: 15, costUsd: null, unpricedTokens: 15 });
    expect(t.byFeature.get(null)?.total).toBe(15);
  });

  it('splits days in the local time zone', () => {
    const late = usage({ session_id: 's9', occurred_at: at('23:30'), input_tokens: 1 });
    const t = tokenTotals(inputs({ tokenUsage: [late] }), { from: at('00:00'), to: at('00:00', '2026-12-12'), timeZone: TZ });
    expect([...t.byDay.keys()]).toEqual([DAY]);
  });
});

describe('tokens on agent runs and Today', () => {
  it('gives each subagent its own tokens and a main run the whole session', () => {
    const events = [
      event('e1', 's1', '09:00', 'prompt_submitted'),
      event('e2', 's1', '09:05', 'subagent_started', { agent_id: 'a1' }),
    ];
    const rows = [
      usage({ session_id: 's1', occurred_at: at('09:10'), input_tokens: 100 }),
      usage({ session_id: 's1', agent_id: 'a1', occurred_at: at('09:20'), output_tokens: 50 }),
    ];
    const [run] = deriveAgentRuns(inputs({ events, tokenUsage: rows }), at('09:30'));
    expect(run.tokens).toMatchObject({ input: 100, output: 50, total: 150 });
    expect(run.subagents[0].tokens).toMatchObject({ input: 0, output: 50, total: 50 });
  });

  it('leaves tokens null for a run without usage rows', () => {
    const [run] = deriveAgentRuns(inputs({ events: [event('e1', 's1', '09:00', 'prompt_submitted')] }), at('09:30'));
    expect(run.tokens).toBeNull();
  });

  it("adds the day's tokens to dayView", () => {
    const view = dayView(DAY, inputs({ tokenUsage: [usage({ session_id: 's1', occurred_at: at('09:10'), input_tokens: 1_000_000 })] }), {
      timeZone: TZ,
      now: at('18:00'),
    });
    expect(view.tokens).toMatchObject({ input: 1_000_000, total: 1_000_000, costUsd: 4 });
  });
});
