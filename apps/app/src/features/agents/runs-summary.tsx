import { StyleSheet, Text, View } from 'react-native';

import { spacing, type, useColors } from '@/theme';

import { OUTCOMES } from './labels';
import { OutcomeGrid } from './run-parts';
import type { AgentMetrics } from './runs';

/** Today and Week (V2.11): how the agent runs that closed in the span ended. */
export function RunsSummary({ metrics }: { metrics: AgentMetrics }) {
  const colors = useColors();
  const closed = OUTCOMES.reduce((n, o) => n + metrics.runsByOutcome[o], 0);
  if (closed === 0 && metrics.subagentsByType.length === 0) return null;
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {`Agent runs · ${closed} closed`.toUpperCase()}
      </Text>
      <OutcomeGrid metrics={metrics} />
    </View>
  );
}

const styles = StyleSheet.create({ section: { gap: spacing.sm } });
