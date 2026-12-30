import { router } from 'expo-router';
import { type DimensionValue, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { formatHours } from '@/features/feature/totals';
import { Section } from '@/features/shell/ui';
import { type Palette, spacing, type, useColors } from '@/theme';
import type { DayMap as DayMapData, MapLane } from '@/timeline';

import { laneLabel, mapAxis, mapSummary, totalMs } from './day-map-rows';

/** From this window width the names get more room and every hour more often gets a label. */
const WIDE = 600;
const THREAD = 3;
const BAR = 12;
/** Top of the thread and of the bar inside a lane. */
const THREAD_TOP = 16;
const BAR_TOP = 26;
const LANE = 60;
const TICK = 48;

type Props = { map: DayMapData; title: (lane: MapLane) => string };

/**
 * The day at a glance: one lane per feature on a shared clock. Grey bars are agents
 * working, outlined bars are agents that stopped and waited on him, and the course line is
 * his attention crossing between them (DESIGN.md Signature, Today).
 */
export function DayMap({ map, title }: Props) {
  const colors = useColors();
  const { width, fontScale } = useWindowDimensions();
  const wide = width >= WIDE;
  const axis = mapAxis(map, wide ? 8 : 4);
  const names = wide ? 184 : 112;
  // Names wrap to two lines, so lanes grow with the system's text size.
  const height = Math.round(LANE * Math.max(1, fontScale));
  const pct = (ms: number): DimensionValue => `${(100 * ms) / (axis.end - axis.start)}%`;
  const x = (t: number) => pct(t - axis.start);

  return (
    <Section title="Day map">
      <View style={styles.body}>
        <Text style={[type.body, { color: colors.ink }]}>{mapSummary(map, title)}</Text>
        <View>
          <View style={[styles.track, { left: names }]} pointerEvents="none" aria-hidden>
            {axis.ticks.map((t) => (
              <View key={t} style={[styles.tick, { left: x(t) }]}>
                <Text numberOfLines={1} style={[type.caption, styles.tickText, { color: colors.ink2 }]}>
                  {new Date(t).toLocaleTimeString(undefined, { hour: 'numeric' })}
                </Text>
                <View style={[styles.gridLine, { backgroundColor: colors.line }]} />
              </View>
            ))}
          </View>
          <View style={styles.lanes}>
            {map.lanes.map((lane) => (
              <Lane key={lane.featureId ?? 'unassigned'} lane={lane} title={title(lane)} names={names} height={height} colors={colors}>
                {lane.running.map((i) => (
                  <View
                    key={i.start}
                    style={[styles.bar, { left: x(i.start), width: pct(i.end - i.start), backgroundColor: colors.ink3 }]}
                  />
                ))}
                {lane.needed.map((i) => (
                  <View key={i.start} style={[styles.bar, neededStyle(colors), { left: x(i.start), width: pct(i.end - i.start) }]} />
                ))}
              </Lane>
            ))}
            <View style={[styles.track, { left: names }]} pointerEvents="none" aria-hidden testID="day-map-thread">
              {map.thread.map((s, i) => {
                const top = s.lane * height + THREAD_TOP;
                const last = i > 0 ? map.thread[i - 1] : null;
                const lastTop = last ? last.lane * height + THREAD_TOP : top;
                return (
                  <View key={s.start} style={StyleSheet.absoluteFill}>
                    {last && last.end < s.start ? (
                      // Away, or only waiting on agents: the thread rests where he left it.
                      <View
                        style={[
                          styles.rest,
                          { left: x(last.end), width: pct(s.start - last.end), top: lastTop + 1, backgroundColor: colors.course },
                        ]}
                      />
                    ) : null}
                    {last && last.lane !== s.lane ? (
                      <View
                        style={[
                          styles.crossing,
                          {
                            left: x(s.start),
                            top: Math.min(top, lastTop),
                            height: Math.abs(top - lastTop) + THREAD,
                            backgroundColor: colors.course,
                          },
                        ]}
                      />
                    ) : null}
                    <View
                      style={[styles.thread, { left: x(s.start), width: pct(s.end - s.start), top, backgroundColor: colors.course }]}
                    />
                  </View>
                );
              })}
            </View>
          </View>
        </View>
        <View style={styles.legend} aria-hidden>
          <LegendItem label="Your attention" colors={colors}>
            <View style={[styles.keyThread, { backgroundColor: colors.course }]} />
          </LegendItem>
          <LegendItem label="Agent working" colors={colors}>
            <View style={[styles.keyBar, { backgroundColor: colors.ink3 }]} />
          </LegendItem>
          <LegendItem label="Agent waiting on you" colors={colors}>
            <View style={[styles.keyBar, neededStyle(colors)]} />
          </LegendItem>
        </View>
      </View>
    </Section>
  );
}

type LaneProps = {
  lane: MapLane;
  title: string;
  names: number;
  height: number;
  colors: Palette;
  children: React.ReactNode;
};

/** A feature's name and bars. Opens the feature; Unassigned work is assigned on the route below. */
function Lane({ lane, title, names, height, colors, children }: LaneProps) {
  const needed = totalMs(lane.needed);
  const id = lane.featureId;
  return (
    <Pressable
      disabled={id === null}
      onPress={() => id && router.push({ pathname: '/feature/[id]', params: { id } })}
      accessibilityRole={id === null ? undefined : 'link'}
      accessibilityLabel={laneLabel(lane, title)}
      style={({ pressed }) => [styles.lane, { height }, pressed && { backgroundColor: colors.surface2 }]}>
      <View style={[styles.name, { width: names }]}>
        <Text numberOfLines={2} style={[type.caption, styles.nameText, { color: id === null ? colors.ink2 : colors.ink }]}>
          {title}
        </Text>
        {needed > 0 ? (
          <Text numberOfLines={1} style={[type.caption, styles.tabular, { color: colors.ink2 }]}>
            waited {formatHours(needed / 3_600_000)}
          </Text>
        ) : null}
      </View>
      <View style={styles.bars}>{children}</View>
    </Pressable>
  );
}

function LegendItem({ label, colors, children }: { label: string; colors: Palette; children: React.ReactNode }) {
  return (
    <View style={styles.legendItem}>
      {children}
      <Text style={[type.caption, { color: colors.ink2 }]}>{label}</Text>
    </View>
  );
}

const neededStyle = (colors: Palette) => ({ backgroundColor: colors.courseTint, borderColor: colors.course, borderWidth: 1 });

const styles = StyleSheet.create({
  body: { paddingVertical: spacing.md, paddingLeft: spacing.md, paddingRight: spacing.lg, gap: spacing.smd },
  // The clock's area, right of the names; everything on it is placed by percentage.
  track: { position: 'absolute', top: 0, bottom: 0, right: 0 },
  tick: { position: 'absolute', top: 0, bottom: 0, width: TICK, marginLeft: -TICK / 2, alignItems: 'center' },
  tickText: { fontVariant: ['tabular-nums'] },
  gridLine: { flex: 1, width: StyleSheet.hairlineWidth },
  lanes: { marginTop: 20 },
  lane: { flexDirection: 'row' },
  name: { paddingRight: spacing.sm, justifyContent: 'center' },
  nameText: { fontFamily: type.label.fontFamily },
  tabular: { fontVariant: ['tabular-nums'] },
  bars: { flex: 1 },
  bar: { position: 'absolute', top: BAR_TOP, height: BAR, minWidth: 2, borderRadius: 3 },
  thread: { position: 'absolute', height: THREAD, minWidth: THREAD },
  rest: { position: 'absolute', height: 1, opacity: 0.6 },
  // Thinner than the thread: a crossing takes no time.
  crossing: { position: 'absolute', width: 1.5 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.xs },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 },
  keyThread: { width: 20, height: THREAD },
  keyBar: { width: 20, height: BAR, borderRadius: 3 },
});
