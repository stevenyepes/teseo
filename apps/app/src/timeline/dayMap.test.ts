import { describe, expect, it } from '@jest/globals';

import { dayView } from './day';
import type { TimelineInputs } from './deriveTimeline';
import type { EventRow, FeatureRow, OverrideRow } from './types';

const DAY = '2026-12-07';
const at = (clock: string) => `${DAY}T${clock}:00.000Z`;
const span = (start: string, end: string) => ({ start: Date.parse(at(start)), end: Date.parse(at(end)) });

const feature = (id: string): FeatureRow => ({
  id,
  project_id: 'p',
  slug: null,
  stage: 'orchestrating',
  repo_path: '/r',
  branch: `feat/${id}`,
  stage_changed_at: '2026-12-01T00:00:00.000Z',
});

let n = 0;
const session = (id: string, branch: string, steps: [string, string][]): EventRow[] =>
  steps.map(([clock, kind]) => ({ id: `e${++n}`, kind, session_id: id, repo_path: '/r', branch, occurred_at: at(clock) }));

function map(partial: Partial<TimelineInputs>, now = '2027-01-01T00:00:00Z') {
  const inputs = { events: [], features: [feature('a'), feature('b')], stageChanges: [], testingSessions: [], overrides: [], ...partial };
  return dayView(DAY, inputs, { timeZone: 'UTC', now }).map;
}

// a works 9:00 to 9:30 and waits to 10:30; b works 9:10 to 10:00 and is answered at 10:05.
const events = [
  ...session('sa', 'feat/a', [['09:00', 'prompt_submitted'], ['09:30', 'agent_stopped'], ['10:30', 'prompt_submitted'], ['10:40', 'session_end']]),
  ...session('sb', 'feat/b', [['09:10', 'prompt_submitted'], ['10:00', 'agent_stopped'], ['10:05', 'prompt_submitted'], ['10:20', 'session_end']]),
];

describe('dayMap', () => {
  it('has a lane per feature with agents working and waiting', () => {
    const { lanes, peak, parallelMs, longestWait } = map({ events });
    expect(lanes.map((l) => l.featureId)).toEqual(['a', 'b']);
    expect(lanes[0].running).toEqual([span('09:00', '09:30'), span('10:30', '10:40')]);
    expect(lanes[0].needed).toEqual([span('09:30', '10:30')]);
    expect(lanes[1].needed).toEqual([span('10:00', '10:05')]);
    expect(peak).toBe(2);
    expect(parallelMs).toBe(20 * 60_000);
    expect(longestWait).toEqual({ ...span('09:30', '10:30'), lane: 0 });
  });

  it('threads his attention through the lanes, testing included', () => {
    const { lanes, thread } = map({
      events,
      testingSessions: [{ id: 't', feature_id: 'b', started_at: at('09:40'), ended_at: at('09:50') }],
    });
    expect(thread.slice(0, 3)).toEqual([
      { ...span('09:30', '09:40'), lane: 0 },
      { ...span('09:40', '09:50'), lane: 1 },
      { ...span('09:50', '10:30'), lane: 0 },
    ]);
    expect(lanes[1].attention).toEqual([span('09:40', '09:50')]);
  });

  it('does not call back-to-back work parallel, nor an unprompted session waiting', () => {
    const { peak, parallelMs, lanes } = map({
      events: [
        ...session('x', 'feat/a', [['09:00', 'prompt_submitted'], ['09:30', 'session_end']]),
        ...session('y', 'feat/b', [['09:30', 'prompt_submitted'], ['10:00', 'session_end']]),
        ...session('z', 'main', [['09:00', 'session_start'], ['09:10', 'session_end']]),
      ],
    });
    expect([peak, parallelMs]).toEqual([1, 0]);
    expect(lanes.flatMap((l) => l.needed)).toEqual([]);
  });

  it('leaves out time he removed', () => {
    const removed: OverrideRow = {
      id: 'o', kind: 'delete_range', session_id: null, feature_id: null, state: null,
      starts_at: at('09:45'), ends_at: at('10:15'), created_at: at('12:00'),
    };
    expect(map({ events, overrides: [removed] }).lanes[0].needed).toEqual([span('09:30', '09:45'), span('10:15', '10:30')]);
  });

  it('keeps an agent that still waits lit until now, but only on the running day', () => {
    const open = session('s', 'feat/a', [['09:00', 'prompt_submitted'], ['09:30', 'agent_stopped']]);
    expect(map({ events: open }, at('11:00')).lanes[0].needed).toEqual([span('09:30', '11:00')]);
    expect(map({ events: open }).lanes[0].needed).toEqual([span('09:30', '09:45')]);
    const fresh = session('s', 'feat/a', [['09:00', 'session_start']]);
    expect(map({ events: fresh }, at('11:00')).longestWait).toBeNull();
  });

  it('puts all Unassigned work in one lane, and is empty with no work', () => {
    const loose = [
      ...session('x', 'main', [['09:00', 'prompt_submitted'], ['09:30', 'session_end']]),
      ...session('y', 'main', [['09:10', 'prompt_submitted'], ['09:40', 'session_end']]),
    ];
    expect(map({ events: loose }).lanes).toEqual([
      expect.objectContaining({ featureId: null, running: [span('09:00', '09:40')] }),
    ]);
    expect(map({})).toEqual({ lanes: [], thread: [], peak: 0, parallelMs: 0, longestWait: null });
  });
});
