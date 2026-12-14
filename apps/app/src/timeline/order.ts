import type { EventRow } from './types';

/** Order of events that share a timestamp, so a session's story reads start to end. */
const KIND_ORDER = [
  'session_start',
  'prompt_submitted',
  'subagent_started',
  'agent_active',
  'cwd_changed',
  'task_created',
  'task_completed',
  'git_commit',
  'git_push',
  'pr_created',
  'needs_input',
  'subagent_stopped',
  'agent_stopped',
  'agent_failed',
  'agent_interrupted',
  'session_end',
];

/** Oldest first, ties broken by kind. `at` is the event's time in epoch milliseconds. */
export function byTimeThenKind(a: Pick<EventRow, 'kind'> & { at: number }, b: Pick<EventRow, 'kind'> & { at: number }) {
  return a.at - b.at || KIND_ORDER.indexOf(a.kind ?? '') - KIND_ORDER.indexOf(b.kind ?? '');
}
