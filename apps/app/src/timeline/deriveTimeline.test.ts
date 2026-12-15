import { describe, expect, it } from '@jest/globals';

import { deriveTimeline, type TimelineInputs, type TimelineOptions } from './deriveTimeline';
import { localDayBounds } from './time';
import type { EventRow, FeatureRow, OverrideRow, PresenceRow, StageChangeRow, TestingSessionRow } from './types';

// Fixtures are written in Bogota wall-clock time (UTC-5, no DST) so they read like a day.
const TZ = 'America/Bogota';
const DAY = '2026-12-10';
const REPO = '/Users/steven/Projects/teseo';

/** '09:30' on DAY, or 'D+1 00:10' on the next day, as an ISO instant. */
function at(clock: string): string {
  const [dayPart, time] = clock.startsWith('D+1 ') ? ['2026-12-11', clock.slice(4)] : [DAY, clock];
  return new Date(`${dayPart}T${time}:00-05:00`).toISOString();
}

/** A stretch as `HH:MM-HH:MM state feature` in Bogota time, for readable expectations. */
function show(s: { start: string; end: string; state: string; featureId: string | null }): string {
  const clock = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(11, 16);
  return `${clock(s.start)}-${clock(s.end)} ${s.state} ${s.featureId ?? '-'}`;
}

function feature(id: string, stage: string, branch: string): FeatureRow {
  return {
    id,
    project_id: 'p',
    slug: null,
    stage,
    repo_path: REPO,
    branch,
    stage_changed_at: '2026-12-01T00:00:00.000Z',
  };
}

