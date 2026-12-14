import type { Transaction } from '@powersync/common';

import { db } from '@/db/database';
import { systemTimeZone } from '@/timeline/time';

import { SYNTHETIC, syntheticDay } from './synthetic';

/** Writes synthetic days (see synthetic.ts). Days that already have synthetic data are skipped. */
export async function seedSynthetic(days: { day: string; agents: number }[], timeZone = systemTimeZone()) {
  await db.writeTransaction(async (tx) => {
    let project = await tx.getOptional<{ id: string }>(`SELECT id FROM projects WHERE repo_name = ?`, [
      SYNTHETIC.repoName,
    ]);
    if (!project) {
      project = await tx.get<{ id: string }>('SELECT uuid() AS id');
      await tx.execute(
        `INSERT INTO projects (id, name, repo_name, repo_key, auto_created, hidden, created_at) VALUES (?, ?, ?, ?, 1, 0, ?)`,
        [project.id, SYNTHETIC.project, SYNTHETIC.repoName, SYNTHETIC.repoKey, new Date().toISOString()],
      );
    }

    for (const { day, agents } of days) {
      const seeded = await tx.getOptional(`SELECT id FROM features WHERE slug LIKE ? LIMIT 1`, [`synthetic-${day}-%`]);
      if (seeded) continue;
      const ids: string[] = [];
      for (let i = 0; i < agents; i++) ids.push((await tx.get<{ id: string }>('SELECT uuid() AS id')).id);
      const rows = syntheticDay(day, agents, timeZone, (n) => ids[n]);

      for (const f of rows.features) {
        await tx.execute(
          `INSERT INTO features (id, project_id, title, slug, stage, repo_path, branch, created_at, stage_changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [f.id, project.id, f.title, f.slug, f.stage, SYNTHETIC.repoPath, f.branch, f.created_at, f.stage_changed_at],
        );
      }
      for (const c of rows.stageChanges) {
        await tx.execute(
          `INSERT INTO feature_stage_changes (id, feature_id, from_stage, to_stage, changed_at) VALUES (uuid(), ?, ?, ?, ?)`,
          [c.feature_id, c.from_stage, c.to_stage, c.changed_at],
        );
      }
      for (const t of rows.testingSessions) {
        await tx.execute(
          `INSERT INTO testing_sessions (id, feature_id, started_at, ended_at) VALUES (uuid(), ?, ?, ?)`,
          [t.feature_id, t.started_at, t.ended_at],
        );
      }
      for (const e of rows.events) {
        await tx.execute(
          `INSERT INTO agent_events (id, tool, kind, session_id, repo_path, repo_key, branch, machine, occurred_at)
           VALUES (uuid(), 'claude-code', ?, ?, ?, ?, ?, ?, ?)`,
          [e.kind, e.session_id, SYNTHETIC.repoPath, SYNTHETIC.repoKey, e.branch, SYNTHETIC.machine, e.occurred_at],
        );
      }
      await seedAutoFeature(tx, project.id, day, rows.events.at(-1)?.occurred_at ?? new Date().toISOString());
    }
  });
}

/**
 * V2.5: an Orchestrating feature as `teseo sync` creates it from a branch (still named
 * after the branch, so the board shows "Name me"), its branch link, and a short agent
 * session in a worktree on that branch.
 */
async function seedAutoFeature(tx: Transaction, projectId: string, day: string, endedAt: string) {
  const branch = SYNTHETIC.autoBranch(day);
  const { id } = await tx.get<{ id: string }>('SELECT uuid() AS id');
  const start = Date.parse(endedAt) - 60 * 60_000;
  const at = (minute: number) => new Date(start + minute * 60_000).toISOString();
  await tx.execute(
    `INSERT INTO features (id, project_id, title, slug, stage, origin, title_generated, created_at, stage_changed_at)
     VALUES (?, ?, ?, ?, 'orchestrating', 'auto_branch', 1, ?, ?)`,
    [id, projectId, `Synthetic ${day} auto`, `synthetic-${day}-auto`, at(0), at(0)],
  );
  await tx.execute(
    `INSERT INTO feature_stage_changes (id, feature_id, from_stage, to_stage, changed_at) VALUES (uuid(), ?, NULL, 'orchestrating', ?)`,
    [id, at(0)],
  );
  await tx.execute(
    `INSERT INTO feature_branches (id, feature_id, project_id, branch, origin, created_at) VALUES (uuid(), ?, ?, ?, 'auto_branch', ?)`,
    [id, projectId, branch, at(0)],
  );
  const session = `synthetic-${day}-auto`;
  for (const [minute, kind] of [
    [1, 'session_start'],
    [2, 'prompt_submitted'],
    [25, 'agent_stopped'],
    [30, 'session_end'],
  ] as const) {
    await tx.execute(
      `INSERT INTO agent_events (id, tool, kind, session_id, repo_path, repo_key, worktree_path, branch, machine, occurred_at)
       VALUES (uuid(), 'claude-code', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kind, session, SYNTHETIC.repoPath, SYNTHETIC.repoKey, SYNTHETIC.worktreePath(day), branch, SYNTHETIC.machine, at(minute)],
    );
  }
}

/** Removes every synthetic row and the overrides made on them. Real data is untouched. */
export async function clearSynthetic() {
  await db.writeTransaction(async (tx) => {
    const project = await tx.getOptional<{ id: string }>(`SELECT id FROM projects WHERE repo_name = ?`, [
      SYNTHETIC.repoName,
    ]);
    await tx.execute(`DELETE FROM agent_events WHERE machine = ?`, [SYNTHETIC.machine]);
    await tx.execute(`DELETE FROM timeline_overrides WHERE session_id LIKE 'synthetic-%'`);
    await tx.execute(`DELETE FROM token_usage WHERE session_id LIKE 'synthetic-%'`);
    if (!project) return;
    const inProject = `SELECT id FROM features WHERE project_id = ?`;
    await tx.execute(`DELETE FROM timeline_overrides WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM testing_sessions WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM feature_stage_changes WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM review_sessions WHERE feature_id IN (${inProject})`, [project.id]);
    const prs = `SELECT id FROM pull_requests WHERE project_id = ?`;
    await tx.execute(`DELETE FROM pr_events WHERE pull_request_id IN (${prs})`, [project.id]);
    await tx.execute(`DELETE FROM pull_requests WHERE project_id = ?`, [project.id]);
    await tx.execute(`DELETE FROM feature_branches WHERE project_id = ?`, [project.id]);
    await tx.execute(`DELETE FROM features WHERE project_id = ?`, [project.id]);
    await tx.execute(`DELETE FROM projects WHERE id = ?`, [project.id]);
  });
}

/** Whether any synthetic rows exist, for showing the clear button. */
export const HAS_SYNTHETIC_SQL = `SELECT EXISTS (SELECT 1 FROM projects WHERE repo_name = '${SYNTHETIC.repoName}') AS has`;
