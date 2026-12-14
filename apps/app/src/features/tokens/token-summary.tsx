import { StyleSheet, Text, View } from 'react-native';

import { divider, List } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import type { TokenCount } from '@/timeline';

import { costLine, formatTokens } from './format';

/** Today and Week (V2.17): tokens split input, output and cache, with the API-price equivalent below. */
export function TokenSummary({ count }: { count: TokenCount }) {
  const colors = useColors();
  if (count.total === 0) return null;
  const rows = [
    { label: 'Input', value: count.input },
    { label: 'Output', value: count.output },
    { label: 'Cache read', value: count.cacheRead },
    { label: 'Cache write', value: count.cacheWrite },
  ];
  const cost = costLine(count);
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {`Tokens · ${formatTokens(count.total)}`.toUpperCase()}
      </Text>
      <List>
        {rows.map((r, i) => (
          <View
            key={r.label}
            accessible
            accessibilityLabel={`${r.label}: ${r.value} tokens`}
            style={[styles.row, i > 0 && divider(colors)]}>
            <Text style={[type.body, styles.grow, { color: colors.ink }]}>{r.label}</Text>
            <Text style={[type.number, { color: colors.ink }]}>{formatTokens(r.value)}</Text>
          </View>
        ))}
      </List>
      {cost ? <Text style={[type.caption, styles.note, { color: colors.ink2 }]}>{cost}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  grow: { flex: 1 },
  note: { paddingHorizontal: spacing.xs },
});
