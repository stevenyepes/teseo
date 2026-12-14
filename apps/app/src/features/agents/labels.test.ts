import { describe, expect, it } from '@jest/globals';

import { detailLabel, formatMinutes, needsYouTitle, outcomeLabel, whereLabel, worktreeName } from './labels';
import type { AgentRun } from './runs';

const run = (over: Partial<AgentRun>): AgentRun => ({
  key: 's1',
  sessionId: 's1',
  agentId: null,
  agentType: null,
  tool: 'claude-code',
  model: null,
  machineId: null,
  machine: null,
  featureId: null,
  projectId: null,
  branch: 'feat/x',
  worktreePath: null,
  startedAt: '2026-12-14T10:00:00Z',
  lastEventAt: '2026-12-14T10:10:00Z',
  endedAt: null,
  state: 'working',
  stateSince: '2026-12-14T10:00:00Z',
  outcome: null,
  detail: null,
  inFlight: 0,
  tasks: [],
  subagents: [],
  tokens: null,
  ...over,
});

describe('agent labels', () => {
  it('formats minutes and hours', () => {
    expect(formatMinutes(4 * 60_000)).toBe('4m');
    expect(formatMinutes(72 * 60_000)).toBe('1h 12m');
    expect(formatMinutes(120 * 60_000)).toBe('2h');
  });

  it('puts hook detail codes in words, keeping unknown ones readable', () => {
    expect(detailLabel('rate_limit')).toBe('rate limit');
    expect(detailLabel('permission_prompt')).toBe('asks permission for a tool');
    expect(detailLabel('brand_new_code')).toBe('brand new code');
    expect(detailLabel(null)).toBeNull();
  });

  it('says why a run failed or was interrupted', () => {
    expect(outcomeLabel(run({ state: 'closed', outcome: 'failed', detail: 'rate_limit' }))).toBe('failed (rate limit)');
    expect(outcomeLabel(run({ state: 'closed', outcome: 'completed', detail: 'idle_prompt' }))).toBe('completed');
    expect(outcomeLabel(run({ state: 'finished_turn' }))).toBe('finished turn');
  });

  it('names the worktree over the branch', () => {
    expect(worktreeName('/r/.claude/worktrees/idea-inbox-tests/')).toBe('idea-inbox-tests');
    expect(whereLabel(run({ worktreePath: 'C:\\r\\wt\\fix-sync' }))).toBe('worktree fix-sync');
    expect(whereLabel(run({}))).toBe('feat/x');
  });

  it('titles a waiting agent by what it asks', () => {
    expect(needsYouTitle('codex', 'permission')).toBe('Codex asks approval for a tool');
    expect(needsYouTitle('claude-code', null)).toBe('Claude Code needs you');
  });
});
