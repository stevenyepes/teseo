-- Teseo initial schema.
-- Keep in sync with apps/app/src/db/schema.ts and powersync/sync-config.yaml.

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  color text,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  title text not null,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.focus_blocks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  task_id uuid references public.tasks (id) on delete set null,
  mode text not null check (mode in ('single', 'parallel_agents', 'multi_project')),
  started_at timestamptz not null,
  ended_at timestamptz,
  agent_count integer not null default 1 check (agent_count >= 0),
  output_rating smallint check (output_rating between 1 and 5),
  notes text,
  check (ended_at is null or ended_at >= started_at)
);

create table public.context_switches (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  focus_block_id uuid references public.focus_blocks (id) on delete set null,
  from_task_id uuid references public.tasks (id) on delete set null,
  to_task_id uuid references public.tasks (id) on delete set null,
  trigger text not null check (trigger in ('self', 'external', 'agent')),
  switched_at timestamptz not null,
  resumed_at timestamptz,
  resume_note text
);

create table public.agent_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  task_id uuid references public.tasks (id) on delete set null,
  source text not null,
  kind text not null,
  ref text,
  occurred_at timestamptz not null,
  payload jsonb
);

create index on public.tasks (owner_id, project_id);
create index on public.focus_blocks (owner_id, started_at desc);
create index on public.context_switches (owner_id, switched_at desc);
create index on public.agent_events (owner_id, occurred_at desc);

-- Row level security: every row belongs to exactly one user.
do $$
declare t text;
begin
  foreach t in array array['projects', 'tasks', 'focus_blocks', 'context_switches', 'agent_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy "owner can do everything" on public.%I for all to authenticated
         using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',
      t);
  end loop;
end $$;

-- PowerSync replicates from this publication.
create publication powersync for table
  public.projects, public.tasks, public.focus_blocks, public.context_switches, public.agent_events;
