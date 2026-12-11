import { machineLabel, type MachineRef } from '@/features/derived/machine';

/** A `feature_branches` row as the feature detail reads it. */
export type BranchLinkRow = { branch: string; origin: string | null; created_at: string | null };
/** A place where agent events on one of the feature's branches ran: null is the main checkout. */
export type BranchPlaceRow = { branch: string | null; worktree_path: string | null } & MachineRef;

export type BranchRow = {
  branch: string;
  /** start | auto_branch | idea_match | manual */
  origin: string;
  /** Whether agents ran on the branch in the repo's main checkout. */
  mainCheckout: boolean;
  /** Linked worktrees agents ran in, by absolute path. */
  worktrees: string[];
  /** Machines agents ran on, by `machineLabel`. */
  machines: string[];
};

const ORIGIN_LABELS: Record<string, string> = {
  start: 'teseo start',
  auto_branch: 'auto',
  idea_match: 'matched idea',
  manual: 'manual',
};

/**
 * V2.5: the feature's branches and the worktrees agents used on them, oldest link first.
 * A v1 `teseo start` link (features.repo_path and branch) shows too when no
 * `feature_branches` row names its branch.
 */
export function branchRows(
  links: readonly BranchLinkRow[],
  places: readonly BranchPlaceRow[],
  startBranch: string | null,
): BranchRow[] {
  const rows: BranchRow[] = [...links]
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .map((l) => ({ branch: l.branch, origin: l.origin ?? 'manual', mainCheckout: false, worktrees: [], machines: [] }));
  if (startBranch && !rows.some((r) => r.branch === startBranch)) {
    rows.unshift({ branch: startBranch, origin: 'start', mainCheckout: false, worktrees: [], machines: [] });
  }
  for (const p of places) {
    const row = rows.find((r) => r.branch === p.branch);
    if (!row) continue;
    if (!p.worktree_path) row.mainCheckout = true;
    else if (!row.worktrees.includes(p.worktree_path)) row.worktrees.push(p.worktree_path);
    const machine = machineLabel(p);
    if (machine && !row.machines.includes(machine)) row.machines.push(machine);
  }
  for (const r of rows) {
    r.worktrees.sort();
    r.machines.sort();
  }
  return rows;
}

/** "main checkout · STVCloudCachy · auto", "worktree idea-inbox-tests · auto", "no agent work yet · teseo start". */
export function describeBranch(row: BranchRow): string {
  const where: string[] = [];
  if (row.mainCheckout) where.push('main checkout');
  if (row.worktrees.length === 1) where.push(`worktree ${folderName(row.worktrees[0])}`);
  else if (row.worktrees.length > 1) where.push(`${row.worktrees.length} worktrees`);
  const place = where.length ? where.join(' + ') : 'no agent work yet';
  return [place, ...row.machines, ORIGIN_LABELS[row.origin] ?? row.origin].join(' · ');
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}
