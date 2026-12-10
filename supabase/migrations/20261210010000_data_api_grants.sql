-- Explicit Data API grants. Hosted Supabase projects created after May 2026 no longer
-- expose new public tables to the Data API automatically, so the app's uploads
-- (PostgREST, as `authenticated`) need these. RLS still limits rows to owner_id.
-- `anon` gets nothing: every table requires a signed-in user.
-- Add the same grant for every new table.
grant select, insert, update, delete on
  public.projects, public.features, public.feature_stage_changes,
  public.testing_sessions, public.agent_events, public.timeline_overrides
  to authenticated, service_role;
