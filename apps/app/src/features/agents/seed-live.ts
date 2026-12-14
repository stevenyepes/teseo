import { db } from '@/db/database';
import { SYNTHETIC } from '@/features/derived/synthetic';

/**
 * Development only: live agent runs around the current time in the "Synthetic (dev)"
 * project, so the Agents tab, Waiting on you and Feature detail runs can be seen without
 * real hooks. Rows carry the synthetic labels, so "Clear synthetic data" removes them.
 */
export async function seedLiveAgents(now = Date.now()) {
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  await db.writeTransaction(async (tx) => {
    let project = await tx.getOptional<{ id: string }>(`SELECT id FROM projects WHERE repo_name = ?`, [SYNTHETIC.repoName]);
    if (!project) {
      project = await tx.get<{ id: string }>('SELECT uuid() AS id');
      await tx.execute(
        `INSERT INTO projects (id, name, repo_name, repo_key, auto_created, hidden, created_at) VALUES (?, ?, ?, ?, 1, 0, ?)`,
        [project.id, SYNTHETIC.project, SYNTHETIC.repoName, SYNTHETIC.repoKey, at(-600)],
      );
    }
    const stamp = String(now);
    const feature = async (title: string, slug: string, stage: string, branch: string, changedMin: number) => {
      const { id } = await tx.get<{ id: string }>('SELECT uuid() AS id');
      await tx.execute(
        `INSERT INTO features (id, project_id, title, slug, stage, created_at, stage_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, project!.id, title, `synthetic-live-${slug}-${stamp}`, stage, at(-300), at(changedMin)],
      );
      await tx.execute(
        `INSERT INTO feature_branches (id, feature_id, project_id, branch, origin, created_at) VALUES (uuid(), ?, ?, ?, 'manual', ?)`,
        [id, project!.id, branch, at(-300)],
      );
      return id;
    };
    await feature('Idea inbox', 'inbox', 'orchestrating', 'feat/idea-inbox', -180);
    await feature('Sync race', 'sync', 'orchestrating', 'fix/sync-race', -120);
    await feature('Week verdict', 'week', 'testing', 'feat/week-verdict', -38);

    type E = [min: number, kind: string, extra?: { detail?: string; label?: string; agent_id?: string; agent_type?: string; in_flight?: number }];
    const session = async (name: string, tool: string, branch: string, worktree: string | null, events: E[]) => {
      for (const [min, kind, extra = {}] of events) {
        await tx.execute(
          `INSERT INTO agent_events (id, tool, kind, session_id, repo_path, repo_key, worktree_path, branch, machine, model,
             detail, label, agent_id, agent_type, in_flight, occurred_at)
           VALUES (uuid(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            tool, kind, `synthetic-live-${name}-${stamp}`, SYNTHETIC.repoPath, SYNTHETIC.repoKey,
            worktree ? `${SYNTHETIC.repoPath}/.claude/worktrees/${worktree}` : null, branch, SYNTHETIC.machine,
            tool === 'codex' ? 'gpt-5.5-codex' : 'claude-opus-5-5',
            extra.detail ?? null, extra.label ?? null, extra.agent_id ?? null, extra.agent_type ?? null, extra.in_flight ?? null,
            at(min),
          ],
        );
      }
    };
    await session('sync', 'codex', 'fix/sync-race', 'sync-race', [
      [-20, 'session_start'],
      [-19, 'prompt_submitted'],
      [-4, 'needs_input', { detail: 'permission' }],
    ]);
    await session('inbox', 'claude-code', 'feat/idea-inbox', null, [
      [-13, 'session_start'],
      [-12, 'prompt_submitted'],
      [-11, 'task_created', { detail: '1', label: 'Inbox list screen' }],
      [-10.9, 'task_created', { detail: '2', label: 'Capture from share sheet' }],
      [-10.8, 'task_created', { detail: '3', label: 'Triage swipe actions' }],
      [-10.7, 'task_created', { detail: '4', label: 'Empty state copy' }],
      [-8, 'task_completed', { detail: '1', label: 'Inbox list screen' }],
      [-5, 'task_completed', { detail: '2', label: 'Capture from share sheet' }],
      [-2, 'subagent_started', { agent_id: 'explore', agent_type: 'Explore' }],
      [-1, 'subagent_started', { agent_id: 'tests', agent_type: 'test-runner' }],
      [-1, 'agent_stopped', { in_flight: 2 }],
    ]);
    await session('inbox-tests', 'codex', 'feat/idea-inbox', 'idea-inbox-tests', [
      [-3, 'session_start'],
      [-3, 'prompt_submitted'],
    ]);
    await session('brain', 'claude-code', 'main', null, [
      [-7, 'session_start'],
      [-6, 'prompt_submitted'],
      [-1, 'agent_active'],
    ]);
    await session('earlier', 'claude-code', 'feat/idea-inbox', null, [
      [-40, 'prompt_submitted'],
      [-18, 'agent_stopped', { in_flight: 0 }],
    ]);
    await session('done', 'claude-code', 'feat/idea-inbox', null, [
      [-150, 'prompt_submitted'],
      [-140, 'subagent_started', { agent_id: 'plan', agent_type: 'Plan' }],
      [-120, 'subagent_stopped', { agent_id: 'plan', agent_type: 'Plan' }],
      [-96, 'agent_stopped'],
      [-95, 'session_end'],
    ]);
    await session('failed', 'codex', 'fix/sync-race', 'sync-race', [
      [-110, 'prompt_submitted'],
      [-89, 'agent_failed', { detail: 'rate_limit' }],
      [-88, 'session_end'],
    ]);
    await session('stopped', 'claude-code', 'feat/idea-inbox', null, [
      [-80, 'prompt_submitted'],
      [-72, 'agent_interrupted', { detail: 'user' }],
      [-70, 'session_end'],
    ]);
  });
}
