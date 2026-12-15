import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { Cli } from '../lib/cli';
import { AUTO_REPO_OWNER, repoRoot, resolveTarget, SESSION_PREFIX, TEST_PREFIX } from '../lib/target';
import { cleanup, loadUsers, signedIn } from '../lib/users';

/**
 * The insights phase end to end (I.16). The CLI records a Claude Code session with its
 * permission mode and effort, and `teseo presence` (driven by its hidden idle-file test
 * source) writes an idle then an active desktop row; `teseo sync` uploads both. Pull
 * requests with size stats and a revert are seeded as the poller writes them, from the
 * poller's own GitHub fixtures. Weeks of testing sessions give the Insights screen enough
 * to rank a lead card. The web app writes its own presence row, rates the day, starts the
 * experiment, and shows the new cards.
 */
const target = resolveTarget();
const run = randomUUID().slice(0, 8);
const repoName = `e2e-insights-${run}`;
const machineName = `${TEST_PREFIX} desk ${run}`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * A fixed-offset zone where it is about 15:00 now, so every "earlier today" the test
 * seeds stays on today's local date whenever the suite runs. `Etc/GMT-3` is UTC+3.
 */
function afternoonZone(): string {
  const offset = ((((15 - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return offset === 0 ? 'Etc/UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}
const timezoneId = afternoonZone();
const localDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: timezoneId }).format(at);

test.use({ timezoneId });

let cli: Cli;

test.beforeAll(() => {
  cli = new Cli(repoName, 'main');
});

test.afterAll(() => {
  cli?.dispose();
});

type PrFixture = {
  number: number;
  title: string;
  additions: number;
  deletions: number;
  changed_files: number;
  commits: number;
  review_comments: number;
  merge_commit_sha: string;
};

/** The fields of a recorded `GET /pulls/{n}` that the poller stores; the body never is. */
function fixture(name: string): PrFixture {
  const pr = JSON.parse(fs.readFileSync(path.join(repoRoot, 'cli', 'fixtures', 'github', name), 'utf8'));
  const { number, title, additions, deletions, changed_files, commits, review_comments, merge_commit_sha } = pr;
  return { number, title, additions, deletions, changed_files, commits, review_comments, merge_commit_sha };
}

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (value: string) => new Date(value).getTime();

test('presence, permission mode, PR stats and the experiment reach Insights', async ({ page }) => {
  test.setTimeout(180_000);
  const user = loadUsers().a;
  // Start from a clean user, so a retry does not find the first attempt's day rating,
  // experiment or presence rows (one rating and one experiment day per day).
  await cleanup(target, user);
  const supabase = await signedIn(target, user);

  execFileSync('git', ['remote', 'add', 'origin', `git@github.com:${AUTO_REPO_OWNER}/${repoName}.git`], {
    cwd: cli.repo,
    stdio: 'ignore',
  });
  cli.run(
    ['login', '--url', target.supabaseUrl, '--anon-key', target.anonKey, '--email', user.email, '--password-stdin'],
    { input: `${user.password}\n` },
  );
  cli.run(['machine', machineName]);
  const machineId: string = JSON.parse(fs.readFileSync(path.join(cli.home, 'machine.json'), 'utf8')).id;

  const syncUntilOurs = () =>
    expect
      .poll(() => cli.run(['sync']), { intervals: [500, 1000, 2000], timeout: 30_000 })
      .not.toContain('Another sync is running');

  const session = `${SESSION_PREFIX}${randomUUID()}`;
  await test.step('hooks carry the permission mode and effort, and sync uploads them', async () => {
    cli.hook('claude-code', { hook_event_name: 'SessionStart', session_id: session, source: 'startup' });
    const mode = { permission_mode: 'acceptEdits', effort: { level: 'high' } };
    cli.hook('claude-code', { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'never stored', ...mode });
    // Not a valid mode: stored as null rather than rejected.
    cli.hook('claude-code', { hook_event_name: 'Stop', session_id: session, permission_mode: 'no spaces allowed' });
    cli.hook('claude-code', { hook_event_name: 'SessionEnd', session_id: session, reason: 'other', ...mode });
    await syncUntilOurs();

    await expect
      .poll(async () => (await supabase.from('agent_events').select('id').eq('session_id', session)).data?.length)
      .toBe(4);
    const events = await supabase
      .from('agent_events')
      .select('kind, permission_mode, effort, machine_id')
      .eq('session_id', session)
      .order('occurred_at');
    expect(events.error).toBeNull();
    expect(events.data).toEqual([
      { kind: 'session_start', permission_mode: null, effort: null, machine_id: machineId },
      { kind: 'prompt_submitted', permission_mode: 'acceptEdits', effort: 'high', machine_id: machineId },
      { kind: 'agent_stopped', permission_mode: null, effort: null, machine_id: machineId },
      { kind: 'session_end', permission_mode: 'acceptEdits', effort: 'high', machine_id: machineId },
    ]);
    expect(JSON.stringify(events.data)).not.toContain('never stored');
  });

  await test.step('teseo presence writes an idle then an active desktop row, and sync uploads them', async () => {
    const idleFile = path.join(cli.home, 'idle-ms');
    const queue = path.join(cli.home, 'data', 'presence-queue.jsonl');
    const queued = (): { state: string }[] =>
      fs.existsSync(queue)
        ? fs
            .readFileSync(queue, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
    // No input for 6 minutes and 40 seconds: idle, from the last input.
    fs.writeFileSync(idleFile, String(400_000));
    const service = cli.start(['presence', '--interval', '1'], { TESEO_PRESENCE_IDLE_FILE: idleFile });
    let log = '';
    service.stderr?.on('data', (chunk) => (log += chunk));
    const exited = new Promise((resolve) => service.on('exit', resolve));
    try {
      await expect.poll(() => queued().map((r) => r.state)).toEqual(['idle']);
      // Input again: the idle row ends and an active row starts where it ended.
      fs.writeFileSync(idleFile, '0');
      await expect.poll(() => queued().map((r) => r.state)).toEqual(['idle', 'active']);
    } catch (error) {
      throw new Error(`${(error as Error).message}\nteseo presence said:\n${log}`);
    } finally {
      service.kill('SIGTERM');
      await exited;
    }
    await syncUntilOurs();

    await expect
      .poll(async () => (await supabase.from('presence_intervals').select('id').eq('machine_id', machineId)).data?.length)
      .toBe(2);
    const rows = await supabase
      .from('presence_intervals')
      .select('source, state, started_at, ended_at')
      .eq('machine_id', machineId)
      .order('started_at');
    expect(rows.error).toBeNull();
    const [idle, active] = rows.data!;
    expect(idle).toMatchObject({ source: 'desktop', state: 'idle' });
    expect(active).toMatchObject({ source: 'desktop', state: 'active' });
    expect(ms(idle.ended_at) - ms(idle.started_at)).toBeGreaterThanOrEqual(400_000);
    expect(ms(active.started_at)).toBe(ms(idle.ended_at));
    expect(ms(active.ended_at)).toBeGreaterThanOrEqual(ms(active.started_at));
  });

  const projectId = randomUUID();
  const featureId = randomUUID();
  const now = Date.now();
  await test.step('weeks of testing and five merged PRs, one a revert, as the poller writes them', async () => {
    const created = iso(now - 60 * DAY);
    const project = await supabase.from('projects').insert({ id: projectId, name: `${TEST_PREFIX} insights ${run}` });
    expect(project.error).toBeNull();
    const feature = await supabase.from('features').insert({
      id: featureId,
      project_id: projectId,
      title: `${TEST_PREFIX} insights feature ${run}`,
      slug: `insights-${run}`,
      stage: 'testing',
      created_at: created,
      stage_changed_at: created,
    });
    expect(feature.error).toBeNull();
    const moved = await supabase
      .from('feature_stage_changes')
      .insert({ id: randomUUID(), feature_id: featureId, from_stage: 'idea', to_stage: 'testing', changed_at: created });
    expect(moved.error).toBeNull();

    // 4 hours on each of the last 3 days and 2h20m today (over 10 tracked hours in the
    // span, and the 2 tracked hours today that offer the day rating), plus an hour in two
    // of the baseline weeks before the span, so cards have a usual to compare with.
    const sessions = [
      [now - 150 * MIN, now - 10 * MIN],
      ...[1, 2, 3].map((k) => [now - k * DAY - 5 * HOUR, now - k * DAY - HOUR]),
      ...[33, 40].map((k) => [now - k * DAY - 2 * HOUR, now - k * DAY - HOUR]),
    ];
    const testing = await supabase.from('testing_sessions').insert(
      sessions.map(([start, end]) => ({
        id: randomUUID(),
        feature_id: featureId,
        started_at: iso(start),
        ended_at: iso(end),
      })),
    );
    expect(testing.error).toBeNull();

    const original = fixture('pull_36.json');
    const revert = { ...fixture('pull_revert.json'), reverts_number: original.number };
    const others = [100, 200, 300].map((size, i) => ({
      number: 900 + i,
      title: `Other ${i}`,
      additions: size - 50,
      deletions: 50,
      changed_files: 2,
      commits: 2,
      review_comments: 1,
      merge_commit_sha: randomUUID().replace(/-/g, '').padEnd(40, '0'),
    }));
    const prs = [{ ...original, reverts_number: null }, revert, ...others].map((pr, i) => ({
      id: randomUUID(),
      project_id: projectId,
      provider: 'github',
      url: `https://github.com/${AUTO_REPO_OWNER}/${repoName}/pull/${pr.number}`,
      head_branch: `feat/insights-${run}-${i}`,
      base_branch: 'main',
      author: AUTO_REPO_OWNER,
      state: 'merged',
      is_draft: false,
      created_at: iso(now - (6 - i) * DAY),
      updated_at: iso(now - (5 - i) * DAY),
      merged_at: iso(now - (5 - i) * DAY),
      ...pr,
    }));
    const inserted = await supabase.from('pull_requests').insert(prs);
    expect(inserted.error).toBeNull();
    const stored = await supabase
      .from('pull_requests')
      .select('number, additions, deletions, changed_files, commits, review_comments, merge_commit_sha, reverts_number')
      .eq('project_id', projectId)
      .in('number', [original.number, revert.number]);
    expect(stored.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: original.number, additions: 156, deletions: 8, reverts_number: null }),
        expect.objectContaining({ number: revert.number, review_comments: 2, reverts_number: original.number }),
      ]),
    );
  });

  await test.step('sign in on the web; the open app writes an app presence row', async () => {
    await page.goto('/');
    await page.getByPlaceholder('Email').fill(user.email);
    await page.getByPlaceholder('Password').fill(user.password);
    await page.getByText('Sign in', { exact: true }).click();
    await expect(page.getByTestId('sync-status')).toHaveText(`${user.email} · Synced`);
    await expect
      .poll(async () => (await supabase.from('presence_intervals').select('machine_id, state').eq('source', 'app')).data)
      .toContainEqual({ machine_id: null, state: 'active' });
  });

  const today = localDay(new Date());
  await test.step('Today offers the day rating after two tracked hours, and the rating syncs', async () => {
    await page.getByRole('tab', { name: /Today/ }).click();
    await expect(page.getByText('How did today feel?')).toBeVisible();
    await page.getByRole('button', { name: 'Rate the day 4 of 5' }).click();
    await expect(page.getByLabel('Day rating 4 of 5. Change')).toBeVisible();
    await expect
      .poll(async () => (await supabase.from('day_ratings').select('day, rating')).data)
      .toEqual([{ day: today, rating: 4 }]);
  });

  await test.step('Insights leads with a ranked card and shows the new cards', async () => {
    await page.getByRole('tab', { name: /Insights/ }).click();
    // A ranked lead, not the fallback (blocked hours with no comparison). Which card leads
    // is not pinned: every card here is about its usual, so the largest tiny deviation wins
    // (in CI it was leverage, from the few seconds the hook session ran). A ranked lead's
    // sentence compares with your usual and then gives its decision.
    await expect(page.getByText(/agent hours stopped on you ·/)).toHaveCount(0);
    // The lead sentence is the screen's only live region that mentions your usual (card
    // statuses are not live regions, the experiment card's live region never says it).
    const leadSentence = page.locator('[aria-live="polite"]').filter({ hasText: /your usual/ });
    await expect(leadSentence).toHaveCount(1);
    await expect(leadSentence).toHaveText(/your usual.*\. \S.*\.$/);
    // Presence rows exist, so no note that attention is estimated.
    await expect(page.getByText(/No presence data in this span/)).toHaveCount(0);
    for (const heading of ['CONCURRENCY CEILING', 'OUTCOMES', 'PERMISSIONS', 'SINGLE VERSUS MULTI']) {
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    }
    await expect(page.getByLabel(/^Pull requests merged: 5/)).toBeVisible();
    // Median of 164 (PR 36), 164 (its revert), 100, 200 and 300 lines.
    await expect(page.getByLabel(/^Usual size: 164,/)).toBeVisible();
  });

  await test.step('starting the experiment plans days ahead, and they sync', async () => {
    await page.getByRole('button', { name: 'Start the experiment' }).click();
    await expect(page.getByLabel(/^Valid single days: 0/)).toBeVisible();
    await expect(page.getByText(/^Running since /)).toBeVisible();

    await expect
      .poll(async () => (await supabase.from('experiments').select('started_on, ended_on')).data)
      .toEqual([{ started_on: today, ended_on: null }]);
    await expect
      .poll(async () => (await supabase.from('experiment_days').select('id')).data?.length ?? 0)
      .toBeGreaterThanOrEqual(15);
    const days = await supabase.from('experiment_days').select('day, condition, assigned_at').order('day');
    expect(days.error).toBeNull();
    for (const d of days.data!) {
      expect(['single', 'multi']).toContain(d.condition);
      // Assigned before the day starts: every planned day is after today.
      expect(d.day > today).toBe(true);
      expect(localDay(new Date(d.assigned_at)) < d.day).toBe(true);
    }
    // Never three of the same condition in a row.
    const conditions = days.data!.map((d) => d.condition).join(',');
    expect(conditions).not.toMatch(/(single,single,single|multi,multi,multi)/);
  });
});
