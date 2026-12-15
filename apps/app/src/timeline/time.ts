const MINUTE = 60_000;

/** Milliseconds since the epoch for an ISO string, or NaN when missing. */
export function toMs(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : NaN;
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function roundToMinute(ms: number): number {
  return Math.round(ms / MINUTE) * MINUTE;
}

export function minutes(n: number): number {
  return n * MINUTE;
}

/** The device's IANA time zone, e.g. America/Bogota. */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Start and end (exclusive) of a local calendar day as epoch milliseconds.
 * `day` is `YYYY-MM-DD`. Handles days that are 23 or 25 hours long around DST.
 */
export function localDayBounds(day: string, timeZone: string): { start: number; end: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`Expected a YYYY-MM-DD day, got ${day}`);
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return {
    start: localMidnight(y, m, d, timeZone),
    end: localMidnight(y, m, d + 1, timeZone),
  };
}

function localMidnight(year: number, month: number, day: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  // Two passes settle the offset even when it differs between the guess and the answer.
  let guess = wall - offsetMs(wall, timeZone);
  guess = wall - offsetMs(guess, timeZone);
  return guess;
}

/** Building a formatter is slow, so keep one per zone. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Local wall clock minus UTC at an instant, in milliseconds. */
function offsetMs(instant: number, timeZone: string): number {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return wall - Math.floor(instant / 1000) * 1000;
}
