# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report it privately through GitHub's **Security → Report a vulnerability** form on this repository (private vulnerability reporting), or contact the maintainer at `<security contact to be added>`.

Include what you found, how to reproduce it, and what it affects. You should get a reply within a week.

## Scope

- The app (`apps/app/`), the `teseo` CLI (`cli/`), the database schema and row level security (`supabase/migrations/`), and the sync rules (`powersync/`).
- The Supabase URL and publishable (anon) key built into the web and Android apps are public by design. Access to data is enforced by row level security on `owner_id`; a way around it is in scope.

## Supported versions

Only the latest release gets fixes.
