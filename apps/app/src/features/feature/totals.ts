import type { Stage } from '@/db/schema';
import { isBounce } from '@/features/board/stages';
import { deriveTimeline, type TimelineInputs } from '@/timeline';
import { localDayBounds, systemTimeZone } from '@/timeline/time';

/** J5: what one feature cost, in minutes of each attention state. */
export type FeatureTotals = {
  discovery: number;
  testing: number;
  steering: number;
  waiting: number;
  /** Discovery plus Testing (spec "Focus time"). */
  focus: number;
  bounces: number;
  /** Local calendar days from leaving Idea to Done (or today), counting both ends. Null while an idea. */
  calendarDays: number | null;
};

export type TotalsOptions = {
  now?: Date | string;
  timeZone?: string;
  /** When the feature was created; days before it are skipped. Defaults to its first stage change. */
  createdAt?: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Events from this long before a day are passed to the engine, so it knows which
 * sessions are open at midnight. Matches the engine's default 180 minute session gap.
 */
const LOOKBACK_MS = 3 * 60 * 60 * 1000;

/**
 * Totals for one feature: the derived timeline of every local day from the feature's
 * creation to Done (or now), summed over the stretches attributed to it. Overrides
 * apply as they do on Today, so a fix there changes these numbers too.
 *
 * `inputs.events` should cover the feature's lifetime plus a few hours before it.
 */
export function featureTotals(
  featureId: string,
  inputs: TimelineInputs,
  options: TotalsOptions = {},
): FeatureTotals {
  const timeZone = options.timeZone ?? systemTimeZone();
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const feature = inputs.features.find((f) => f.id === featureId);
  const changes = inputs.stageChanges
    .filter((c) => c.feature_id === featureId)
    .sort((a, b) => (a.changed_at ?? '').localeCompare(b.changed_at ?? ''));

  const totals: FeatureTotals = {
    discovery: 0,
    testing: 0,
    steering: 0,
    waiting: 0,
    focus: 0,
    bounces: changes.filter((c) => isBounce(c.from_stage as Stage | null, c.to_stage as Stage))
      .length,
    calendarDays: null,
  };
  if (!feature) return totals;

  const doneAt =
    feature.stage === 'done'
      ? Date.parse(changes.filter((c) => c.to_stage === 'done').at(-1)?.changed_at ?? '')
      : NaN;
  const end = Number.isFinite(doneAt) ? Math.min(doneAt, now) : now;

  const started = changes.find((c) => c.from_stage === 'idea' || (c.to_stage && c.to_stage !== 'idea'));
  if (feature.stage !== 'idea' && started?.changed_at) {
    const first = localDay(Date.parse(started.changed_at), timeZone);
    totals.calendarDays = daysBetween(first, localDay(end, timeZone)) + 1;
  }

  // Time can be attributed from the moment the feature exists (a session on its branch
  // while it is still an idea counts as Waiting or Steering for it).
  const createdAt = Date.parse(options.createdAt ?? changes[0]?.changed_at ?? '');
  const from = Number.isFinite(createdAt) ? createdAt : end;
  const events = [...inputs.events].sort((a, b) =>
    (a.occurred_at ?? '').localeCompare(b.occurred_at ?? ''),
  );

  for (let day = localDay(from, timeZone); day <= localDay(end, timeZone); day = nextDay(day)) {
    const bounds = localDayBounds(day, timeZone);
    const lo = new Date(bounds.start - LOOKBACK_MS).toISOString();
    const hi = new Date(bounds.end).toISOString();
    const dayEvents = events.filter((e) => (e.occurred_at ?? '') >= lo && (e.occurred_at ?? '') < hi);
    const testing = inputs.testingSessions.some(
      (t) => (t.started_at ?? '') < hi && (t.ended_at == null || t.ended_at >= lo),
    );
    if (dayEvents.length === 0 && !testing) continue;

    const stretches = deriveTimeline(
      day,
      { ...inputs, events: dayEvents },
      { timeZone, now: new Date(end).toISOString() },
    );
    for (const s of stretches) {
      if (s.featureId !== featureId || s.state === 'away') continue;
      totals[s.state] += (Date.parse(s.end) - Date.parse(s.start)) / 60_000;
    }
  }
  totals.focus = totals.discovery + totals.testing;
  return totals;
}

/** `YYYY-MM-DD` of an instant in a time zone. */
export function localDay(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** "3 h 20 min", "45 min", "0 min". */
export function formatMinutes(total: number): string {
  const m = Math.round(total);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** Lead number: hours with one decimal, "0" when nothing was tracked. */
export function formatHours(total: number): string {
  const h = Math.round(total / 6) / 10;
  return h === 0 ? '0' : h.toFixed(1).replace(/\.0$/, '');
}
