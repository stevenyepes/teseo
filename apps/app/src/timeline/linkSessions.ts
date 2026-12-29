import { isHelperBranch } from './helperBranch';
import { byTimeThenKind } from './order';
import { toMs } from './time';
import type {
  EventRow,
  FeatureBranchRow,
  FeatureRow,
  OverrideRow,
  ProjectLinks,
  ProjectRow,
  SessionLinks,
} from './types';

/** What `linkWork` works out: the feature and project of every piece of agent work. */
export type WorkLinks = {
  /** Link key to feature id, or null for Unassigned. */
  features: SessionLinks;
  /** Link key to project id, or null outside any known project. */
  projects: ProjectLinks;
  /** Event id to the link key of the piece it belongs to. Events without a session are left out. */
  keys: Map<string, string>;
};

/**
 * Resolves every agent session in `events` to a feature id, or null for Unassigned.
 * Same as `linkWork(...).features`; see there for the rules.
 */
export function linkSessions(
  events: readonly EventRow[],
  features: readonly FeatureRow[],
  overrides: readonly OverrideRow[],
  projects: readonly ProjectRow[] = [],
  featureBranches: readonly FeatureBranchRow[] = [],
): SessionLinks {
  return linkWork(events, features, overrides, projects, featureBranches).features;
}

/**
 * Splits agent sessions into pieces of work and links each piece to a feature and a
 * project (v2 spec "Auto-linking rules").
 *
 * Pieces: every event carries its repo and branch, so a session that switches branch
 * is split at the switch. The first piece keeps the session id as its link key; later
 * pieces get `<session id>#<id of their first event>`. Subagent events (`agent_id`)
 * belong to their parent's current piece, unless they report another repo or branch
 * (a subagent in its own worktree): then each such subagent and place gets a piece of
 * its own. Events with neither repo nor branch stay in the current piece, and so do events
 * on a helper agent's own worktree branch (`isHelperBranch`): one feature worked on by five
 * helpers is one piece, not six.
 *
 * Feature, first match wins:
 * 0. The latest `reassign_session` override for the piece's link key or for its whole
 *    session. A null feature_id there means the user moved it to Unassigned on purpose.
 * 1. A `teseo start` link: features.repo_path and features.branch match the piece.
 * 2. Unassigned branches stay without a feature: `main`, `master`, `develop`,
 *    `release/*`, the project's `default_branch`, and detached HEAD (repo, no branch).
 * 3. A `feature_branches` row for the piece's (project, branch).
 * 4. The branch contains a feature's slug as a whole word (v1 rule 2), e.g.
 *    `feat/idea-inbox` contains `idea-inbox` but `rapid` does not contain `api`.
 *    Features of the piece's project win over others. Ties go to the longest slug,
 *    then the feature whose stage changed last.
 * 5. Otherwise null.
 *
 * Project: the linked feature's project; else the project whose `repo_key` is the
 * piece's; else, for v1 rows and projects without a repo key, the project whose
 * `repo_name` is the repo folder name; else null.
 *
 * `agent_events.feature_id` is ignored: links are derived here at read time.
 */
export function linkWork(
  events: readonly EventRow[],
  features: readonly FeatureRow[],
  overrides: readonly OverrideRow[],
  projects: readonly ProjectRow[] = [],
  featureBranches: readonly FeatureBranchRow[] = [],
): WorkLinks {
  const reassigned = latestReassignments(overrides);
  const { pieces, keys } = splitSessions(events);
  // Built on first use: most calls (a few events, many features) never need them.
  let featureIdSet: Set<string> | null = null;
  const featureIds = () => (featureIdSet ??= new Set(features.map((f) => f.id)));
  let projectMap: Map<string, string | null> | null = null;
  const projectOfFeature = () => (projectMap ??= new Map(features.map((f) => [f.id, f.project_id ?? null])));
  let startLinks: Map<string, Map<string, FeatureRow[]>> | null = null;
  const out: WorkLinks = { features: new Map(), projects: new Map(), keys };

  for (const piece of pieces) {
    const projectId = projectFor(piece.place, projects);
    const project = projects.find((p) => p.id === projectId);
    let featureId: string | null;
    const override = reassigned.get(piece.key) ?? reassigned.get(piece.sessionId);
    if (override) featureId = override.featureId;
    else
      featureId =
        byStartLink(piece.place, () => (startLinks ??= startLinkIndex(features))) ??
        (isUnassignedBranch(piece.place, project)
          ? null
          : (byFeatureBranch(piece.place, projectId, featureBranches, featureIds) ??
            bySlug(piece.place, projectId, features) ??
            null));
    out.features.set(piece.key, featureId);
    out.projects.set(piece.key, (featureId && projectOfFeature().get(featureId)) || projectId);
  }
  return out;
}

type Place = {
  repoKey: string | null;
  repoPath: string | null;
  branch: string | null;
};
/** `borrowed`: opened by a helper before its session said where it works, so the next real place replaces it. */
type Piece = { key: string; sessionId: string; place: Place; agentId?: string; borrowed?: boolean };

function placeOf(e: EventRow): Place {
  return {
    repoKey: e.repo_key?.toLowerCase() || null,
    repoPath: normalizePath(e.repo_path),
    branch: e.branch || null,
  };
}

/** Events with neither repo nor branch say nothing about where the work happened. */
function hasPlace(p: Place): boolean {
  return !!(p.repoKey || p.repoPath || p.branch);
}

function samePlace(a: Place, b: Place): boolean {
  return (a.repoKey ?? a.repoPath) === (b.repoKey ?? b.repoPath) && a.branch === b.branch;
}

