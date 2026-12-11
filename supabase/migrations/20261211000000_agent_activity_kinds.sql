-- Subagents and tool activity, so the time engine can tell an agent that is
-- still working (subagents running, tools being called) from one waiting on you.
-- agent_active is throttled by the CLI to at most one per session every 5 minutes.
alter table public.agent_events drop constraint agent_events_kind_check;
alter table public.agent_events add constraint agent_events_kind_check check (
  kind in (
    'session_start', 'session_end', 'prompt_submitted', 'agent_stopped', 'needs_input',
    'subagent_started', 'subagent_stopped', 'agent_active'
  )
);
