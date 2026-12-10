import type { Stage } from '@/db/schema';

export const STAGE_LABELS: Record<Stage, string> = {
  idea: 'Idea',
  discovery: 'Discovery',
  orchestrating: 'Orchestrating',
  testing: 'Testing',
  done: 'Done',
};

/** A move from testing back to orchestrating counts as a bounce-back (rework proxy). */
export function isBounce(from: Stage | null, to: Stage): boolean {
  return from === 'testing' && to === 'orchestrating';
}
