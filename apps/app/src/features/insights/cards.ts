import { formatMinutes } from '@/features/agents/labels';
import type { CardKey, CeilingLevel, ConcurrencyCeiling, FlightLevel, Insights, RankedCard } from '@/timeline';

import { formatDays, formatTimes } from './summary';

const HOUR = 3_600_000;

/** What a figure measures: time and attention spent, what got made, or whether it held up. */
export type FigureKind = 'effort' | 'output' | 'outcome';

export const KIND_LABELS: Record<FigureKind, string> = { effort: 'Effort', output: 'Output', outcome: 'Outcome' };

/**
 * Each card's minimum, as `rankCards`' defaults (`RankingOptions`): what the headline
 * figure's n must reach before a card can lead. `unit` names the n in a sentence.
 */
export const CARD_MINIMUMS: Record<CardKey, { min: number; unit: string; hours: boolean }> = {
  blocked: { min: 10 * HOUR, unit: 'tracked hours', hours: true },
  ceiling: { min: 10 * HOUR, unit: 'tracked hours at that level', hours: true },
  switching: { min: 10 * HOUR, unit: 'tracked hours', hours: true },
  projects: { min: 5 * HOUR, unit: 'attention hours', hours: true },
  flow: { min: 5, unit: 'finished features with a cycle', hours: false },
  reviewQueue: { min: 5, unit: 'days with the queue sampled', hours: false },
  leverage: { min: 5 * HOUR, unit: 'attention hours', hours: true },
  outcomes: { min: 5, unit: 'features finished 14 or more days ago', hours: false },
  permissions: { min: 10 * HOUR, unit: 'tracked hours', hours: true },
};

/** Baseline weeks with a value a card needs (`RankingOptions.minBaselineWeeks`). */
export const MIN_BASELINE_WEEKS = 2;

/** The decision sentence for each of `rankCards`' template keys. */
export const DECISIONS: Record<string, string> = {
  answer_faster: 'Try answering stopped agents within a few minutes tomorrow.',
  keep_answering: 'Keep answering stopped agents as you have been.',
  cap_agents: 'Try running one agent fewer at once tomorrow.',
  keep_agent_count: 'Keep running the same number of agents at once.',
  batch_switches: 'Try finishing a turn on one feature before moving to the next.',
  keep_focus: 'Keep staying with one feature at a time as you have been.',
  narrow_projects: 'Try giving tomorrow to one project.',
  keep_project_focus: 'Keep giving most of your attention to one project.',
  limit_wip_tomorrow: 'Try a limit of two features in flight tomorrow.',
  keep_wip: 'Keep the number of features in flight where it is.',
  review_queue: 'Try clearing what waits on you before starting something new.',
  keep_reviewing: 'Keep reviewing what agents hand back as it comes.',
  delegate_longer_turns: 'Try giving agents larger, clearer tasks so each turn runs longer.',
  keep_delegating: 'Keep handing agents tasks of this size.',
  test_before_done: 'Try testing each feature by hand before moving it to Done.',
  keep_testing: 'Keep testing features before Done as you have been.',
  allow_safe_tools: 'Try allowing the tools you always approve, so agents ask less.',
  keep_permissions: 'Keep your permission settings as they are.',
};

/** When a card is about its usual, whatever the card. */
export const SAME_DECISION = 'That is about your usual, so nothing to change.';

/** Levels in a sentence: "1 agent", "3 features", "4+ agents". */
export function levelLabel(level: FlightLevel, by: 'agents' | 'features'): string {
  const n = level === 4 ? '4+' : String(level);
  const noun = by === 'agents' ? 'agent' : 'feature';
  return `${n} ${noun}${level === 1 ? '' : 's'}`;
}

