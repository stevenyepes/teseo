import { Pressable, StyleSheet, Text, View } from 'react-native';

import { radius, spacing, type, useColors } from '@/theme';

import { Icon } from './icon';

type Props = {
  label: string;
  /** What one step is, for screen readers: "day" or "week". */
  unit: string;
  onPrev: () => void;
  onNext: () => void;
  canNext: boolean;
  /** Jump back to the current day or week; hidden while already there. */
  onReset?: () => void;
  resetLabel?: string;
};

/** Previous / next stepper for a day or a week, shown in the header band. */
export function StepPicker({ label, unit, onPrev, onNext, canNext, onReset, resetLabel }: Props) {
  const colors = useColors();
  const arrow = (dir: 'prev' | 'next') => {
    const disabled = dir === 'next' && !canNext;
    return (
      <Pressable
        onPress={dir === 'prev' ? onPrev : onNext}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={dir === 'prev' ? `Previous ${unit}` : `Next ${unit}`}
        accessibilityState={{ disabled }}
        hitSlop={spacing.xs}
        style={({ pressed }) => [
          styles.arrow,
          { borderColor: colors.line, backgroundColor: pressed ? colors.surface2 : colors.surface },
          disabled && styles.disabled,
        ]}>
        <Icon name={dir === 'prev' ? 'chevron_left' : 'chevron_right'} color={colors.ink} size={20} />
      </Pressable>
    );
  };

  return (
    <View style={styles.row}>
      {arrow('prev')}
      <Text style={[type.label, styles.label, { color: colors.ink }]} accessibilityLiveRegion="polite">
        {label}
      </Text>
      {arrow('next')}
      {onReset && resetLabel ? (
        <Pressable
          onPress={onReset}
          accessibilityRole="button"
          hitSlop={spacing.xs}
          style={({ pressed }) => [styles.reset, { borderColor: colors.line }, pressed && { backgroundColor: colors.surface2 }]}>
          <Text style={[type.label, { color: colors.ink }]}>{resetLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.smd, flexWrap: 'wrap' },
  arrow: {
    width: 36,
    height: 36,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.35 },
  label: { minWidth: 120, textAlign: 'center' },
  reset: { borderWidth: 1, borderRadius: radius.full, paddingHorizontal: spacing.smd, paddingVertical: spacing.xs },
});
