import { useQuery } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { RunsSummary } from '@/features/agents/runs-summary';
import { PrSummaryRows } from '@/features/prs/pr-metrics';
import { TokenSummary } from '@/features/tokens/token-summary';
import { useNow } from '@/features/board/use-now';
import { DayRating, TodayCondition } from '@/features/experiment/today-experiment';
import { formatDay, isDay, localDay } from '@/features/derived/dates';
import { SyntheticDataTools } from '@/features/derived/dev-tools';
import { MACHINES_SQL } from '@/features/derived/machine';
import { undoOverride } from '@/features/derived/overrides';
import { type FeatureInfo, useDayTimeline } from '@/features/derived/use-timeline';
import { formatHours, formatLeadHours } from '@/features/feature/totals';
import { useFabScroll } from '@/features/shell/fab-scroll';
import { FAB_CLEARANCE } from '@/features/shell/fab-visibility';
import { HeaderBand } from '@/features/shell/header-band';
import { StepPicker } from '@/features/shell/step-picker';
import { divider, List, OutlineButton, Section, StateSwatch, SWATCH } from '@/features/shell/ui';
import { dayMayBeMissing } from '@/features/sync/status';
import { SyncNotice, useSyncFacts } from '@/features/sync/sync-notice';
import { spacing, type stateLine, type, useColors } from '@/theme';
import { addDays, type DayView, type MapLane, type RouteStretch } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { DayMap } from './day-map';
import { Route } from './route';
import { STATE_LABELS } from './route-rows';
import { StretchEditor } from './stretch-editor';
import { unassignedLabel } from './unassigned';

/** Readable line length on wide screens. */
const MAX_WIDTH = 720;

/** J6: the day as a vertical route, with its numbers and edits. `?day=YYYY-MM-DD` picks a past day. */
export function TodayScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const now = useNow();
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const params = useLocalSearchParams<{ day?: string }>();
  const day = isDay(params.day) && params.day <= today ? params.day : today;
  const { view, inputs, isLoading } = useDayTimeline(day, now, timeZone);
  const [selected, setSelected] = useState<number | null>(null);
  const sync = useSyncFacts();
  // An empty day on a device that stopped syncing is unknown, not zero.
  const unknown = view.stretches.length === 0 && sync !== null && dayMayBeMissing(sync, day, now, timeZone);

  const titles = useMemo(() => new Map(inputs.features.map((f) => [f.id, f.title ?? 'Untitled'])), [inputs.features]);
  const { data: machines } = useQuery<{ id: string; name: string | null }>(MACHINES_SQL);
  const machineNames = useMemo(() => new Map(machines.map((m) => [m.id, m.name])), [machines]);
  const projectNames = useMemo(() => new Map(inputs.projects.map((p) => [p.id, p.name])), [inputs.projects]);
  const stretchTitle = (s: RouteStretch) =>
    s.featureId
      ? (titles.get(s.featureId) ?? 'Deleted feature')
      : unassignedLabel(s, view.sessions, (id) => projectNames.get(id) ?? null);
  const laneTitle = ({ featureId }: MapLane) => {
    if (featureId) return titles.get(featureId) ?? 'Deleted feature';
    const sessionIds = view.sessions.filter((s) => s.featureId === null).map((s) => s.sessionId);
    return unassignedLabel({ sessionIds }, view.sessions, (id) => projectNames.get(id) ?? null);
  };
  const choices = useMemo(() => candidateFeatures(inputs.features, view), [inputs.features, view]);

  const go = (next: string) => {
    setSelected(null);
    router.setParams({ day: next === today ? undefined : next });
  };
  const stretch = view.stretches.find((s) => s.start === selected) ?? null;
  const sessions = stretch ? view.sessions.filter((s) => stretch.sessionIds.includes(s.sessionId)) : [];
  const isToday = day === today;

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      {...fabScroll}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title={isToday ? 'Today' : formatDay(day, { weekday: 'long' })} subtitle={formatDay(day)}>
        <StepPicker
          unit="day"
          label={isToday ? 'Today' : formatDay(day, { weekday: 'short', month: 'short', day: 'numeric' })}
          onPrev={() => go(addDays(day, -1))}
          onNext={() => go(addDays(day, 1))}
          canNext={!isToday}
          onReset={isToday ? undefined : () => go(today)}
          resetLabel="Back to today"
        />
        <TodayCondition day={day} today={today} inputs={inputs} now={now} timeZone={timeZone} />
      </HeaderBand>
      <View style={styles.container}>
        <SyncNotice />
        {unknown ? null : <Summary view={view} />}
        {view.map.lanes.length > 0 ? <DayMap map={view.map} title={laneTitle} /> : null}
        <DayRating day={day} today={today} trackedHours={view.metrics.trackedHours} />
        <RunsSummary metrics={view.agents} />
        <PrSummaryRows metrics={view.prs} />
        <TokenSummary count={view.tokens} />
        {view.stretches.length > 0 ? (
          <Section
            title="Route"
            trailing={
              view.lastOverride ? (
                <OutlineButton
                  compact
                  label="Undo last edit"
                  accessibilityLabel={`Undo last edit: ${describeOverride(view.lastOverride.kind)}`}
                  onPress={() => undoOverride(view.lastOverride!.id)}
                />
              ) : null
            }>
            <Route
              stretches={view.stretches}
              stretchTitle={stretchTitle}
              selected={selected}
              onSelect={setSelected}
              onAssign={setSelected}
              live={isToday}
              editor={
                stretch ? (
                  <StretchEditor
                    key={stretch.start}
                    stretch={stretch}
                    sessions={sessions}
                    features={choices}
                    projectName={(id) => projectNames.get(id) ?? null}
                    machineName={(id) => machineNames.get(id) ?? null}
                    onDone={() => setSelected(null)}
                  />
                ) : null
              }
            />
          </Section>
        ) : isLoading || unknown ? null : (
          <Text style={[type.body, { color: colors.ink2 }]}>
            {isToday
              ? 'Nothing tracked yet today. Agent hooks and the testing toggle draw the route as you work.'
              : 'Nothing was tracked on this day.'}
          </Text>
        )}
        {view.lastOverride && view.stretches.length === 0 ? (
          <OutlineButton label="Undo last edit" onPress={() => undoOverride(view.lastOverride!.id)} />
        ) : null}
        {/* Today is still running, so the synthetic day goes on yesterday. */}
        <SyntheticDataTools
          label={isToday ? 'Add a synthetic day (yesterday)' : 'Add a synthetic day'}
          days={[{ day: isToday ? addDays(day, -1) : day, agents: 2 }]}
          onSeeded={isToday ? () => go(addDays(day, -1)) : undefined}
        />
      </View>
    </ScrollView>
  );
}

