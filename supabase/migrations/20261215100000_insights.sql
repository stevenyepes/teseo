-- Teseo insights I.1: schema for the insights phase. Contract in
-- docs/TASKS-insights.md (Schema). Additive only, so the prod app one release
-- behind keeps working: it ignores the new columns and tables.

-- Permission mode and effort on agent events, from the hook payload. Not enums: a
-- new mode from Claude Code or Codex must not make prod reject the upload batch.
alter table public.agent_events add column permission_mode text
  check (permission_mode is null or permission_mode ~ '^[A-Za-z_-]{1,32}$');
alter table public.agent_events add column effort text
  check (effort is null or effort ~ '^[A-Za-z_-]{1,32}$');

-- Pull request size and survival, from GET /repos/{o}/{r}/pulls/{n}.
alter table public.pull_requests
  add column additions integer check (additions is null or additions >= 0),
  add column deletions integer check (deletions is null or deletions >= 0),
  add column changed_files integer check (changed_files is null or changed_files >= 0),
  add column commits integer check (commits is null or commits >= 0),
  add column review_comments integer check (review_comments is null or review_comments >= 0),
  add column merge_commit_sha text check (merge_commit_sha is null or merge_commit_sha ~ '^[0-9a-f]{40}$'),
  -- The number of the PR this PR reverts, in the same project.
  add column reverts_number integer;

-- When Steven was at the app or the desktop. The writer makes the id and extends its
-- open row by updating ended_at. Times only: never window titles, apps or keystrokes.
create table public.presence_intervals (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Null for the app.
  machine_id uuid,
  source text not null check (source in ('app', 'desktop')),
  state text not null check (state in ('active', 'idle')),
  started_at timestamptz not null,
  ended_at timestamptz not null,
  check (ended_at >= started_at)
);

create index on public.presence_intervals (owner_id, started_at);

-- The randomised single versus multi experiment.
create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  started_on date not null,
  -- Null while running.
  ended_on date,
  created_at timestamptz not null default now(),
  check (ended_on is null or ended_on >= started_on)
);

-- One planned day of an experiment. assigned_at must be before the day starts in
-- Steven's time zone; the app checks that, the database cannot know the zone.
create table public.experiment_days (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  experiment_id uuid not null references public.experiments (id) on delete cascade,
  -- Local date.
  day date not null,
  condition text not null check (condition in ('single', 'multi')),
  assigned_at timestamptz not null,
  unique (owner_id, day)
);

create index on public.experiment_days (experiment_id, day);

-- The optional one-tap day rating. An edit updates the row.
create table public.day_ratings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Local date.
  day date not null,
  rating smallint not null check (rating between 1 and 5),
  rated_at timestamptz not null,
  unique (owner_id, day)
);

-- Row level security, grants and sync for the new tables.
do $$
declare t text;
begin
  foreach t in array array['presence_intervals', 'experiments', 'experiment_days', 'day_ratings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy "owner can do everything" on public.%I for all to authenticated '
      'using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',
      t
    );
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
    execute format('alter publication powersync add table public.%I', t);
  end loop;
end $$;
