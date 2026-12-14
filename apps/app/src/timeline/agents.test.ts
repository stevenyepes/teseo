import { describe, expect, it } from '@jest/globals';

import { agentMetrics, type AgentRun, deriveAgentRuns } from './agents';
import { waitingOnYou } from './waiting';
import { deriveTimeline, type TimelineInputs } from './deriveTimeline';
import type { EventRow, FeatureRow, StageChangeRow } from './types';

// Bogota wall-clock time (UTC-5, no DST), as in the other engine tests.
const TZ = 'America/Bogota';
const DAY = '2026-12-10';
const REPO = '/Users/steven/Projects/teseo';

function at(clock: string): string {
  return new Date(`${DAY}T${clock}:00-05:00`).toISOString();
}

let n = 0;
type Step = [string, string, Partial<EventRow>?];
/** Events for one session on `feat/one`: [['09:00', 'prompt_submitted', { detail }], ...]. */
function session(id: string, steps: Step[], base: Partial<EventRow> = {}): EventRow[] {
  return steps.map(([clock, kind, extra]) => ({
    id: `e${String(++n).padStart(4, '0')}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch: 'feat/one',
    occurred_at: at(clock),
    tool: 'claude-code',
    ...base,
    ...extra,
  }));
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

function inputs(events: EventRow[], extra: Partial<TimelineInputs> = {}): TimelineInputs {
  return { events, features: [f1], stageChanges: [], testingSessions: [], overrides: [], ...extra };
}

function runs(events: EventRow[], now: string, extra: Partial<TimelineInputs> = {}): AgentRun[] {
  return deriveAgentRuns(inputs(events, extra), at(now));
}

function only(events: EventRow[], now: string): AgentRun {
  const all = runs(events, now);
  expect(all).toHaveLength(1);
  return all[0];
}

const state = (r: AgentRun) => [r.state, r.outcome, r.detail];

describe('deriveAgentRuns live state', () => {
  it('is working after a prompt and still working 20 quiet minutes later', () => {
    const r = only(session('s', [['09:00', 'session_start'], ['09:01', 'prompt_submitted']]), '09:21');
    expect(state(r)).toEqual(['working', null, null]);
    expect(r.stateSince).toBe(at('09:01'));
    expect(r.featureId).toBe('f1');
    expect(r.projectId).toBe('p');
    expect(r.tool).toBe('claude-code');
  });

  it('counts git markers, task events and cwd changes as working', () => {
    for (const kind of ['git_commit', 'git_push', 'pr_created', 'task_created', 'task_completed', 'cwd_changed']) {
      const r = only(session(`s-${kind}`, [['09:00', 'agent_stopped'], ['09:05', kind]]), '09:06');
      expect([kind, r.state]).toEqual([kind, 'working']);
    }
  });

  it('needs you after a permission prompt, with the notification type as detail', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:04', 'needs_input', { detail: 'permission_prompt' }],
      ]),
      '09:10',
    );
    expect(state(r)).toEqual(['needs_you', null, 'permission_prompt']);
    expect(r.stateSince).toBe(at('09:04'));
  });

  it('treats idle_prompt as a finished turn and keeps when the turn finished', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:04', 'agent_stopped'],
        ['09:05', 'needs_input', { detail: 'idle_prompt' }],
      ]),
      '09:10',
    );
    expect(state(r)).toEqual(['finished_turn', null, null]);
    expect(r.stateSince).toBe(at('09:04'));
  });

  it('stays working after a Stop with background tasks in flight', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:04', 'agent_stopped', { in_flight: 2 }],
      ]),
      '09:10',
    );
    expect(r.state).toBe('working');
    expect(r.stateSince).toBe(at('09:00'));
    expect(r.inFlight).toBe(2);
  });

  it('finishes the turn once a later Stop has nothing in flight', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:04', 'agent_stopped', { in_flight: 1 }],
        ['09:09', 'agent_stopped', { in_flight: 0 }],
      ]),
      '09:10',
    );
    expect(r.state).toBe('finished_turn');
    expect(r.inFlight).toBe(0);
  });

  it('fails with the error type', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:03', 'agent_failed', { detail: 'rate_limit' }],
      ]),
      '09:10',
    );
    expect(state(r)).toEqual(['failed', null, 'rate_limit']);
  });

  it('records a Codex interrupt as interrupted', () => {
    const r = only(
      session(
        'codex-1',
        [
          ['09:00', 'prompt_submitted'],
          ['09:02', 'agent_interrupted', { detail: 'user' }],
        ],
        { tool: 'codex', model: 'gpt-5.5' },
      ),
      '09:10',
    );
    expect(state(r)).toEqual(['interrupted', null, 'user']);
    expect(r.tool).toBe('codex');
    expect(r.model).toBe('gpt-5.5');
  });

  it('waits for a first prompt after session_start as a finished turn', () => {
    expect(only(session('s', [['09:00', 'session_start']]), '09:05').state).toBe('finished_turn');
  });
});

describe('deriveAgentRuns outcomes', () => {
  it('completes when the session ends after a finished turn', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:10', 'agent_stopped'],
        ['09:12', 'session_end', { detail: 'logout' }],
      ]),
      '09:30',
    );
    expect(state(r)).toEqual(['closed', 'completed', null]);
    expect(r.endedAt).toBe(at('09:12'));
    expect(r.stateSince).toBe(at('09:12'));
  });

  it('keeps failed and interrupted as outcomes, with their detail', () => {
    const failed = only(
      session('a', [
        ['09:00', 'prompt_submitted'],
        ['09:05', 'agent_failed', { detail: 'billing_error' }],
        ['09:06', 'session_end'],
      ]),
      '09:30',
    );
    expect(state(failed)).toEqual(['closed', 'failed', 'billing_error']);
    const interrupted = only(
      session('b', [
        ['09:00', 'prompt_submitted'],
        ['09:05', 'agent_interrupted'],
        ['09:06', 'session_end'],
      ]),
      '09:30',
    );
    expect(state(interrupted)).toEqual(['closed', 'interrupted', null]);
  });

  it('abandons a run left needing Steven when it ends', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:05', 'needs_input', { detail: 'permission_prompt' }],
        ['09:30', 'session_end'],
      ]),
      '10:00',
    );
    expect(r.outcome).toBe('abandoned');
  });

  it('abandons a working run after 30 silent minutes, closed at its last event', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:10', 'agent_active'],
    ]);
    expect(only(events, '09:39').state).toBe('working');
    const r = only(events, '09:40');
    expect(state(r)).toEqual(['closed', 'abandoned', null]);
    expect(r.endedAt).toBe(at('09:10'));
  });

  it('closes any run after 180 silent minutes with the outcome of its last state', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:10', 'agent_stopped'],
    ]);
    expect(only(events, '12:09').state).toBe('finished_turn');
    expect(state(only(events, '12:10'))).toEqual(['closed', 'completed', null]);
  });

  it('reopens a closed run when the session resumes', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:10', 'agent_stopped'],
        ['09:11', 'session_end'],
        ['10:00', 'session_start', { detail: 'resume' }],
        ['10:01', 'prompt_submitted'],
      ]),
      '10:05',
    );
    expect([r.state, r.outcome, r.endedAt]).toEqual(['working', null, null]);
    expect(r.stateSince).toBe(at('10:01'));
  });

  it('ignores events after now', () => {
    const r = only(session('s', [['09:00', 'prompt_submitted'], ['09:20', 'agent_stopped']]), '09:10');
    expect(r.state).toBe('working');
  });
});

describe('deriveAgentRuns subagents', () => {
  const sub = (agent_id: string, agent_type = 'Explore') => ({ agent_id, agent_type });

  it('nests subagents under their main run and keeps the main run working while one runs', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:01', 'subagent_started', sub('a1')],
      ['09:02', 'subagent_started', sub('a2', 'test-runner')],
      ['09:03', 'agent_stopped'],
      ['09:05', 'agent_active', sub('a1')],
      ['09:08', 'subagent_stopped', sub('a2', 'test-runner')],
    ]);
    const r = only(events, '09:10');
    expect(r.state).toBe('working');
    expect(r.subagents.map((s) => [s.key, s.agentType, s.state, s.outcome])).toEqual([
      ['s/a1', 'Explore', 'working', null],
      ['s/a2', 'test-runner', 'closed', 'completed'],
    ]);
    expect(r.subagents[1].endedAt).toBe(at('09:08'));
    expect(r.subagents[0].featureId).toBe('f1');
    expect(r.lastEventAt).toBe(at('09:03'));
  });

  it('finishes the main turn when its last subagent stops', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:01', 'subagent_started', sub('a1')],
      ['09:03', 'agent_stopped'],
      ['09:20', 'subagent_stopped', sub('a1')],
    ]);
    const r = only(events, '09:25');
    expect(r.state).toBe('finished_turn');
    expect(r.stateSince).toBe(at('09:20'));
  });

  it('closes open subagents with their parent', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:01', 'subagent_started', sub('a1')],
      ['09:02', 'session_end'],
    ]);
    const r = only(events, '09:10');
    expect(state(r)).toEqual(['closed', 'abandoned', null]);
    expect([r.subagents[0].state, r.subagents[0].outcome]).toEqual(['closed', 'abandoned']);
  });

  it('abandons a silent subagent after 30 minutes, which lets the main run finish', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:01', 'subagent_started', sub('a1')],
      ['09:02', 'agent_stopped'],
      ['09:20', 'agent_active', sub('a2')],
      ['09:21', 'subagent_stopped', sub('a2')],
    ]);
    const r = only(events, '09:40');
    expect(r.subagents[0].outcome).toBe('abandoned');
    expect(r.state).toBe('finished_turn');
  });

  it('keeps a main run working for subagent events without an agent id (before V2.1)', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:01', 'subagent_started'],
      ['09:02', 'agent_stopped'],
    ]);
    const r = only(events, '09:10');
    expect(r.state).toBe('working');
    expect(r.subagents).toEqual([]);
  });

  it('tracks the agent task list by task id', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted'],
        ['09:01', 'task_created', { detail: 't1', label: 'Write the migration' }],
        ['09:02', 'task_created', { detail: 't2', label: 'Add tests' }],
        ['09:05', 'task_completed', { detail: 't1', label: 'Write the migration' }],
      ]),
      '09:06',
    );
    expect(r.tasks).toEqual([
      { id: 't1', label: 'Write the migration', done: true },
      { id: 't2', label: 'Add tests', done: false },
    ]);
  });

  it('takes branch, worktree and machine from the latest events', () => {
    const r = only(
      session('s', [
        ['09:00', 'prompt_submitted', { machine: 'old-host' }],
        ['09:05', 'agent_active', { worktree_path: '/wt/one', machine: 'cachy', machine_id: 'm1' }],
      ]),
      '09:06',
    );
    expect([r.branch, r.worktreePath, r.machine, r.machineId]).toEqual(['feat/one', '/wt/one', 'cachy', 'm1']);
  });

  it('orders main runs by latest activity', () => {
    const all = runs(
      [...session('old', [['09:00', 'prompt_submitted']]), ...session('new', [['09:05', 'prompt_submitted']])],
      '09:10',
    );
    expect(all.map((r) => r.key)).toEqual(['new', 'old']);
  });
});

describe('waitingOnYou', () => {
  const needs = (id: string, clock: string, extra: Partial<EventRow> = {}) =>
    session(id, [
      ['08:00', 'prompt_submitted', extra],
      [clock, 'needs_input', { detail: 'permission_prompt', ...extra }],
    ]);

  it('lists agents that need Steven, newest first, then features in Testing', () => {
    const testingFeature: FeatureRow = { ...f1, id: 'ft', stage: 'testing', branch: 'feat/t', stage_changed_at: at('07:00') };
    const change: StageChangeRow = { feature_id: 'ft', from_stage: 'orchestrating', to_stage: 'testing', changed_at: at('08:30') };
    const events = [
      ...needs('a', '09:00'),
      ...needs('b', '09:05', { branch: 'main' }),
      ...session('c', [['09:00', 'prompt_submitted']]),
    ];
    const ins = inputs(events, { features: [f1, testingFeature], stageChanges: [change] });
    const items = waitingOnYou(deriveAgentRuns(ins, at('09:10')), ins, at('09:10'));
    expect(items).toEqual([
      { kind: 'agent', runKey: 'b', featureId: null, projectId: null, since: at('09:05'), detail: 'permission_prompt' },
      { kind: 'agent', runKey: 'a', featureId: 'f1', projectId: 'p', since: at('09:00'), detail: 'permission_prompt' },
      { kind: 'testing', featureId: 'ft', since: at('08:30') },
    ]);
  });

  it('drops an agent once its feature was opened after it began waiting', () => {
    const events = needs('a', '09:00');
    const opened = inputs(events, { featureViews: [{ id: 'f1', seen_at: at('09:01') }] });
    expect(waitingOnYou(deriveAgentRuns(opened, at('09:10')), opened, at('09:10'))).toEqual([]);
    const before = inputs(events, { featureViews: [{ id: 'f1', seen_at: at('08:59') }] });
    expect(waitingOnYou(deriveAgentRuns(before, at('09:10')), before, at('09:10'))).toHaveLength(1);
  });
});

describe('agentMetrics', () => {
  it('counts runs by outcome, subagents by type and agent wait per project', () => {
    const events = [
      ...session('done', [
        ['09:00', 'prompt_submitted'],
        ['09:01', 'subagent_started', { agent_id: 'x', agent_type: 'Explore' }],
        ['09:11', 'subagent_stopped', { agent_id: 'x', agent_type: 'Explore' }],
        ['09:20', 'agent_stopped'],
        ['09:50', 'prompt_submitted'],
        ['10:00', 'agent_stopped'],
        ['10:05', 'session_end'],
      ]),
      ...session('fail', [
        ['11:00', 'prompt_submitted'],
        ['11:10', 'agent_failed', { detail: 'server_error' }],
        ['11:15', 'session_end'],
      ]),
      ...session('live', [['12:00', 'prompt_submitted']]),
    ];
    const m = agentMetrics([DAY], inputs(events), { timeZone: TZ, now: at('12:10') });
    expect(m.runsByOutcome).toEqual({ completed: 1, failed: 1, interrupted: 0, abandoned: 0 });
    expect(m.subagentsByType).toEqual([{ agentType: 'Explore', runs: 1, runMs: 10 * 60_000 }]);
    // 09:20-09:50, 10:00-10:05 and 11:10-11:15, all in project p.
    expect(m.agentWaitByProject).toEqual([{ projectId: 'p', waitMs: 40 * 60_000 }]);
  });
});

describe('deriveTimeline with v2 kinds', () => {
  const run = (events: EventRow[], now: string) =>
    deriveTimeline(DAY, inputs(events), { timeZone: TZ, now: at(now) }).map(
      (s) => `${new Date(Date.parse(s.start) - 5 * 3_600_000).toISOString().slice(11, 16)} ${s.state}`,
    );

  it('ends working time at agent_failed and agent_interrupted like agent_stopped', () => {
    for (const kind of ['agent_failed', 'agent_interrupted']) {
      expect(run(session(kind, [['09:00', 'prompt_submitted'], ['09:30', kind]]), '09:40')).toEqual([
        '09:00 waiting',
        '09:30 steering',
      ]);
    }
  });

  it('keeps working through git markers and task events, and after a Stop with work in flight', () => {
    const events = session('s', [
      ['09:00', 'prompt_submitted'],
      ['09:30', 'git_commit'],
      ['09:31', 'task_completed', { detail: 't1', label: 'x' }],
      ['09:32', 'agent_stopped', { in_flight: 1 }],
    ]);
    expect(run(events, '09:40')).toEqual(['09:00 waiting']);
  });
});
