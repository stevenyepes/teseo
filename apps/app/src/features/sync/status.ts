import { localDay } from '@/features/derived/dates';

/** Disconnected and last synced longer ago than this: what the screen shows may be missing work. */
export const STALE_AFTER_MS = 10 * 60 * 1000;

export type SyncFacts = {
  connected: boolean;
  /** Null when this device never finished a sync. */
  lastSyncedMs: number | null;
};

/** Whether this device may be missing work done elsewhere. */
export function isStale({ connected, lastSyncedMs }: SyncFacts, now: number): boolean {
  return !connected && (lastSyncedMs === null || now - lastSyncedMs > STALE_AFTER_MS);
}

/** Whether nothing tracked on `day` could just mean the day never reached this device. */
export function dayMayBeMissing(facts: SyncFacts, day: string, now: number, timeZone: string): boolean {
  return isStale(facts, now) && (facts.lastSyncedMs === null || localDay(facts.lastSyncedMs, timeZone) <= day);
}
