type HasId = { id: string };

/**
 * Which project the capture sheet preselects: the one last captured into on this
 * device, then the project open on the board, then the most recent project.
 * Ids that no longer exist (archived, hidden, deleted, another account) are skipped.
 */
export function pickProject<P extends HasId>(
  projects: readonly P[],
  remembered: string | null,
  boardProject: string | null | undefined,
): P | undefined {
  return (
    projects.find((p) => p.id === remembered) ??
    projects.find((p) => p.id === boardProject) ??
    projects.at(-1)
  );
}
