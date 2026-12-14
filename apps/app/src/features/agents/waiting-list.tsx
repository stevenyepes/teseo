import { router } from 'expo-router';
import type { AndroidSymbol } from 'expo-symbols';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatSince } from '@/features/board/agents';
import type { FeatureInfo, ProjectInfo } from '@/features/derived/use-timeline';
import { Icon } from '@/features/shell/icon';
import type { PrSummary } from '@/timeline';
import { radius, spacing, type, useColors } from '@/theme';

import { needsYouTitle, whereLabel } from './labels';
import type { AgentRun, WaitingItem } from './runs';

type Props = {
  items: WaitingItem[];
  runs: AgentRun[];
  prs: PrSummary[];
  features: ReadonlyMap<string, FeatureInfo>;
  projects: ReadonlyMap<string, ProjectInfo>;
  now: number;
};

type Line = { key: string; icon: AndroidSymbol; title: string; meta: string; since: string; featureId: string | null; lit: boolean };

/**
 * The board's "Waiting on you" (V2.11): agents that need Steven, then PRs (V2.14), then
 * features in Testing, across every project. Each row opens its feature.
 */
export function WaitingOnYou({ items, runs, prs, features, projects, now }: Props) {
  const colors = useColors();
  if (items.length === 0) return null;
  const prById = new Map(prs.map((p) => [p.id, p]));
  const runByKey = new Map(runs.flatMap((r) => [r, ...r.subagents]).map((r) => [r.key, r]));
  const lines = items.map((item): Line => {
    const feature = item.featureId ? features.get(item.featureId) : undefined;
    const featureTitle = feature?.title ?? null;
    if (item.kind === 'agent') {
      const run = runByKey.get(item.runKey);
      const project = item.projectId ? projects.get(item.projectId)?.name : null;
      return {
        key: `agent:${item.runKey}`,
        icon: 'error',
        title: needsYouTitle(run?.tool ?? null, item.detail),
        meta: [featureTitle ?? (project ? `Unassigned in ${project}` : 'Unassigned'), run && whereLabel(run), featureTitle && project]
          .filter(Boolean)
          .join(' · '),
        since: item.since,
        featureId: item.featureId,
        lit: true,
      };
    }
    if (item.kind === 'testing') {
      const at = new Date(item.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const sameDay = new Date(item.since).toDateString() === new Date(now).toDateString();
      return {
        key: `testing:${item.featureId}`,
        icon: 'science',
        title: `Test ${featureTitle ?? 'a feature'}`,
        meta: sameDay ? `In Testing since ${at}` : `In Testing since ${new Date(item.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
        since: item.since,
        featureId: item.featureId,
        lit: false,
      };
    }
    const pr = prById.get(item.pullRequestId);
    return {
      key: `pr:${item.pullRequestId}`,
      icon: 'merge',
      title: pr ? `PR #${pr.number} ready for your review` : 'PR ready for your review',
      meta: [featureTitle ?? pr?.title, pr?.checks === 'passed' ? 'checks passed' : null].filter(Boolean).join(' · '),
      since: item.since,
      featureId: item.featureId,
      lit: false,
    };
  });

  return (
    <View style={styles.section}>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[type.section, styles.grow, { color: colors.course }]}>
          WAITING ON YOU · {items.length}
        </Text>
        <Pressable onPress={() => router.navigate('/agents')} accessibilityRole="link" hitSlop={spacing.sm}>
          <Text style={[type.label, { color: colors.course }]}>All agents</Text>
        </Pressable>
      </View>
      <View style={[styles.list, { borderColor: colors.course, backgroundColor: colors.surface }]}>
        {lines.map((l, i) => (
          <Pressable
            key={l.key}
            onPress={() =>
              l.featureId ? router.push({ pathname: '/feature/[id]', params: { id: l.featureId } }) : router.navigate('/agents')
            }
            accessibilityRole="link"
            accessibilityLabel={`${l.title}. ${l.meta}. Waiting ${formatSince(l.since, now)}`}
            style={({ pressed }) => [
              styles.row,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
              l.lit && { backgroundColor: colors.courseTint },
              pressed && { opacity: 0.7 },
            ]}>
            <Icon name={l.icon} size={20} color={l.icon === 'science' ? colors.testing : colors.course} />
            <View style={styles.grow}>
              <Text style={[type.label, { color: colors.ink }]}>{l.title}</Text>
              {l.meta ? <Text style={[type.caption, { color: colors.ink2 }]}>{l.meta}</Text> : null}
            </View>
            <Text style={[type.label, { color: l.lit ? colors.course : colors.ink }]}>{formatSince(l.since, now)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  list: { borderWidth: 1.5, borderRadius: radius.lg, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
});
