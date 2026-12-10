import type { WorkMode } from '@/db/schema';

export const MODE_LABELS: Record<WorkMode, string> = {
  single: 'Single task',
  parallel_agents: 'Parallel agents',
  multi_project: 'Multiple projects',
};

export function formatDuration(startIso: string, endIso?: string | null): string {
  const ms = (endIso ? Date.parse(endIso) : Date.now()) - Date.parse(startIso);
  const minutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
