import { useQuery } from '@powersync/react';
import { StyleSheet, Text, View } from 'react-native';

import { OutlineButton } from '@/features/shell/ui';
import { radius, spacing, type, useColors } from '@/theme';

import { clearSynthetic, HAS_SYNTHETIC_SQL, seedSynthetic } from './seed';

type Props = { label: string; days: { day: string; agents: number }[]; onSeeded?: () => void };

/**
 * Development builds only: fill a day or week with labelled synthetic data, and take it
 * away again. Hidden in release builds.
 */
export function SyntheticDataTools({ label, days, onSeeded }: Props) {
  const colors = useColors();
  const { data } = useQuery<{ has: number }>(HAS_SYNTHETIC_SQL);
  if (!__DEV__) return null;
  return (
    <View style={[styles.box, { borderColor: colors.line }]}>
      <Text style={[type.caption, { color: colors.ink3 }]}>
        Development only. Synthetic rows live in the project “Synthetic (dev)” and sync like real ones.
      </Text>
      <View style={styles.row}>
        <OutlineButton compact label={label} onPress={async () => {
            await seedSynthetic(days);
            onSeeded?.();
          }} />
        {data[0]?.has ? <OutlineButton compact label="Clear synthetic data" onPress={clearSynthetic} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderStyle: 'dashed', borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
