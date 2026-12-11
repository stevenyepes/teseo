-- Teseo v2 V2.7: the machine each agent ran on (docs/TASKS-v2.md).
-- Hostnames change (a Mac's follows the network), so each machine has a stable id the
-- CLI makes once, and a name Steven picks. Additive only.

create table public.machines (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  os text,
  hostname text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.machines enable row level security;
create policy "owner can do everything" on public.machines for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.machines to authenticated, service_role;

alter publication powersync add table public.machines;

-- No foreign key: an event can upload before its machine row, and old events have none.
alter table public.agent_events add column machine_id uuid;
