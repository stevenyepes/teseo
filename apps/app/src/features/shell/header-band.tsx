import type { ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius, spacing, type, useColors } from '@/theme';

type Props = {
  title: string;
  subtitle?: string;
  /** Above the title, e.g. a back link. */
  leading?: ReactNode;
  children?: ReactNode;
};

// Concentric rings, offset like a hill on a map. Sizes in px, largest first.
const RINGS = [360, 290, 225, 165, 110, 60];

/**
 * The only place the map texture appears (DESIGN.md rule 2): a `band` header
 * with faint `contour` lines behind the screen title.
 */
export function HeaderBand({ title, subtitle, leading, children }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[
        styles.band,
        {
          backgroundColor: colors.band,
          borderBottomColor: colors.line,
          paddingTop: (Platform.OS === 'web' ? spacing.lg : insets.top) + spacing.md,
        },
      ]}>
      <View style={styles.contours} pointerEvents="none">
        {RINGS.map((size, i) => (
          <View
            key={size}
            style={[
              styles.ring,
              {
                width: size * 1.35,
                height: size,
                borderColor: colors.contour,
                // Rings drift slightly so they read as terrain, not a target.
                right: -size * 0.45 + i * 6,
                top: -size * 0.35 + i * 4,
              },
            ]}
          />
        ))}
      </View>
      {leading}
      <Text accessibilityRole="header" style={[type.headline, { color: colors.ink }]}>
        {title}
      </Text>
      {subtitle ? <Text style={[type.body, { color: colors.ink2 }]}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    overflow: 'hidden',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  contours: StyleSheet.absoluteFill,
  ring: { position: 'absolute', borderWidth: 1, borderRadius: radius.full },
});
