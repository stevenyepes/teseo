import { minutes, toMs } from './time';
import type { FeatureRow, StageChangeRow } from './types';

const IN_PROGRESS = new Set(['discovery', 'orchestrating', 'testing']);

/**
 * Features in progress (Discovery, Orchestrating or Testing) with nothing tracked and no
 * stage move for `stalledDays` (default 7) before `until`, longest quiet first. This is
 * `insights().flow.stalled`. `lastTracked` holds each feature's latest tracked instant
 * (end of a stretch) in the span; stage moves after `now` are ignored.
 */
export function stalledFeatures(
  features: readonly FeatureRow[],
  stageChanges: readonly StageChangeRow[],
  lastTracked: ReadonlyMap<string, number>,
  until: number,
  now: number,
  stalledDays = 7,
): { featureId: string; quietMs: number }[] {
  const lastMove = new Map<string, number>();
  for (const c of stageChanges) {
    const t = toMs(c.changed_at);
    if (!c.feature_id || !Number.isFinite(t) || t > now) continue;
    lastMove.set(c.feature_id, Math.max(t, lastMove.get(c.feature_id) ?? 0));
  }
  const quietFor = minutes(stalledDays * 24 * 60);
  return features
    .filter((f) => IN_PROGRESS.has(f.stage ?? ''))
    .map((f) => {
      const seen = Math.max(lastTracked.get(f.id) ?? 0, lastMove.get(f.id) ?? 0, toMs(f.stage_changed_at) || 0);
      return { featureId: f.id, quietMs: until - seen };
    })
    .filter((s) => s.quietMs >= quietFor && s.quietMs < until)
    .sort((a, b) => b.quietMs - a.quietMs || a.featureId.localeCompare(b.featureId));
}
