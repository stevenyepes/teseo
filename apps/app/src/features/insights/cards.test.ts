import { describe, expect, it } from '@jest/globals';

import type { CardKey, ConcurrencyCeiling, RankedCard } from '@/timeline';

import {
  cardStatus,
  ceilingFocus,
  DECISIONS,
  decisionSentence,
  formatFigure,
  leadCard,
  leadFigure,
  leadSentence,
  needs,
  nLine,
  presenceNote,
  SAME_DECISION,
} from './cards';

const HOUR = 3_600_000;
const MIN = 60_000;

function card(key: CardKey, over: Partial<RankedCard> = {}): RankedCard {
  return {
    key,
    value: null,
    n: 0,
    baseline: null,
    baselineWeeks: 0,
    deviation: null,
    enough: false,
    direction: null,
    decision: null,
    ...over,
  };
}

function level(n: 1 | 2 | 3 | 4, trackedHours: number) {
  return {
    level: n,
    trackedMs: trackedHours * HOUR,
    blockedPerHour: 5 * MIN,
    missedSignalMinPerHour: 1,
    bounceBacksPerFeature: null,
    finishedPerAttnHour: null,
    enough: trackedHours >= 10,
  };
}

const ceiling = (c: ConcurrencyCeiling['ceiling']): ConcurrencyCeiling => ({
  byAgents: [level(1, 20), level(2, 12), level(3, 4)],
  byFeatures: [level(1, 30), level(2, 15)],
  ceiling: c,
});

/** Every card key with its worse and better template keys, as `rankCards` gives them. */
const KEYS: [CardKey, string, string][] = [
  ['blocked', 'answer_faster', 'keep_answering'],
  ['ceiling', 'cap_agents', 'keep_agent_count'],
  ['switching', 'batch_switches', 'keep_focus'],
  ['projects', 'narrow_projects', 'keep_project_focus'],
  ['flow', 'limit_wip_tomorrow', 'keep_wip'],
  ['reviewQueue', 'review_queue', 'keep_reviewing'],
  ['leverage', 'delegate_longer_turns', 'keep_delegating'],
  ['outcomes', 'test_before_done', 'keep_testing'],
  ['permissions', 'allow_safe_tools', 'keep_permissions'],
];

describe('decisionSentence', () => {
  it('has a short sentence for every key and direction', () => {
    for (const [key, worse, better] of KEYS) {
      for (const [direction, decision] of [
        ['worse', worse],
        ['better', better],
      ] as const) {
        const sentence = decisionSentence(card(key, { enough: true, direction, decision }));
        expect(sentence).toBe(DECISIONS[decision]);
        expect(sentence).toMatch(/^(Try|Keep) .+\.$/);
        expect(sentence!.length).toBeLessThan(80);
      }
      expect(decisionSentence(card(key, { enough: true, direction: 'same' }))).toBe(SAME_DECISION);
    }
  });

  it('suggests a two-feature limit when cycle time rose', () => {
    expect(decisionSentence(card('flow', { direction: 'worse', decision: 'limit_wip_tomorrow' }))).toBe(
      'Try a limit of two features in flight tomorrow.',
    );
  });

  it('names one level under the ceiling when the rule found one', () => {
    const c = card('ceiling', { direction: 'worse', decision: 'cap_agents' });
    expect(decisionSentence(c, ceiling({ by: 'agents', level: 3 }))).toBe('Try keeping to 2 agents at once tomorrow.');
    expect(decisionSentence(c, ceiling({ by: 'features', level: 2 }))).toBe('Try keeping to 1 feature at once tomorrow.');
    expect(decisionSentence(c, ceiling(null))).toBe('Try running one agent fewer at once tomorrow.');
  });

  it('says nothing without a direction', () => {
    expect(decisionSentence(card('blocked'))).toBeNull();
  });
});

describe('leadCard', () => {
  it('takes the first card with enough data that moved from your usual', () => {
    const cards = [
      card('flow', { enough: true, value: 2 * 24 * HOUR, direction: 'worse' }),
      card('blocked', { enough: true, value: MIN, direction: 'better' }),
    ];
    expect(leadCard(cards)?.key).toBe('flow');
  });

  it('skips cards that are about your usual', () => {
    const cards = [
      card('leverage', { enough: true, value: 0.01, direction: 'same' }),
      card('blocked', { enough: true, value: MIN, direction: 'worse' }),
    ];
    expect(leadCard(cards)?.key).toBe('blocked');
  });

  it('is null when every card with enough data is about your usual', () => {
    expect(leadCard([card('leverage', { enough: true, value: 0.01, direction: 'same' })])).toBeNull();
  });

  it('is null when no card has enough data', () => {
    expect(leadCard([card('blocked', { value: MIN }), card('flow')])).toBeNull();
  });
});

