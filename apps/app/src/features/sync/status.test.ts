import { describe, expect, it } from '@jest/globals';

import { dayMayBeMissing, isStale } from './status';

const now = Date.parse('2026-12-29T18:00:00Z');
const ago = (minutes: number) => now - minutes * 60_000;

describe('sync status', () => {
  it('is stale only when disconnected and last synced a while ago, or never', () => {
    expect(isStale({ connected: true, lastSyncedMs: ago(600) }, now)).toBe(false);
    expect(isStale({ connected: false, lastSyncedMs: ago(5) }, now)).toBe(false);
    expect(isStale({ connected: false, lastSyncedMs: ago(11) }, now)).toBe(true);
    expect(isStale({ connected: false, lastSyncedMs: null }, now)).toBe(true);
  });

  it('doubts days from the last sync on, not the ones before it', () => {
    const facts = { connected: false, lastSyncedMs: Date.parse('2026-12-15T18:00:00Z') };
    expect(dayMayBeMissing(facts, '2026-12-14', now, 'UTC')).toBe(false);
    expect(dayMayBeMissing(facts, '2026-12-15', now, 'UTC')).toBe(true);
    expect(dayMayBeMissing(facts, '2026-12-29', now, 'UTC')).toBe(true);
    expect(dayMayBeMissing({ ...facts, connected: true }, '2026-12-29', now, 'UTC')).toBe(false);
  });
});