let n = 0;
/** Events for one session on a branch: [['09:00', 'prompt_submitted'], ...]. */
function session(id: string, branch: string, steps: [string, string][]): EventRow[] {
  return steps.map(([clock, kind]) => ({
    id: `e${++n}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch,
    occurred_at: at(clock),
  }));
}

function testing(featureId: string, start: string, end: string | null): TestingSessionRow {
  return {
    id: `t${++n}`,
    feature_id: featureId,
    started_at: at(start),
    ended_at: end ? at(end) : null,
  };
}

function override(fields: Partial<OverrideRow> & Pick<OverrideRow, 'kind'>): OverrideRow {
  return {
    id: `o${++n}`,
    session_id: null,
    feature_id: null,
    state: null,
    starts_at: null,
    ends_at: null,
    created_at: `2026-12-11T0${n % 10}:00:00.000Z`,
    ...fields,
  };
}

const f1 = feature('f1', 'orchestrating', 'feat/one');
const f2 = feature('f2', 'orchestrating', 'feat/two');
const shaping = feature('fd', 'discovery', 'feat/shape');

function run(inputs: Partial<TimelineInputs>, options: TimelineOptions = {}, day = DAY): string[] {
  const full: TimelineInputs = {
    events: [],
    features: [f1, f2, shaping],
    stageChanges: [],
    testingSessions: [],
    overrides: [],
    ...inputs,
  };
  return deriveTimeline(day, full, {
    timeZone: TZ,
    now: '2027-01-01T00:00:00.000Z',
    ...options,
  }).map(show);
}

const discoveryDay = session('sd', 'feat/shape', [
  ['09:00', 'session_start'],
  ['09:01', 'prompt_submitted'],
  ['09:05', 'agent_stopped'],
  ['09:06', 'prompt_submitted'],
  ['09:20', 'agent_stopped'],
  ['09:25', 'session_end'],
]);

describe('deriveTimeline', () => {
  it('counts an agent session on a feature in Discovery as discovery', () => {
    expect(run({ events: discoveryDay })).toEqual(['09:00-09:25 discovery fd']);
  });

  it('splits discovery when the feature moves to Orchestrating mid-session', () => {
    const change: StageChangeRow = {
      feature_id: 'fd',
      from_stage: 'discovery',
      to_stage: 'orchestrating',
      changed_at: at('09:10'),
    };
    expect(run({ events: discoveryDay, stageChanges: [change] })).toEqual([
      '09:00-09:10 discovery fd',
      '09:10-09:20 waiting fd',
      '09:20-09:25 steering fd',
    ]);
  });

  it('derives steering and waiting across two agents', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['10:00', 'prompt_submitted'],
        ['10:10', 'agent_stopped'],
        ['10:12', 'prompt_submitted'],
        ['10:30', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['10:05', 'prompt_submitted'],
        ['10:20', 'agent_stopped'],
        ['10:22', 'prompt_submitted'],
        ['10:25', 'session_end'],
      ]),
    ];
    expect(run({ events })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-10:10 waiting f2',
      '10:10-10:12 steering f1',
      '10:12-10:20 waiting f1',
      '10:20-10:22 steering f2',
      '10:22-10:25 waiting f2',
      '10:25-10:30 waiting f1',
    ]);
  });

  it('gives steering to the agent that has waited longest', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['10:00', 'agent_stopped'],
        ['10:08', 'prompt_submitted'],
        ['10:09', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['10:03', 'needs_input'],
        ['10:10', 'session_end'],
      ]),
    ];
    expect(run({ events })).toEqual(['10:00-10:08 steering f1', '10:08-10:10 steering f2']);
  });

  it('lets testing win over an agent running at the same time', () => {
    const events = session('s2', 'feat/two', [
      ['11:05', 'prompt_submitted'],
      ['11:10', 'agent_stopped'],
      ['11:40', 'session_end'],
    ]);
    expect(run({ events, testingSessions: [testing('f1', '11:00', '11:30')] })).toEqual([
      '11:00-11:30 testing f1',
      '11:30-11:40 steering f2',
    ]);
  });

  it('marks away after the threshold without events, and the threshold is a parameter', () => {
    const events = session('s1', 'feat/one', [
      ['13:00', 'prompt_submitted'],
      ['13:05', 'agent_stopped'],
      ['13:45', 'prompt_submitted'],
      ['13:50', 'session_end'],
    ]);
    expect(run({ events })).toEqual([
      '13:00-13:05 waiting f1',
      '13:05-13:20 steering f1',
      '13:20-13:45 away -',
      '13:45-13:50 waiting f1',
    ]);
    expect(run({ events }, { awayThresholdMinutes: 30 })).toEqual([
      '13:00-13:05 waiting f1',
      '13:05-13:35 steering f1',
      '13:35-13:45 away -',
      '13:45-13:50 waiting f1',
    ]);
  });

  it('keeps a long agent run as waiting, however quiet it is', () => {
    const events = session('s1', 'feat/one', [
      ['13:00', 'prompt_submitted'],
      ['13:50', 'agent_stopped'],
      ['13:52', 'session_end'],
    ]);
    expect(run({ events })).toEqual(['13:00-13:50 waiting f1', '13:50-13:52 steering f1']);
  });

  it('keeps waiting while a subagent runs after the main agent stopped', () => {
    const events = session('s1', 'feat/one', [
      ['13:00', 'prompt_submitted'],
      ['13:01', 'subagent_started'],
      ['13:02', 'subagent_started'],
      ['13:05', 'agent_stopped'],
      ['13:30', 'subagent_stopped'],
      ['13:40', 'subagent_stopped'],
      ['13:42', 'prompt_submitted'],
      ['13:50', 'agent_stopped'],
    ]);
    expect(run({ events })).toEqual([
      '13:00-13:40 waiting f1',
      '13:40-13:42 steering f1',
      '13:42-13:50 waiting f1',
      '13:50-14:05 steering f1',
    ]);
  });

  it('ends steering when tool activity shows a permission prompt was answered', () => {
    const events = session('s1', 'feat/one', [
      ['13:00', 'prompt_submitted'],
      ['13:05', 'needs_input'],
      ['13:07', 'agent_active'],
      ['13:20', 'agent_stopped'],
      ['13:21', 'session_end'],
    ]);
    expect(run({ events })).toEqual([
      '13:00-13:05 waiting f1',
      '13:05-13:07 steering f1',
      '13:07-13:20 waiting f1',
      '13:20-13:21 steering f1',
    ]);
  });

  it('ignores an agent that needs Steven while he is away if another agent is working', () => {
    const events = [
      ...session('s1', 'feat/one', [
        ['12:00', 'agent_stopped'],
        ['13:00', 'prompt_submitted'],
        ['13:05', 'session_end'],
      ]),
      ...session('s2', 'feat/two', [
        ['12:00', 'prompt_submitted'],
        ['12:45', 'agent_stopped'],
        ['12:46', 'session_end'],
      ]),
    ];
    expect(run({ events })).toEqual([
      '12:00-12:15 steering f1',
      '12:15-12:45 waiting f2',
      '12:45-13:00 steering f1',
      '13:00-13:05 waiting f1',
    ]);
  });

  it('stops counting a working agent that went silent for longer than the max gap', () => {
    const events = session('s1', 'feat/one', [['13:00', 'prompt_submitted']]);
    expect(run({ events }, { maxSessionGapMinutes: 60 })).toEqual(['13:00-14:00 waiting f1']);
  });

  it('closes a session that goes quiet for longer than the max gap instead of counting away', () => {
    const events = session('s1', 'feat/one', [
      ['08:00', 'agent_stopped'],
      ['14:00', 'prompt_submitted'],
      ['14:05', 'session_end'],
    ]);
    expect(run({ events })).toEqual(['08:00-08:15 steering f1', '14:00-14:05 waiting f1']);
  });

  it('stops testing left on at the away threshold', () => {
    const left = [testing('f1', '16:00', null)];
    expect(run({ testingSessions: left })).toEqual(['16:00-16:15 testing f1']);
    const events = session('s1', 'feat/one', [
      ['16:20', 'prompt_submitted'],
      ['16:25', 'agent_stopped'],
    ]);
    expect(run({ testingSessions: left, events })).toEqual(['16:00-16:40 testing f1']);
  });

  it('runs open testing up to now while it is still on', () => {
    expect(run({ testingSessions: [testing('f1', '16:00', null)] }, { now: at('16:10') })).toEqual([
      '16:00-16:10 testing f1',
    ]);
  });

  it('derives nothing after now', () => {
    expect(run({ events: discoveryDay }, { now: at('09:12') })).toEqual(['09:00-09:12 discovery fd']);
  });

  it('rounds boundaries to the minute', () => {
    const events = session('s1', 'feat/one', [['10:00', 'prompt_submitted']]);
    // 10:04:40 Bogota, which rounds to 10:05.
    events.push({
      ...events[0],
      id: 'late',
      kind: 'agent_stopped',
      occurred_at: '2026-12-10T15:04:40.000Z',
    });
    expect(run({ events })).toEqual(['10:00-10:05 waiting f1', '10:05-10:20 steering f1']);
  });

  describe('overrides', () => {
    it('set_range paints a state over derived time', () => {
      const overrides = [
        override({
          kind: 'set_range',
          state: 'steering',
          feature_id: 'f2',
          starts_at: at('09:10'),
          ends_at: at('09:15'),
        }),
      ];
      expect(run({ events: discoveryDay, overrides })).toEqual([
        '09:00-09:10 discovery fd',
        '09:10-09:15 steering f2',
        '09:15-09:25 discovery fd',
      ]);
    });

    it('set_range adds time where nothing was tracked', () => {
      const overrides = [
        override({
          kind: 'set_range',
          state: 'discovery',
          feature_id: 'fd',
          starts_at: at('08:00'),
          ends_at: at('08:30'),
        }),
      ];
      expect(run({ events: discoveryDay, overrides })).toEqual([
        '08:00-08:30 discovery fd',
        '09:00-09:25 discovery fd',
      ]);
    });

    it('delete_range removes time', () => {
      const overrides = [
        override({
          kind: 'delete_range',
          starts_at: at('09:05'),
          ends_at: at('09:10'),
        }),
      ];
      expect(run({ events: discoveryDay, overrides })).toEqual([
        '09:00-09:05 discovery fd',
        '09:10-09:25 discovery fd',
      ]);
    });

    it('applies overrides oldest first, so a later one wins', () => {
      const overrides = [
        override({
          kind: 'set_range',
          state: 'testing',
          feature_id: 'fd',
          starts_at: at('09:05'),
          ends_at: at('09:10'),
          created_at: '2026-12-11T02:00:00.000Z',
        }),
        override({
          kind: 'delete_range',
          starts_at: at('09:00'),
          ends_at: at('09:25'),
          created_at: '2026-12-11T01:00:00.000Z',
        }),
      ];
      expect(run({ events: discoveryDay, overrides })).toEqual(['09:05-09:10 testing fd']);
    });

    it('reassign_session moves a session to another feature, which changes its state', () => {
      const overrides = [
        override({
          kind: 'reassign_session',
          session_id: 'sd',
          feature_id: 'f1',
        }),
      ];
      expect(run({ events: discoveryDay, overrides })).toEqual([
        '09:00-09:01 steering f1',
        '09:01-09:05 waiting f1',
        '09:05-09:06 steering f1',
        '09:06-09:20 waiting f1',
        '09:20-09:25 steering f1',
      ]);
    });
  });

  describe('a session crossing local midnight', () => {
    const events = session('sd', 'feat/shape', [
      ['23:50', 'prompt_submitted'],
      ['D+1 00:20', 'session_end'],
    ]);

    it('ends the first day at local midnight', () => {
      expect(run({ events })).toEqual(['23:50-00:00 discovery fd']);
    });

    it('starts the next day at local midnight, using events from before it', () => {
      expect(run({ events }, {}, '2026-12-11')).toEqual(['00:00-00:20 discovery fd']);
    });
  });
});

describe('localDayBounds', () => {
  it('uses the local midnight of the zone', () => {
    expect(localDayBounds('2026-12-10', 'America/Bogota')).toEqual({
      start: Date.parse('2026-12-10T05:00:00.000Z'),
      end: Date.parse('2026-12-11T05:00:00.000Z'),
    });
  });

  it('handles a 23-hour day at the start of daylight saving time', () => {
    const { start, end } = localDayBounds('2026-03-08', 'America/New_York');
    expect(new Date(start).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect((end - start) / 3_600_000).toBe(23);
  });
});

function presence(
  source: 'app' | 'desktop',
  state: 'active' | 'idle',
  start: string,
  end: string,
  machine = 'm1',
): PresenceRow {
  return {
    id: `p${++n}`,
    machine_id: source === 'desktop' ? machine : null,
    source,
    state,
    started_at: at(start),
    ended_at: at(end),
  };
}

describe('deriveTimeline with recorded presence (I.9)', () => {
  // One agent on machine m1 asks for Steven at 10:05 and is prompted again at 11:00.
  const wait = (machine: string | null = 'm1') =>
    session('s1', 'feat/one', [
      ['10:00', 'prompt_submitted'],
      ['10:05', 'agent_stopped'],
      ['11:00', 'prompt_submitted'],
      ['11:10', 'session_end'],
    ]).map((e) => ({ ...e, machine_id: machine }));
  const guessed = ['10:00-10:05 waiting f1', '10:05-10:20 steering f1', '10:20-11:00 away -', '11:00-11:10 waiting f1'];

  it('keeps the 15-minute guess with no presence rows', () => {
    expect(run({ events: wait() })).toEqual(guessed);
    expect(run({ events: wait(), presence: [] })).toEqual(guessed);
  });

  it('keeps the guess in uncovered minutes, and present time with no session stays untracked', () => {
    const rows = [presence('desktop', 'active', '14:00', '15:00'), presence('app', 'active', '08:00', '09:00')];
    expect(run({ events: wait(), presence: rows })).toEqual(guessed);
  });

  it('counts covered minutes with desktop activity as present past the guess', () => {
    const rows = [presence('desktop', 'active', '09:55', '11:15')];
    expect(run({ events: wait(), presence: rows })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-11:00 steering f1',
      '11:00-11:10 waiting f1',
    ]);
  });

  it('mixes covered and uncovered minutes', () => {
    const rows = [presence('desktop', 'idle', '10:06', '10:12'), presence('desktop', 'active', '10:40', '11:15')];
    expect(run({ events: wait(), presence: rows })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-10:06 steering f1', // uncovered: guess
      '10:06-10:12 away -', // desktop idle beats the guess
      '10:12-10:20 steering f1', // uncovered again: guess
      '10:20-10:40 away -',
      '10:40-11:00 steering f1', // desktop active
      '11:00-11:10 waiting f1',
    ]);
  });

  it('shows a desktop idle in the middle of a needs-you wait as away', () => {
    const rows = [
      presence('desktop', 'active', '09:55', '10:08'),
      presence('desktop', 'idle', '10:08', '10:40'),
      presence('desktop', 'active', '10:40', '11:15'),
    ];
    expect(run({ events: wait(), presence: rows })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-10:08 steering f1',
      '10:08-10:40 away -',
      '10:40-11:00 steering f1',
      '11:00-11:10 waiting f1',
    ]);
  });

  it('never makes a working agent away during desktop idle', () => {
    const events = session('s1', 'feat/one', [
      ['10:00', 'prompt_submitted'],
      ['10:50', 'agent_stopped'],
      ['10:55', 'session_end'],
    ]).map((e) => ({ ...e, machine_id: 'm1' }));
    const rows = [presence('desktop', 'idle', '10:00', '11:00')];
    expect(run({ events, presence: rows })).toEqual(['10:00-10:50 waiting f1', '10:50-10:55 away -']);
  });

  it('keeps testing present during desktop idle', () => {
    // The testing toggle has no machine, so the 15 minutes after it stay a guess.
    const rows = [presence('desktop', 'idle', '10:00', '11:15')];
    expect(run({ events: wait(), presence: rows, testingSessions: [testing('f2', '10:30', '10:40')] })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-10:30 away -',
      '10:30-10:40 testing f2',
      '10:40-10:55 steering f1',
      '10:55-11:00 away -',
      '11:00-11:10 waiting f1',
    ]);
  });

  it('on an app-only day counts app foreground as presence without giving it a feature', () => {
    const rows = [
      presence('app', 'active', '08:00', '09:00'), // no session open: untracked, as any present time without agents
      presence('app', 'active', '10:00', '10:10'),
      presence('app', 'active', '10:50', '11:15'),
    ];
    expect(run({ events: wait(), presence: rows })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-10:20 steering f1', // app until 10:10, then the uncovered guess until 10:20
      '10:20-10:50 away -',
      '10:50-11:00 steering f1',
      '11:00-11:10 waiting f1',
    ]);
  });

  it('covers minutes only for the desktop row\'s own machine', () => {
    // Machine A runs the idle service and sits idle; the agent is prompted on B, which has none.
    const rows = [presence('desktop', 'idle', '09:55', '11:15', 'mA')];
    expect(run({ events: wait('mB'), presence: rows })).toEqual(guessed);
    expect(run({ events: wait('mA'), presence: rows })).toEqual([
      '10:00-10:05 waiting f1',
      '10:05-11:00 away -',
      '11:00-11:10 waiting f1',
    ]);
  });

  it('treats events with no machine id as uncovered', () => {
    const rows = [presence('desktop', 'idle', '09:55', '11:15')];
    expect(run({ events: wait(null), presence: rows })).toEqual(guessed);
  });
});
