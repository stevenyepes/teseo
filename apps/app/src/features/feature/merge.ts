import type { SessionLinks } from '@/timeline';

export type MergeCandidate = { id: string; title: string | null; title_generated?: number | null };

/**
 * Which feature survives a merge started from `current`'s page. A feature still named
 * after its branch merges into a named one; otherwise the other feature merges into the
 * one whose page is open ("moves its branches and agent runs here").
 */
export function mergeDirection<T extends MergeCandidate>(current: T, other: T): { source: T; target: T } {
  if (current.title_generated && !other.title_generated) return { source: current, target: other };
  return { source: other, target: current };
}

/** Link keys of the pieces of agent work the engine links to `featureId`. */
export function piecesOf(links: SessionLinks, featureId: string): string[] {
  const keys: string[] = [];
  for (const [key, id] of links) if (id === featureId) keys.push(key);
  return keys.sort();
}
