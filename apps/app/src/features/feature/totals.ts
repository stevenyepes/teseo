import type { Stage } from '@/db/schema';
import { isBounce } from '@/features/board/stages';
import { addDays, type AttentionTotals, featureAttention, type TimelineInputs } from '@/timeline';
import { localDayBounds, systemTimeZone } from '@/timeline/time';

/** J5: what one feature cost. Hours come from the metrics engine (T2.3). */
export type FeatureTotals = AttentionTotals & {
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
/** Events this long before a day can still open a session at midnight (the engine's 180 min gap). */
const LOOKBACK_MS = 3 * 60 * 60 * 1000;

/**
 * Totals for one feature over its life, from creation to Done (or now): the
 * metrics engine's attention totals for the stretches linked to it, plus
 * bounce-backs and calendar days.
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
  const bounces = changes.filter((c) =>
    isBounce(c.from_stage as Stage | null, c.to_stage as Stage),
  ).length;
  if (!feature) {
    return { ...featureAttention(featureId, [], inputs), bounces, calendarDays: null };
  }

  const doneAt =
    feature.stage === 'done'
      ? Date.parse(changes.filter((c) => c.to_stage === 'done').at(-1)?.changed_at ?? '')
      : NaN;
  const end = Number.isFinite(doneAt) ? Math.min(doneAt, now) : now;

  let calendarDays: number | null = null;
  const started = changes.find((c) => c.to_stage && c.to_stage !== 'idea');
  if (feature.stage !== 'idea' && started?.changed_at) {
    const first = localDay(Date.parse(started.changed_at), timeZone);
    calendarDays = daysBetween(first, localDay(end, timeZone)) + 1;
  }

  // Time can count from the moment the feature exists: a session on its branch while it
  // is still an idea is Waiting or Steering for it. Days with no signal are skipped.
  const createdAt = Date.parse(options.createdAt ?? changes[0]?.changed_at ?? '');
  const from = Number.isFinite(createdAt) ? createdAt : end;
  const days: string[] = [];
  for (let day = localDay(from, timeZone); day <= localDay(end, timeZone); day = addDays(day, 1)) {
    const bounds = localDayBounds(day, timeZone);
    const lo = new Date(bounds.start - LOOKBACK_MS).toISOString();
    const hi = new Date(bounds.end).toISOString();
    const active =
      inputs.events.some((e) => (e.occurred_at ?? '') >= lo && (e.occurred_at ?? '') < hi) ||
      inputs.testingSessions.some(
        (t) => (t.started_at ?? '') < hi && (t.ended_at == null || t.ended_at >= lo),
      );
    if (active) days.push(day);
  }

  const attention = featureAttention(featureId, days, inputs, {
    timeZone,
    now: new Date(end).toISOString(),
  });
  return { ...attention, bounces, calendarDays };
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

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** Hours as "3 h 20 min", "45 min", "0 min". */
export function formatHours(hours: number): string {
  const m = Math.round(hours * 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** Lead number: hours with one decimal, "0" when nothing was tracked. */
export function formatLeadHours(hours: number): string {
  const h = Math.round(hours * 10) / 10;
  return h === 0 ? '0' : h.toFixed(1).replace(/\.0$/, '');
}
