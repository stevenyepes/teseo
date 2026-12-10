-- Teseo v1 schema: features move through stages; raw events are stored and
-- time states (discovery, testing, steering, waiting, away) are derived from them.
-- Keep in sync with apps/app/src/db/schema.ts and powersync/sync-config.yaml.

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  -- Repo folder name, used to match hook events to the project.
  repo_name text,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table public.features (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  title text not null,
  -- One-line why it matters.
  why text,
  -- Short slug matched against branch names, e.g. idea-inbox.
  slug text,
  spec_url text,
  stage text not null default 'idea'
    check (stage in ('idea', 'discovery', 'orchestrating', 'testing', 'done')),
  -- Set by `teseo start <feature>`.
  repo_path text,
  branch text,
  -- PR or commit linked when moved to Done.
  done_ref text,
  created_at timestamptz not null default now(),
  stage_changed_at timestamptz not null default now()
);

-- Every stage move. testing -> orchestrating is a bounce-back.
create table public.feature_stage_changes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  feature_id uuid not null references public.features (id) on delete cascade,
  from_stage text,
  to_stage text not null,
  changed_at timestamptz not null
);

-- The manual testing toggle: one row per start/stop.
create table public.testing_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  feature_id uuid not null references public.features (id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);

-- Raw hook events from the teseo CLI. Metadata only: never prompts, code or diffs.
create table public.agent_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tool text not null check (tool in ('claude-code', 'codex')),
  kind text not null
    check (kind in ('session_start', 'session_end', 'prompt_submitted', 'agent_stopped', 'needs_input')),
  session_id text not null,
  repo_path text,
  branch text,
  machine text,
  occurred_at timestamptz not null,
  -- Resolved link; null means "Unassigned" until fixed on the Today view.
  feature_id uuid references public.features (id) on delete set null
);

-- User corrections layered over derived time (J6). Raw events stay untouched.
create table public.timeline_overrides (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- reassign_session: session_id -> feature_id
  -- set_range: starts_at..ends_at becomes state (for feature_id)
  -- delete_range: starts_at..ends_at is not counted
  kind text not null check (kind in ('reassign_session', 'set_range', 'delete_range')),
  session_id text,
  feature_id uuid references public.features (id) on delete cascade,
  state text check (state in ('discovery', 'testing', 'steering', 'waiting', 'away')),
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now()
);

create index on public.features (owner_id, project_id, stage);
create index on public.feature_stage_changes (feature_id, changed_at);
create index on public.testing_sessions (feature_id, started_at);
create index on public.agent_events (owner_id, occurred_at);
create index on public.agent_events (session_id);

-- Row level security: every row belongs to exactly one user.
do $$
declare t text;
begin
  foreach t in array array[
    'projects', 'features', 'feature_stage_changes', 'testing_sessions', 'agent_events', 'timeline_overrides'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy "owner can do everything" on public.%I for all to authenticated
         using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',
      t);
  end loop;
end $$;

-- PowerSync replicates from this publication.
create publication powersync for table
  public.projects, public.features, public.feature_stage_changes,
  public.testing_sessions, public.agent_events, public.timeline_overrides;
