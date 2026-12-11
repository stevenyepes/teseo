import type { Stage } from '@/db/schema';

export type LinkHintInput = {
  stage: Stage;
  title: string | null;
  slug: string | null;
  repo_path: string | null;
  branch: string | null;
  /** The project's repo folder name, which `teseo start` matches against. */
  repo_name: string | null;
  /** Agent time already counted for the feature (steering + waiting). */
  agentHours: number;
};

export type LinkHint = {
  /** What to run in the repo folder to link the current branch. */
  command: string;
  /** Folder name `teseo start` must run in, when the project has one. */
  repoName: string | null;
};

/**
 * Whether the feature detail should explain how agent time gets linked: only
 * when it has no `teseo start` link (repo and branch) and no agent time came
 * in some other way, such as a branch named after the slug or an assignment on
 * Today. Done features need no hint.
 */
export function linkHint(f: LinkHintInput): LinkHint | null {
  if (f.stage === 'done') return null;
  if (f.repo_path?.trim() && f.branch?.trim()) return null;
  if (f.agentHours > 0) return null;
  return { command: startCommand(f.slug, f.title), repoName: f.repo_name?.trim() || null };
}

/** `teseo start <slug>`, falling back to the quoted title for features without a slug. */
export function startCommand(slug: string | null, title: string | null): string {
  const s = slug?.trim();
  if (s) return `teseo start ${s}`;
  const t = (title ?? '').trim().replace(/["\\$`]/g, '');
  return `teseo start "${t}"`;
}
