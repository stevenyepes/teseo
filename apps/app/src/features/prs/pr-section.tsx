import { useQuery } from '@powersync/react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import type { Stage } from '@/db/schema';
import { formatMinutes } from '@/features/agents/labels';
import { moveTo, undoDone } from '@/features/feature/actions';
import { divider, MainButton, OutlineButton, Section } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import type { PrSummary } from '@/timeline';
import type { PrEventRow } from '@/timeline/types';

import { ACTIVE_REVIEW_SQL, startReviewing, stopReviewing } from './actions';
import { offersMarkDone, statePath } from './labels';
import { PrBadge } from './pr-badge';

type Props = {
  featureId: string;
  stage: Stage;
  /** The PR or commit the feature was finished with. */
  doneRef: string | null;
  testingActive: boolean;
  prs: PrSummary[];
  prEvents: readonly PrEventRow[];
  now: number;
};

/**
 * V2.14 Feature detail "Pull requests": each PR with its state path and review wait,
 * Open on GitHub, Start or Stop reviewing (a `review_sessions` row), and "Mark done" in
 * one tap once a PR merged and nobody is testing the feature. `teseo sync` moves merged
 * work to Done by itself (V2.20), so a feature finished by a PR offers Undo.
 */
export function PullRequestsSection({ featureId, stage, doneRef, testingActive, prs, prEvents, now }: Props) {
  const colors = useColors();
  const { data: active } = useQuery<{ id: string; pull_request_id: string | null; started_at: string }>(
    ACTIVE_REVIEW_SQL,
    [featureId],
  );
  if (prs.length === 0) return null;
  const review = active[0];
  const merged = prs.find((p) => p.state === 'merged') ?? null;
  const finishedBy = stage === 'done' && doneRef ? prs.find((p) => p.url === doneRef) : undefined;
  const waitingOnYou = prs.some((p) => p.state === 'waiting_for_review');

  return (
    <Section title={`Pull requests · ${prs.length}`} accent={waitingOnYou}>
      {offersMarkDone(merged, stage, testingActive) ? (
        <View style={[styles.padded, styles.row, { backgroundColor: colors.surface2 }]}>
          <Text style={[type.body, styles.grow, { color: colors.ink }]}>#{merged!.number} merged. Is the feature done?</Text>
          <MainButton label="Mark done" onPress={() => moveTo(featureId, stage, 'done', merged!.url)} />
        </View>
      ) : merged && testingActive && stage !== 'done' ? (
        <View style={[styles.padded, { backgroundColor: colors.surface2 }]}>
          <Text style={[type.caption, { color: colors.ink2 }]}>
            #{merged.number} merged. The feature stays in Testing while you test it.
          </Text>
        </View>
      ) : finishedBy ? (
        <View style={[styles.padded, styles.row, { backgroundColor: colors.surface2 }]}>
          <Text style={[type.body, styles.grow, { color: colors.ink }]}>Done when #{finishedBy.number} merged.</Text>
          <OutlineButton compact label="Undo" accessibilityLabel="Undo Done" onPress={() => undoDone(featureId)} />
        </View>
      ) : null}
      {prs.map((pr, i) => {
        const path = statePath(prEvents.filter((e) => e.pull_request_id === pr.id));
        const reviewingThis = review && (review.pull_request_id === pr.id || review.pull_request_id == null);
        const live = pr.state !== 'merged' && pr.state !== 'closed';
        const wait =
          pr.state === 'waiting_for_review'
            ? `Your review · ${formatMinutes(now - Date.parse(pr.stateSince))}`
            : pr.reviewWaitMs != null
              ? `Review wait ${formatMinutes(pr.reviewWaitMs)}`
              : null;
        return (
          <View key={pr.id} style={[styles.padded, styles.pr, (i > 0 || merged) && divider(colors)]}>
            <View style={styles.row}>
              <Text style={[type.label, styles.grow, { color: colors.ink }]} numberOfLines={2}>
                #{pr.number} {pr.title}
              </Text>
              <PrBadge state={pr.state} long />
            </View>
            {path.length || wait ? (
              <Text style={[type.caption, { color: colors.ink2 }]}>
                {path.join(' › ')}
                {path.length && wait ? ' › ' : ''}
                {wait ? (
                  <Text style={{ color: pr.state === 'waiting_for_review' ? colors.course : colors.ink2 }}>{wait}</Text>
                ) : null}
                {pr.checks === 'failed' ? ' · checks failed' : pr.checks === 'pending' ? ' · checks running' : ''}
              </Text>
            ) : null}
            <View style={styles.actions}>
              <OutlineButton compact label="Open on GitHub" onPress={() => Linking.openURL(pr.url)} />
              {reviewingThis ? (
                <OutlineButton
                  compact
                  selected
                  label={`Stop reviewing · ${formatMinutes(now - Date.parse(review.started_at))}`}
                  onPress={() => stopReviewing(featureId)}
                />
              ) : live && !review ? (
                <OutlineButton compact label="Start reviewing" onPress={() => startReviewing(featureId, pr.id)} />
              ) : null}
            </View>
          </View>
        );
      })}
    </Section>
  );
}

const styles = StyleSheet.create({
  padded: { paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  pr: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
});
