import { describe, expect, it } from '@jest/globals';

import { autonomy, type AutonomyOptions } from './autonomy';
import type { TimelineInputs } from './deriveTimeline';
import { addDays } from './metrics';
import type { EventRow, FeatureRow, PresenceRow, StageChangeRow, TokenUsageRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS: AutonomyOptions = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };
const MIN = 60_000;

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

function feature(id: string, branch: string, stage = 'orchestrating', changed = at('08:00')): FeatureRow {
  return { id, project_id: 'p1', slug: null, stage, repo_path: REPO, branch, stage_changed_at: changed };
}

type Step = [string, string, Partial<EventRow>?];

let n = 0;
function session(id: string, branch: string, steps: Step[], extra: Partial<EventRow> = {}, day = DAY): EventRow[] {
  return steps.map(([clock, kind, fields]) => ({
    id: `e${++n}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch,
    occurred_at: at(clock, day),
    ...extra,
    ...fields,
  }));
}

function usage(session_id: string, occurred_at: string, model: string, output_tokens: number): TokenUsageRow {
  return {
    id: `u${++n}`,
    session_id,
    agent_id: null,
    model,
    occurred_at,
    input_tokens: 0,
    output_tokens,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
  };
}

function change(featureId: string, from: string, to: string, clock: string, day = DAY): StageChangeRow {
  return { feature_id: featureId, from_stage: from, to_stage: to, changed_at: at(clock, day) };
}

const f1 = feature('f1', 'feat/one');
const f2 = feature('f2', 'feat/two');

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: [f1, f2], stageChanges: [], testingSessions: [], overrides: [], ...partial };
}

describe('autonomy', () => {
  it('ends turns at a stop, a question, a failure or an interruption, and leaves Codex out of interventions', () => {
    const claude = session(
      's1',
      'feat/one',
      [
        ['09:00', 'prompt_submitted'],
        ['09:05', 'agent_stopped', { agent_id: 'a1' }], // a subagent's stop ends nothing
        ['09:10', 'agent_stopped'],
        ['09:20', 'prompt_submitted'],
        ['09:22', 'prompt_submitted'], // joins the running turn
        ['09:30', 'needs_input', { detail: 'permission_prompt' }],
        ['09:31', 'agent_active'],
        ['09:40', 'agent_stopped'], // no prompt, no turn
        ['09:50', 'prompt_submitted'],
        ['10:10', 'agent_failed', { detail: 'rate_limit' }],
        ['10:20', 'prompt_submitted'],
        ['10:25', 'needs_input', { detail: 'idle_prompt' }], // a reminder, not an end
        ['10:50', 'agent_interrupted', { detail: 'user' }],
        ['11:00', 'prompt_submitted'],
        ['11:05', 'session_end'], // closed without an end: left out
      ],
      { tool: 'claude-code' },
    );
    const codex = session(
      's2',
      'main',
      [
        ['09:00', 'prompt_submitted'],
        ['09:05', 'agent_interrupted', { detail: 'user' }],
      ],
      { tool: 'codex' },
    );
    const a = autonomy([DAY], inputs({ events: [...claude, ...codex] }), OPTIONS);
    expect(a.turns).toBe(5);
    expect(a.turnP50Ms).toBe(10 * MIN);
    expect(a.turnP90Ms).toBe(30 * MIN);
    expect(a.clarificationRate).toBeCloseTo(1 / 5);
    expect(a.interventionTurns).toBe(4);
    expect(a.interventionRate).toBeCloseTo(1 / 4);
    // All attention with a feature went to f1; the Codex session is on main, unassigned.
    expect(a.attentionEntropy).toBe(0);
  });

  it('counts only turns that start in the span', () => {
    const events = session('s1', 'feat/one', [
      ['23:50', 'prompt_submitted'],
      ['23:55', 'agent_stopped'],
    ]);
    const before = session('s0', 'feat/one', [['23:50', 'prompt_submitted']], {}, addDays(DAY, -1));
    const after = session('s0', 'feat/one', [['00:10', 'agent_stopped']]);
    const a = autonomy([DAY], inputs({ events: [...before, ...after, ...events] }), OPTIONS);
    expect(a.turns).toBe(1);
    expect(a.turnP50Ms).toBe(5 * MIN);
  });

  it('is empty with nothing tracked', () => {
    expect(autonomy([DAY], inputs({}), OPTIONS)).toEqual({
      turns: 0,
      turnP50Ms: null,
      turnP90Ms: null,
      clarificationRate: null,
      interventionRate: null,
      interventionTurns: 0,
      wastedSpendShare: null,
      attentionEntropy: null,
      promptedSwitchShare: null,
      resumptionP50Ms: null,
      resumptionP90Ms: null,
      resumptions: 0,
    });
  });

  it('shares wasted spend between features back in Idea and stalled ones, leaving unpriced models out', () => {
    const start = addDays(DAY, -9);
    const days = Array.from({ length: 10 }, (_, d) => addDays(start, d));
    const back = feature('f2', 'feat/two', 'idea', at('12:00'));
    const quiet = feature('f3', 'feat/three', 'orchestrating', at('08:00', start));
    const events = [
      ...session('s1', 'feat/one', [
        ['09:00', 'prompt_submitted'],
        ['09:30', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['10:00', 'prompt_submitted'],
        ['10:30', 'session_end'],
      ]),
      ...session(
        's3',
        'feat/three',
        [
          ['09:00', 'prompt_submitted'],
          ['09:30', 'session_end'],
        ],
        {},
        start,
      ),
    ];
    const tokenUsage = [
      usage('s1', at('09:10'), 'claude-opus-5-5', 1_000_000), // $20
      usage('s1', at('09:11'), 'mystery-model', 9_000_000),
      usage('s2', at('10:10'), 'claude-opus-5-5', 1_000_000), // $20, back in Idea
      usage('s2', at('10:11'), 'mystery-model', 9_000_000),
      usage('s3', at('09:10', start), 'claude-opus-5-5', 2_000_000), // $40, stalled
    ];
    const stageChanges = [change('f2', 'orchestrating', 'idea', '12:00')];
    const a = autonomy(days, inputs({ events, tokenUsage, stageChanges, features: [f1, back, quiet] }), OPTIONS);
    expect(a.wastedSpendShare).toBeCloseTo(60 / 80);
  });

  it('gives no wasted share when no model has a price', () => {
    const events = session('s1', 'feat/one', [
      ['09:00', 'prompt_submitted'],
      ['09:30', 'session_end'],
    ]);
    const tokenUsage = [usage('s1', at('09:10'), 'mystery-model', 1_000_000)];
    expect(autonomy([DAY], inputs({ events, tokenUsage }), OPTIONS).wastedSpendShare).toBeNull();
  });

  it('measures entropy of attention split evenly over two features as 1 bit', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['09:00', 'prompt_submitted'],
        ['09:10', 'agent_stopped'],
        ['09:20', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['10:00', 'prompt_submitted'],
        ['10:10', 'agent_stopped'],
        ['10:20', 'session_end'],
      ]),
    ];
    const a = autonomy([DAY], inputs({ events }), OPTIONS);
    expect(a.attentionEntropy).toBeCloseTo(1);
    expect(a.promptedSwitchShare).toBe(0);
  });

  it('marks a switch into a feature whose agent was asking for him as prompted', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['09:00', 'prompt_submitted'],
        ['09:30', 'agent_stopped'],
        ['09:40', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['09:00', 'prompt_submitted'],
        ['09:35', 'needs_input', { detail: 'permission_prompt' }],
        ['09:45', 'agent_active'],
        ['10:00', 'agent_stopped'],
        ['10:05', 'session_end'],
      ]),
    ];
    // f1 Waiting then Steering until its session ends at 09:40; the one switch, into f2,
    // lands while s2 waits on its permission prompt (09:35 to 09:45).
    const a = autonomy([DAY], inputs({ events }), OPTIONS);
    expect(a.promptedSwitchShare).toBe(1);
  });

  describe('resumption lag', () => {
    function desk(machine: string, state: 'active' | 'idle', start: string, end: string): PresenceRow {
      return { id: `p${++n}`, machine_id: machine, source: 'desktop', state, started_at: at(start), ended_at: at(end) };
    }

    it('measures idle end to the next prompt on that machine, within 30 minutes', () => {
      const presence = [
        desk('m1', 'active', '09:00', '09:30'),
        desk('m1', 'idle', '09:30', '10:00'),
        desk('m1', 'active', '10:00', '11:00'),
        desk('m1', 'idle', '11:00', '12:00'),
        desk('m1', 'active', '12:00', '13:00'),
        desk('m1', 'idle', '13:00', '14:00'),
        desk('m1', 'active', '14:00', '15:00'),
        desk('m2', 'idle', '09:30', '09:58'),
        desk('m2', 'active', '09:58', '10:30'),
        desk('m1', 'idle', '15:00', '15:20'), // still open: no active row follows, not a return
      ];
      const events = [
        ...session('s1', 'feat/one', [
          ['10:02', 'prompt_submitted'], // 2 min after m1's 10:00 return
          ['10:30', 'agent_stopped'],
          ['12:10', 'prompt_submitted'], // 10 min after 12:00
          ['12:20', 'agent_stopped'],
          ['14:45', 'prompt_submitted'], // 45 min after 14:00: past the window
          ['15:21', 'prompt_submitted'], // after the open idle row
        ], { machine_id: 'm1' }),
        ...session('s2', 'feat/two', [['10:20', 'prompt_submitted']], { machine_id: 'm3' }), // another machine
      ];
      const a = autonomy([DAY], inputs({ events, presence }), OPTIONS);
      expect(a.resumptions).toBe(2);
      expect(a.resumptionP50Ms).toBe(2 * MIN);
      expect(a.resumptionP90Ms).toBe(10 * MIN);
    });

    it('ignores app rows and events with no machine id', () => {
      const presence: PresenceRow[] = [
        { id: 'pa', machine_id: null, source: 'app', state: 'idle', started_at: at('09:00'), ended_at: at('09:30') },
        desk('m1', 'idle', '09:00', '09:30'),
        desk('m1', 'active', '09:30', '10:00'),
      ];
      const events = session('s1', 'feat/one', [['09:35', 'prompt_submitted']]);
      const a = autonomy([DAY], inputs({ events, presence }), OPTIONS);
      expect(a.resumptions).toBe(0);
      expect(a.resumptionP50Ms).toBeNull();
    });
  });
});
