import { TabTrigger, type TabTriggerSlotProps } from 'expo-router/ui';
import type { AndroidSymbol } from 'expo-symbols';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius, spacing, type, useColors } from '@/theme';

import { useOpenCapture } from './capture';
import { Icon } from './icon';
import { NAV_ITEMS } from './nav';

/** Material 3 navigation bar height, without the gesture area. */
export const BOTTOM_NAV_HEIGHT = 80;

/** Compact widths (Android, narrow web): Board, Today, Week along the bottom. */
export function BottomNav() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.bar,
        {
          backgroundColor: colors.surface2,
          borderTopColor: colors.line,
          height: BOTTOM_NAV_HEIGHT + insets.bottom,
          paddingBottom: insets.bottom,
        },
      ]}>
      {NAV_ITEMS.map((item) => (
        <TabTrigger key={item.name} name={item.name} asChild>
          <BarItem label={item.label} icon={item.icon} />
        </TabTrigger>
      ))}
    </View>
  );
}

type BarItemProps = Omit<TabTriggerSlotProps, 'ref'> & { label: string; icon: AndroidSymbol };

function BarItem({ label, icon, isFocused, ...props }: BarItemProps) {
  const colors = useColors();
  return (
    <Pressable
      {...props}
      accessibilityRole="tab"
      accessibilityState={{ selected: isFocused }}
      accessibilityLabel={label}
      style={styles.item}>
      <View style={[styles.indicator, isFocused && { backgroundColor: colors.courseTint }]}>
        <Icon name={icon} color={isFocused ? colors.ink : colors.ink2} />
      </View>
      <Text style={[type.label, { color: isFocused ? colors.ink : colors.ink2 }]}>{label}</Text>
    </Pressable>
  );
}

/** Extended FAB above the navigation bar, on every tab. */
export function NewIdeaFab() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const openCapture = useOpenCapture();

  return (
    <Pressable
      onPress={openCapture}
      accessibilityRole="button"
      accessibilityLabel="New idea"
      style={({ pressed }) => [
        styles.fab,
        {
          backgroundColor: colors.course,
          bottom: BOTTOM_NAV_HEIGHT + insets.bottom + spacing.md,
          opacity: pressed ? 0.88 : 1,
          boxShadow: `0 2px 6px ${colors.shadow}`,
        },
      ]}>
      <Icon name="add" color={colors.onCourse} />
      <Text style={[type.label, { color: colors.onCourse }]}>New idea</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  indicator: {
    width: 64,
    height: 32,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fab: {
    position: 'absolute',
    right: spacing.md,
    height: 56,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
  },
});
