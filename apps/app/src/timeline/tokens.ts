import { deriveAgentRuns } from './agents';
import type { TimelineInputs } from './deriveTimeline';
import { systemTimeZone, toMs } from './time';
import { Acc, type TokenCount, tokenRunKey } from './tokenCount';
import type { TokenUsageRow } from './types';

export { addTokenCounts, estimateCost, tokenRunKey } from './tokenCount';
export type { TokenCount, TokenTotals } from './tokenCount';

export type TokenSummary = {
  all: TokenCount;
  /** By run key: the session id, or `<session id>/<agent id>` for a subagent (its own tokens only). */
  byRun: Map<string, TokenCount>;
  /** By feature id; null holds Unassigned tokens. A row takes its run's feature, else its main run's. */
  byFeature: Map<string | null, TokenCount>;
  /** By local day (`YYYY-MM-DD`) of `occurred_at`. */
  byDay: Map<string, TokenCount>;
};

export type TokenRange = {
  /** Inclusive start, ISO 8601. */
  from: string;
  /** Exclusive end, ISO 8601. */
  to: string;
  /** IANA zone that decides the days. Defaults to the device's. */
  timeZone?: string;
};

/**
 * Tokens of `inputs.tokenUsage` rows whose `occurred_at` is in the range, by run,
 * feature and local day, each model priced with `estimateCost`. A row's feature is its
 * run's (from `deriveAgentRuns`), else its main run's, else Unassigned.
 */
export function tokenTotals(inputs: TimelineInputs, range: TokenRange): TokenSummary {
  const from = toMs(range.from);
  const to = toMs(range.to);
  const dayOf = dayFormatter(range.timeZone ?? systemTimeZone());
  const all = new Acc();
  const byRun = new Map<string, Acc>();
  const byFeature = new Map<string | null, Acc>();
  const byDay = new Map<string, Acc>();
  const featureOf = new Map<string, string | null>();
  for (const run of deriveAgentRuns(inputs, range.to)) {
    featureOf.set(run.key, run.featureId);
    for (const sub of run.subagents) featureOf.set(sub.key, sub.featureId);
  }
  const add = <K>(map: Map<K, Acc>, key: K, row: TokenUsageRow) => {
    let acc = map.get(key);
    if (!acc) map.set(key, (acc = new Acc()));
    acc.add(row);
  };

  for (const row of inputs.tokenUsage ?? []) {
    const at = toMs(row.occurred_at);
    if (!(at >= from && at < to) || !row.session_id) continue;
    const key = tokenRunKey(row);
    all.add(row);
    add(byRun, key, row);
    add(byFeature, featureOf.get(key) ?? featureOf.get(row.session_id) ?? null, row);
    add(byDay, dayOf(at), row);
  }

  const done = <K>(map: Map<K, Acc>) => new Map([...map].map(([k, acc]) => [k, acc.count()] as const));
  return { all: all.count(), byRun: done(byRun), byFeature: done(byFeature), byDay: done(byDay) };
}

function dayFormatter(timeZone: string): (ms: number) => string {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (ms) => {
    const parts = fmt.formatToParts(new Date(ms));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  };
}
