import { router } from 'expo-router';
import { Children, type ReactNode, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { formatMinutes } from '@/features/agents/labels';
import { useNow } from '@/features/board/use-now';
import { formatWeek, localDay, weekStartOf } from '@/features/derived/dates';
import { useInsights } from '@/features/derived/use-timeline';
import { ExperimentCard } from '@/features/experiment/experiment-card';
import { formatLeadHours } from '@/features/feature/totals';
import { useFabScroll } from '@/features/shell/fab-scroll';
import { FAB_CLEARANCE } from '@/features/shell/fab-visibility';
import { HeaderBand } from '@/features/shell/header-band';
import { divider, List, OutlineButton } from '@/features/shell/ui';
import { costLine, formatTokens, formatUsd } from '@/features/tokens/format';
import { spacing, type, useColors } from '@/theme';
import { addDays, type DayInsight, tokenTotals } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { blockedSummary, formatDays, formatTimes, MIN_ANSWERS, MIN_CYCLES } from './summary';

const MAX_WIDTH = 720;
const HOUR = 3_600_000;
const SPANS = [4, 12] as const;
/** The span is re-derived this often, not every minute: several weeks are worked out each time. */
const REFRESH_MS = 5 * 60_000;

/** What several weeks of raw facts say: agents stopped on him, switching, projects, flow and leverage. */
export function InsightsScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const now = useNow(REFRESH_MS);
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const [weeks, setWeeks] = useState<(typeof SPANS)[number]>(4);
  const days = useMemo(() => {
    const start = addDays(weekStartOf(today), -7 * (weeks - 1));
    const out: string[] = [];
    for (let d = start; d <= today; d = addDays(d, 1)) out.push(d);
    return out;
  }, [today, weeks]);
  const { insights: i, inputs, from, until, isLoading } = useInsights(days, now, timeZone);
  const tokens = useMemo(
    () => tokenTotals(inputs, { from: new Date(from).toISOString(), to: new Date(until + 1).toISOString(), timeZone }).all,
    [inputs, from, until, timeZone],
  );

  const projectName = (id: string | null) => {
    if (id === null) return 'No project';
    const p = inputs.projects.find((x) => x.id === id);
    return p?.name ?? p?.repo_name ?? 'Unknown project';
  };
  const featureName = (id: string) => {
    const f = inputs.features.find((x) => x.id === id);
    return f?.title ?? f?.slug ?? f?.branch ?? 'Untitled feature';
  };
  const byWeek = weekRows(i.byDay);
  const enoughAnswers = i.blocked.answered >= MIN_ANSWERS;
  const cost = costLine(tokens);

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      {...fabScroll}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title="Insights" subtitle="What the last weeks say about how you work">
        <View style={styles.spans}>
          {SPANS.map((n) => (
            <OutlineButton
              key={n}
              compact
              label={`${n} weeks`}
              selected={weeks === n}
              onPress={() => setWeeks(n)}
              accessibilityLabel={`Last ${n} weeks`}
            />
          ))}
        </View>
      </HeaderBand>
      <View style={styles.container}>
        <View style={styles.lead}>
          <Text style={[type.display, { color: colors.ink }]}>{formatLeadHours(i.blocked.totalMs / HOUR)}</Text>
          <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>
            agent hours stopped on you · {formatLeadHours(i.trackedMs / HOUR)} tracked hours
          </Text>
        </View>
        {isLoading ? null : (
          <Text accessibilityLiveRegion="polite" style={[type.body, { color: colors.ink }]}>
            {blockedSummary(i)}
          </Text>
        )}

        <Group
          title="Stopped on you"
          note="Agent time spent stopped and waiting for you while you were at work. Two agents stopped in the same minute count twice. Time you were away is left out.">
          <Row label="Hand-backs" value={String(i.blocked.waits)} />
          <Row
            label="Usual answer time"
            hint={enoughAnswers ? `Over ${i.blocked.answered} answered` : `Needs ${MIN_ANSWERS} answered, has ${i.blocked.answered}`}
            value={enoughAnswers && i.blocked.medianMs !== null ? formatMinutes(i.blocked.medianMs) : '–'}
          />
          <Row
            label="9 in 10 answered within"
            value={enoughAnswers && i.blocked.p90Ms !== null ? formatMinutes(i.blocked.p90Ms) : '–'}
          />
          <Row label="Most agents stopped at once" value={String(i.blocked.peak)} />
        </Group>

        {i.projects.length > 0 ? (
          <Group title="By project" note="Attention is Discovery, Testing, Reviewing and Steering. Waiting is left out.">
            {i.projects.map((p) => (
              <Row
                key={p.projectId ?? 'none'}
                label={projectName(p.projectId)}
                hint={`Agents ran ${formatMinutes(p.agentRunMs)} · stopped on you ${formatMinutes(p.blockedMs)}`}
                value={formatMinutes(p.attentionMs)}
              />
            ))}
          </Group>
        ) : null}

        <Group
          title="Switching"
          note="A switch is a move from one feature to another within a day. A focus block is 25 minutes or more on one feature without a break.">
          <Row label="Switches" value={String(i.switching.switches)} />
          <Row
            label="Switches per tracked hour"
            value={i.switching.perTrackedHour === null ? '–' : i.switching.perTrackedHour.toFixed(1)}
          />
          <Row label="Focus blocks" value={String(i.switching.focusBlocks)} />
          <Row label="Longest block" value={i.switching.longestBlockMs > 0 ? formatMinutes(i.switching.longestBlockMs) : '–'} />
        </Group>

        <Group title="Flow" note="Cycle time runs from the first move to Orchestrating until Done.">
          <Row label="Features finished" hint={`${(i.flow.finished / weeks).toFixed(1)} a week`} value={String(i.flow.finished)} />
          <Row
            label="Usual cycle time"
            hint={i.flow.cycles > 0 ? `Over ${i.flow.cycles} finished` : undefined}
            value={formatDays(i.flow.cycleMedianMs)}
          />
          <Row
            label="4 in 5 finished within"
            hint={i.flow.cycles < MIN_CYCLES ? `Needs ${MIN_CYCLES} finished, has ${i.flow.cycles}` : undefined}
            value={i.flow.cycles >= MIN_CYCLES ? formatDays(i.flow.cycleP80Ms) : '–'}
          />
        </Group>

        {i.flow.stalled.length > 0 ? (
          <Group title={`Stalled · ${i.flow.stalled.length}`} note="In progress, with nothing tracked and no stage move for a week or more.">
            {i.flow.stalled.map((s) => (
              <Row
                key={s.featureId}
                label={featureName(s.featureId)}
                value={formatDays(s.quietMs)}
                onPress={() => router.push({ pathname: '/feature/[id]', params: { id: s.featureId } })}
              />
            ))}
          </Group>
        ) : null}

        <Group
          title="Leverage and cost"
          note={['Leverage is agent working time over your attention; parallel agents add up.', cost].filter(Boolean).join(' ')}>
          <Row label="Agents worked" value={formatMinutes(i.agentRunMs)} />
          <Row label="Your attention" value={formatMinutes(i.attentionMs)} />
          <Row label="Leverage" value={formatTimes(i.leverage)} />
          <Row label="Tokens" value={tokens.total > 0 ? formatTokens(tokens.total) : '–'} />
          <Row
            label="Cost per finished feature"
            hint="API-price equivalent of the span, over features finished"
            value={tokens.costUsd !== null && i.flow.finished > 0 ? formatUsd(tokens.costUsd / i.flow.finished) : '–'}
          />
        </Group>

        <ExperimentCard />

        <Group title="Week by week">
          {byWeek.map((w) => (
            <Row
              key={w.weekStart}
              label={formatWeek(w.weekStart)}
              hint={
                w.trackedMs > 0
                  ? `${formatMinutes(w.trackedMs)} tracked · ${w.finished} finished`
                  : 'Nothing tracked'
              }
              value={w.trackedMs > 0 ? formatMinutes(w.blockedMs) : '–'}
              muted={w.trackedMs === 0}
            />
          ))}
        </Group>
        <Text style={[type.caption, { color: colors.ink3 }]}>
          Week by week shows agent time stopped on you. These numbers describe what happened; they do not show that working on more or fewer features at once caused it.
        </Text>
      </View>
    </ScrollView>
  );
}

