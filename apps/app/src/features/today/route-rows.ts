import type { TimeState } from '@/db/schema';
import type { RouteStretch } from '@/timeline';

export const STATE_LABELS: Record<TimeState, string> = {
  discovery: 'Discovery',
  testing: 'Testing',
  reviewing: 'Reviewing',
  steering: 'Steering',
  waiting: 'Waiting on agents',
  away: 'Away',
};

export type RouteRow =
  | { kind: 'stretch'; key: string; stretch: RouteStretch }
  | { kind: 'gap'; key: string; start: number; end: number };

const MINUTE = 60_000;

/** The route top to bottom: each stretch, with a gap row wherever nothing was tracked. */
export function routeRows(stretches: readonly RouteStretch[]): RouteRow[] {
  const rows: RouteRow[] = [];
  let last: number | null = null;
  for (const s of stretches) {
    if (last !== null && s.start > last) rows.push({ kind: 'gap', key: `gap-${last}`, start: last, end: s.start });
    rows.push({ kind: 'stretch', key: `${s.start}-${s.state}`, stretch: s });
    last = s.end;
  }
  return rows;
}

/** Row height for a stretch: longer stretches take more room, within limits. */
export function rowHeight(start: number, end: number): number {
  const mins = (end - start) / MINUTE;
  return Math.round(Math.min(168, Math.max(56, 40 + mins * 0.8)));
}
