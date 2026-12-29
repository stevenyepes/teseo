import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { RunsSummary } from '@/features/agents/runs-summary';
import { PrSummaryRows } from '@/features/prs/pr-metrics';
import { TokenSummary } from '@/features/tokens/token-summary';
import { useNow } from '@/features/board/use-now';
import { formatDay, formatWeek, isDay, localDay, weekStartOf } from '@/features/derived/dates';
import { SyntheticDataTools } from '@/features/derived/dev-tools';
import { syntheticWeekDays } from '@/features/derived/synthetic';
import { useWeekMetrics } from '@/features/derived/use-timeline';
import { formatHours, formatLeadHours } from '@/features/feature/totals';
import { useFabScroll } from '@/features/shell/fab-scroll';
import { FAB_CLEARANCE } from '@/features/shell/fab-visibility';
import { HeaderBand } from '@/features/shell/header-band';
import { StepPicker } from '@/features/shell/step-picker';
import { divider, List, Section, StateSwatch, SWATCH } from '@/features/shell/ui';
import { SyncNotice } from '@/features/sync/sync-notice';
import { STATE_LABELS } from '@/features/today/route-rows';
import { spacing, type stateLine, type, useColors } from '@/theme';
import { addDays, agentMetrics, prMetrics, tokenTotals, weekBounds, type FlightLevel, type LevelMetrics, type Metrics, weekDays } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { LevelsCourse } from './levels-course';
import { useLevelIntervals } from './use-level-intervals';
import { formatRate, inFlight, weekVerdict } from './verdict';

const MAX_WIDTH = 720;

/** J7: the multitasking answer for one week (Monday to Sunday). `?week=YYYY-MM-DD` picks a past week. */
export function WeekScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const now = useNow();
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const thisWeek = weekStartOf(today);
  const params = useLocalSearchParams<{ week?: string }>();
  const week = isDay(params.week) && params.week <= today ? weekStartOf(params.week) : thisWeek;
  const { metrics, inputs, isLoading } = useWeekMetrics(week, now, timeZone);
  const agents = useMemo(
    () => agentMetrics(weekDays(week), inputs, { timeZone, now: new Date(now) }),
    [week, inputs, timeZone, now],
  );
  const tokens = useMemo(() => {
    const b = weekBounds(week, timeZone);
    return tokenTotals(inputs, { from: new Date(b.start).toISOString(), to: new Date(b.end).toISOString(), timeZone }).all;
  }, [week, inputs, timeZone]);
  const prs = useMemo(
    () => prMetrics(weekDays(week), inputs, { timeZone, now: new Date(now) }),
    [week, inputs, timeZone, now],
  );
  const intervals = useLevelIntervals(week, metrics.levels, inputs, timeZone, now);
  const [selected, setSelected] = useState<FlightLevel | null>(null);
  const isThisWeek = week === thisWeek;
  const go = (next: string) => router.setParams({ week: next === thisWeek ? undefined : next });
  const level = metrics.levels.find((l) => l.level === selected) ?? null;

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      {...fabScroll}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title="Week" subtitle="Features in flight against what got finished">
        <StepPicker
          unit="week"
          label={isThisWeek ? 'This week' : formatWeek(week)}
          onPrev={() => go(addDays(week, -7))}
          onNext={() => go(addDays(week, 7))}
          canNext={!isThisWeek}
          onReset={isThisWeek ? undefined : () => go(thisWeek)}
          resetLabel="This week"
        />
      </HeaderBand>
      <View style={styles.container}>
        <SyncNotice />
        <View style={styles.lead}>
          <Text style={[type.display, { color: colors.ink }]}>{metrics.featuresFinished}</Text>
          <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>
            feature{metrics.featuresFinished === 1 ? '' : 's'} finished · {formatLeadHours(metrics.focusHours)} focus hours
          </Text>
        </View>

        <View style={styles.section}>
          <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
            FEATURES IN FLIGHT
          </Text>
          <LevelsCourse
            levels={metrics.levels}
            selected={selected}
            onSelect={(l) => setSelected((s) => (s === l ? null : l))}
          />
          {isLoading ? null : (
            <Text accessibilityLiveRegion="polite" style={[type.body, { color: colors.ink }]}>
              {weekVerdict(metrics.levels, 10, intervals)}
            </Text>
          )}
          <Text style={[type.caption, { color: colors.ink3 }]}>
            Under each level: features finished per focus hour, tracked hours and waiting share. A dashed circle has under 10 tracked hours, so no verdict comes from it yet. A level is named better only when its likely range clears the other level’s range. Tap a level for its numbers.
          </Text>
        </View>

        {level ? <LevelDetail level={level} /> : null}
        <Totals metrics={metrics} />
        <RunsSummary metrics={agents} />
        <PrSummaryRows metrics={prs} />
        <TokenSummary count={tokens} />
        <Section title="Days">
          {metrics.days.map((d, i) => {
            const future = d.day > today;
            return (
              <Pressable
                key={d.day}
                disabled={future}
                onPress={() => router.push({ pathname: '/today', params: { day: d.day } })}
                accessibilityRole="link"
                accessibilityLabel={`${formatDay(d.day)}: ${formatHours(d.focusHours)} focus, ${d.featuresFinished} finished`}
                style={({ pressed }) => [styles.row, i > 0 && divider(colors), pressed && { backgroundColor: colors.surface2 }]}>
                <Text style={[type.body, styles.grow, { color: future ? colors.ink3 : colors.ink }]}>
                  {formatDay(d.day, { weekday: 'long', month: 'short', day: 'numeric' })}
                </Text>
                <Text style={[type.caption, { color: colors.ink2 }]}>
                  {d.trackedHours > 0 ? `${d.featuresFinished} finished` : ''}
                </Text>
                <Text style={[type.number, styles.value, { color: d.trackedHours > 0 ? colors.ink : colors.ink3 }]}>
                  {d.trackedHours > 0 ? formatHours(d.focusHours) : '–'}
                </Text>
              </Pressable>
            );
          })}
        </Section>
        <SyntheticDataTools label="Add a synthetic week" days={syntheticWeekDays(week).filter((d) => d.day < today)} />
      </View>
    </ScrollView>
  );
}

