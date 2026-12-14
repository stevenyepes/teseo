import { StyleSheet, Text, View } from 'react-native';

import { formatMinutes } from '@/features/agents/labels';
import { divider, List } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import type { PrMetrics } from '@/timeline';

/** Today and Week (V2.14): PRs opened and merged, median review wait, runs delivered. */
export function PrSummaryRows({ metrics }: { metrics: PrMetrics }) {
  const colors = useColors();
  if (metrics.opened === 0 && metrics.merged === 0 && metrics.medianReviewWaitMs === null) return null;
  const rows = [
    { label: 'Opened', value: String(metrics.opened) },
    { label: 'Merged', value: String(metrics.merged) },
    {
      label: 'Median review wait',
      value: metrics.medianReviewWaitMs === null ? '–' : formatMinutes(metrics.medianReviewWaitMs),
    },
    { label: 'Agent runs delivered', value: String(metrics.runsDelivered) },
  ];
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        PULL REQUESTS
      </Text>
      <List>
        {rows.map((r, i) => (
          <View key={r.label} accessible accessibilityLabel={`${r.label}: ${r.value}`} style={[styles.row, i > 0 && divider(colors)]}>
            <Text style={[type.body, styles.grow, { color: colors.ink }]}>{r.label}</Text>
            <Text style={[type.number, { color: colors.ink }]}>{r.value}</Text>
          </View>
        ))}
      </List>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  grow: { flex: 1 },
});
