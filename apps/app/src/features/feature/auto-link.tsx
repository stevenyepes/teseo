import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import type { Stage } from '@/db/schema';
import { STAGE_LABELS } from '@/features/board/stages';
import { LOOKBACK_MS, useTimelineInputs } from '@/features/derived/use-timeline';
import { divider, MainButton, OutlineButton, Section } from '@/features/shell/ui';
import { radius, spacing, type, useColors } from '@/theme';
import { linkWork } from '@/timeline';

import { mergeFeatures, renameFeature } from './actions';
import { type BranchLinkRow, type BranchPlaceRow, branchRows, describeBranch } from './branches';
import { Field } from './field';
import { mergeDirection, piecesOf } from './merge';
import {
  FEATURE_BRANCH_PLACES_SQL,
  FEATURE_BRANCHES_SQL,
  type FeatureDetailRow,
  MERGE_CANDIDATES_SQL,
  type MergeCandidateRow,
} from './queries';

/**
 * V2.5 "Name me": a feature the CLI created from a branch keeps the branch-made title
 * until Steven names it. Saving clears the mark on the board.
 */
export function NameMeCard({ feature, autoFocus }: { feature: FeatureDetailRow; autoFocus: boolean }) {
  const colors = useColors();
  const [name, setName] = useState('');
  const save = () => renameFeature(feature.id, name);

  return (
    <View style={[styles.nameMe, { borderColor: colors.ink3, backgroundColor: colors.surface }]}>
      <Text style={[type.label, { color: colors.ink }]}>Name me</Text>
      <Text style={[type.caption, { color: colors.ink2 }]}>
        Teseo made this feature from a branch it saw and named it after the branch. Give it a name you will
        recognise, or merge it into the feature it belongs to.
      </Text>
      <Field
        label="Name"
        value={name}
        onChange={setName}
        placeholder={feature.title ?? 'What this work is'}
        onSubmit={save}
        autoFocus={autoFocus}
      />
      <View style={styles.actions}>
        <MainButton label="Save name" onPress={save} disabled={!name.trim()} />
      </View>
    </View>
  );
}

/** V2.5: the branches linked to the feature, where agents ran on them, and on which machine. */
export function BranchesSection({ feature }: { feature: FeatureDetailRow }) {
  const colors = useColors();
  const { data: links } = useQuery<BranchLinkRow>(FEATURE_BRANCHES_SQL, [feature.id]);
  const { data: places } = useQuery<BranchPlaceRow>(FEATURE_BRANCH_PLACES_SQL, [feature.id]);
  const startBranch = feature.repo_path && feature.branch ? feature.branch : null;
  const rows = useMemo(() => branchRows(links, places, startBranch), [links, places, startBranch]);
  if (rows.length === 0) return null;

  return (
    <Section title="Branches and worktrees">
      {rows.map((r, i) => (
        <View
          key={r.branch}
          accessible
          accessibilityLabel={`Branch ${r.branch}, ${describeBranch(r)}`}
          style={[styles.padded, styles.branchRow, i > 0 && divider(colors)]}>
          <Text selectable style={[styles.mono, { color: colors.ink }]}>
            {r.branch}
          </Text>
          <Text style={[type.caption, { color: colors.ink2 }]}>{describeBranch(r)}</Text>
        </View>
      ))}
    </Section>
  );
}

/**
 * V2.5 "Fix the link": merge this feature with another. The one still named after its
 * branch folds into the named one; otherwise the other folds into this one.
 */
export function MergeSection({ feature, now }: { feature: FeatureDetailRow; now: number }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);

  return (
    <Section title="Fix the link">
      <View style={[styles.padded, styles.group]}>
        {open ? (
          <MergePicker feature={feature} now={now} onClose={() => setOpen(false)} />
        ) : (
          <>
            <View style={styles.actions}>
              <OutlineButton label="Merge with another feature" onPress={() => setOpen(true)} />
            </View>
            <Text style={[type.caption, { color: colors.ink2 }]}>
              Merging moves branches and agent sessions to one feature. Raw events stay untouched.
            </Text>
          </>
        )}
      </View>
    </Section>
  );
}

function MergePicker({ feature, now, onClose }: { feature: FeatureDetailRow; now: number; onClose: () => void }) {
  const colors = useColors();
  const { data: candidates } = useQuery<MergeCandidateRow>(MERGE_CANDIDATES_SQL, [feature.id]);
  const [otherId, setOtherId] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const other = candidates.find((c) => c.id === otherId) ?? null;
  const plan = other ? mergeDirection<MergeCandidateRow>(asCandidate(feature), other) : null;

  // The engine's links over both features' lifetimes say which agent work moves.
  const from = Math.min(
    ...[feature.created_at, other?.created_at].map((t) => (t ? Date.parse(t) : now)),
  ) - LOOKBACK_MS;
  const { inputs, isLoading } = useTimelineInputs(from, now);

  const merge = async () => {
    if (!plan) return;
    setMerging(true);
    try {
      const links = linkWork(inputs.events, inputs.features, inputs.overrides, inputs.projects, inputs.featureBranches);
      await mergeFeatures(plan.source.id, plan.target.id, piecesOf(links.features, plan.source.id));
      if (plan.source.id === feature.id) router.replace({ pathname: '/feature/[id]', params: { id: plan.target.id } });
      else onClose();
    } finally {
      setMerging(false);
    }
  };

  return (
    <View style={styles.group}>
      <Text style={[type.caption, { color: colors.ink2 }]}>Merge {feature.title ?? 'this feature'} with:</Text>
      {candidates.length === 0 ? (
        <Text style={[type.body, { color: colors.ink2 }]}>No other features yet.</Text>
      ) : (
        <View style={styles.chips}>
          {candidates.slice(0, 12).map((c) => (
            <OutlineButton
              key={c.id}
              compact
              label={candidateLabel(c, feature.project_name)}
              selected={c.id === otherId}
              onPress={() => setOtherId(c.id === otherId ? null : c.id)}
            />
          ))}
        </View>
      )}
      {plan ? (
        <Text style={[type.body, { color: colors.ink }]} accessibilityLiveRegion="polite">
          {plan.source.title ?? 'Untitled'} merges into {plan.target.title ?? 'Untitled'}. Its branches, agent sessions and
          testing time move there, and {plan.source.title ?? 'it'} is removed.
        </Text>
      ) : null}
      <View style={styles.actions}>
        <MainButton
          label={merging ? 'Merging…' : 'Merge'}
          onPress={merge}
          disabled={!plan || merging || isLoading}
        />
        <OutlineButton label="Cancel" onPress={onClose} />
      </View>
    </View>
  );
}

function asCandidate(f: FeatureDetailRow): MergeCandidateRow {
  return {
    id: f.id,
    title: f.title,
    title_generated: f.title_generated,
    stage: f.stage,
    created_at: f.created_at,
    project_name: f.project_name,
  };
}

function candidateLabel(c: MergeCandidateRow, project: string | null): string {
  const title = c.title ?? 'Untitled';
  const where = c.project_name && c.project_name !== project ? ` · ${c.project_name}` : '';
  const stage = c.stage === 'done' ? ` · ${STAGE_LABELS[c.stage as Stage]}` : '';
  return `${title}${where}${stage}`;
}

const styles = StyleSheet.create({
  nameMe: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  padded: { paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  group: { gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  branchRow: { gap: 2 },
  mono: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' }),
  },
});