type Week = { weekStart: string; trackedMs: number; blockedMs: number; finished: number };

function weekRows(days: readonly DayInsight[]): Week[] {
  const weeks = new Map<string, Week>();
  for (const d of days) {
    const weekStart = weekStartOf(d.day);
    const w = weeks.get(weekStart) ?? { weekStart, trackedMs: 0, blockedMs: 0, finished: 0 };
    w.trackedMs += d.trackedMs;
    w.blockedMs += d.blockedMs;
    w.finished += d.finished;
    weeks.set(weekStart, w);
  }
  return [...weeks.values()].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const colors = useColors();
  const rows = Children.toArray(children);
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {title.toUpperCase()}
      </Text>
      <List>
        {rows.map((row, index) => (
          <View key={index} style={index > 0 ? divider(colors) : undefined}>
            {row}
          </View>
        ))}
      </List>
      {note ? <Text style={[type.caption, styles.note, { color: colors.ink3 }]}>{note}</Text> : null}
    </View>
  );
}

function Row({
  label,
  value,
  hint,
  muted,
  onPress,
}: {
  label: string;
  value: string;
  hint?: string;
  muted?: boolean;
  onPress?: () => void;
}) {
  const colors = useColors();
  const content = (
    <>
      <View style={styles.grow}>
        <Text style={[type.body, { color: muted ? colors.ink3 : colors.ink }]}>{label}</Text>
        {hint ? <Text style={[type.caption, { color: colors.ink2 }]}>{hint}</Text> : null}
      </View>
      <Text style={[type.number, styles.value, { color: muted ? colors.ink3 : colors.ink }]}>{value}</Text>
    </>
  );
  const a11y = `${label}: ${value}${hint ? `, ${hint}` : ''}`;
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={a11y} style={styles.row}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={a11y}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { padding: spacing.md, gap: spacing.lg, maxWidth: MAX_WIDTH, width: '100%', alignSelf: 'center' },
  spans: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.smd },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' },
  leadUnit: { paddingBottom: spacing.xs },
  section: { gap: spacing.sm },
  note: { paddingHorizontal: spacing.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  grow: { flex: 1 },
  value: { fontSize: type.title.fontSize, lineHeight: type.title.lineHeight },
});
