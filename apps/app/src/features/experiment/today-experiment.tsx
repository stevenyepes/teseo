import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Inputs } from '@/features/derived/use-timeline';
import { divider, List, OutlineButton } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import { daySlots } from '@/timeline/metrics';

import { rateDay } from './actions';
import { flightNow, ratingState, singleDayDrift } from './plan';
import { useDayCondition, useDayRating, useExperimentPlanner, useRatingDismissal } from './use-experiment';

const CONDITION_LABEL = { single: 'Single-feature day', multi: 'Multi-feature day' } as const;

/**
 * For the Today header: the day's experiment condition, quietly, and on a single
 * day a one-line note when a second feature is in flight. No modal, no repeat.
 * Also keeps a running experiment planned ahead.
 */
export function TodayCondition({
  day,
  today,
  inputs,
  now,
  timeZone,
}: {
  day: string;
  today: string;
  inputs: Inputs;
  now: number;
  timeZone: string;
}) {
  const colors = useColors();
  useExperimentPlanner(today);
  const condition = useDayCondition(day);
  const isToday = day === today;
  const level = useMemo(() => {
    if (!isToday || condition !== 'single') return null;
    const { slots } = daySlots(day, inputs, { timeZone, now: new Date(now) });
    return flightNow(slots, now);
  }, [isToday, condition, day, inputs, timeZone, now]);

  if (!condition) return null;
  const drift = singleDayDrift(condition, level);
  return (
    <View style={styles.condition} accessible accessibilityLiveRegion="polite">
      <Text style={[type.label, { color: colors.ink2 }]}>
        {CONDITION_LABEL[condition]}
        {isToday ? '' : ' (experiment)'}
      </Text>
      {drift ? (
        <Text style={[type.caption, { color: colors.ink }]}>
          {level} features in flight right now. Today is planned for one.
        </Text>
      ) : null}
    </View>
  );
}

const RATINGS = [1, 2, 3, 4, 5] as const;

/**
 * The optional day rating (PRODUCT.md principle 2): one tap, 1 to 5, offered once a
 * day after two tracked hours, dismissible, and editable for its day. Sits under the
 * day's measured numbers, never in their place.
 */
export function DayRating({ day, today, trackedHours }: { day: string; today: string; trackedHours: number }) {
  const colors = useColors();
  const { rating, isLoading } = useDayRating(day);
  const { dismissedDay, loaded, dismiss } = useRatingDismissal();
  const [editing, setEditing] = useState(false);
  if (isLoading || !loaded) return null;
  const state = ratingState({ day, today, trackedHours, rating, dismissedDay });
  if (state === 'hidden') return null;

  const pick = (value: number) => {
    setEditing(false);
    rateDay(day, value).catch(() => {});
  };
  const showChips = state === 'offer' || editing;

  return (
    <List>
      <View style={styles.ratingHead}>
        <View style={styles.grow}>
          <Text style={[type.body, { color: colors.ink }]}>{day === today ? 'How did today feel?' : 'How the day felt'}</Text>
          <Text style={[type.caption, { color: colors.ink2 }]}>Your own rating, kept beside the measured numbers.</Text>
        </View>
        {state === 'rated' && !editing ? (
          <Pressable
            onPress={() => setEditing(true)}
            accessibilityRole="button"
            accessibilityLabel={`Day rating ${rating} of 5. Change`}
            hitSlop={spacing.sm}>
            <Text style={[type.number, { color: colors.ink }]}>{rating}/5</Text>
            <Text style={[type.caption, styles.right, { color: colors.ink2 }]}>Change</Text>
          </Pressable>
        ) : null}
        {state === 'offer' ? (
          <Pressable onPress={() => dismiss(day)} accessibilityRole="button" accessibilityLabel="Not now" hitSlop={spacing.sm}>
            <Text style={[type.label, { color: colors.ink2 }]}>Not now</Text>
          </Pressable>
        ) : null}
      </View>
      {showChips ? (
        <View style={[styles.chips, divider(colors)]} accessibilityRole="radiogroup">
          {RATINGS.map((value) => (
            <OutlineButton
              key={value}
              compact
              label={String(value)}
              selected={rating === value}
              accessibilityLabel={`Rate the day ${value} of 5`}
              onPress={() => pick(value)}
            />
          ))}
        </View>
      ) : null}
    </List>
  );
}

const styles = StyleSheet.create({
  condition: { gap: spacing.xs, marginTop: spacing.xs },
  ratingHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  chips: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  grow: { flex: 1 },
  right: { textAlign: 'right' },
});
