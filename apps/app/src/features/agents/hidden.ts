import type { PrSummary, WaitingItem } from '@/timeline';

type ProjectFlag = { id: string; hidden?: number | null };
type FeatureProject = { id: string; project_id: string | null };

/** Waiting on you without the items of hidden projects. The engine still sees their history. */
export function withoutHidden(
  items: WaitingItem[],
  projects: readonly ProjectFlag[],
  features: readonly FeatureProject[],
  prs: readonly Pick<PrSummary, 'id' | 'projectId'>[],
): WaitingItem[] {
  const hidden = new Set(projects.filter((p) => p.hidden === 1).map((p) => p.id));
  if (hidden.size === 0) return items;
  const featureProject = new Map(features.map((f) => [f.id, f.project_id]));
  const prProject = new Map(prs.map((p) => [p.id, p.projectId]));
  return items.filter((item) => {
    // A reassigned run belongs to its feature's project, whatever repo it ran in.
    const project =
      (item.featureId ? featureProject.get(item.featureId) : null) ??
      (item.kind === 'agent' ? item.projectId : item.kind === 'pr' ? prProject.get(item.pullRequestId) : null);
    return !project || !hidden.has(project);
  });
}
