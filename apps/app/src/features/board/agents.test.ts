import { describe, expect, it } from '@jest/globals';

import type { AgentRun } from '@/features/agents/runs';

import { agentLine, byAgentAttention, formatSince, summarizeRuns, toolLabel } from './agents';

const run = (over: Partial<AgentRun>): AgentRun => ({
  key: 's1',
  sessionId: 's1',
  agentId: null,
  agentType: null,
  tool: 'claude-code',
  model: null,
  machineId: null,
  machine: null,
  featureId: 'f1',
  projectId: 'p1',
  branch: 'feat/x',
  worktreePath: null,
  startedAt: '2026-12-10T09:00:00Z',
  lastEventAt: '2026-12-10T10:00:00Z',
  endedAt: null,
  state: 'working',
  stateSince: '2026-12-10T10:00:00Z',
  outcome: null,
  detail: null,
  inFlight: 0,
  tasks: [],
  subagents: [],
  tokens: null,
  ...over,
});

describe('summarizeRuns', () => {
  it('marks a feature whose agent needs input as needing you', () => {
    const status = summarizeRuns([run({ state: 'needs_you' })]).get('f1');
    expect(status).toEqual({
      needsYou: true,
      stopped: true,
      working: 0,
      tool: 'claude-code',
      since: '2026-12-10T10:00:00Z',
    });
  });

  it('shows a finished turn as stopped, not as needing you', () => {
    expect(summarizeRuns([run({ state: 'finished_turn' })]).get('f1')).toMatchObject({ needsYou: false, stopped: true });
  });

  it('counts working runs and keeps a wait in the lead', () => {
    const status = summarizeRuns([
      run({ key: 's1', stateSince: '2026-12-10T10:05:00Z' }),
      run({ key: 's2', tool: 'codex', state: 'needs_you', stateSince: '2026-12-10T10:01:00Z' }),
      run({ key: 's3', stateSince: '2026-12-10T10:09:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: true, working: 2, tool: 'codex', since: '2026-12-10T10:01:00Z' });
  });

  it('names the latest working run when every agent is working', () => {
    const status = summarizeRuns([
      run({ key: 's1', stateSince: '2026-12-10T10:00:00Z' }),
      run({ key: 's2', tool: 'codex', stateSince: '2026-12-10T10:20:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: false, working: 2, tool: 'codex' });
  });

  it('clears needs you once the feature was opened after the wait began', () => {
    const seen = new Map([['f1', '2026-12-10T10:02:00Z']]);
    expect(summarizeRuns([run({ state: 'needs_you' })], seen).get('f1')).toMatchObject({
      needsYou: false,
      stopped: true,
    });
  });

  it('lights again when an agent starts waiting after the visit', () => {
    const seen = new Map([['f1', '2026-12-10T10:02:00Z']]);
    const status = summarizeRuns(
      [
        run({ key: 's1', state: 'needs_you', stateSince: '2026-12-10T10:00:00Z' }),
        run({ key: 's2', tool: 'codex', state: 'needs_you', stateSince: '2026-12-10T10:05:00Z' }),
      ],
      seen,
    ).get('f1');
    expect(status).toMatchObject({ needsYou: true, tool: 'codex', since: '2026-12-10T10:05:00Z' });
  });

  it('leaves out closed and unassigned runs', () => {
    const map = summarizeRuns([run({ state: 'closed', outcome: 'completed' }), run({ featureId: null })]);
    expect(map.size).toBe(0);
  });
});

describe('agentLine', () => {
  const now = Date.parse('2026-12-10T10:04:30Z');

  it('says how long ago an agent stopped', () => {
    expect(agentLine({ needsYou: false, stopped: true, working: 0, tool: 'claude-code', since: '2026-12-10T10:00:00Z' }, now)).toBe(
      'Claude Code · stopped 4 min ago',
    );
  });

  it('says how long an agent has needed you', () => {
    expect(agentLine({ needsYou: true, stopped: true, working: 0, tool: 'codex', since: '2026-12-10T10:00:00Z' }, now)).toBe(
      'Codex · needs you 4 min',
    );
  });

  it('says how long an agent has been working', () => {
    expect(agentLine({ needsYou: false, stopped: false, working: 1, tool: 'codex', since: '2026-12-10T10:04:00Z' }, now)).toBe(
      'Codex · working now',
    );
  });
});

describe('agentLine with several agents', () => {
  it('counts the agents instead of naming one', () => {
    const now = Date.parse('2026-12-10T10:09:00Z');
    expect(agentLine({ needsYou: false, stopped: false, working: 2, tool: 'codex', since: '2026-12-10T10:00:00Z' }, now)).toBe(
      '2 agents · working 9 min',
    );
  });
});

describe('byAgentAttention', () => {
  it('puts needs you first and working agents next, keeping order otherwise', () => {
    const agents = summarizeRuns([
      run({ featureId: 'b' }),
      run({ featureId: 'd', key: 's2', state: 'needs_you' }),
    ]);
    const ids = byAgentAttention(['a', 'b', 'c', 'd'].map((id) => ({ id })), agents).map((f) => f.id);
    expect(ids).toEqual(['d', 'b', 'a', 'c']);
  });
});

describe('formatSince', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('uses minutes under an hour, hours after', () => {
    expect(formatSince('2026-12-10T11:59:40Z', now)).toBe('just now');
    expect(formatSince('2026-12-10T11:42:00Z', now)).toBe('18 min');
    expect(formatSince('2026-12-10T09:30:00Z', now)).toBe('2 h');
  });
});

describe('toolLabel', () => {
  it('names known tools and falls back to Agent', () => {
    expect(toolLabel('codex')).toBe('Codex');
    expect(toolLabel(null)).toBe('Agent');
    expect(toolLabel('cursor')).toBe('Agent');
  });
});
