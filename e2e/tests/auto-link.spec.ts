import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { Cli } from '../lib/cli';
import { AUTO_REPO_OWNER, resolveTarget, SESSION_PREFIX, TEST_PREFIX } from '../lib/target';
import { loadUsers, signedIn } from '../lib/users';

/**
 * Automatic linking (v2 phase 1) end to end: hook events from a repo Teseo has never
 * seen, in a worktree on a feature branch, go through `teseo sync`, which creates the
 * project, the feature and its branch link; the web app then shows the feature on the
 * board with its "Name me" pill. Events on `main` stay unassigned.
 */
const target = resolveTarget();
const run = randomUUID().slice(0, 8);
const repoName = `e2e-auto-${run}`;
const branch = `feat/auto-board-${run}`;
const repoKey = `github.com/${AUTO_REPO_OWNER}/${repoName}`;
let cli: Cli;

test.beforeAll(() => {
  cli = new Cli(repoName, 'main');
});

test.afterAll(() => {
  cli?.dispose();
});

test('a new repo and branch become a project and a feature on the board', async ({ page }) => {
  const user = loadUsers().a;
  const supabase = await signedIn(target, user);

  // A GitHub remote and a worktree for the feature branch, as a coding agent would make.
  const worktree = path.join(cli.home, `${repoName}-wt`);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: cli.repo, stdio: 'ignore' });
  git('remote', 'add', 'origin', `git@github.com:${AUTO_REPO_OWNER}/${repoName}.git`);
  git('worktree', 'add', '-q', '-b', branch, worktree);

  await test.step('login and name the machine', () => {
    cli.run(
      ['login', '--url', target.supabaseUrl, '--anon-key', target.anonKey, '--email', user.email, '--password-stdin'],
      { input: `${user.password}\n` },
    );
    expect(cli.run(['machine', `${TEST_PREFIX} machine ${run}`])).toContain(`${TEST_PREFIX} machine ${run}`);
  });

  const mainSession = `${SESSION_PREFIX}${randomUUID()}`;
  const branchSession = `${SESSION_PREFIX}${randomUUID()}`;
  await test.step('hooks on main and in the worktree, then sync', () => {
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: mainSession });
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: branchSession, cwd: worktree });
    cli.hook('claude-code', { hook_event_name: 'Notification', session_id: branchSession, cwd: worktree });
    expect(cli.queueLines()).toHaveLength(3);
    const out = cli.sync();
    expect(out).toMatch(/linked/i);
    expect(cli.queueLines()).toHaveLength(0);
  });

  let projectId = '';
  let featureId = '';
  await test.step('sync created the project, the feature and the branch link', async () => {
    const project = await supabase
      .from('projects')
      .select('id, name, repo_key, provider, auto_created')
      .eq('repo_key', repoKey)
      .single();
    expect(project.error).toBeNull();
    expect(project.data).toMatchObject({ name: repoName, provider: 'github', auto_created: true });
    projectId = project.data!.id;

    const features = await supabase
      .from('features')
      .select('id, title, stage, origin, title_generated')
      .eq('project_id', projectId);
    expect(features.data).toEqual([
      {
        id: expect.any(String),
        title: `Auto board ${run}`,
        stage: 'orchestrating',
        origin: 'auto_branch',
        title_generated: true,
      },
    ]);
    featureId = features.data![0].id;

    const links = await supabase.from('feature_branches').select('feature_id, branch, origin').eq('project_id', projectId);
    expect(links.data).toEqual([{ feature_id: featureId, branch, origin: 'auto_branch' }]);

    const events = await supabase
      .from('agent_events')
      .select('session_id, repo_key, branch, worktree_path, machine_id')
      .in('session_id', [mainSession, branchSession]);
    expect(events.data).toHaveLength(3);
    for (const event of events.data!) {
      expect(event.repo_key).toBe(repoKey);
      expect(event.machine_id).not.toBeNull();
      expect(event.branch).toBe(event.session_id === mainSession ? 'main' : branch);
    }
    const machine = await supabase.from('machines').select('name').eq('id', events.data![0].machine_id).single();
    expect(machine.data?.name).toBe(`${TEST_PREFIX} machine ${run}`);
  });

  // The session ends, so the board shows Name me rather than Needs you (which wins).
  await test.step('a later event and sync create nothing new', async () => {
    cli.hook('claude-code', { hook_event_name: 'SessionEnd', session_id: branchSession, cwd: worktree });
    cli.sync();
    const features = await supabase.from('features').select('id').eq('project_id', projectId);
    expect(features.data).toEqual([{ id: featureId }]);
    const projects = await supabase.from('projects').select('id').eq('repo_key', repoKey);
    expect(projects.data).toHaveLength(1);
  });

  await test.step('a helper agent in its own worktree creates no feature', async () => {
    const helperTree = path.join(cli.home, `${repoName}-helper`);
    git('worktree', 'add', '-q', '-b', `worktree-agent-${randomUUID().replaceAll('-', '').slice(0, 17)}`, helperTree);
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: branchSession, cwd: helperTree });
    cli.hook('claude-code', { hook_event_name: 'SessionEnd', session_id: branchSession, cwd: helperTree });
    cli.sync();
    const helperEvents = await supabase
      .from('agent_events')
      .select('id')
      .eq('session_id', branchSession)
      .like('branch', 'worktree-agent-%');
    expect(helperEvents.data).toHaveLength(2);
    const features = await supabase.from('features').select('id').eq('project_id', projectId);
    expect(features.data).toEqual([{ id: featureId }]);
  });

  await test.step('the web board shows the feature with its Name me pill', async () => {
    await page.goto('/');
    await page.getByPlaceholder('Email').fill(user.email);
    await page.getByPlaceholder('Password').fill(user.password);
    await page.getByText('Sign in', { exact: true }).click();
    await expect(page.getByTestId('sync-status')).toHaveText(`${user.email} · Synced`);

    await page.goto(`/?project=${projectId}`);
    await expect(page.getByRole('heading', { name: repoName })).toBeVisible();
    await page.getByRole('tab', { name: 'Orchestrating, 1 feature' }).click();
    await expect(page.getByText(`Auto board ${run}`)).toBeVisible();
    await expect(page.getByText('Name me', { exact: true })).toBeVisible();
    await expect(page.getByText(`Auto · ${branch}`, { exact: false })).toBeVisible();
  });

  const pill = page.getByRole('button', { name: `${repoName}, added automatically` });
  const isHidden = async () =>
    (await supabase.from('projects').select('hidden').eq('id', projectId).single()).data?.hidden;

  await test.step('hiding the project takes it off the board and stops recording it', async () => {
    await expect(pill).toBeVisible();
    await expect(page.getByText(`Added automatically from ${repoKey}`)).toBeVisible();
    await page.getByRole('button', { name: 'Hide project' }).click();
    await page.getByRole('button', { name: `Hide ${repoName}` }).click();
    await expect(pill).toBeHidden();
    await expect(page.getByRole('link', { name: repoName })).toBeHidden();
    await expect.poll(isHidden).toBe(true);

    const hiddenSession = `${SESSION_PREFIX}${randomUUID()}`;
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: hiddenSession, cwd: worktree });
    expect(cli.sync()).toContain('Skipped 1 events from hidden projects.');
    const events = await supabase.from('agent_events').select('id').eq('session_id', hiddenSession);
    expect(events.data).toEqual([]);
  });

  await test.step('unhiding brings it back', async () => {
    await page.getByRole('button', { name: /^Hidden · / }).click();
    await page.getByRole('button', { name: `Unhide ${repoName}` }).click();
    await expect(pill).toBeVisible();
    await expect.poll(isHidden).toBe(false);
  });
});
