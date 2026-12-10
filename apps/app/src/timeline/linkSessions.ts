import type { EventRow, FeatureRow, OverrideRow, ProjectRow, SessionLinks } from './types';

/**
 * Resolves every agent session in `events` to a feature id, or null for Unassigned.
 *
 * Rules, first match wins (spec "Linking a session to a feature"):
 * 0. The latest `reassign_session` override for the session. A null feature_id
 *    there means the user moved it to Unassigned on purpose.
 * 1. The session's repo and branch match a feature linked with `teseo start`
 *    (features.repo_path and features.branch).
 * 2. The session's branch contains a feature's slug as a whole word, e.g.
 *    `feat/idea-inbox` contains `idea-inbox` but `rapid` does not contain `api`.
 *    When `projects` are given, features of the project whose repo_name is the
 *    repo folder name are preferred, so equal slugs in two projects do not clash.
 * 3. Otherwise null.
 *
 * A session can move between branches, so rules 1 and 2 try each (repo, branch)
 * the session reported, newest first. Rule 1 on any of them beats rule 2.
 * Ties go to the longest slug, then the feature whose stage changed last.
 *
 * `agent_events.feature_id` is ignored: the link is derived here at read time.
 */
export function linkSessions(
  events: readonly EventRow[],
  features: readonly FeatureRow[],
  overrides: readonly OverrideRow[],
  projects: readonly ProjectRow[] = [],
): SessionLinks {
  const reassigned = latestReassignments(overrides);
  const locations = sessionLocations(events);
  const links: SessionLinks = new Map();

  for (const [sessionId, places] of locations) {
    if (reassigned.has(sessionId)) {
      links.set(sessionId, reassigned.get(sessionId) ?? null);
      continue;
    }
    links.set(sessionId, byStartLink(places, features) ?? bySlug(places, features, projects) ?? null);
  }
  return links;
}

type Place = { repoPath: string | null; branch: string | null };

/** Distinct (repo, branch) pairs per session, newest first. */
function sessionLocations(events: readonly EventRow[]): Map<string, Place[]> {
  const sorted = [...events]
    .filter((e) => e.session_id)
    .sort((a, b) => Date.parse(b.occurred_at ?? '') - Date.parse(a.occurred_at ?? ''));
  const out = new Map<string, Place[]>();
  for (const e of sorted) {
    const id = e.session_id as string;
    const places = out.get(id) ?? [];
    const place = { repoPath: normalizePath(e.repo_path), branch: e.branch || null };
    if (!places.some((p) => p.repoPath === place.repoPath && p.branch === place.branch)) {
      places.push(place);
    }
    out.set(id, places);
  }
  return out;
}

function latestReassignments(overrides: readonly OverrideRow[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const sorted = overrides
    .filter((o) => o.kind === 'reassign_session' && o.session_id)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  for (const o of sorted) out.set(o.session_id as string, o.feature_id || null);
  return out;
}

function byStartLink(places: Place[], features: readonly FeatureRow[]): string | undefined {
  for (const place of places) {
    if (!place.repoPath || !place.branch) continue;
    const matches = features.filter(
      (f) => f.branch && normalizePath(f.repo_path) === place.repoPath && f.branch === place.branch,
    );
    const best = pick(matches);
    if (best) return best.id;
  }
  return undefined;
}

function bySlug(
  places: Place[],
  features: readonly FeatureRow[],
  projects: readonly ProjectRow[],
): string | undefined {
  for (const place of places) {
    if (!place.branch) continue;
    const branch = place.branch.toLowerCase();
    let matches = features.filter((f) => f.slug && containsWord(branch, f.slug.toLowerCase()));
    const folder = place.repoPath?.split('/').pop();
    const projectIds = new Set(projects.filter((p) => folder && p.repo_name === folder).map((p) => p.id));
    const inProject = matches.filter((f) => f.project_id && projectIds.has(f.project_id));
    if (inProject.length > 0) matches = inProject;
    const best = pick(matches);
    if (best) return best.id;
  }
  return undefined;
}

/** Longest slug first, then the most recent stage change, then id for stable output. */
function pick(matches: FeatureRow[]): FeatureRow | undefined {
  return [...matches].sort(
    (a, b) =>
      (b.slug?.length ?? 0) - (a.slug?.length ?? 0) ||
      (b.stage_changed_at ?? '').localeCompare(a.stage_changed_at ?? '') ||
      a.id.localeCompare(b.id),
  )[0];
}

function containsWord(haystack: string, word: string): boolean {
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(word, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : haystack[at - 1];
    const after = haystack[at + word.length] ?? '';
    if (!isWordChar(before) && !isWordChar(after)) return true;
    from = at + 1;
  }
}

function isWordChar(c: string): boolean {
  return /[a-z0-9]/i.test(c);
}

function normalizePath(path: string | null | undefined): string | null {
  if (!path) return null;
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}
