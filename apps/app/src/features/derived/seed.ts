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
      await tx.execute(`INSERT INTO projects (id, name, repo_name, created_at) VALUES (?, ?, ?, ?)`, [
        project.id,
        SYNTHETIC.project,
        SYNTHETIC.repoName,
        new Date().toISOString(),
      ]);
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
          `INSERT INTO agent_events (id, tool, kind, session_id, repo_path, branch, machine, occurred_at)
           VALUES (uuid(), 'claude-code', ?, ?, ?, ?, ?, ?)`,
          [e.kind, e.session_id, SYNTHETIC.repoPath, e.branch, SYNTHETIC.machine, e.occurred_at],
        );
      }
    }
  });
}

/** Removes every synthetic row and the overrides made on them. Real data is untouched. */
export async function clearSynthetic() {
  await db.writeTransaction(async (tx) => {
    const project = await tx.getOptional<{ id: string }>(`SELECT id FROM projects WHERE repo_name = ?`, [
      SYNTHETIC.repoName,
    ]);
    await tx.execute(`DELETE FROM agent_events WHERE machine = ?`, [SYNTHETIC.machine]);
    await tx.execute(`DELETE FROM timeline_overrides WHERE session_id LIKE 'synthetic-%'`);
    if (!project) return;
    const inProject = `SELECT id FROM features WHERE project_id = ?`;
    await tx.execute(`DELETE FROM timeline_overrides WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM testing_sessions WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM feature_stage_changes WHERE feature_id IN (${inProject})`, [project.id]);
    await tx.execute(`DELETE FROM features WHERE project_id = ?`, [project.id]);
    await tx.execute(`DELETE FROM projects WHERE id = ?`, [project.id]);
  });
}

/** Whether any synthetic rows exist, for showing the clear button. */
export const HAS_SYNTHETIC_SQL = `SELECT EXISTS (SELECT 1 FROM projects WHERE repo_name = '${SYNTHETIC.repoName}') AS has`;
