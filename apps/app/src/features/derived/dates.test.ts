import { describe, expect, it } from '@jest/globals';

import { isDay, localDay, weekStartOf } from './dates';

describe('dates', () => {
  it('weeks start on Monday', () => {
    expect(weekStartOf('2026-12-07')).toBe('2026-12-07'); // Monday
    expect(weekStartOf('2026-12-11')).toBe('2026-12-07'); // Friday
    expect(weekStartOf('2026-12-13')).toBe('2026-12-07'); // Sunday
    expect(weekStartOf('2027-01-01')).toBe('2026-12-28'); // across the year
  });

  it('reads the local day of an instant', () => {
    expect(localDay(Date.parse('2026-12-11T03:00:00Z'), 'America/Bogota')).toBe('2026-12-10');
    expect(localDay(Date.parse('2026-12-11T03:00:00Z'), 'Europe/Madrid')).toBe('2026-12-11');
  });

  it('checks route params', () => {
    expect(isDay('2026-12-07')).toBe(true);
    expect(isDay('2026-13-40')).toBe(false);
    expect(isDay(undefined)).toBe(false);
  });
});