type Row = { label: string; value: string; line?: keyof typeof stateLine };

/** One lead number (focus hours) and the day's other totals. */
function Summary({ view }: { view: DayView }) {
  const colors = useColors();
  const m = view.metrics;
  const rows: Row[] = [
    { label: STATE_LABELS.discovery, value: formatHours(m.discoveryHours), line: 'discovery' },
    { label: STATE_LABELS.testing, value: formatHours(m.testingHours), line: 'testing' },
    { label: STATE_LABELS.reviewing, value: formatHours(m.reviewingHours), line: 'reviewing' },
    { label: STATE_LABELS.steering, value: formatHours(m.steeringHours), line: 'steering' },
    { label: STATE_LABELS.waiting, value: formatHours(m.waitingHours), line: 'waiting' },
    { label: 'Missed signals', value: `${Math.round(m.missedSignalMinutes)} min` },
    { label: 'Features finished', value: String(m.featuresFinished) },
  ];
  if (m.bounceBacks > 0) rows.push({ label: 'Bounce-backs', value: String(m.bounceBacks) });

  return (
    <View style={styles.summary}>
      <View style={styles.lead}>
        <Text style={[type.display, { color: colors.ink }]}>{formatLeadHours(m.focusHours)}</Text>
        <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>
          focus hours of {formatLeadHours(m.trackedHours)} tracked
        </Text>
      </View>
      <List>
        {rows.map((r, i) => (
          <View
            key={r.label}
            accessible
            accessibilityLabel={`${r.label}: ${r.value}`}
            style={[styles.totalRow, i > 0 && divider(colors)]}>
            <View style={styles.swatchBox}>{r.line ? <StateSwatch state={r.line} /> : null}</View>
            <Text style={[type.body, styles.grow, { color: colors.ink }]}>{r.label}</Text>
            <Text style={[type.number, { color: colors.ink }]}>{r.value}</Text>
          </View>
        ))}
      </List>
    </View>
  );
}

/** Features worth offering when assigning: the day's own first, then the ones in flight. */
function candidateFeatures(features: FeatureInfo[], view: DayView): FeatureInfo[] {
  const onDay = new Set<string>();
  for (const s of view.stretches) if (s.featureId) onDay.add(s.featureId);
  for (const s of view.sessions) if (s.featureId) onDay.add(s.featureId);
  const inFlight = (f: FeatureInfo) => f.stage === 'discovery' || f.stage === 'orchestrating' || f.stage === 'testing';
  return features
    .filter((f) => onDay.has(f.id) || inFlight(f))
    .sort(
      (a, b) =>
        Number(onDay.has(b.id)) - Number(onDay.has(a.id)) ||
        (b.stage_changed_at ?? '').localeCompare(a.stage_changed_at ?? ''),
    );
}

function describeOverride(kind: string | null): string {
  if (kind === 'reassign_session') return 'session assigned';
  if (kind === 'delete_range') return 'stretch removed';
  return 'state changed';
}

const styles = StyleSheet.create({
  container: { padding: spacing.md, gap: spacing.lg, maxWidth: MAX_WIDTH, width: '100%', alignSelf: 'center' },
  summary: { gap: spacing.sm },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' },
  leadUnit: { paddingBottom: spacing.xs },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  swatchBox: { width: SWATCH, alignItems: 'flex-start', justifyContent: 'center' },
  grow: { flex: 1 },
});
