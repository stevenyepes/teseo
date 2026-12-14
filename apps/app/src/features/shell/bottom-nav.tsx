import { TabTrigger, type TabTriggerSlotProps } from 'expo-router/ui';
import type { AndroidSymbol } from 'expo-symbols';
import { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNeedsYouCount } from '@/features/agents/provider';
import { radius, spacing, type, useColors } from '@/theme';

import { useOpenCapture } from './capture';
import { useFabHidden } from './fab-scroll';
import { FAB_HEIGHT, FAB_MARGIN } from './fab-visibility';
import { Badge } from './badge';
import { Icon } from './icon';
import { NAV_ITEMS } from './nav';

/** Material 3 navigation bar height, without the gesture area. */
export const BOTTOM_NAV_HEIGHT = 80;

/** Compact widths (Android, narrow web): Board, Agents, Today, Week, Insights along the bottom. */
export function BottomNav() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const needsYou = useNeedsYouCount();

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
          <BarItem label={item.label} icon={item.icon} badge={item.name === 'agents' ? needsYou : 0} />
        </TabTrigger>
      ))}
    </View>
  );
}

type BarItemProps = Omit<TabTriggerSlotProps, 'ref'> & { label: string; icon: AndroidSymbol; badge: number };

function BarItem({ label, icon, badge, isFocused, ...props }: BarItemProps) {
  const colors = useColors();
  return (
    <Pressable
      {...props}
      accessibilityRole="tab"
      accessibilityState={{ selected: isFocused }}
      accessibilityLabel={badge ? `${label}, ${badge} need${badge === 1 ? 's' : ''} you` : label}
      style={styles.item}>
      <View style={[styles.indicator, isFocused && { backgroundColor: colors.courseTint }]}>
        <Icon name={icon} color={isFocused ? colors.ink : colors.ink2} />
        {badge ? <Badge count={badge} style={styles.badge} /> : null}
      </View>
      <Text style={[type.label, { color: isFocused ? colors.ink : colors.ink2 }]}>{label}</Text>
    </Pressable>
  );
}

/** Extended FAB above the navigation bar, on every tab. It slides away while a page scrolls down. */
export function NewIdeaFab() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const openCapture = useOpenCapture();
  const hidden = useFabHidden();
  const [shown] = useState(() => new Animated.Value(1));

  useEffect(() => {
    Animated.timing(shown, { toValue: hidden ? 0 : 1, duration: 150, useNativeDriver: false }).start();
  }, [hidden, shown]);

  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.fabWrap,
        {
          bottom: BOTTOM_NAV_HEIGHT + insets.bottom + FAB_MARGIN,
          opacity: shown,
          transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [FAB_MARGIN, 0] }) }],
        },
      ]}>
      <Pressable
        onPress={openCapture}
        accessibilityRole="button"
        accessibilityLabel="New idea"
        style={({ pressed }) => [
          styles.fab,
          {
            backgroundColor: colors.course,
            opacity: pressed ? 0.88 : 1,
            boxShadow: `0 2px 6px ${colors.shadow}`,
          },
        ]}>
        <Icon name="add" color={colors.onCourse} />
        <Text style={[type.label, { color: colors.onCourse }]}>New idea</Text>
      </Pressable>
    </Animated.View>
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
  badge: { position: 'absolute', top: 0, right: 10 },
  fabWrap: {
    position: 'absolute',
    right: spacing.md,
  },
  fab: {
    height: FAB_HEIGHT,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
  },
});
