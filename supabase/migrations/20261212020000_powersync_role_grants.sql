-- PowerSync Cloud reads the database through its own replication role
-- (`powersync_<id>`, made by its Supabase integration, or `powersync_role` when
-- connected by hand). That role only got SELECT on the tables that existed when it
-- was set up, so the release's sync config validation failed with
-- "permission denied for table feature_branches". Grant every PowerSync role
-- SELECT on the synced tables, and on tables made later by this migration's owner.
-- Locally no such role exists and this does nothing.
do $$
declare r text;
begin
  for r in
    select rolname from pg_roles where rolname like 'powersync%'
  loop
    execute format('grant usage on schema public to %I', r);
    execute format('grant select on all tables in schema public to %I', r);
    execute format('alter default privileges in schema public grant select on tables to %I', r);
  end loop;
end $$;
