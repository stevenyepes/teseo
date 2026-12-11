import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { TimeState } from '@/db/schema';
import { formatClock } from '@/features/derived/dates';
import { formatHours } from '@/features/feature/totals';
import { divider, OutlineButton } from '@/features/shell/ui';
import { type Palette, spacing, stateLine, type, useColors } from '@/theme';
import type { RouteStretch } from '@/timeline';

import { type RouteRow, routeRows, rowHeight, STATE_LABELS } from './route-rows';

/** Diameter of a control circle on the route. */
const CONTROL = 16;
const STROKE = 2.5;
const RAIL = 32;
const TIME = 84;

type Props = {
  stretches: RouteStretch[];
  /** The stretch's feature title, or what its Unassigned work is called ("Unassigned in teseo"). */
  stretchTitle: (stretch: RouteStretch) => string;
  selected: number | null;
  onSelect: (start: number | null) => void;
  /** Assign for an Unassigned stretch: opens its editor. */
  onAssign: (start: number) => void;
  /** Shown under the selected stretch. */
  editor: React.ReactNode;
  /** True while the route ends at the current minute (today). */
  live: boolean;
};

/**
 * DESIGN.md Signature, Today: the day as a vertical route. Each stretch is drawn in its
 * state's line form, with a control circle at every switch, and a finish at the end.
 */