function splitSessions(events: readonly EventRow[]): {
  pieces: Piece[];
  keys: Map<string, string>;
} {
  const sorted = events
    .filter((e) => e.session_id)
    .map((e) => ({ ...e, at: toMs(e.occurred_at) }))
    .sort((a, b) => byTimeThenKind(a, b) || a.id.localeCompare(b.id));

  const pieces: Piece[] = [];
  const keys = new Map<string, string>();
  // Per session: its current main piece, and each subagent's pieces on other places.
  const main = new Map<string, Piece>();
  const sub = new Map<string, Piece[]>();

  const seen = new Set<string>();
  const open = (sessionId: string, place: Place, firstEventId: string, agentId?: string): Piece => {
    const key = seen.has(sessionId) ? `${sessionId}#${firstEventId}` : sessionId;
    seen.add(sessionId);
    const piece: Piece = { key, sessionId, place, agentId };
    pieces.push(piece);
    return piece;
  };

  for (const e of sorted) {
    const sessionId = e.session_id as string;
    const place = placeOf(e);
    const current = main.get(sessionId);
    const fits = (p: Piece) => !hasPlace(place) || !hasPlace(p.place) || samePlace(p.place, place);
    let piece: Piece;

    if (isHelperBranch(place.branch)) {
      piece = current ?? open(sessionId, { ...place, branch: null }, e.id);
      if (!current) {
        piece.borrowed = true;
        main.set(sessionId, piece);
      }
    } else if (current && (current.borrowed || fits(current))) {
      if (hasPlace(place) && (current.borrowed || !hasPlace(current.place))) {
        current.place = place;
        current.borrowed = false;
      }
      piece = current;
    } else if (e.agent_id && hasPlace(place)) {
      // A subagent somewhere else than its parent, e.g. in its own worktree.
      const mine = sub.get(sessionId) ?? [];
      let found = mine.find((p) => p.agentId === e.agent_id && samePlace(p.place, place));
      if (!found) {
        found = open(sessionId, place, e.id, e.agent_id);
        mine.push(found);
        sub.set(sessionId, mine);
      }
      piece = found;
    } else {
      piece = open(sessionId, place, e.id);
      main.set(sessionId, piece);
    }
    keys.set(e.id, piece.key);
  }
  return { pieces, keys };
}

function latestReassignments(overrides: readonly OverrideRow[]): Map<string, { featureId: string | null }> {
  const out = new Map<string, { featureId: string | null }>();
  const sorted = overrides
    .filter((o) => o.kind === 'reassign_session' && o.session_id)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  for (const o of sorted) out.set(o.session_id as string, { featureId: o.feature_id || null });
  return out;
}

function projectFor(place: Place, projects: readonly ProjectRow[]): string | null {
  if (place.repoKey) {
    const byKey = projects.find((p) => p.repo_key?.toLowerCase() === place.repoKey);
    if (byKey) return byKey.id;
  }
  const folder = place.repoPath?.split('/').pop();
  if (!folder) return null;
  const byFolder = projects
    .filter((p) => !p.repo_key && p.repo_name === folder)
    .sort((a, b) => a.id.localeCompare(b.id))[0];
  return byFolder?.id ?? null;
}

const UNASSIGNED_BRANCHES = new Set(['main', 'master', 'develop']);

function isUnassignedBranch(place: Place, project: ProjectRow | undefined): boolean {
  if (!place.branch) return !!(place.repoKey || place.repoPath);
  return (
    UNASSIGNED_BRANCHES.has(place.branch) ||
    place.branch.startsWith('release/') ||
    (!!project?.default_branch && place.branch === project.default_branch)
  );
}

/** Features with a branch by normalised repo path and branch, in their input order. */
function startLinkIndex(features: readonly FeatureRow[]): Map<string, Map<string, FeatureRow[]>> {
  const index = new Map<string, Map<string, FeatureRow[]>>();
  for (const f of features) {
    const repoPath = normalizePath(f.repo_path);
    if (!f.branch || !repoPath) continue;
    let byBranch = index.get(repoPath);
    if (!byBranch) index.set(repoPath, (byBranch = new Map()));
    const list = byBranch.get(f.branch) ?? [];
    list.push(f);
    byBranch.set(f.branch, list);
  }
  return index;
}

function byStartLink(place: Place, index: () => Map<string, Map<string, FeatureRow[]>>): string | undefined {
  if (!place.repoPath || !place.branch) return undefined;
  return pick(index().get(place.repoPath)?.get(place.branch) ?? [])?.id;
}

function byFeatureBranch(
  place: Place,
  projectId: string | null,
  links: readonly FeatureBranchRow[],
  featureIds: () => Set<string>,
): string | undefined {
  if (!projectId || !place.branch) return undefined;
  const match = links
    .filter(
      (l) => l.project_id === projectId && l.branch === place.branch && l.feature_id && featureIds().has(l.feature_id),
    )
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
  return match?.feature_id ?? undefined;
}

function bySlug(place: Place, projectId: string | null, features: readonly FeatureRow[]): string | undefined {
  if (!place.branch) return undefined;
  const branch = place.branch.toLowerCase();
  let matches = features.filter((f) => f.slug && containsWord(branch, f.slug.toLowerCase()));
  const inProject = matches.filter((f) => projectId && f.project_id === projectId);
  if (inProject.length > 0) matches = inProject;
  return pick(matches)?.id;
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
  return path.length > 1 && path.endsWith('/') ? path.replace(/\/+$/, '') : path;
}
