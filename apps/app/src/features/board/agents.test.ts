import { describe, expect, it } from '@jest/globals';

import {
  agentLine,
  type AgentSessionRow,
  byAgentAttention,
  formatSince,
  summarizeAgents,
  toolLabel,
} from './agents';

const row = (over: Partial<AgentSessionRow>): AgentSessionRow => ({
  feature_id: 'f1',
  session_id: 's1',
  tool: 'claude-code',
  kind: 'prompt_submitted',
  occurred_at: '2026-12-10T10:00:00Z',
  ...over,
});

describe('summarizeAgents', () => {
  it('marks a feature whose agent stopped as needing you', () => {
    const status = summarizeAgents([row({ kind: 'agent_stopped' })]).get('f1');
    expect(status).toEqual({
      needsYou: true,
      stopped: true,
      working: 0,
      tool: 'claude-code',
      since: '2026-12-10T10:00:00Z',
    });
  });

  it('treats a permission prompt as needing you too', () => {
    expect(summarizeAgents([row({ kind: 'needs_input' })]).get('f1')?.needsYou).toBe(true);
  });

  it('counts working sessions and keeps a stop in the lead', () => {
    const status = summarizeAgents([
      row({ session_id: 's1', kind: 'prompt_submitted', occurred_at: '2026-12-10T10:05:00Z' }),
      row({ session_id: 's2', tool: 'codex', kind: 'agent_stopped', occurred_at: '2026-12-10T10:01:00Z' }),
      row({ session_id: 's3', kind: 'prompt_submitted', occurred_at: '2026-12-10T10:09:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: true, working: 2, tool: 'codex', since: '2026-12-10T10:01:00Z' });
  });

  it('names the latest prompt when every agent is working', () => {
    const status = summarizeAgents([
      row({ session_id: 's1', occurred_at: '2026-12-10T10:00:00Z' }),
      row({ session_id: 's2', tool: 'codex', occurred_at: '2026-12-10T10:20:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: false, working: 2, tool: 'codex' });
  });

  it('clears needs you once the feature was opened after the stop', () => {
    const status = summarizeAgents([
      row({ kind: 'agent_stopped', seen_at: '2026-12-10T10:02:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: false, stopped: true, working: 0 });
  });

  it('lights again when an agent stops after the visit', () => {
    const status = summarizeAgents([
      row({ session_id: 's1', kind: 'agent_stopped', occurred_at: '2026-12-10T10:00:00Z', seen_at: '2026-12-10T10:02:00Z' }),
      row({ session_id: 's2', tool: 'codex', kind: 'needs_input', occurred_at: '2026-12-10T10:05:00Z', seen_at: '2026-12-10T10:02:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: true, tool: 'codex', since: '2026-12-10T10:05:00Z' });
  });

  it('names a working agent over a stop already seen', () => {
    const status = summarizeAgents([
      row({ session_id: 's1', kind: 'agent_stopped', occurred_at: '2026-12-10T10:08:00Z', seen_at: '2026-12-10T10:09:00Z' }),
      row({ session_id: 's2', tool: 'codex', occurred_at: '2026-12-10T10:01:00Z' }),
    ]).get('f1');
    expect(status).toMatchObject({ needsYou: false, stopped: true, working: 1, tool: 'codex' });
  });

  it('leaves out idle and ended sessions', () => {
    const map = summarizeAgents([row({ kind: 'session_start' }), row({ feature_id: 'f2', kind: 'session_end' })]);
    expect(map.size).toBe(0);
  });
});

describe('agentLine', () => {
  const now = Date.parse('2026-12-10T10:04:30Z');

  it('says how long ago an agent stopped', () => {
    expect(agentLine({ needsYou: true, stopped: true, working: 0, tool: 'claude-code', since: '2026-12-10T10:00:00Z' }, now)).toBe(
      'Claude Code · stopped 4 min ago',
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
    const agents = summarizeAgents([
      row({ feature_id: 'b', kind: 'prompt_submitted' }),
      row({ feature_id: 'd', session_id: 's2', kind: 'agent_stopped' }),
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
