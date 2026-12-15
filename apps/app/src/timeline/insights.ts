import { type Autonomy, autonomy, type AutonomyOptions } from './autonomy';
import type { ConcurrencyCeiling } from './concurrency';
import type { TimelineInputs } from './deriveTimeline';
import type { Flow } from './flow';
import type { BaseInsights } from './insightsBase';
import type { Outcomes } from './outcomes';
import { baselineWeeks, cardParts, defaultBaseline, type RankedCard, rankParts, type RankingOptions } from './ranking';

export type { DayInsight, ProjectInsight } from './insightsBase';

export type InsightsOptions = RankingOptions &
  AutonomyOptions & {
    /** Days the cards compare against, cut into weeks of 7. Default: the 28 days before the span. */
    baselineDays?: readonly string[];
  };

export type Insights = Omit<BaseInsights, 'flow'> & {
  /** The original flow figures and the `flow()` module's, in one object (both count `finished` and `cycles` alike). */
  flow: BaseInsights['flow'] & Flow;
  ceiling: ConcurrencyCeiling;
  autonomy: Autonomy;
  outcomes: Outcomes;
  /** `rankCards` over the span against `baselineDays`: the lead card first. */
  cards: RankedCard[];
};

/**
 * Everything the Insights view shows for a span of local days, usually several weeks:
 * the original numbers (`baseInsights`), the insights phase's modules, and the cards
 * ranked against the baseline weeks. Nothing is stored; it is all derived again.
 *
 * `inputs.events` should cover the baseline and the span plus a few hours before them,
 * and, for `flow`'s efficiencies, the cycles of the features finished in them.
 * `inputs.stageChanges` should hold each feature's whole history.
 */
export function insights(days: readonly string[], inputs: TimelineInputs, options: InsightsOptions = {}): Insights {
  const resolved = { ...options, now: options.now ?? new Date() };
  const span = cardParts(days, inputs, resolved);
  const weeks = baselineWeeks(options.baselineDays ?? defaultBaseline(days)).map((week) =>
    cardParts(week, inputs, resolved),
  );
  return {
    ...span.base,
    flow: { ...span.flow, ...span.base.flow },
    ceiling: span.ceiling,
    autonomy: autonomy(days, inputs, resolved),
    outcomes: span.outcomes,
    cards: rankParts(span, weeks, resolved),
  };
}
