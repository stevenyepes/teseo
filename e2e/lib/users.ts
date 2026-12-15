import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { AUTO_REPO_OWNER, repoRoot, SESSION_PREFIX, type Target, TEST_PREFIX } from './target';

export type TestUser = { email: string; password: string; id: string };
export type TestUsers = { a: TestUser; b?: TestUser };

const usersFile = path.join(repoRoot, 'e2e', '.run', 'users.json');

function client(target: Target, key = target.anonKey): SupabaseClient {
  return createClient(target.supabaseUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function createLocalUser(target: Target, label: string): Promise<TestUser> {
  if (!target.secretKey) throw new Error('local target has no secret key');
  const email = `e2e-${label}-${randomUUID().slice(0, 8)}@example.test`;
  const password = randomUUID();
  const { data, error } = await client(target, target.secretKey).auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw new Error(`creating ${email}: ${error.message}`);
  return { email, password, id: data.user.id };
}

/** Local: two fresh users. Hosted: the dedicated test user only. */
export async function prepareUsers(target: Target): Promise<TestUsers> {
  let users: TestUsers;
  if (target.name === 'local') {
    users = { a: await createLocalUser(target, 'a'), b: await createLocalUser(target, 'b') };
  } else {
    const email = process.env.TESEO_E2E_EMAIL;
    const password = process.env.TESEO_E2E_PASSWORD;
    if (!email || !password) {
      throw new Error('TESEO_E2E_EMAIL and TESEO_E2E_PASSWORD are needed for the hosted target');
    }
    const { data, error } = await client(target).auth.signInWithPassword({ email, password });
    if (error) throw new Error(`signing in the hosted test user: ${error.message}`);
    users = { a: { email, password, id: data.user.id } };
  }
  fs.mkdirSync(path.dirname(usersFile), { recursive: true });
  fs.writeFileSync(usersFile, JSON.stringify(users), { mode: 0o600 });
  return users;
}

export function loadUsers(): TestUsers {
  return JSON.parse(fs.readFileSync(usersFile, 'utf8'));
}

export function removeUsersFile() {
  fs.rmSync(usersFile, { force: true });
}

/** A Supabase client signed in as `user`; every query runs under RLS as that user. */
export async function signedIn(target: Target, user: TestUser): Promise<SupabaseClient> {
  const supabase = client(target);
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (error) throw new Error(`signing in ${user.email}: ${error.message}`);
  return supabase;
}

/**
 * Deletes the rows the tests wrote: projects named `E2E ...` (features, stage
 * changes and testing sessions cascade), agent events from `e2e-` sessions, machines
 * named `E2E ...` with their desktop presence, and the insights tables that carry no
 * name (app presence, experiments, day ratings).
 */
export async function cleanup(target: Target, user: TestUser) {
  const supabase = await signedIn(target, user);
  const projects = await supabase.from('projects').delete().like('name', `${TEST_PREFIX} %`);
  if (projects.error) throw new Error(`cleaning projects: ${projects.error.message}`);
  // Projects `teseo sync` created from test repos (named after the repo, not prefixed).
  const auto = await supabase.from('projects').delete().like('repo_key', `github.com/${AUTO_REPO_OWNER}/%`);
  if (auto.error) throw new Error(`cleaning auto-created projects: ${auto.error.message}`);
  // Desktop presence rows of test machines, before the machines themselves.
  const testMachines = await supabase.from('machines').select('id').like('name', `${TEST_PREFIX} %`);
  if (testMachines.error) throw new Error(`listing test machines: ${testMachines.error.message}`);
  const machineIds = testMachines.data.map((m) => m.id as string);
  if (machineIds.length > 0) {
    const desktop = await supabase.from('presence_intervals').delete().in('machine_id', machineIds);
    if (desktop.error) throw new Error(`cleaning desktop presence: ${desktop.error.message}`);
  }
  const machines = await supabase.from('machines').delete().like('name', `${TEST_PREFIX} %`);
  if (machines.error) throw new Error(`cleaning machines: ${machines.error.message}`);
  // App presence, experiments (their days cascade) and day ratings carry no name to
  // prefix. Every web test writes app presence just by being open, and a leftover rating
  // or experiment day would collide with the next run's (one per day), so these go
  // whole. Safe because cleanup only ever runs for throwaway or dedicated test users.
  for (const [table, filter] of [
    ['presence_intervals', 'app'],
    ['experiments', null],
    ['day_ratings', null],
  ] as const) {
    let query = supabase.from(table).delete().not('id', 'is', null);
    if (filter) query = query.eq('source', filter);
    const result = await query;
    if (result.error) throw new Error(`cleaning ${table}: ${result.error.message}`);
  }
  const events = await supabase
    .from('agent_events')
    .delete()
    .like('session_id', `${SESSION_PREFIX}%`);
  if (events.error) throw new Error(`cleaning agent events: ${events.error.message}`);
  // Pull requests go with their project; token rows only belong to a session.
  const tokens = await supabase.from('token_usage').delete().like('session_id', `${SESSION_PREFIX}%`);
  if (tokens.error) throw new Error(`cleaning token usage: ${tokens.error.message}`);
  await supabase.auth.signOut();
}
