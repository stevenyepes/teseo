# Testing

Three layers, from fastest to most real. The first two run in CI.

| Layer | What it checks | Where it runs |
| --- | --- | --- |
| Unit | App logic (jest-expo), CLI logic (`cargo test`), typecheck, lint, web export | CI on every PR, `npm test` and the `cli/` commands locally |
| E2E on the local stack | Schema drift, RLS, the real `teseo` CLI, the web app syncing between two browsers | CI on every PR (`e2e` job), `npm run test:e2e` locally |
| Hosted smoke test | The same E2E suite against the real Supabase and PowerSync Cloud | Daily against beta, after each prod release, `npm run smoke:hosted` locally |

## E2E suite (`e2e/`)

Playwright runs everything, including the tests that use no browser. The tests:

- **schema** (local only): every public table has RLS with an `owner_id` policy, grants for `authenticated`, a place in the `powersync` publication, a stream in `powersync/sync-config.yaml`, and the same columns in `apps/app/src/db/schema.ts`.
- **rls** (local only, needs two users): one user can't read, change or forge another user's rows. The anon key alone reads nothing.
- **cli**: builds `teseo` and runs it in a sandbox (its own config, queue and git repo): `login --password-stdin`, `whoami`, `start`, hook events (unknown hooks ignored, prompt text not stored), `sync` twice with a duplicate in the queue, `test`, `test --done`, `logout`. Checks every row in Postgres.
- **web-sync**: builds the static web export against the target backend and signs in from two browser contexts (two devices). A row written on the server downloads to both, an idea captured on one uploads to Postgres and appears on the other, and a server-side stage change reaches the device.

Every row the tests write is in a project named `E2E ...` or an agent session `e2e-...`. Cleanup deletes only those rows.

### Run it locally

```bash
npm run backend:start        # once; Docker must be running
npx playwright install chromium   # once
npm run test:e2e             # all tests
npm run test:e2e -- cli      # just one file
```

On the local stack the suite creates two throwaway users with the Supabase secret key and deletes them afterwards (set `TESEO_E2E_KEEP=1` to keep them for poking around).

## Hosted smoke test

It runs the same suite with `TESEO_E2E_TARGET=hosted`. The schema and RLS tests skip themselves (there is no direct database access or second user). It uses a **dedicated test user**, never your own account.

### One-time setup

1. **Create the test user.** In the Supabase dashboard, open **Authentication → Users → Add user → Create new user**. Use an address you control (for example a `+teseo-e2e` alias of your email), generate a strong password, and tick **Auto Confirm User**. Sign-ups stay off.
2. **On your Mac,** save it in the Keychain. The command asks for the password:
   ```bash
   security add-generic-password -s teseo-e2e -a <test-user-email> -w
   ```
3. **In GitHub,** add the test user as secrets and the public values as variables. `gh` asks for each secret value, so it never lands in your shell history:
   ```bash
   gh secret set TESEO_E2E_EMAIL
   gh secret set TESEO_E2E_PASSWORD
   ```
   The backend URLs come from the `BETA_*` and `PROD_*` variables that the release workflows use ([releasing.md](releasing.md)). Create the test user with the same email and password in both Supabase projects.

### Run it

- **On your Mac:** `npm run smoke:hosted`. It reads the URLs and key from `apps/app/.env.local` and the user from the Keychain. It refuses to run if `.env.local` points at localhost.
- **In GitHub:** **Actions → Hosted smoke test → Run workflow** and pick beta or prod. The daily run (06:17 UTC) targets beta and keeps its free-tier Supabase project and PowerSync instance from pausing. **Promote to prod** runs it against prod after each release.

## Still manual

- Native builds on a phone: install the release APKs and look ([releasing.md](releasing.md)).
- Visual review of screens.
- Trusting hooks in the Codex app (Settings → Hooks), and real agent sessions while dogfooding.
- Email confirmation and password reset emails.
- Nothing checks the hosted backends between releases. The release workflows apply migrations and the sync config, so drift only appears if someone changes a dashboard by hand.
