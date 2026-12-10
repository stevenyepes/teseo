---
paths:
  - "supabase/**"
  - "powersync/**"
  - "apps/app/src/db/**"
---

# Data model changes

A table or column change touches three files. Update all of them in the same commit:

1. A new migration in `supabase/migrations/` (never edit a migration that is already on `main`). Include RLS for new tables and add them to the `powersync` publication.
2. `powersync/sync-config.yaml`, so the rows reach the client.
3. `apps/app/src/db/schema.ts`, using `column.text` for uuids, timestamps and JSON, `column.integer` for booleans and ints.
