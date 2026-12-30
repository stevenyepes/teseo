import { formatClock } from '@/features/derived/dates';
import { formatHours } from '@/features/feature/totals';
import type { DayMap, MapLane } from '@/timeline';

const HOUR = 3_600_000;
const STEPS = [1, 2, 3, 4, 6, 12];

export type Axis = { start: number; end: number; ticks: number[] };

/** Whole local hours around the day's work, with at most `maxTicks` labelled hours. */
export function mapAxis({ lanes }: Pick<DayMap, 'lanes'>, maxTicks: number): Axis {
  const all = lanes.flatMap((l) => [...l.running, ...l.needed, ...l.attention]);
  const start = new Date(Math.min(...all.map((i) => i.start))).setMinutes(0, 0, 0);
  const last = Math.max(...all.map((i) => i.end));
  const floor = new Date(last).setMinutes(0, 0, 0);
  const end = floor < last ? floor + HOUR : last;
  const hours: number[] = [];
  for (let t = start; t <= end; t += HOUR) hours.push(t);
  for (const step of STEPS) {
    const ticks = hours.filter((t) => new Date(t).getHours() % step === 0);
    if (ticks.length <= maxTicks) return { start, end, ticks };
  }
  return { start, end, ticks: [start] };
}

export function totalMs(list: MapLane['needed']): number {
  return list.reduce((sum, i) => sum + i.end - i.start, 0);
}

const hours = (ms: number) => formatHours(ms / HOUR);

/** What the map shows, in words: how much ran side by side, and which feature waited longest. */
export function mapSummary(map: DayMap, title: (lane: MapLane) => string): string {
  const parts: string[] = [];
  if (map.peak >= 2) {
    parts.push(`Agents worked side by side for ${hours(map.parallelMs)}, on up to ${map.peak} features at once.`);
  } else if (map.peak === 1) parts.push('Agents worked on one feature at a time.');
  const w = map.longestWait;
  if (w) parts.push(`${title(map.lanes[w.lane])} waited longest: ${hours(w.end - w.start)} from ${formatClock(w.start)}.`);
  return parts.join(' ');
}

/** One lane for a screen reader. */
export function laneLabel(lane: MapLane, title: string): string {
  const parts = [
    ['agents working', totalMs(lane.running)],
    ['waiting on you', totalMs(lane.needed)],
    ['your attention', totalMs(lane.attention)],
  ] as const;
  return [title, ...parts.filter(([, ms]) => ms > 0).map(([what, ms]) => `${what} ${hours(ms)}`)].join(', ');
}
