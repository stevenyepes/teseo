import type { LevelMetrics } from '@/timeline';

/** Level name in a sentence: "1 feature", "4+ features". */
export function inFlight(level: LevelMetrics): string {
  return `${level.label} feature${level.level === 1 ? '' : 's'} in flight`;
}

export function formatRate(rate: number | null): string {
  return rate === null ? '–' : rate.toFixed(2);
}

/**
 * J7, the multitasking answer in one or two sentences. No verdict until a level has
 * enough tracked hours (DESIGN.md rule 5), and no comparison until two levels do.
 */
export function weekVerdict(levels: readonly LevelMetrics[], minHours = 10): string {
  const ready = levels.filter((l) => l.hasEnoughData && l.finishedPerFocusHour !== null);
  const tracked = levels.filter((l) => l.trackedHours > 0);
  if (tracked.length === 0) return 'Nothing tracked this week yet.';

  if (ready.length === 0) {
    const closest = [...tracked].sort((a, b) => b.trackedHours - a.trackedHours)[0];
    return `No verdict yet: a level needs ${minHours} tracked hours. The closest is ${inFlight(closest)}, with ${closest.trackedHours.toFixed(1)} h.`;
  }

  if (ready.length === 1) {
    const [only] = ready;
    return `Only ${inFlight(only)} has ${minHours} hours so far, finishing ${formatRate(only.finishedPerFocusHour)} features per focus hour. Another level needs ${minHours} hours to compare.`;
  }

  const sorted = [...ready].sort((a, b) => (b.finishedPerFocusHour ?? 0) - (a.finishedPerFocusHour ?? 0));
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  if ((best.finishedPerFocusHour ?? 0) === (worst.finishedPerFocusHour ?? 0)) {
    return `Levels with enough data finish the same per focus hour (${formatRate(best.finishedPerFocusHour)}). Keep collecting.`;
  }
  return `You finished most per focus hour with ${inFlight(best)}: ${formatRate(best.finishedPerFocusHour)}, against ${formatRate(worst.finishedPerFocusHour)} with ${worst.label}.`;
}
