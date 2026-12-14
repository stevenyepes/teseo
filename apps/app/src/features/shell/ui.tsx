import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { type Palette, radius, spacing, stateLine, type, useColors } from '@/theme';

/** A titled grouped list. `accent` draws it in the course colour, for something waiting on Steven. */
export function Section({
  title,
  children,
  trailing,
  accent = false,
}: {
  title: string;
  children: ReactNode;
  trailing?: ReactNode;
  accent?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text accessibilityRole="header" style={[type.section, styles.grow, { color: accent ? colors.course : colors.ink2 }]}>
          {title.toUpperCase()}
        </Text>
        {trailing}
      </View>
      <List accent={accent}>{children}</List>
    </View>
  );
}

/** A grouped list (DESIGN.md rule 5): one surface, rows split by hairlines. */
export function List({ children, accent = false }: { children: ReactNode; accent?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.list,
        { backgroundColor: colors.surface, borderColor: accent ? colors.course : colors.line },
        accent && styles.accent,
      ]}>
      {children}
    </View>
  );
}

export function MainButton({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: disabled ? colors.surface2 : colors.course, opacity: pressed ? 0.8 : 1 },
      ]}>
      <Text style={[type.label, { color: disabled ? colors.ink3 : colors.onCourse }]}>{label}</Text>
    </Pressable>
  );
}

export function OutlineButton({
  label,
  onPress,
  selected,
  accessibilityLabel,
  compact,
}: {
  label: string;
  onPress: () => unknown;
  /** Shown in `courseTint` with a course border, for a chosen chip. */
  selected?: boolean;
  accessibilityLabel?: string;
  compact?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={selected === undefined ? undefined : { selected }}
      style={({ pressed }) => [
        styles.button,
        styles.outline,
        compact && styles.compact,
        {
          borderColor: selected ? colors.course : colors.line,
          backgroundColor: selected ? colors.courseTint : pressed ? colors.surface2 : undefined,
        },
      ]}>
      <Text style={[type.label, { color: colors.ink }]}>{label}</Text>
    </Pressable>
  );
}

export const SWATCH = 28;

/** A short piece of the state's line form, so numbers read without colour (DESIGN.md rule 3). */
export function StateSwatch({ state, length = SWATCH }: { state: keyof typeof stateLine; length?: number }) {
  const colors = useColors();
  const { width, dash } = stateLine[state];
  const color = colors[state];
  // Dashes as separate views: dashed borders on one side are unreliable on Android.
  const count = dash ? Math.floor((length + dash[1]) / (dash[0] + dash[1])) : 1;
  const pieces = Array.from({ length: count }, (_, i) => i);
  return (
    <View style={[styles.swatch, { width: length }]}>
      {pieces.map((p) => (
        <View
          key={p}
          style={{
            width: dash ? dash[0] : length,
            height: width,
            marginRight: dash ? dash[1] : 0,
            backgroundColor: color,
            borderRadius: dash ? 1 : width / 2,
          }}
        />
      ))}
    </View>
  );
}

/** Hairline above a row inside a List. */
export function divider(colors: Palette) {
  return { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line };
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 20 },
  grow: { flex: 1 },
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: 'hidden' },
  accent: { borderWidth: 1.5 },
  button: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outline: { borderWidth: 1 },
  compact: { paddingHorizontal: spacing.smd, paddingVertical: spacing.xs },
  swatch: { flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
});
