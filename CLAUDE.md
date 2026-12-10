# Teseo

Personal tracker that compares single-tasking with multitasking for software work with AI coding agents. Read README.md for the product idea.

## Layout

- `apps/app/`: Expo app (iOS, Android, web) with Expo Router. Screens in `src/app/`, everything else in `src/`.
- `apps/app/src/db/`: PowerSync local SQLite. `database.native.ts` and `database.web.ts` are picked by Metro per platform; `database.d.ts` types both.
- `supabase/migrations/`: Postgres schema and row level security. Source of truth for the data model.
- `powersync/sync-rules.yaml`: which rows sync to which user.
- `cli/`: Rust `teseo` binary that records Claude Code and git hook events into a local queue.

Data flow: the app reads and writes local SQLite only. PowerSync downloads the user's rows from Postgres, and `SupabaseConnector.uploadData` replays local writes to Supabase, where RLS checks `owner_id`.

## Commands

Run from the repo root unless noted.

- Install: `npm install` (also copies PowerSync web workers into `apps/app/public/@powersync`)
- App dev server: `npm run app`, web only: `npm run web`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Web build check: `cd apps/app && npx expo export --platform web`
- CLI: `cd cli && cargo fmt && cargo clippy --all-targets -- -D warnings && cargo test`

Run typecheck and lint for app changes, and the CLI commands for `cli/` changes, before saying work is done.

## Conventions

- Conventional commits, enforced by commitlint. Scopes: `app`, `cli`, `db`, `sync`, `ci`, `deps`, `docs`. Example: `feat(app): add context switch prompt`.
- Add Expo packages with versions that match the installed SDK (`npx expo install <pkg>`), not plain `npm install`.
- Read and write data through PowerSync (`db.execute`, `useQuery`), never by calling Supabase tables directly from screens.
- Ids are uuids created on the client (`uuid()` in SQL). Timestamps are ISO 8601 UTC strings locally and `timestamptz` in Postgres.
- Keep the web build static (`web.output: "single"`, no server routes), so it can later be wrapped in a desktop shell like Tauri.
- The CLI must never block or fail a Claude Code hook. Unknown input exits 0, and it stores no prompt or transcript text.

## Gotchas

- PowerSync's native SDK needs a development build (`npx expo run:ios`); it does not run in Expo Go.
- Without `EXPO_PUBLIC_*` values in `apps/app/.env.local` the app runs offline only. That is expected.
- Do not edit generated `ios/` or `android/` folders; configure native settings in `apps/app/app.json`.
