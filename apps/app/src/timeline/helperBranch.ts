/**
 * The branch Claude Code gives a subagent that works in a worktree of its own, such as
 * `worktree-agent-a2ad66611349c88af`. It names a helper, not a feature: its work belongs to
 * the session that started it. Same rule as `is_helper_branch` in `cli/src/link.rs`.
 */
export function isHelperBranch(branch: string | null | undefined): boolean {
  return /^worktree-agent-[0-9a-f]{8,}$/.test(branch ?? '');
}
