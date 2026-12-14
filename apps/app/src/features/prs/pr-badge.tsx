import { StyleSheet, Text, View } from 'react-native';

import { type Palette, radius, spacing, type, useColors } from '@/theme';
import type { PrState } from '@/timeline';

import { PR_BADGE, PR_STATE_LABELS } from './labels';

function look(state: PrState, colors: Palette) {
  switch (state) {
    case 'waiting_for_review':
      return { backgroundColor: colors.course, color: colors.onCourse };
    case 'changes_requested':
      return { backgroundColor: colors.waiting, color: colors.onWaiting };
    case 'approved':
    case 'merged':
      return { backgroundColor: colors.testing, color: colors.onWaiting };
    default:
      return { borderColor: colors.ink2, color: colors.ink2, borderWidth: 1 };
  }
}

/** A PR's review state as a pill: on board cards (short) or on Feature detail (long). */
export function PrBadge({ state, long = false }: { state: PrState; long?: boolean }) {
  const colors = useColors();
  const { color, ...box } = look(state, colors);
  const label = long ? PR_STATE_LABELS[state] : PR_BADGE[state];
  return (
    <View style={[styles.pill, box]} accessibilityLabel={`Pull request: ${PR_STATE_LABELS[state]}`}>
      <Text style={[type.caption, styles.text, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs / 2,
    borderRadius: radius.full,
    alignSelf: 'flex-start',
  },
  text: { fontFamily: type.label.fontFamily },
});
