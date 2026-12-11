import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where the tests run.
 *
 * - `local` (default): the Docker stack from `npm run backend:start`. Keys come from
 *   `supabase status`; the tests create throwaway users with the secret key.
 * - `hosted`: the real Supabase + PowerSync Cloud. Needs a dedicated test user
 *   (TESEO_E2E_EMAIL / TESEO_E2E_PASSWORD) and never touches anyone else's rows.
 */
export type Target = {
  name: 'local' | 'hosted';
  supabaseUrl: string;
  anonKey: string;
  powersyncUrl: string;
  /** Local only: creates users through the Auth admin API. */
  secretKey?: string;
  /** Local only: direct Postgres access for schema checks. */
  dbUrl?: string;
};

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Prefix on every row the tests write, so cleanup only ever deletes test rows. */
export const TEST_PREFIX = 'E2E';
export const SESSION_PREFIX = 'e2e-';
/** GitHub owner in the remotes of test repos, so cleanup finds projects that sync created. */
export const AUTO_REPO_OWNER = 'teseo-e2e';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (needed for TESEO_E2E_TARGET=hosted)`);
  return value;
}

function localStatus(): Record<string, string> {
  const out = execFileSync('npx', ['supabase', 'status', '-o', 'env'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const values: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const match = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
    if (match) values[match[1]] = match[2];
  }
  if (!values.API_URL) {
    throw new Error('Local Supabase is not running. Start it with `npm run backend:start`.');
  }
  return values;
}

/**
 * Resolves the target once, in the Playwright main process, and stores it in the
 * environment so workers and the web server inherit it without asking again.
 */
export function resolveTarget(): Target {
  if (process.env.TESEO_E2E_RESOLVED) return JSON.parse(process.env.TESEO_E2E_RESOLVED);

  const name = process.env.TESEO_E2E_TARGET === 'hosted' ? 'hosted' : 'local';
  let target: Target;
  if (name === 'hosted') {
    target = {
      name,
      supabaseUrl: required('TESEO_E2E_SUPABASE_URL'),
      anonKey: required('TESEO_E2E_ANON_KEY'),
      powersyncUrl: required('TESEO_E2E_POWERSYNC_URL'),
    };
  } else {
    const status = localStatus();
    target = {
      name,
      supabaseUrl: status.API_URL,
      anonKey: status.PUBLISHABLE_KEY || status.ANON_KEY,
      powersyncUrl: process.env.TESEO_E2E_POWERSYNC_URL ?? 'http://127.0.0.1:8080',
      secretKey: status.SECRET_KEY || status.SERVICE_ROLE_KEY,
      dbUrl: status.DB_URL,
    };
  }
  process.env.TESEO_E2E_RESOLVED = JSON.stringify(target);
  return target;
}