/** Which concurrency the ceiling card reads, and its level (as `rankCards`): the highest with enough data, else with any. */
export function ceilingFocus(c: ConcurrencyCeiling): { by: 'agents' | 'features'; level: FlightLevel | null; levels: CeilingLevel[] } {
  const by = c.ceiling?.by ?? 'agents';
  const levels = by === 'features' ? c.byFeatures : c.byAgents;
  const enough = levels.filter((l) => l.enough);
  const tracked = levels.filter((l) => l.trackedMs > 0);
  return { by, level: (enough.at(-1) ?? tracked.at(-1))?.level ?? null, levels };
}

/**
 * The decision sentence for a card, for every direction. Better and worse follow the
 * card's template key; about the usual says nothing needs to change. The ceiling's
 * worse sentence names a level when the ceiling rule found one.
 */
export function decisionSentence(card: RankedCard, ceiling?: ConcurrencyCeiling): string | null {
  if (card.direction === 'same') return SAME_DECISION;
  if (card.decision === null) return null;
  if (card.decision === 'cap_agents' && ceiling?.ceiling && ceiling.ceiling.level > 1) {
    const { by, level } = ceiling.ceiling;
    return `Try keeping to ${levelLabel((level - 1) as FlightLevel, by)} at once tomorrow.`;
  }
  return DECISIONS[card.decision] ?? null;
}

/**
 * The lead card: the first with enough data that moved away from your usual (`rankCards`
 * puts enough cards first, largest deviation first). Null when none moved, so blocked time
 * leads as before instead of a card saying "nothing to change".
 */
