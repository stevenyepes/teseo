import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useNow } from '@/features/board/use-now';
import { formatDay, localDay } from '@/features/derived/dates';
import { divider, List, MainButton, OutlineButton } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import { MIN_COMPLIANCE, MIN_PER_CONDITION, MIN_VALID_DAYS } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { startExperiment, stopExperiment } from './actions';
import { progress, ratingGapLine, verdictLine } from './plan';
import { useExperiment, useExperimentResult } from './use-experiment';

/** Re-derived this often: the whole experiment is worked out each time. */
const REFRESH_MS = 5 * 60_000;

/**
 * I.15 Insights card for the single versus multi experiment: start it, follow its
 * progress (valid days per condition, compliance), stop it. The result shows only
 * once the engine's verdict rule allows; until then, progress only.
 */
export function ExperimentCard() {
  const colors = useColors();
  const now = useNow(REFRESH_MS);
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const state = useExperiment();
  const { result } = useExperimentResult(state, now, timeZone);
  const [confirmStop, setConfirmStop] = useState(false);
  const { experiment, running, days } = state;

  if (state.isLoading) return null;

  const title = <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>SINGLE VERSUS MULTI</Text>;

  if (!experiment || !result) {
    return (
      <View style={styles.section}>
        {title}
        <List>
          <View style={styles.block}>
            <Text style={[type.body, { color: colors.ink }]}>
              Let chance pick each working day as a single-feature day or a multi-feature day, then compare what got done per
              attention hour.
            </Text>
            <Text style={[type.caption, { color: colors.ink2 }]}>
              Plans the next four weeks, never three of the same in a row. About {MIN_VALID_DAYS} days that stick to their plan give an answer.
            </Text>
            <MainButton label="Start the experiment" onPress={() => startExperiment().catch(() => {})} />
          </View>
        </List>
      </View>
    );
  }

  const p = progress(result, days, today);
  const verdict = verdictLine(result);
  const ratingGap = ratingGapLine(result);
  const rows: { label: string; value: string; hint?: string }[] = [
    { label: 'Valid single days', value: String(p.validSingle) },
    { label: 'Valid multi days', value: String(p.validMulti) },
    {
      label: 'Stuck to the plan',
      hint: 'Share of attended time at the planned number of features',
      value: p.compliance === null ? '–' : `${Math.round(p.compliance * 100)}%`,
    },
    { label: 'Days lived', hint: running ? `${p.ahead} planned ahead` : undefined, value: String(p.over) },
  ];

  return (
    <View style={styles.section}>
      {title}
      <List>
        <View style={styles.block}>
          <Text style={[type.body, { color: colors.ink }]} accessibilityLiveRegion="polite">
            {verdict ??
              `No result yet: needs ${MIN_VALID_DAYS} valid days, at least ${MIN_PER_CONDITION} of each, has ${p.validSingle + p.validMulti}. A day counts with an hour of attention and ${Math.round(MIN_COMPLIANCE * 100)}% kept to its plan.`}
          </Text>
          {ratingGap ? <Text style={[type.caption, { color: colors.ink2 }]}>{ratingGap}</Text> : null}
        </View>
        {rows.map((r) => (
          <View
            key={r.label}
            accessible
            accessibilityLabel={`${r.label}: ${r.value}${r.hint ? `, ${r.hint}` : ''}`}
            style={[styles.row, divider(colors)]}>
            <View style={styles.grow}>
              <Text style={[type.body, { color: colors.ink }]}>{r.label}</Text>
              {r.hint ? <Text style={[type.caption, { color: colors.ink2 }]}>{r.hint}</Text> : null}
            </View>
            <Text style={[type.number, { color: colors.ink }]}>{r.value}</Text>
          </View>
        ))}
        <View style={[styles.row, divider(colors)]}>
          <Text style={[type.caption, styles.grow, { color: colors.ink2 }]}>
            {running
              ? `Running since ${formatDay(experiment.started_on ?? today, { month: 'short', day: 'numeric' })}`
              : `Ran ${formatDay(experiment.started_on ?? today, { month: 'short', day: 'numeric' })} to ${formatDay(experiment.ended_on ?? today, { month: 'short', day: 'numeric' })}`}
          </Text>
          {running ? (
            confirmStop ? (
              <View style={styles.actions}>
                <OutlineButton compact label="Keep going" onPress={() => setConfirmStop(false)} />
                <OutlineButton
                  compact
                  label="Stop"
                  accessibilityLabel="Stop the experiment and remove the days still to come"
                  onPress={() => {
                    setConfirmStop(false);
                    stopExperiment(experiment.id).catch(() => {});
                  }}
                />
              </View>
            ) : (
              <OutlineButton compact label="Stop…" accessibilityLabel="Stop the experiment" onPress={() => setConfirmStop(true)} />
            )
          ) : (
            <OutlineButton compact label="Start again" onPress={() => startExperiment().catch(() => {})} />
          )}
        </View>
      </List>
      <Text style={[type.caption, styles.note, { color: colors.ink3 }]}>
        Compares forward stage moves per attention hour on days planned single against days planned multi. Days that missed their
        plan are left out. Ratings are your own and never count as the result.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  block: { gap: spacing.sm, padding: spacing.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  actions: { flexDirection: 'row', gap: spacing.sm },
  grow: { flex: 1 },
  note: { paddingHorizontal: spacing.xs },
});
