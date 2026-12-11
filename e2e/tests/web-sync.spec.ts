import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page, test } from '@playwright/test';

import { resolveTarget, TEST_PREFIX } from '../lib/target';
import { loadUsers, signedIn, type TestUser } from '../lib/users';

/**
 * The web app against a real backend, in two separate browsers (two devices):
 * rows written on the server download through PowerSync, and an idea captured on
 * one device uploads to Postgres and appears on the other.
 */
const target = resolveTarget();
const run = randomUUID().slice(0, 8);

async function openSignedIn(browser: Browser, user: TestUser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByPlaceholder('Email').fill(user.email);
  await page.getByPlaceholder('Password').fill(user.password);
  await page.getByText('Sign in', { exact: true }).click();
  await expect(page.getByTestId('sync-status')).toHaveText(`${user.email} · Synced`);
  return page;
}

test('an idea syncs between two devices through the backend', async ({ browser }) => {
  const user = loadUsers().a;
  const supabase = await signedIn(target, user);
  const projectId = randomUUID();
  const projectName = `${TEST_PREFIX} web ${run}`;
  expect((await supabase.from('projects').insert({ id: projectId, name: projectName })).error).toBeNull();

  const laptop = await openSignedIn(browser, user);
  const phone = await openSignedIn(browser, user);

  await test.step('a server-side row downloads to both devices', async () => {
    for (const page of [laptop, phone]) {
      await page.goto(`/?project=${projectId}`);
      await expect(page.getByRole('heading', { name: projectName })).toBeVisible();
    }
  });

  const title = `${TEST_PREFIX} idea ${run}`;
  await test.step('capture an idea on one device', async () => {
    await laptop.getByRole('button', { name: 'New idea', exact: true }).click();
    await laptop.getByRole('radio', { name: projectName }).click();
    await laptop.getByLabel('Idea', { exact: true }).fill(title);
    await laptop.getByText('Save idea').click();
    await expect(laptop.getByText(title)).toBeVisible();
  });

  await test.step('it uploads to Postgres', async () => {
    await expect
      .poll(async () => (await supabase.from('features').select('stage').eq('title', title)).data)
      .toEqual([{ stage: 'idea' }]);
  });

  await test.step('and appears on the other device', async () => {
    await expect(phone.getByText(title)).toBeVisible();
  });

  await test.step('a server-side change reaches the device', async () => {
    const moved = await supabase.from('features').update({ stage: 'discovery' }).eq('title', title);
    expect(moved.error).toBeNull();
    await expect(phone.getByRole('tab', { name: 'Discovery, 1 feature' })).toBeVisible();
  });
});
