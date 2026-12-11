import type { DaySession, RouteStretch } from '@/timeline';

/**
 * What an Unassigned stretch is called on Today: "Unassigned in teseo" when its agent
 * sessions ran in known projects (V2.5, from `DaySession.projectId`), else "Unassigned".
 */
export function unassignedLabel(
  stretch: Pick<RouteStretch, 'sessionIds'>,
  sessions: readonly Pick<DaySession, 'sessionId' | 'projectId'>[],
  projectName: (id: string) => string | null,
): string {
  const names = new Set<string>();
  for (const s of sessions) {
    if (!s.projectId || !stretch.sessionIds.includes(s.sessionId)) continue;
    const name = projectName(s.projectId);
    if (name) names.add(name);
  }
  const list = [...names].sort((a, b) => a.localeCompare(b));
  if (list.length === 0) return 'Unassigned';
  if (list.length === 1) return `Unassigned in ${list[0]}`;
  return `Unassigned in ${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}