export function Route({ stretches, stretchTitle, selected, onSelect, onAssign, editor, live }: Props) {
  const colors = useColors();
  const rows = routeRows(stretches);
  const end = stretches.at(-1)?.end;

  return (
    <View accessibilityRole="list">
      {rows.map((row, i) =>
        row.kind === 'gap' ? (
          <GapRow key={row.key} row={row} colors={colors} first={i === 0} />
        ) : (
          <View key={row.key}>
            <StretchRow
              stretch={row.stretch}
              title={stretchTitle(row.stretch)}
              selected={selected === row.stretch.start}
              onPress={() => onSelect(selected === row.stretch.start ? null : row.stretch.start)}
              onAssign={() => onAssign(row.stretch.start)}
              first={i === 0}
              colors={colors}
            />
            {selected === row.stretch.start ? editor : null}
          </View>
        ),
      )}
      {end !== undefined ? (
        <View style={[styles.row, styles.finishRow]} accessible accessibilityLabel={`${live ? 'Now' : 'Last tracked'} ${formatClock(end)}`}>
          <Text style={[type.caption, styles.time, { color: colors.ink2 }]}>{formatClock(end)}</Text>
          <View style={styles.rail}>
            <View style={[styles.finish, { borderColor: colors.course, backgroundColor: colors.paper }]}>
              <View style={[styles.finishInner, { borderColor: colors.course }]} />
            </View>
          </View>
          <Text style={[type.label, styles.grow, styles.finishText, divider(colors), { color: colors.ink2 }]}>
            {live ? 'Now' : 'Last tracked'}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

type StretchRowProps = {
  stretch: RouteStretch;
  title: string;
  selected: boolean;
  onPress: () => void;
  onAssign: () => void;
  first: boolean;
  colors: Palette;
};

function StretchRow({ stretch, title, selected, onPress, onAssign, first, colors }: StretchRowProps) {
  const { start, end, state, featureId } = stretch;
  const duration = formatHours((end - start) / 3_600_000);
  const unassigned = featureId === null && state !== 'away';
  const who = state === 'away' ? null : title;
  const height = rowHeight(start, end);

  return (
    <View style={[styles.row, { minHeight: height }, { backgroundColor: selected ? colors.courseTint : undefined }]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ selected, expanded: selected }}
        accessibilityLabel={`${formatClock(start)} to ${formatClock(end)}, ${STATE_LABELS[state]}${who ? `, ${who}` : ''}, ${duration}`}
        accessibilityHint="Opens edits for this stretch"
        style={({ pressed }) => [styles.press, pressed && !selected && { backgroundColor: colors.surface2 }]}>
        <Text style={[type.caption, styles.time, { color: colors.ink2 }]}>{formatClock(start)}</Text>
        <View style={styles.rail}>
          <StateLine state={state} colors={colors} />
          <View style={[styles.control, { borderColor: colors.course, backgroundColor: colors.paper }]} />
        </View>
        <View style={[styles.grow, styles.content, !first && divider(colors)]}>
          <View style={styles.headline}>
            <Text style={[type.label, styles.grow, { color: state === 'away' ? colors.ink2 : colors.ink }]}>
              {STATE_LABELS[state]}
            </Text>
            <Text style={[type.caption, styles.duration, { color: colors.ink2 }]}>{duration}</Text>
          </View>
          {who ? (
            <Text numberOfLines={2} style={[type.body, { color: unassigned ? colors.ink2 : colors.ink }]}>
              {who}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {unassigned && stretch.sessionIds.length > 0 && !selected ? (
        <View style={[styles.assign, !first && divider(colors)]}>
          <OutlineButton
            label="Assign"
            onPress={onAssign}
            compact
            accessibilityLabel={`Assign ${duration} of ${STATE_LABELS[state]}`}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The stretch's line from its control circle to the next switch, in the state's line form. */
function StateLine({ state, colors }: { state: TimeState; colors: Palette }) {
  if (state === 'away') {
    // Away has no line form of its own: a faint dotted trail, so the route reads as paused.
    return (
      <View style={styles.lineBox}>
        <DashedLine width={2} dash={[2, 6]} color={colors.ink3} />
      </View>
    );
  }
  const { width, dash } = stateLine[state];
  return (
    <View style={styles.lineBox}>
      {dash ? (
        <DashedLine width={width} dash={dash} color={colors[state]} />
      ) : (
        <View style={[styles.solid, { width, borderRadius: width / 2, backgroundColor: colors[state] }]} />
      )}
    </View>
  );
}

/** Vertical dashes as separate views (dashed borders on one side are unreliable on Android). */
function DashedLine({ width, dash, color }: { width: number; dash: number[]; color: string }) {
  const pieces = Array.from({ length: 30 }, (_, i) => i);
  return (
    <View style={[styles.dashes, { width }]}>
      {pieces.map((p) => (
        <View key={p} style={{ width, height: dash[0], marginBottom: dash[1], backgroundColor: color, borderRadius: 1 }} />
      ))}
    </View>
  );
}

function GapRow({ row, colors, first }: { row: Extract<RouteRow, { kind: 'gap' }>; colors: Palette; first: boolean }) {
  const duration = formatHours((row.end - row.start) / 3_600_000);
  return (
    <View
      style={[styles.row, styles.gap]}
      accessible
      accessibilityLabel={`${formatClock(row.start)} to ${formatClock(row.end)}, not tracked, ${duration}`}>
      <Text style={[type.caption, styles.time, { color: colors.ink3 }]}>{formatClock(row.start)}</Text>
      <View style={styles.rail} />
      <Text style={[type.caption, styles.grow, styles.gapText, !first && divider(colors), { color: colors.ink3 }]}>
        Not tracked · {duration}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch' },
  headline: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  duration: { fontVariant: ['tabular-nums'] },
  press: { flex: 1, flexDirection: 'row', alignItems: 'stretch' },
  grow: { flex: 1 },
  time: { width: TIME, paddingLeft: spacing.md, paddingTop: spacing.smd, fontVariant: ['tabular-nums'] },
  rail: { width: RAIL, alignItems: 'center' },
  control: {
    position: 'absolute',
    top: spacing.smd,
    width: CONTROL,
    height: CONTROL,
    borderRadius: CONTROL / 2,
    borderWidth: STROKE,
  },
  lineBox: { position: 'absolute', top: spacing.smd + CONTROL / 2, bottom: 0, alignItems: 'center', overflow: 'hidden' },
  solid: { flex: 1 },
  dashes: { flex: 1, overflow: 'hidden' },
  content: { paddingVertical: spacing.smd, paddingLeft: spacing.sm, paddingRight: spacing.md, gap: 2 },
  assign: { justifyContent: 'center', paddingHorizontal: spacing.md },
  gap: { minHeight: 40 },
  gapText: { paddingVertical: spacing.smd, paddingLeft: spacing.sm, fontStyle: 'italic' },
  finishRow: { minHeight: 48 },
  finishText: { paddingVertical: spacing.smd, paddingLeft: spacing.sm },
  finish: {
    marginTop: spacing.smd - 2,
    width: CONTROL + 4,
    height: CONTROL + 4,
    borderRadius: CONTROL,
    borderWidth: STROKE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  finishInner: { width: CONTROL - 6, height: CONTROL - 6, borderRadius: CONTROL, borderWidth: 2 },
});
