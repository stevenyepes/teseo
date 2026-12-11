import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { resolveTarget, TEST_PREFIX } from '../lib/target';
import { loadUsers, signedIn } from '../lib/users';

/** Row level security, checked through the same Data API the app and CLI use. */
const target = resolveTarget();

test('a user never sees or changes another user’s rows', async () => {
  const users = loadUsers();
  test.skip(!users.b, 'needs a second user (local target only)');
  const alice = await signedIn(target, users.a);
  const bob = await signedIn(target, users.b!);

  const projectId = randomUUID();
  const insert = await alice
    .from('projects')
    .insert({ id: projectId, name: `${TEST_PREFIX} rls ${projectId.slice(0, 8)}` });
  expect(insert.error).toBeNull();

  const read = await bob.from('projects').select('id').eq('id', projectId);
  expect(read.error).toBeNull();
  expect(read.data).toEqual([]);

  const update = await bob.from('projects').update({ name: 'taken' }).eq('id', projectId).select();
  expect(update.data ?? []).toEqual([]);

  // Writing a row in someone else's name is refused.
  const forged = await bob
    .from('features')
    .insert({ owner_id: users.a.id, project_id: projectId, title: `${TEST_PREFIX} forged` });
  expect(forged.error).not.toBeNull();

  const still = await alice.from('projects').select('name').eq('id', projectId).single();
  expect(still.data?.name).toMatch(/^E2E rls/);
});

test('the anon key alone reads nothing', async () => {
  const response = await fetch(`${target.supabaseUrl}/rest/v1/projects?select=id`, {
    headers: { apikey: target.anonKey },
  });
  // Either refused outright or an empty list, never rows.
  if (response.ok) expect(await response.json()).toEqual([]);
  else expect(response.status).toBeGreaterThanOrEqual(400);
});
