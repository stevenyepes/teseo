import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';

import { motion, type Palette, spacing, type, useColors } from '@/theme';
import type { FlightLevel, LevelMetrics } from '@/timeline';

import { formatRate, inFlight } from './verdict';

const CONTROL = 44;
const STROKE = 2.5;

type Props = {
  levels: LevelMetrics[];
  selected: FlightLevel | null;
  onSelect: (level: FlightLevel) => void;
};

/**
 * DESIGN.md Signature, Week: features-in-flight levels as controls on one course,
 * labelled with finished features per focus hour, tracked hours and waiting share.
 * A level under the verdict threshold is a dashed circle. The course line draws once
 * when Week opens, unless the system asks for reduced motion.
 */
export function LevelsCourse({ levels, selected, onSelect }: Props) {
  const colors = useColors();
  const progress = useCourseDraw();
  const width = progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '75%'] });

  return (
    <View style={styles.course} accessibilityRole="tablist">
      <Animated.View style={[styles.line, { width, backgroundColor: colors.course }]} />
      {levels.map((l) => (
        <LevelControl key={l.level} level={l} on={selected === l.level} onPress={() => onSelect(l.level)} colors={colors} />
      ))}
    </View>
  );
}

function LevelControl({ level, on, onPress, colors }: { level: LevelMetrics; on: boolean; onPress: () => void; colors: Palette }) {
  const tracked = level.trackedHours > 0;
  const share = level.waitingShare === null ? '–' : `${Math.round(level.waitingShare * 100)}%`;
  const verdictless = !level.hasEnoughData;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${inFlight(level)}: ${formatRate(level.finishedPerFocusHour)} finished per focus hour, ${level.trackedHours.toFixed(1)} hours tracked, ${share} waiting${verdictless ? ', not enough data for a verdict' : ''}`}
      style={({ pressed }) => [styles.cell, { opacity: pressed ? 0.7 : 1 }]}>
      <View
        style={[
          styles.circle,
          {
            borderColor: colors.course,
            borderStyle: verdictless ? 'dashed' : 'solid',
            backgroundColor: on ? colors.course : colors.paper,
          },
        ]}>
        <Text style={[type.title, styles.tabular, { color: on ? colors.onCourse : colors.course }]}>{level.label}</Text>
      </View>
      <Text style={[type.number, { color: !tracked ? colors.ink3 : verdictless ? colors.ink2 : colors.ink }]}>{formatRate(level.finishedPerFocusHour)}</Text>
      <Text numberOfLines={1} style={[type.caption, styles.center, { color: colors.ink2 }]}>
        per focus h
      </Text>
      <Text numberOfLines={1} style={[type.caption, styles.center, styles.tabular, { color: colors.ink2 }]}>
        {level.trackedHours.toFixed(1)} h tracked
      </Text>
      <Text numberOfLines={1} style={[type.caption, styles.center, styles.tabular, { color: colors.ink2 }]}>
        {share} waiting
      </Text>
    </Pressable>
  );
}

/** 0 to 1 once on mount over `motion.course`; jumps to 1 with reduced motion. */
function useCourseDraw(): Animated.Value {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (cancelled) return;
        if (reduce) progress.setValue(1);
        else
          Animated.timing(progress, {
            toValue: 1,
            duration: motion.course,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
          }).start();
      });
    return () => {
      cancelled = true;
    };
  }, [progress]);
  return progress;
}

const styles = StyleSheet.create({
  course: { flexDirection: 'row' },
  // Joins the centres of the first and last of four equal cells: from 12.5% to 87.5%.
  line: { position: 'absolute', left: '12.5%', top: CONTROL / 2 - STROKE / 2, height: STROKE },
  cell: { flex: 1, flexBasis: 0, alignItems: 'center', gap: 2 },
  circle: {
    width: CONTROL,
    height: CONTROL,
    borderRadius: CONTROL / 2,
    borderWidth: STROKE,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  center: { textAlign: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
});
