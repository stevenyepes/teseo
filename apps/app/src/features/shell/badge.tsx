import { type StyleProp, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { radius, type, useColors } from '@/theme';

/** A small course-coloured count, e.g. agents that need you on the Agents destination. */
export function Badge({ count, style }: { count: number; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return (
    <View style={[styles.badge, { backgroundColor: colors.course }, style]} accessibilityElementsHidden importantForAccessibility="no">
      <Text style={[type.caption, styles.text, { color: colors.onCourse }]}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { fontSize: 11, lineHeight: 14, fontFamily: type.label.fontFamily },
});
