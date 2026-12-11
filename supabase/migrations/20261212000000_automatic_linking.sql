-- Teseo v2 phase 1: automatic linking (docs/TASKS-v2.md, "Phase 1 contract").
-- Additive only, so the prod app one release behind keeps working.

-- Projects are keyed by their git remote, so every machine and worktree of a repo
-- maps to one project. The CLI creates them with deterministic ids during sync.
alter table public.projects
  add column repo_key text,
  add column remote_url text,
  add column provider text check (provider in ('github', 'gitlab', 'other')),
  add column default_branch text,
  add column auto_created boolean not null default false,
  add column hidden boolean not null default false;

create unique index projects_owner_repo_key on public.projects (owner_id, repo_key)
  where repo_key is not null;

-- Features created from a branch keep the branch-made title until renamed.
alter table public.features
  add column origin text not null default 'manual' check (origin in ('manual', 'auto_branch')),
  add column title_generated boolean not null default false;

-- Branches that carry a feature's code. A feature can have several; a branch of a
-- project belongs to at most one feature. Replaces features.repo_path/branch later.
create table public.feature_branches (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  feature_id uuid not null references public.features (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  branch text not null,
  origin text not null check (origin in ('start', 'auto_branch', 'idea_match', 'manual')),
  created_at timestamptz not null default now(),
  unique (owner_id, project_id, branch)
);

create index on public.feature_branches (feature_id);

alter table public.feature_branches enable row level security;
create policy "owner can do everything" on public.feature_branches for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.feature_branches to authenticated, service_role;

alter publication powersync add table public.feature_branches;

-- Where each event happened and which agent sent it. repo_path now holds the main
-- checkout, so worktrees of a repo share it; worktree_path is set inside a linked worktree.
-- detail is a short code from the hook payload (start source, end reason,
-- notification type), never free text.
alter table public.agent_events
  add column repo_key text,
  add column worktree_path text,
  add column agent_id text,
  add column agent_type text,
  add column model text,
  add column detail text;

create index on public.agent_events (owner_id, repo_key);