export function leadCard(cards: readonly RankedCard[]): RankedCard | null {
  return cards.find((c) => c.enough && c.value !== null && (c.direction === 'better' || c.direction === 'worse')) ?? null;
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
const perHour = (ms: number) => `${formatMinutes(ms)} per tracked hour`;

/** A card's headline figure as text, as it reads in a row. */
export function formatFigure(key: CardKey, value: number | null): string {
  if (value === null) return '–';
  switch (key) {
    case 'blocked':
    case 'ceiling':
    case 'permissions':
      return formatMinutes(value);
    case 'switching':
      return value.toFixed(1);
    case 'projects':
    case 'outcomes':
      return pct(value);
    case 'flow':
      return formatDays(value);
    case 'reviewQueue':
      return value.toFixed(1);
    case 'leverage':
      return formatTimes(value);
  }
}

/** The lead card's big number and what it counts. */
export function leadFigure(card: RankedCard, ceiling?: ConcurrencyCeiling): { value: string; unit: string } {
  const v = card.value ?? 0;
  const minutesOf = (ms: number) => String(Math.round(ms / 60_000));
  switch (card.key) {
    case 'blocked':
      return { value: minutesOf(v), unit: 'agent minutes stopped on you per tracked hour' };
    case 'ceiling': {
      const focus = ceiling ? ceilingFocus(ceiling) : null;
      const at = focus?.level ? ` at ${levelLabel(focus.level, focus.by)}` : '';
      return { value: minutesOf(v), unit: `agent minutes stopped on you per tracked hour${at}` };
    }
    case 'switching':
      return { value: v.toFixed(1), unit: 'feature switches per tracked hour' };
    case 'projects':
      return { value: pct(v), unit: 'of your attention on your top project' };
    case 'flow':
      return { value: formatDays(v), unit: 'usual cycle time, Orchestrating to Done' };
    case 'reviewQueue':
      return { value: v.toFixed(1), unit: 'things waiting on you at the busiest point of a day' };
    case 'leverage':
      return { value: formatTimes(v), unit: 'agent hours per hour of your attention' };
    case 'outcomes':
      return { value: pct(v), unit: 'of finished features came back within 14 days' };
    case 'permissions':
      return { value: minutesOf(v), unit: 'agent minutes stopped on a permission prompt per tracked hour' };
  }
}

/** The figure in a sentence, e.g. "Agents sat stopped on you 6m per tracked hour". */
function figurePhrase(key: CardKey, value: number, ceiling?: ConcurrencyCeiling): string {
  switch (key) {
    case 'blocked':
      return `Agents sat stopped on you ${perHour(value)}`;
    case 'ceiling': {
      const focus = ceiling ? ceilingFocus(ceiling) : null;
      const at = focus?.level ? `With ${levelLabel(focus.level, focus.by)} at once, agents` : 'Agents';
      return `${at} sat stopped on you ${perHour(value)}`;
    }
    case 'switching':
      return `You switched features ${value.toFixed(1)} times per tracked hour`;
    case 'projects':
      return `Your top project had ${pct(value)} of your attention`;
    case 'flow':
      return `Features usually took ${formatDays(value)} from Orchestrating to Done`;
    case 'reviewQueue':
      return `At the busiest point of a day, ${value.toFixed(1)} things waited on you on average`;
    case 'leverage':
      return `Agents worked ${value.toFixed(1)} hours for each hour of your attention`;
    case 'outcomes':
      return `${pct(value)} of features finished 14 or more days ago came back`;
    case 'permissions':
      return `Permission prompts kept agents stopped ${perHour(value)}`;
  }
}

/** One card against its usual: "…, against your usual 4m." or "…, about your usual 4m.". */
export function comparisonSentence(card: RankedCard, ceiling?: ConcurrencyCeiling): string | null {
  if (card.value === null) return null;
  const figure = figurePhrase(card.key, card.value, ceiling);
  if (card.baseline === null) return `${figure}.`;
  const usual = formatFigure(card.key, card.baseline);
  return `${figure}, ${card.direction === 'same' ? 'about' : 'against'} your usual ${usual}.`;
}

/** The lead card's sentence: the figure against its usual, ending in its decision. */
export function leadSentence(card: RankedCard, ceiling?: ConcurrencyCeiling): string {
  return [comparisonSentence(card, ceiling), decisionSentence(card, ceiling)].filter(Boolean).join(' ');
}

function formatN(key: CardKey, n: number): string {
  return CARD_MINIMUMS[key].hours ? (n / HOUR).toFixed(1).replace(/\.0$/, '') : String(n);
}

/** A card's n in a few words: "Over 12.5 tracked hours", "Over 3 finished features with a cycle". */
export function nLine(card: RankedCard): string {
  return `Over ${formatN(card.key, card.n)} ${CARD_MINIMUMS[card.key].unit}`;
}

/**
 * What a card says at its top: "No reading yet" and what is missing when it is not
 * `enough`, else its figure against the usual.
 */
export function cardStatus(card: RankedCard, ceiling?: ConcurrencyCeiling): string {
  const { min, unit } = CARD_MINIMUMS[card.key];
  if (!card.enough) {
    if (card.n < min || card.value === null) {
      return `No reading yet: needs ${formatN(card.key, min)} ${unit}, has ${formatN(card.key, card.n)}.`;
    }
    return `No reading yet: needs ${MIN_BASELINE_WEEKS} earlier weeks to compare with, has ${card.baselineWeeks}.`;
  }
  return comparisonSentence(card, ceiling) ?? nLine(card);
}

/** Find a card by key (every key is always present). */
export function cardOf(cards: readonly RankedCard[], key: CardKey): RankedCard | undefined {
  return cards.find((c) => c.key === key);
}

/**
 * One quiet line when attention rests on the 15-minute guess: nothing tracked from
 * presence (app foreground or desktop idle) in the span. Null when presence covers it
 * or nothing was tracked.
 */
export function presenceNote(i: Pick<Insights, 'trackedMs'>, hasPresence: boolean): string | null {
  if (hasPresence || i.trackedMs === 0) return null;
  return 'No presence data in this span, so time at work is estimated: each agent event counts for 15 minutes around it.';
}

/** Minimum n before an autonomy figure is read (the contract sets none; these keep one odd turn from speaking). */
export const AUTONOMY_MINIMUMS = { turns: 20, switches: 10, resumptions: 5, prs: 5, modeSessions: 5 } as const;

/** "No reading yet: needs 20 turns, has 4." or null when there are enough. */
export function needs(n: number, min: number, unit: string): string | null {
  return n >= min ? null : `No reading yet: needs ${min} ${unit}, has ${n}`;
}

export { pct as formatShare };
