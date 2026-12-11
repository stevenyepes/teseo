import { addDays } from '@/timeline';

/** `YYYY-MM-DD` of an instant in a time zone. */
export function localDay(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** Weekday of a `YYYY-MM-DD` day, 0 for Monday to 6 for Sunday. */
function weekday(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** The Monday on or before `day`. Weeks run Monday to Sunday. */
export function weekStartOf(day: string): string {
  return addDays(day, -weekday(day));
}

/** True for a well-formed `YYYY-MM-DD` string. */
export function isDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** A day written for people, e.g. "Monday, December 7". The day is read as a calendar date, not an instant. */
export function formatDay(day: string, options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
}

/** "Dec 7 – 13", or "Dec 28 – Jan 3" across months. */
export function formatWeek(weekStart: string): string {
  const end = addDays(weekStart, 6);
  const sameMonth = weekStart.slice(0, 7) === end.slice(0, 7);
  const first = formatDay(weekStart, { month: 'short', day: 'numeric' });
  const last = formatDay(end, sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' });
  return `${first} – ${last}`;
}

/** Wall-clock time of an instant, e.g. "09:30" or "9:30 AM" by locale. */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
