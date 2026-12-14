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
    const week = await feature('Week verdict', 'week', 'testing', 'feat/week-verdict', -38);

    // V2.14: pull requests on those branches, with the history GitHub would give.
    const pr = async (n: number, title: string, branch: string, state: string, draft: boolean, events: [number, string][]) => {
      const { id } = await tx.get<{ id: string }>('SELECT uuid() AS id');
      const merged = events.find(([, k]) => k === 'merged');
      await tx.execute(
        `INSERT INTO pull_requests (id, project_id, provider, number, url, title, head_branch, base_branch, author, state,
           is_draft, created_at, updated_at, merged_at, polled_at)
         VALUES (?, ?, 'github', ?, ?, ?, ?, 'main', 'stevenyepes', ?, ?, ?, ?, ?, ?)`,
        [
          id, project!.id, n, `https://github.com/synthetic/synthetic-repo/pull/${n}`, title, branch, state, draft ? 1 : 0,
          at(events[0][0]), at(events.at(-1)![0]), merged ? at(merged[0]) : null, at(0),
        ],
      );
      for (const [min, kind] of events) {
        await tx.execute(`INSERT INTO pr_events (id, pull_request_id, kind, actor, occurred_at) VALUES (uuid(), ?, ?, NULL, ?)`, [
          id, kind, at(min),
        ]);
      }
      return id;
    };
    await pr(31, 'Add idea inbox', 'feat/idea-inbox', 'open', false, [
      [-60, 'opened'],
      [-35, 'ready'],
      [-22, 'checks_passed'],
    ]);
    await pr(33, 'Fix sync race on reconnect', 'fix/sync-race', 'open', true, [[-50, 'opened']]);
    const weekPr = await pr(30, 'Week verdict from levels', 'feat/week-verdict', 'merged', false, [
      [-200, 'opened'],
      [-190, 'checks_passed'],
      [-130, 'approved'],
      [-45, 'merged'],
    ]);
    await tx.execute(
      `INSERT INTO review_sessions (id, feature_id, pull_request_id, started_at, ended_at) VALUES (uuid(), ?, ?, ?, ?)`,
      [week, weekPr, at(-150), at(-131)],
    );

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

    // V2.17: token rows as `teseo sync` writes them (numbers only), per session, agent and model.
    type T = [name: string, agent: string | null, tool: string, model: string, min: number, i: number, o: number, cr: number, cw: number];
    const rows: T[] = [
      ['inbox', null, 'claude-code', 'claude-opus-5-5', -2, 6_200, 3_100, 24_800, 2_400],
      ['inbox', 'explore', 'claude-code', 'claude-haiku-5-5', -1, 3_400, 900, 6_100, 0],
      ['inbox', 'tests', 'claude-code', 'claude-sonnet-5-5', -1, 1_800, 600, 2_200, 0],
      ['inbox-tests', null, 'codex', 'gpt-5.5-codex', -2, 4_100, 1_200, 3_900, 0],
      ['sync', null, 'codex', 'gpt-5.5', -5, 7_800, 2_900, 15_200, 0],
      ['earlier', null, 'claude-code', 'claude-opus-5-5', -18, 9_400, 4_200, 41_000, 3_100],
      ['done', null, 'claude-code', 'claude-opus-5-5', -96, 14_100, 8_800, 66_000, 4_900],
      ['done', 'plan', 'claude-code', 'claude-opus-5-5', -120, 4_200, 2_100, 9_300, 800],
      ['failed', null, 'codex', 'gpt-5.5', -89, 8_100, 3_300, 19_600, 0],
      ['stopped', null, 'claude-code', 'claude-opus-5-5', -72, 2_900, 1_100, 7_400, 900],
      ['brain', null, 'claude-code', 'claude-sonnet-5-5', -1, 2_200, 700, 5_400, 600],
    ];
    for (const [name, agent, tool, model, min, i, o, cr, cw] of rows) {
      await tx.execute(
        `INSERT INTO token_usage (id, tool, session_id, agent_id, model, occurred_at, requests,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
         VALUES (uuid(), ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        [tool, `synthetic-live-${name}-${stamp}`, agent, model, at(min), i, o, cr, cw],
      );
    }
  });
}
