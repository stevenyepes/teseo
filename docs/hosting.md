# Hosted backend

Teseo's hosted backend is a Supabase project (Postgres + Auth) and a PowerSync Cloud instance, both on their free tiers. Phone, Mac and the CLI sync through it without the local Docker stack.

There are two of them: prod (`teseo`) and beta (`teseo-beta`), set up the same way. The release workflows apply migrations and the sync config to both; this page covers creating one by hand. See [releasing.md](releasing.md) for how changes reach them.

| Piece | What it holds | Source of truth in this repo |
| --- | --- | --- |
| Supabase | Tables, row level security, user accounts | `supabase/migrations/` |
| PowerSync Cloud | Which rows sync to which user | `powersync/sync-config.yaml` |
| App | The three public `EXPO_PUBLIC_*` values | `apps/app/.env.local` (gitignored) |

Keep the database password in a password manager. It never goes in the repo, in `.env.local`, or in chat. The app only needs the project URL and the publishable key, which are public by design (RLS protects the data).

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

## 3. Configure Auth

In **Authentication**:

1. **URL Configuration:** set **Site URL** to the Expo web dev server address (`http://localhost:8081`, or whichever port `npm run web` printed) and add it to **Redirect URLs**, so the confirmation email links back to the app.
2. Create your account from the app (step 5). Confirm the email Supabase sends you.
3. Then, under **Sign In / Providers**, turn off **Allow new users to sign up**. Teseo is single user; this stops strangers creating accounts with the public key.

## 4. Create the PowerSync Cloud instance

1. Sign in at [dashboard.powersync.com](https://dashboard.powersync.com), create a project and a **Development** instance in a region near the Supabase one.
2. **Connect Supabase:** authorize your Supabase organization, pick the `teseo` project, and keep every `public` table selected. They show **In publication** because the migrations already create the `powersync` publication. Do not select `supabase_migrations.schema_migrations` or anything else. **Review Changes** and apply. PowerSync creates its own replication role (`powersync_<id>`), so no password is needed from you.
3. **Client Auth:** make sure **Use Supabase Auth** is on and the **JWT Audience** list contains `authenticated` (Supabase puts that in every user token). Leave **Supabase JWT Secret** empty; new projects use signing keys that PowerSync reads from Supabase's JWKS. **Save and Deploy**.
4. **Sync Streams:** replace the editor contents with the full `powersync/sync-config.yaml`, **Validate**, then **Deploy**. PowerSync Cloud never reads the repo, so this copy is the one that counts.
5. Click **Connect** in the top bar and copy the instance URL (`https://<instance-id>.powersync.journeyapps.com`).

<details>
<summary>Manual database connection, without the Supabase integration</summary>

In Supabase **SQL Editor**, with a new random password saved in your password manager:

```sql
create role powersync_role with replication bypassrls login password 'REPLACE_ME';
grant select on all tables in schema public to powersync_role;
alter default privileges in schema public grant select on tables to powersync_role;
```

Then in PowerSync **Database Connection**, Postgres tab: paste Supabase's **Connect → Direct → Direct connection** URI, set the username to `powersync_role` and its password, keep **SSL Mode** `verify-full`, **Test Connection** and **Save Connection**.

</details>

## 5. Point the app at it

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

1. Add a migration in `supabase/migrations/`, apply it locally with `npm run backend:reset`, and run `npm run test:e2e`: its schema tests catch a missing grant, publication entry, sync stream or app schema column.
2. Grant the Data API access for every new table, as `20261210010000_data_api_grants.sql` does. The local stack has `auto_expose_new_tables: false` to match hosted, so a missing grant fails locally too.
3. Add a new table to the `powersync` publication (`alter publication powersync add table public.<name>;`) in the same migration.
4. Update `apps/app/src/db/schema.ts` in the same PR.
5. Merge. **Release beta** applies the migration and `powersync/sync-config.yaml` to beta (database first), and **Promote to prod** does the same for prod. See [releasing.md](releasing.md). To apply by hand instead: `npx supabase db push --remote` on a linked checkout, then paste the sync config into PowerSync **Sync Streams** and **Deploy**.

A new CLI that writes new columns or tables needs its migration on the backend it syncs to first. Until then `teseo sync` keeps those rows queued and retries, so nothing is lost, but nothing reaches the app either. For the insights phase: run **Promote to prod** (which applies `20261215100000_insights.sql`) before installing a `teseo` built from `main` with permission mode, PR stats or `teseo presence` on a machine signed in to prod. The app is backward compatible either way: the prod app one release behind ignores the new columns and tables.

## Troubleshooting

- **Uploads fail with `permission denied for table`:** a table is missing its grant (see Changing the schema, step 2).
- **PowerSync 401 `PSYNC_S2105 Unexpected "aud" claim value: "authenticated"`:** add `authenticated` to Client Auth's JWT Audience and **Save and Deploy**.
- **App signs in but nothing syncs:** check the PowerSync dashboard logs. `Use Supabase Auth` must be on, and the sync config must be deployed.
- **Still talking to localhost after editing `.env.local`:** Expo reads `EXPO_PUBLIC_*` only at startup; restart `npm run web`.
- **PowerSync can't connect to the database:** use the **Direct connection** string, not the pooler; the pooler does not support logical replication. Check the `powersync_role` password.
- **Everything stopped after a quiet week:** restore the paused Supabase project and reactivate the PowerSync instance.
- **The app says "Not synced since …" while online:** the PowerSync instance may be deactivated; its host name then stops resolving. Reactivate it in the PowerSync dashboard. If its URL changed, update the `PROD_POWERSYNC_URL` (or `BETA_`) repository variable and release again. Nothing is lost: the CLI keeps uploading to Supabase, and devices catch up. The daily hosted smoke run checks that prod answers.
