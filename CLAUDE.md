# Teseo

Personal tracker that compares single-tasking with multitasking for software work with AI coding agents. Read README.md for the product idea.

## Layout

- `apps/app/`: Expo app (iOS, Android, web) with Expo Router. Screens in `src/app/`, everything else in `src/`.
- `apps/app/src/db/`: PowerSync local SQLite. `database.native.ts` and `database.web.ts` are picked by Metro per platform; `database.d.ts` types both.
- `supabase/migrations/`: Postgres schema and row level security. Source of truth for the data model.
- `powersync/`: `sync-config.yaml` (which rows sync to which user) and the local self-hosted service (`compose.yaml`, `service.yaml`).
- `cli/`: Rust `teseo` binary that records Claude Code hook events into a local queue.
- `e2e/`: Playwright end-to-end suite against the local stack or the hosted backend. See `docs/testing.md`.
- `deploy/web/`: nginx image for the static web export, deployed to a self-hosted cluster by Flux (the GitOps repo is separate and private).
- Environments: dev (local stack), beta (merge to `main`), prod (Promote workflow). `apps/app/app.config.ts` picks the Android id and name from `APP_VARIANT`. See `docs/releasing.md`.

Model (v1 spec): features move Idea → Discovery → Orchestrating → Testing → Done. We store raw facts only: `features`, `feature_stage_changes`, `testing_sessions`, `agent_events`, `timeline_overrides`. Time states (discovery, testing, steering, waiting, away) are always derived from those, never stored, and user edits go in `timeline_overrides` instead of changing raw rows.

Data flow: the app reads and writes local SQLite only. PowerSync downloads the user's rows from Postgres, and `SupabaseConnector.uploadData` replays local writes to Supabase, where RLS checks `owner_id`.

## Commands

Run from the repo root unless noted.

- Install: `npm install` (also copies PowerSync web workers into `apps/app/public/@powersync`)
- Local backend in Docker: `npm run backend:start` (Supabase CLI stack + PowerSync, writes `apps/app/.env.local`), `npm run backend:stop`, `npm run backend:reset`
- App dev server: `npm run app`, web only: `npm run web`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- App tests: `npm test` (jest-expo; put `*.test.ts` next to the code, outside `src/app/`, and import `describe`/`it`/`expect` from `@jest/globals`)
- Web build check: `cd apps/app && npx expo export --platform web`
- CLI: `cd cli && cargo fmt && cargo clippy --all-targets -- -D warnings && cargo test`
- E2E against the local stack (needs `backend:start`): `npm run test:e2e`; against hosted with the test user: `npm run smoke:hosted`

Run typecheck, lint and tests for app changes, and the CLI commands for `cli/` changes, before saying work is done. Run `npm run test:e2e` too when a change touches the schema, sync, auth or the CLI's network commands.

## Conventions

- Conventional commits, enforced by commitlint. Scopes: `app`, `cli`, `db`, `sync`, `ci`, `deps`, `docs`, `e2e`. Example: `feat(app): add context switch prompt`.
- Add Expo packages with versions that match the installed SDK (`npx expo install <pkg>`), not plain `npm install`.
- Read and write data through PowerSync (`db.execute`, `useQuery`), never by calling Supabase tables directly from screens.
- Ids are uuids created on the client (`SELECT uuid()`). PowerSync tables are SQLite views, so `INSERT ... RETURNING` does not work. Timestamps are ISO 8601 UTC strings locally and `timestamptz` in Postgres.
- Keep the web build static (`web.output: "single"`, no server routes), so it can later be wrapped in a desktop shell like Tauri.
- The CLI must never block or fail a Claude Code hook. Unknown input exits 0, and it stores no prompt or transcript text.

## Gotchas

- PowerSync's native SDK needs a development build (`npx expo run:ios`); it does not run in Expo Go.
- Without `EXPO_PUBLIC_*` values in `apps/app/.env.local` the app runs offline only. That is expected.
- PowerSync reads `sync-config.yaml` only at startup: run `docker compose -f powersync/compose.yaml restart powersync` after changing it.
- Local PowerSync stores buckets in its own Postgres container (`storage` in `powersync/compose.yaml`), so `supabase db reset` can't break it, and verifies tokens via Supabase's JWKS (ES256 key in the gitignored `supabase/signing_keys.json`).
- Every new table needs explicit grants to `authenticated` and a place in the `powersync` publication; hosted Supabase no longer exposes new tables automatically, and the local stack is set to match. PowerSync Cloud's own role (`powersync_<id>`) gets SELECT on new tables through default privileges (migration `20261212020000`); if a release fails with "permission denied for table", grant it SELECT there. Hosted setup and migrations: `docs/hosting.md`.
- Do not edit generated `ios/` or `android/` folders; configure native settings in `apps/app/app.json`, `app.config.ts` or a config plugin in `apps/app/plugins/`.
- Migrations ship to beta on merge and to prod a release later, while the old prod app may still be on the phone: keep each migration backward compatible for one release.
