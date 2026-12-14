import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { Cli } from '../lib/cli';
import { AUTO_REPO_OWNER, resolveTarget, SESSION_PREFIX } from '../lib/target';
import { loadUsers, signedIn } from '../lib/users';

/**
 * v2 phases 2 to 4 end to end (V2.18). One Claude Code session on a feature branch
 * creates and finishes a task, fails on a rate limit and ends; its transcript has token
 * usage. `teseo sync` uploads the events and the token row. A PR for the branch, seeded
 * as the GitHub poller would write it, waits for review. The web app shows the failed
 * run with its task and the tokens on Feature detail, and the PR in Waiting on you.
 */
const target = resolveTarget();
const run = randomUUID().slice(0, 8);
const repoName = `e2e-outcomes-${run}`;
const branch = `feat/outcomes-${run}`;
const repoKey = `github.com/${AUTO_REPO_OWNER}/${repoName}`;
const taskLabel = `Write the outcome test ${run}`;
const prNumber = 1000 + Math.floor(Math.random() * 8000);
let cli: Cli;

test.beforeAll(() => {
  cli = new Cli(repoName, 'main');
});

test.afterAll(() => {
  cli?.dispose();
});

/** One assistant message written as two content-block lines, each repeating its usage. */
function writeTranscript(file: string) {
  const message = {
    id: `msg_${run}`,
    model: 'claude-opus-5-5',
    usage: { input_tokens: 1200, output_tokens: 800, cache_read_input_tokens: 30000, cache_creation_input_tokens: 0 },
  };
  const line = (n: number) =>
    JSON.stringify({ type: 'assistant', uuid: `${run}-${n}`, timestamp: new Date().toISOString(), message });
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user' } })}\n${line(1)}\n${line(2)}\n`);
}

test('agent outcome, task, tokens and a PR waiting for review reach the app', async ({ page }) => {
  const user = loadUsers().a;
  const supabase = await signedIn(target, user);

  const git = (...args: string[]) => execFileSync('git', args, { cwd: cli.repo, stdio: 'ignore' });
  git('remote', 'add', 'origin', `git@github.com:${AUTO_REPO_OWNER}/${repoName}.git`);
  git('checkout', '-q', '-b', branch);

  cli.run(
    ['login', '--url', target.supabaseUrl, '--anon-key', target.anonKey, '--email', user.email, '--password-stdin'],
    { input: `${user.password}\n` },
  );

  const session = `${SESSION_PREFIX}${randomUUID()}`;
  const transcript = path.join(cli.home, `${session}.jsonl`);
  writeTranscript(transcript);

  await test.step('hooks for a task, a rate-limit failure and the end, then sync', async () => {
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: session, source: 'startup' });
    cli.hook('claude-code', { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'never stored' });
    cli.hook('claude-code', { hook_event_name: 'TaskCreated', session_id: session, task_id: 't1', task_subject: taskLabel });
    cli.hook('claude-code', { hook_event_name: 'TaskCompleted', session_id: session, task_id: 't1', task_subject: taskLabel });
    cli.hook('claude-code', { hook_event_name: 'StopFailure', session_id: session, error: 'rate_limit' });
    cli.hook('claude-code', {
      hook_event_name: 'SessionEnd',
      session_id: session,
      reason: 'other',
      transcript_path: transcript,
    });
    // StopFailure starts a background sync, and `teseo sync` steps aside while it runs
    // ("Another sync is running."), so sync until ours gets the lock.
    await expect
      .poll(() => cli.run(['sync']), { intervals: [500, 1000, 2000], timeout: 30_000 })
      .not.toContain('Another sync is running');
    expect(cli.queueLines()).toHaveLength(0);
  });

  let projectId = '';
  let featureId = '';
  await test.step('events, the task label and one token row are stored, with no prompt text', async () => {
    // Wait out a background sync that may still be uploading.
    await expect
      .poll(async () => (await supabase.from('agent_events').select('id').eq('session_id', session)).data?.length)
      .toBe(6);
    const events = await supabase
      .from('agent_events')
      .select('kind, detail, label')
      .eq('session_id', session)
      .order('occurred_at');
    expect(events.error).toBeNull();
    expect(events.data!.map((e) => e.kind)).toEqual([
      'session_start',
      'prompt_submitted',
      'task_created',
      'task_completed',
      'agent_failed',
      'session_end',
    ]);
    expect(events.data!.find((e) => e.kind === 'agent_failed')?.detail).toBe('rate_limit');
    expect(events.data!.find((e) => e.kind === 'task_created')).toMatchObject({ detail: 't1', label: taskLabel });
    expect(JSON.stringify(events.data)).not.toContain('never stored');

    const tokens = await supabase
      .from('token_usage')
      .select('tool, agent_id, model, requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens')
      .eq('session_id', session);
    expect(tokens.data).toEqual([
      {
        tool: 'claude-code',
        agent_id: null,
        model: 'claude-opus-5-5',
        requests: 1,
        input_tokens: 1200,
        output_tokens: 800,
        cache_read_tokens: 30000,
        cache_write_tokens: 0,
      },
    ]);

    const project = await supabase.from('projects').select('id').eq('repo_key', repoKey).single();
    projectId = project.data!.id;
    const link = await supabase.from('feature_branches').select('feature_id').eq('project_id', projectId).single();
    featureId = link.data!.feature_id;
  });

  await test.step('a PR for the branch waits for review, as the poller writes it', async () => {
    const prId = randomUUID();
    const opened = new Date(Date.now() - 20 * 60_000).toISOString();
    const passed = new Date(Date.now() - 10 * 60_000).toISOString();
    const pr = await supabase.from('pull_requests').insert({
      id: prId,
      project_id: projectId,
      provider: 'github',
      number: prNumber,
      url: `https://github.com/${AUTO_REPO_OWNER}/${repoName}/pull/${prNumber}`,
      title: `Outcomes ${run}`,
      head_branch: branch,
      base_branch: 'main',
      author: AUTO_REPO_OWNER,
      state: 'open',
      is_draft: false,
      created_at: opened,
      updated_at: passed,
    });
    expect(pr.error).toBeNull();
    const events = await supabase.from('pr_events').insert([
      { id: randomUUID(), pull_request_id: prId, kind: 'opened', occurred_at: opened },
      { id: randomUUID(), pull_request_id: prId, kind: 'checks_passed', occurred_at: passed },
    ]);
    expect(events.error).toBeNull();
  });

  await test.step('sign in on the web', async () => {
    await page.goto('/');
    await page.getByPlaceholder('Email').fill(user.email);
    await page.getByPlaceholder('Password').fill(user.password);
    await page.getByText('Sign in', { exact: true }).click();
    await expect(page.getByTestId('sync-status')).toHaveText(`${user.email} · Synced`);
  });

  await test.step('the board shows the PR in Waiting on you', async () => {
    await page.goto(`/?project=${projectId}`);
    await expect(page.getByText(`PR #${prNumber} ready for your review`)).toBeVisible();
  });

  await test.step('Feature detail shows the failed run, its task and the tokens', async () => {
    // The static web server only serves `/`, so open the feature from its waiting item.
    await page.getByText(`PR #${prNumber} ready for your review`).click();
    await expect(page).toHaveURL(new RegExp(`/feature/${featureId}`));
    await expect(page.getByText('Claude Code · failed (rate limit)')).toBeVisible();
    await expect(page.getByText(taskLabel)).toBeVisible();
    await expect(page.getByText('Tasks 1 of 1')).toBeVisible();
    await expect(page.getByLabel('Tokens: 32k')).toBeVisible();
  });
});
