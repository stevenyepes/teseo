import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { Cli } from '../lib/cli';
import { resolveTarget, SESSION_PREFIX, TEST_PREFIX } from '../lib/target';
import { loadUsers, signedIn } from '../lib/users';

/**
 * The CLI against a real backend: login, `teseo start`, hook events, `teseo sync`
 * (twice, with a duplicate in the queue) and `teseo test`, checked in Postgres.
 */
const target = resolveTarget();
const run = randomUUID().slice(0, 8);
const repoName = `e2e-repo-${run}`;
const branch = `feat/cli-check-${run}`;
let cli: Cli;

test.beforeAll(() => {
  cli = new Cli(repoName, branch);
});

test.afterAll(() => {
  cli?.dispose();
});

test('CLI records, syncs and links agent work', async () => {
  const user = loadUsers().a;
  const supabase = await signedIn(target, user);

  // A project for this repo and an idea to start, as the app would create them.
  const projectId = randomUUID();
  const featureId = randomUUID();
  expect(
    (await supabase.from('projects').insert({ id: projectId, name: `${TEST_PREFIX} cli ${run}`, repo_name: repoName }))
      .error,
  ).toBeNull();
  expect(
    (
      await supabase.from('features').insert({
        id: featureId,
        project_id: projectId,
        title: `${TEST_PREFIX} cli check ${run}`,
        slug: `cli-check-${run}`,
        stage: 'idea',
        stage_changed_at: new Date().toISOString(),
      })
    ).error,
  ).toBeNull();

  await test.step('login and whoami', () => {
    cli.run(
      ['login', '--url', target.supabaseUrl, '--anon-key', target.anonKey, '--email', user.email, '--password-stdin'],
      { input: `${user.password}\n` },
    );
    expect(cli.run(['whoami'])).toContain(user.email);
  });

  await test.step('teseo start links the branch and moves the idea to Discovery', async () => {
    cli.run(['start', `cli-check-${run}`]);
    const { data } = await supabase.from('features').select('stage, repo_path, branch').eq('id', featureId).single();
    expect(data).toEqual({ stage: 'discovery', repo_path: cli.repo, branch });
    const changes = await supabase.from('feature_stage_changes').select('from_stage, to_stage').eq('feature_id', featureId);
    expect(changes.data).toEqual([{ from_stage: 'idea', to_stage: 'discovery' }]);
  });

  const session = `${SESSION_PREFIX}${randomUUID()}`;
  await test.step('hooks queue events and sync uploads each exactly once', async () => {
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: session });
    cli.hook('claude-code', { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'never stored' });
    cli.hook('claude-code', { hook_event_name: 'Notification', session_id: session });
    cli.hook('claude-code', { hook_event_name: 'NotARealHook', session_id: session });
    const queued = cli.queueLines();
    expect(queued).toHaveLength(3);
    expect(queued.join('\n')).not.toContain('never stored');

    cli.run(['sync']);
    expect(cli.queueLines()).toHaveLength(0);
    // A lost response means the same event is uploaded again; it must not duplicate.
    cli.appendToQueue(queued[0]);
    cli.run(['sync']);

    const { data } = await supabase
      .from('agent_events')
      .select('tool, kind, repo_path, branch, owner_id')
      .eq('session_id', session)
      .order('kind');
    expect(data).toEqual(
      ['needs_input', 'prompt_submitted', 'session_start'].map((kind) => ({
        tool: 'claude-code',
        kind,
        repo_path: cli.repo,
        branch,
        owner_id: user.id,
      })),
    );
  });

  await test.step('teseo test starts and stops a testing session', async () => {
    cli.run(['test']);
    let { data } = await supabase.from('testing_sessions').select('ended_at').eq('feature_id', featureId);
    expect(data).toEqual([{ ended_at: null }]);
    expect((await supabase.from('features').select('stage').eq('id', featureId).single()).data?.stage).toBe('testing');

    cli.run(['test', '--done']);
    ({ data } = await supabase.from('testing_sessions').select('ended_at').eq('feature_id', featureId));
    expect(data?.[0].ended_at).not.toBeNull();
  });

  await test.step('logout forgets the session', () => {
    cli.run(['logout']);
    expect(() => cli.run(['whoami'])).toThrow(/not signed in/);
  });
});