type Row = { label: string; value: string; line?: keyof typeof stateLine };

function Rows({ rows }: { rows: Row[] }) {
  const colors = useColors();
  return (
    <List>
      {rows.map((r, i) => (
        <View key={r.label} accessible accessibilityLabel={`${r.label}: ${r.value}`} style={[styles.row, i > 0 && divider(colors)]}>
          <View style={styles.swatchBox}>{r.line ? <StateSwatch state={r.line} /> : null}</View>
          <Text style={[type.body, styles.grow, { color: colors.ink }]}>{r.label}</Text>
          <Text style={[type.number, styles.value, { color: colors.ink }]}>{r.value}</Text>
        </View>
      ))}
    </List>
  );
}

function LevelDetail({ level }: { level: LevelMetrics }) {
  const colors = useColors();
  const share = level.waitingShare === null ? '–' : `${Math.round(level.waitingShare * 100)}%`;
  const rows: Row[] = [
    { label: 'Finished per focus hour', value: formatRate(level.finishedPerFocusHour) },
    { label: 'Features finished', value: formatCount(level.featuresFinished) },
    { label: 'Focus', value: formatHours(level.focusHours) },
    { label: 'Tracked', value: formatHours(level.trackedHours) },
    { label: 'Waiting share', value: share, line: 'waiting' },
    {
      label: 'Missed signals per hour',
      value: level.missedSignalMinutesPerHour === null ? '–' : `${Math.round(level.missedSignalMinutesPerHour)} min`,
    },
    { label: 'Bounce-backs per feature', value: formatRate(level.bounceBacksPerFeature) },
  ];
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {inFlight(level).toUpperCase()}
        {level.hasEnoughData ? '' : ' · NOT ENOUGH DATA YET'}
      </Text>
      <Rows rows={rows} />
    </View>
  );
}

function Totals({ metrics }: { metrics: Metrics }) {
  const rows: Row[] = [
    { label: STATE_LABELS.discovery, value: formatHours(metrics.discoveryHours), line: 'discovery' },
    { label: STATE_LABELS.testing, value: formatHours(metrics.testingHours), line: 'testing' },
    { label: STATE_LABELS.reviewing, value: formatHours(metrics.reviewingHours), line: 'reviewing' },
    { label: STATE_LABELS.steering, value: formatHours(metrics.steeringHours), line: 'steering' },
    { label: STATE_LABELS.waiting, value: formatHours(metrics.waitingHours), line: 'waiting' },
    { label: 'Missed signals', value: formatHours(metrics.missedSignalMinutes / 60) },
    { label: 'Bounce-backs', value: String(metrics.bounceBacks) },
  ];
  const colors = useColors();
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        THE WEEK
      </Text>
      <Rows rows={rows} />
    </View>
  );
}

/** Finished features can be shared between levels, so show one decimal when needed. */
function formatCount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

const styles = StyleSheet.create({
  container: { padding: spacing.md, gap: spacing.lg, maxWidth: MAX_WIDTH, width: '100%', alignSelf: 'center' },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' },
  leadUnit: { paddingBottom: spacing.xs },
  section: { gap: spacing.smd },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  swatchBox: { width: SWATCH, alignItems: 'flex-start', justifyContent: 'center' },
  grow: { flex: 1 },
  value: { fontSize: type.title.fontSize, lineHeight: type.title.lineHeight },
});
