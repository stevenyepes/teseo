# Hosted backend

Teseo's hosted backend is a Supabase project (Postgres + Auth) and a PowerSync Cloud instance, both on their free tiers. Phone, Mac and the CLI sync through it without the local Docker stack.

| Piece | What it holds | Source of truth in this repo |
| --- | --- | --- |
| Supabase | Tables, row level security, user accounts | `supabase/migrations/` |
| PowerSync Cloud | Which rows sync to which user | `powersync/sync-config.yaml` |
| App | The three public `EXPO_PUBLIC_*` values | `apps/app/.env.local` (gitignored) |

Keep the database password and the `powersync_role` password in a password manager. Neither goes in the repo, in `.env.local`, or in chat. The app only needs the project URL and the publishable key, which are public by design (RLS protects the data).

## Free tier limits

- **Supabase:** a free project pauses after 7 days without API requests. Restore it from the dashboard; data is kept. Daily use by the CLI and app keeps it awake.
- **PowerSync Cloud:** 2 GB synced per month, 500 MB stored, 50 concurrent clients. A free instance is deactivated after a week or two of inactivity; reactivate it in the dashboard.
- Supabase allows 5 replication slots on the free tier. PowerSync uses one.

## 1. Create the Supabase project

1. Sign in at [supabase.com/dashboard](https://supabase.com/dashboard) and create a project named `teseo`. Generate a database password and save it in your password manager. Pick the region closest to you; use a nearby PowerSync region later.
2. Note the **project ref**, the id in the dashboard URL (`supabase.com/dashboard/project/<project-ref>`).

## 2. Apply the migrations

From the repo root on your computer:

```bash
npx supabase login                               # opens the browser
npx supabase link --project-ref <project-ref>    # asks for the database password
npx supabase db push --remote                    # applies supabase/migrations to the linked project
```

Without `--remote`, `db push` targets the local Docker database. It lists the migrations it will apply and asks before applying them. It records applied migrations in `supabase_migrations.schema_migrations`, so running it again only applies new ones.

## 3. Create the PowerSync database role

In the Supabase dashboard, open **SQL Editor** and run this, with a new random password in place of the placeholder (save it in your password manager first):

```sql
create role powersync_role with replication bypassrls login password 'REPLACE_ME';
grant select on all tables in schema public to powersync_role;
alter default privileges in schema public grant select on tables to powersync_role;
```

The `powersync` publication PowerSync replicates from is already created by the migrations. Do not create a second one `for all tables`.

## 4. Configure Auth

In **Authentication**:

1. **URL Configuration:** set **Site URL** to `http://localhost:8081` (the Expo web dev server) so the confirmation email links back to the app.
2. Create your account from the app (step 6). Confirm the email Supabase sends you.
3. Then, under **Sign In / Providers**, turn off **Allow new users to sign up**. Teseo is single user; this stops strangers creating accounts with the public key.

## 5. Create the PowerSync Cloud instance

1. Sign in at [dashboard.powersync.com](https://dashboard.powersync.com), create a project and a **Development** instance in a region near the Supabase one.
2. **Database Connection**, Postgres tab: in Supabase click **Connect**, choose **Direct** → **Direct connection**, copy the URI and paste it into **URI**. Set **Username** to `powersync_role` and **Password** to its password. Keep **SSL Mode** `verify-full`. **Test Connection**, then **Save Connection**.
3. **Client Auth:** tick **Use Supabase Auth**. Leave **Supabase JWT Secret** empty (new projects use JWT signing keys, which PowerSync reads from Supabase's JWKS). **Save and Deploy**.
4. **Sync Streams:** paste the full contents of `powersync/sync-config.yaml`, **Validate**, then **Deploy**.
5. Click **Connect** in the top bar and copy the instance URL (`https://<instance-id>.powersync.journeyapps.com`).

## 6. Point the app at it

In Supabase, **Project Settings → API Keys**, copy the **publishable** key (`sb_publishable_...`). Never use the secret or `service_role` key in the app.

Write `apps/app/.env.local`:

```bash
EXPO_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_...
EXPO_PUBLIC_POWERSYNC_URL=https://<instance-id>.powersync.journeyapps.com
```

Restart the dev server (`npm run web`), create your account, confirm it, sign in, and add an idea. Open a second browser profile, sign in with the same account, and the idea appears there.

`npm run backend:start` only writes `.env.local` when it does not exist, so it never overwrites the hosted values. To go back to the local Docker backend, move `.env.local` out of `apps/app` (for example to `~/teseo.env.hosted`; Metro tries to compile other `.env.*` files in the app folder) and run `npm run backend:start`.

## Changing the schema

1. Add a migration in `supabase/migrations/` and test it locally with `npm run backend:reset`.
2. Grant the Data API access for every new table, as `20261210010000_data_api_grants.sql` does. The local stack has `auto_expose_new_tables: false` to match hosted, so a missing grant fails locally too.
3. Add a new table to the `powersync` publication (`alter publication powersync add table public.<name>;`) in the same migration.
4. Apply it to the hosted project: `npx supabase db push --remote`. Without `--remote` the CLI targets the local Docker database.
5. If `powersync/sync-config.yaml` changed, paste it into PowerSync **Sync Streams** and **Deploy** again. Deploy the database change first, then the sync config.
6. Update `apps/app/src/db/schema.ts` and ship the app.

## Troubleshooting

- **Uploads fail with `permission denied for table`:** a table is missing its grant (see Changing the schema, step 2).
- **App signs in but nothing syncs:** check the PowerSync dashboard logs. `Use Supabase Auth` must be on, and the sync config must be deployed.
- **PowerSync can't connect to the database:** use the **Direct connection** string, not the pooler; the pooler does not support logical replication. Check the `powersync_role` password.
- **Everything stopped after a quiet week:** restore the paused Supabase project and reactivate the PowerSync instance.
