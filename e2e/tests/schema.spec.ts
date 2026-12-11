import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import pg from 'pg';

import { repoRoot, resolveTarget } from '../lib/target';

/**
 * Drift checks between the four places that describe the data model:
 * the migrations (applied to local Postgres), the `powersync` publication,
 * powersync/sync-config.yaml and the app's local SQLite schema.
 */
const target = resolveTarget();
test.skip(!target.dbUrl, 'needs direct database access (local target only)');

/**
 * Synced tables and their columns from apps/app/src/db/schema.ts. Read as text:
 * the PowerSync SDK does not load in Node, and the file's shape is simple.
 */
function appSchema(): { name: string; columns: string[] }[] {
  const source = fs.readFileSync(path.join(repoRoot, 'apps/app/src/db/schema.ts'), 'utf8');
  const tables = [...source.matchAll(/const (\w+) = new Table\(\s*\{([^}]*)\}([^;]*);/g)];
  return tables
    .filter(([, , , options]) => !/localOnly:\s*true/.test(options))
    .map(([, name, body]) => ({
      name,
      columns: [...body.matchAll(/^\s*(\w+): column\.\w+/gm)].map((m) => m[1]),
    }));
}

let db: pg.Client;
let tables: string[];

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: target.dbUrl });
  await db.connect();
  const result = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  tables = result.rows.map((r) => r.table_name);
});

test.afterAll(async () => {
  await db?.end();
});

test('every table has row level security with an owner check', async () => {
  const result = await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(
    `select c.relname, c.relrowsecurity,
            (select count(*)::int from pg_policies p
             where p.schemaname = 'public' and p.tablename = c.relname
               and (p.qual like '%owner_id%' or p.with_check like '%owner_id%')) as policies
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'`,
  );
  for (const row of result.rows) {
    expect.soft(row.relrowsecurity, `${row.relname} has RLS enabled`).toBe(true);
    expect.soft(row.policies, `${row.relname} has a policy on owner_id`).toBeGreaterThan(0);
  }
});

test('every table is granted to authenticated', async () => {
  for (const table of tables) {
    const result = await db.query<{ privilege_type: string }>(
      `select privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and table_name = $1 and grantee = 'authenticated'`,
      [table],
    );
    const granted = result.rows.map((r) => r.privilege_type).sort();
    expect.soft(granted, `grants on ${table}`).toEqual(
      expect.arrayContaining(['DELETE', 'INSERT', 'SELECT', 'UPDATE']),
    );
  }
});

test('every table is in the powersync publication', async () => {
  const result = await db.query<{ tablename: string }>(
    `select tablename from pg_publication_tables where pubname = 'powersync' and schemaname = 'public'`,
  );
  expect(result.rows.map((r) => r.tablename).sort()).toEqual(tables);
});

test('sync-config.yaml streams every table', () => {
  const config = fs.readFileSync(path.join(repoRoot, 'powersync', 'sync-config.yaml'), 'utf8');
  const synced = [...config.matchAll(/SELECT \* FROM (\w+) WHERE owner_id = auth\.user_id\(\)/g)]
    .map((m) => m[1])
    .sort();
  expect(synced).toEqual(tables);
});

test("the app's SQLite schema matches the Postgres columns", async () => {
  const local = appSchema();
  expect(local.map((t) => t.name).sort()).toEqual(tables);

  for (const table of local) {
    const result = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = $1 and column_name <> 'id'`,
      [table.name],
    );
    const pgColumns = result.rows.map((r) => r.column_name).sort();
    const appColumns = [...table.columns].sort();
    expect.soft(appColumns, `columns of ${table.name}`).toEqual(pgColumns);
  }
});
