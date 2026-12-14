import { StyleSheet, Text, View } from 'react-native';

import { divider, List } from '@/features/shell/ui';
import { type Palette, spacing, type, useColors } from '@/theme';

import { detailLabel, OUTCOMES } from './labels';
import type { AgentMetrics, AgentRun, LiveState } from './runs';

const DOT = 12;

/** Dot for a run's live state; the text beside it says the state in words. */
export function RunDot({ state, size = DOT }: { state: LiveState; size?: number }) {
  const colors = useColors();
  const base = { width: size, height: size, borderRadius: size / 2 };
  const look = dotLook(state, colors);
  return <View style={[base, look]} />;
}

function dotLook(state: LiveState, colors: Palette) {
  switch (state) {
    case 'needs_you':
      return { backgroundColor: colors.course };
    case 'working':
      return { backgroundColor: colors.steering };
    case 'failed':
      return { backgroundColor: colors.danger };
    case 'interrupted':
      return { borderWidth: 2, borderColor: colors.ink2 };
    default:
      // Finished its turn or closed: an open ring, like an idle agent on the mockups.
      return { borderWidth: 2, borderStyle: 'dashed' as const, borderColor: colors.ink3 };
  }
}

/** Closed runs by outcome in four columns, subagents by type, and the latest failure when known. */
export function OutcomeGrid({
  metrics,
  latestFailure,
  footnote,
}: {
  metrics: AgentMetrics;
  latestFailure?: AgentRun | null;
  footnote?: string | null;
}) {
  const colors = useColors();
  const failure = latestFailure
    ? `Failed: ${detailLabel(latestFailure.detail) ?? 'unknown error'} at ${new Date(latestFailure.endedAt!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : null;
  const note = [failure, footnote].filter(Boolean).join(' · ');
  return (
    <View style={styles.gap}>
      <List>
        <View style={styles.grid}>
          {OUTCOMES.map((o) => (
            <View
              key={o}
              accessible
              accessibilityLabel={`${metrics.runsByOutcome[o]} ${o}`}
              style={styles.cell}>
              <Text
                style={[
                  type.number,
                  { color: o === 'failed' && metrics.runsByOutcome[o] > 0 ? colors.danger : colors.ink },
                ]}>
                {metrics.runsByOutcome[o]}
              </Text>
              <Text style={[type.caption, { color: colors.ink2 }]}>{o}</Text>
            </View>
          ))}
        </View>
        {metrics.subagentsByType.length ? (
          <View style={[styles.subs, divider(colors)]}>
            <Text style={[type.caption, { color: colors.ink2 }]}>
              Subagents:{' '}
              {metrics.subagentsByType
                .map((s) => `${s.agentType} ${s.runs}× (${formatHoursShort(s.runMs)})`)
                .join(' · ')}
            </Text>
          </View>
        ) : null}
      </List>
      {note ? <Text style={[type.caption, styles.note, { color: colors.ink2 }]}>{note}</Text> : null}
    </View>
  );
}

function formatHoursShort(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${(minutes / 60).toFixed(1)}h`;
}

const styles = StyleSheet.create({
  gap: { gap: spacing.sm },
  grid: { flexDirection: 'row', paddingVertical: spacing.smd },
  cell: { flex: 1, alignItems: 'center' },
  subs: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  note: { paddingHorizontal: spacing.xs },
});
