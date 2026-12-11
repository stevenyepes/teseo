import { Pressable, StyleSheet, Text, View } from 'react-native';

import { type Stage, STAGES } from '@/db/schema';
import { type Palette, spacing, type, useColors } from '@/theme';

import { STAGE_LABELS } from './stages';

/** Diameter of a control circle; the start triangle and finish match it. */
const CONTROL = 34;
const STROKE = 2.5;
// Start triangle, 36 wide and 32 high. The inner triangle is the outer one inset by STROKE
// around its incentre, so the outline reads as one even line.
const TRI = { w: 36, h: 32, innerW: 27.5, innerH: 24.4, innerTop: 5.1 };

type Props = {
  /** Feature counts inside the controls. Left out on a feature's own course. */
  counts?: Record<Stage, number>;
  selected: Stage | null;
  onSelect: (stage: Stage) => void;
  /** Stage names under the controls. Off on the web, where the columns below name them. */
  labels?: boolean;
};

/**
 * DESIGN.md Signature, Board: the five stages as controls on one course, from a start
 * triangle (Idea) to a finish double circle (Done), with counts in the controls.
 * Controls sit in equal-width cells, so columns laid out the same way line up underneath.
 */
export function Course({ counts, selected, onSelect, labels = true }: Props) {
  const colors = useColors();

  return (
    <View style={styles.course} accessibilityRole="tablist">
      {/* The course line joins the centres of the first and last of five equal cells. */}
      <View style={[styles.line, { backgroundColor: colors.course }]} />
      {STAGES.map((stage) => {
        const on = stage === selected;
        const name = STAGE_LABELS[stage];
        return (
          <Pressable
            key={stage}
            onPress={() => onSelect(stage)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={
              counts
                ? `${name}, ${counts[stage]} feature${counts[stage] === 1 ? '' : 's'}`
                : name
            }
            style={({ pressed }) => [styles.cell, { opacity: pressed ? 0.7 : 1 }]}>
            <Control stage={stage} count={counts?.[stage]} on={on} colors={colors} />
            {labels ? (
              <Text
                numberOfLines={1}
                style={[
                  type.caption,
                  styles.label,
                  on && styles.labelOn,
                  { color: on ? colors.ink : colors.ink2 },
                ]}>
                {name}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

type ControlProps = { stage: Stage; count?: number; on: boolean; colors: Palette };

function Control({ stage, count, on, colors }: ControlProps) {
  const fill = on ? colors.course : colors.paper;
  const ink = on ? colors.onCourse : colors.course;
  const number =
    count === undefined ? null : <Text style={[styles.count, { color: ink }]}>{count}</Text>;

  if (stage === 'idea') {
    return (
      <View style={styles.triangleBox}>
        <View style={[styles.triangle, { borderBottomColor: colors.course }]} />
        <View style={[styles.triangleInner, { borderBottomColor: fill }]} />
        <View style={styles.triangleCount}>{number}</View>
      </View>
    );
  }

  return (
    <View style={[styles.circle, { backgroundColor: fill, borderColor: colors.course }]}>
      {stage === 'done' ? (
        <View style={[styles.finishRing, { borderColor: ink }]}>{number}</View>
      ) : (
        number
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  course: { flexDirection: 'row' },
  line: {
    position: 'absolute',
    left: '10%',
    right: '10%',
    top: CONTROL / 2 - STROKE / 2,
    height: STROKE,
  },
  cell: { flex: 1, flexBasis: 0, alignItems: 'center', gap: spacing.xs },
  // Narrow face so "Orchestrating" fits a fifth of a phone screen.
  label: { textAlign: 'center', fontFamily: type.title.fontFamily },
  labelOn: { fontFamily: type.headline.fontFamily },
  circle: {
    width: CONTROL,
    height: CONTROL,
    borderRadius: CONTROL / 2,
    borderWidth: STROKE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  finishRing: {
    width: CONTROL - 4 * STROKE,
    height: CONTROL - 4 * STROKE,
    borderRadius: CONTROL,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: { ...type.section, fontVariant: ['tabular-nums'] },
  // Triangles drawn with the border trick: transparent sides, a coloured bottom.
  triangleBox: { width: TRI.w, height: CONTROL, alignItems: 'center' },
  triangle: {
    marginTop: CONTROL - TRI.h,
    width: 0,
    height: 0,
    borderLeftWidth: TRI.w / 2,
    borderRightWidth: TRI.w / 2,
    borderBottomWidth: TRI.h,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  triangleInner: {
    position: 'absolute',
    top: CONTROL - TRI.h + TRI.innerTop,
    width: 0,
    height: 0,
    borderLeftWidth: TRI.innerW / 2,
    borderRightWidth: TRI.innerW / 2,
    borderBottomWidth: TRI.innerH,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  triangleCount: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: STROKE + 2,
    alignItems: 'center',
  },
});