describe('lead figure and sentence', () => {
  it('ends in the decision', () => {
    const c = card('blocked', {
      enough: true,
      value: 9 * MIN,
      baseline: 4 * MIN,
      n: 20 * HOUR,
      baselineWeeks: 4,
      direction: 'worse',
      decision: 'answer_faster',
    });
    expect(leadFigure(c)).toEqual({ value: '9', unit: 'agent minutes stopped on you per tracked hour' });
    expect(leadSentence(c)).toBe(
      'Agents sat stopped on you 9m per tracked hour, against your usual 4m. Try answering stopped agents within a few minutes tomorrow.',
    );
  });

  it('says about the usual when the same', () => {
    const c = card('projects', { enough: true, value: 0.62, baseline: 0.6, direction: 'same' });
    expect(leadSentence(c)).toBe(`Your top project had 62% of your attention, about your usual 60%. ${SAME_DECISION}`);
  });

  it('names the ceiling level in the lead', () => {
    const c = card('ceiling', { enough: true, value: 6 * MIN, baseline: 6 * MIN, direction: 'same' });
    const ceil = ceiling(null);
    expect(leadFigure(c, ceil).unit).toBe('agent minutes stopped on you per tracked hour at 2 agents');
    expect(leadSentence(c, ceil)).toMatch(/^With 2 agents at once, agents sat stopped on you 6m per tracked hour/);
  });

  it('formats each headline', () => {
    expect(formatFigure('flow', 36 * HOUR)).toBe('1.5 d');
    expect(formatFigure('leverage', 2.44)).toBe('×2.4');
    expect(formatFigure('outcomes', 0.125)).toBe('13%');
    expect(formatFigure('reviewQueue', 1.25)).toBe('1.3');
    expect(formatFigure('switching', null)).toBe('–');
  });
});

describe('cardStatus', () => {
  it('says what is missing below the minimum', () => {
    expect(cardStatus(card('outcomes', { n: 2, value: 0 }))).toBe(
      'No reading yet: needs 5 features finished 14 or more days ago, has 2.',
    );
    expect(cardStatus(card('blocked', { n: 4.25 * HOUR, value: MIN }))).toBe(
      'No reading yet: needs 10 tracked hours, has 4.3.',
    );
  });

  it('asks for baseline weeks once the span has enough', () => {
    expect(cardStatus(card('flow', { n: 6, value: HOUR, baselineWeeks: 1 }))).toBe(
      'No reading yet: needs 2 earlier weeks to compare with, has 1.',
    );
  });

  it('compares with the usual when enough', () => {
    const c = card('switching', { n: 12 * HOUR, enough: true, value: 1.5, baseline: 1, direction: 'worse' });
    expect(cardStatus(c)).toBe('You switched features 1.5 times per tracked hour, against your usual 1.0.');
    expect(nLine(c)).toBe('Over 12 tracked hours');
  });
});

describe('ceilingFocus', () => {
  it('reads agents unless the ceiling fell back to features, at the highest level with enough data', () => {
    expect(ceilingFocus(ceiling(null))).toMatchObject({ by: 'agents', level: 2 });
    expect(ceilingFocus(ceiling({ by: 'features', level: 2 }))).toMatchObject({ by: 'features', level: 2 });
  });
});

describe('presenceNote', () => {
  it('notes the 15-minute guess only without presence rows and with tracked time', () => {
    expect(presenceNote({ trackedMs: HOUR }, false)).toMatch(/15 minutes/);
    expect(presenceNote({ trackedMs: HOUR }, true)).toBeNull();
    expect(presenceNote({ trackedMs: 0 }, false)).toBeNull();
  });
});

describe('needs', () => {
  it('says what is missing or nothing', () => {
    expect(needs(4, 20, 'turns')).toBe('No reading yet: needs 20 turns, has 4');
    expect(needs(20, 20, 'turns')).toBeNull();
  });
});
