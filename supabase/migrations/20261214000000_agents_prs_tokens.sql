-- Teseo v2 V2.8: schema for phases 2 (agents and outcomes), 3 (pull requests) and
-- 4 (tokens). Contract in docs/TASKS-v2.md. Additive only, so the prod app one
-- release behind keeps working: it ignores the new kinds and tables.

-- Phase 2: how agent turns end, the agent's own tasks, and git markers.
alter table public.agent_events drop constraint agent_events_kind_check;
alter table public.agent_events add constraint agent_events_kind_check check (
  kind in (
    'session_start', 'session_end', 'prompt_submitted', 'agent_stopped', 'needs_input',
    'subagent_started', 'subagent_stopped', 'agent_active',
    'agent_failed', 'agent_interrupted', 'task_created', 'task_completed',
    'git_commit', 'git_push', 'pr_created', 'cwd_changed'
  )
);

-- The agent's own task subject on task_created / task_completed (Claude Code
-- task_subject), one line. The only agent-written text Teseo keeps: never prompts,
-- replies or commands.
alter table public.agent_events add column label text
  check (label is null or char_length(label) <= 120);

-- On agent_stopped: how many background tasks (subagents, shells, workflows) were
-- still running, from Claude Code's Stop.background_tasks. 0 or null means done.
alter table public.agent_events add column in_flight smallint
  check (in_flight is null or in_flight >= 0);

-- Phase 3: pull requests, polled from GitHub by `teseo sync`. A PR links to a
-- feature through feature_branches (project_id, head_branch); that link is derived,
-- not stored. Ids are UUID v5 (`pr:<project_id>:<number>`), so two machines polling
-- the same PR write the same row.
create table public.pull_requests (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  provider text not null check (provider in ('github', 'gitlab')),
  number integer not null,
  url text not null,
  title text not null,
  head_branch text not null,
  base_branch text,
  author text,
  -- Current state as of the last poll; history is in pr_events.
  state text not null check (state in ('open', 'closed', 'merged')),
  is_draft boolean not null default false,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  merged_at timestamptz,
  closed_at timestamptz,
  polled_at timestamptz not null default now(),
  unique (owner_id, project_id, number)
);

create index on public.pull_requests (project_id, head_branch);

-- What happened to a PR, from GitHub timestamps. Ids are UUID v5
-- (`pr_event:<pull_request_id>:<kind>:<occurred_at>`), so a re-poll writes nothing new.
create table public.pr_events (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  pull_request_id uuid not null references public.pull_requests (id) on delete cascade,
  kind text not null check (kind in (
    'opened', 'converted_to_draft', 'ready', 'review_requested', 'commented', 'approved',
    'changes_requested', 'checks_passed', 'checks_failed', 'merged', 'closed', 'reopened'
  )),
  -- GitHub login of who did it, when known.
  actor text,
  occurred_at timestamptz not null
);

create index on public.pr_events (pull_request_id, occurred_at);

-- Reviewing, a focus state Steven toggles from a PR, like testing_sessions.
create table public.review_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  feature_id uuid not null references public.features (id) on delete cascade,
  -- No foreign key: a review can start before the PR row syncs to this device.
  pull_request_id uuid,
  started_at timestamptz not null,
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);

create index on public.review_sessions (feature_id, started_at);

alter table public.timeline_overrides drop constraint timeline_overrides_state_check;
alter table public.timeline_overrides add constraint timeline_overrides_state_check
  check (state in ('discovery', 'testing', 'reviewing', 'steering', 'waiting', 'away'));

-- Phase 4: tokens per session or subagent and model, numbers only.
-- Claude Code rows come from transcript usage blocks read by `teseo sync`, Codex rows
-- from PostModelRequest.token_usage. Ids are made by the CLI (see the contract) so a
-- retried upload writes nothing new.
create table public.token_usage (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tool text not null check (tool in ('claude-code', 'codex')),
  session_id text not null,
  -- Null for the main agent.
  agent_id text,
  model text,
  machine_id uuid,
  -- When the last counted request finished.
  occurred_at timestamptz not null,
  requests integer not null default 1 check (requests >= 0),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  cache_read_tokens bigint not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens bigint not null default 0 check (cache_write_tokens >= 0)
);

create index on public.token_usage (owner_id, occurred_at);
create index on public.token_usage (session_id);

-- Row level security, grants and sync for the new tables.
do $$
declare t text;
begin
  foreach t in array array['pull_requests', 'pr_events', 'review_sessions', 'token_usage'] loop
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
