import { describe, expect, it } from '@jest/globals';

import { dayView } from './day';
import type { TimelineInputs } from './deriveTimeline';
import type { EventRow, FeatureRow, OverrideRow } from './types';

const TZ = 'America/Bogota';
const DAY = '2026-12-07';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };

const at = (clock: string, day = DAY) => new Date(`${day}T${clock}:00-05:00`).toISOString();
const ms = (clock: string) => Date.parse(at(clock));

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

function inputs(partial: Partial<TimelineInputs>): TimelineInputs {
  return { events: [], features: [f1], stageChanges: [], testingSessions: [], overrides: [], ...partial };
}

const linked = session('s1', 'feat/one', [
  ['09:00', 'prompt_submitted'],
  ['09:30', 'agent_stopped'],
  ['09:35', 'session_end'],
]);
const loose = session('s2', 'main', [
  ['10:00', 'prompt_submitted'],
  ['10:20', 'agent_stopped'],
  ['10:21', 'session_end'],
]).map((e) => ({ ...e, machine: 'STVCloudCachy' }));

describe('dayView', () => {
  it('lists the sessions of the day with where they ran and their link', () => {
    const view = dayView(DAY, inputs({ events: [...linked, ...loose] }), OPTIONS);
    expect(view.sessions).toEqual([
      { sessionId: 's1', start: ms('09:00'), end: ms('09:35'), repoPath: REPO, branch: 'feat/one', machine: null, machineId: null, featureId: 'f1', projectId: 'p' },
      { sessionId: 's2', start: ms('10:00'), end: ms('10:21'), repoPath: REPO, branch: 'main', machine: 'STVCloudCachy', machineId: null, featureId: null, projectId: null },
    ]);
  });

  it('ties each stretch to the sessions Assign would change', () => {
    const view = dayView(DAY, inputs({ events: [...linked, ...loose] }), OPTIONS);
    const unassigned = view.stretches.filter((s) => s.featureId === null && s.state !== 'away');
    expect(unassigned.length).toBeGreaterThan(0);
    for (const s of unassigned) expect(s.sessionIds).toEqual(['s2']);
    for (const s of view.stretches.filter((x) => x.featureId === 'f1')) expect(s.sessionIds).toEqual(['s1']);
    expect(view.metrics.trackedHours).toBeGreaterThan(0);
  });

  it('a reassign override links the session and becomes the one to undo', () => {
    const overrides: OverrideRow[] = [
      {
        id: 'o1',
        kind: 'delete_range',
        session_id: null,
        feature_id: null,
        state: null,
        starts_at: at('09:00', '2026-12-01'),
        ends_at: at('10:00', '2026-12-01'),
        created_at: '2026-12-08T00:00:00.000Z',
      },
      {
        id: 'o2',
        kind: 'reassign_session',
        session_id: 's2',
        feature_id: 'f1',
        state: null,
        starts_at: null,
        ends_at: null,
        created_at: '2026-12-07T23:00:00.000Z',
      },
    ];
    const view = dayView(DAY, inputs({ events: [...linked, ...loose], overrides }), OPTIONS);
    expect(view.sessions.find((s) => s.sessionId === 's2')?.featureId).toBe('f1');
    // o1 is newer but changes another day.
    expect(view.lastOverride?.id).toBe('o2');
  });

  it('splits a session that switches branch, without the first piece staying open', () => {
    const f2: FeatureRow = { ...f1, id: 'f2', branch: 'feat/two' };
    const events = [
      ...session('s3', 'feat/one', [
        ['09:00', 'prompt_submitted'],
        ['09:20', 'agent_active'],
      ]),
      ...session('s3', 'feat/two', [
        ['09:30', 'agent_active'],
        ['09:50', 'agent_stopped'],
        ['09:55', 'session_end'],
      ]),
    ];
    const view = dayView(DAY, inputs({ events, features: [f1, f2] }), OPTIONS);
    const second = view.sessions[1];
    expect(view.sessions.map((s) => [s.branch, s.featureId, s.start, s.end])).toEqual([
      ['feat/one', 'f1', ms('09:00'), ms('09:30')],
      ['feat/two', 'f2', ms('09:30'), ms('09:55')],
    ]);
    expect(second.sessionId).toMatch(/^s3#/);
    expect(view.stretches.map((s) => [s.state, s.featureId, s.start, s.end])).toEqual([
      ['waiting', 'f1', ms('09:00'), ms('09:30')],
      ['waiting', 'f2', ms('09:30'), ms('09:50')],
      ['steering', 'f2', ms('09:50'), ms('09:55')],
    ]);
    // An override on the whole session still counts as this day's for Undo.
    const overrides: OverrideRow[] = [
      {
        id: 'o3',
        kind: 'reassign_session',
        session_id: 's3',
        feature_id: null,
        state: null,
        starts_at: null,
        ends_at: null,
        created_at: '2026-12-07T23:00:00.000Z',
      },
    ];
    expect(dayView(DAY, inputs({ events, features: [f1, f2], overrides }), OPTIONS).lastOverride?.id).toBe('o3');
  });
});
