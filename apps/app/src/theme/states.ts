import type { Palette } from './colors';

/**
 * Time states from the v1 spec, plus Reviewing (v2 V2.13, a focus state like Testing).
 * Each has a colour and a line form, so it reads without colour too.
 */
export type TimeState = 'discovery' | 'testing' | 'reviewing' | 'steering' | 'waiting';

export const stateLine: Record<TimeState, { width: number; dash?: number[] }> = {
  discovery: { width: 7 },
  testing: { width: 7, dash: [8, 5] },
  reviewing: { width: 7, dash: [3, 4] },
  steering: { width: 4 },
  waiting: { width: 2 },
};

export function stateColor(colors: Palette, state: TimeState): string {
  return colors[state];
}
