import { router, useFocusEffect } from 'expo-router';
import { Children, type ReactNode, useCallback, useMemo, useState } from 'react';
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
import { SyncNotice } from '@/features/sync/sync-notice';
import { costLine, formatTokens, formatUsd } from '@/features/tokens/format';
import { spacing, type, useColors } from '@/theme';
import { addDays, type ConcurrencyCeiling, type DayInsight, type RankedCard, tokenTotals } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import {
  AUTONOMY_MINIMUMS,
  cardOf,
  cardStatus,
  ceilingFocus,
  type FigureKind,
  formatFigure,
  formatShare,
  KIND_LABELS,
  leadCard,
  leadFigure,
  leadSentence,
  levelLabel,
  needs,
  nLine,
  presenceNote,
} from './cards';
import { blockedSummary, formatDays, formatTimes, MIN_ANSWERS, MIN_CYCLES } from './summary';

const MAX_WIDTH = 720;
const HOUR = 3_600_000;
const SPANS = [4, 12] as const;
/** Stalled features shown before "Show N more" (the longest quiet come first). */
const STALLED_SHOWN = 5;
/** The span is re-derived this often, not every minute: several weeks are worked out each time. */
const REFRESH_MS = 5 * 60_000;

/**
 * What several weeks of raw facts say. The lead follows `insights().cards` (the first
 * card with enough data that moved from your usual, ending in its decision); with none,
 * blocked time leads as before.
 * Every card shows its n, says "No reading yet" when thin, labels each figure effort,
 * output or outcome, and sets each speed figure beside its counter-metric.
 */
export function InsightsScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const now = useNow(REFRESH_MS);
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const [weeks, setWeeks] = useState<(typeof SPANS)[number]>(4);
  const [allStalled, setAllStalled] = useState(false);
  // The stalled list starts collapsed on every visit to the tab.
  useFocusEffect(useCallback(() => setAllStalled(false), []));
  const days = useMemo(() => {
    const start = addDays(weekStartOf(today), -7 * (weeks - 1));
    const out: string[] = [];
    for (let d = start; d <= today; d = addDays(d, 1)) out.push(d);
    return out;
  }, [today, weeks]);
  const { insights: i, inputs, from, until, hasPresence, isLoading } = useInsights(days, now, timeZone);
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
  const lead = leadCard(i.cards);
  const presence = isLoading ? null : presenceNote(i, hasPresence);
  const card = (key: RankedCard['key']) => cardOf(i.cards, key);
  const focus = ceilingFocus(i.ceiling);
  const a = i.autonomy;
  const o = i.outcomes;
  const attnPerFinished = i.flow.finished > 0 ? i.attentionMs / i.flow.finished : null;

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
        <SyncNotice />
        {lead ? (
          <>
            <View style={styles.lead}>
              <Text style={[type.display, { color: colors.ink }]}>{leadFigure(lead, i.ceiling).value}</Text>
              <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>{leadFigure(lead, i.ceiling).unit}</Text>
            </View>
            {isLoading ? null : (
              <Text accessibilityLiveRegion="polite" style={[type.body, { color: colors.ink }]}>
                {leadSentence(lead, i.ceiling)}
              </Text>
            )}
          </>
        ) : (
          <>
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
          </>
        )}
        {presence ? <Text style={[type.caption, { color: colors.ink3 }]}>{presence}</Text> : null}

        <Group
          title="Stopped on you"
          status={statusOf(card('blocked'))}
          note="Agent time spent stopped and waiting for you while you were at work. Two agents stopped in the same minute count twice. Time you were away is left out.">
          <Row
            label="Stopped on you per tracked hour"
            kind="effort"
            hint={`${formatLeadHours(i.trackedMs / HOUR)} tracked hours`}
            value={formatFigure('blocked', card('blocked')?.value ?? null)}
          />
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
          <Group title="By project" status={statusOf(card('projects'))} note="Attention is Discovery, Testing, Reviewing and Steering. Waiting is left out.">
            {i.projects.map((p) => (
              <Row
                key={p.projectId ?? 'none'}
                label={projectName(p.projectId)}
                kind="effort"
                hint={`Agents ran ${formatMinutes(p.agentRunMs)} · stopped on you ${formatMinutes(p.blockedMs)}`}
                value={formatMinutes(p.attentionMs)}
              />
            ))}
          </Group>
        ) : null}

        <Group
          title="Switching"
          status={statusOf(card('switching'))}
          note="A switch is a move from one feature to another within a day. A focus block is 25 minutes or more on one feature without a break.">
          <Row label="Switches" value={String(i.switching.switches)} />
          <Row
            label="Switches per tracked hour"
            kind="effort"
            value={i.switching.perTrackedHour === null ? '–' : i.switching.perTrackedHour.toFixed(1)}
          />
          <Row label="Focus blocks" value={String(i.switching.focusBlocks)} />
          <Row label="Longest block" value={i.switching.longestBlockMs > 0 ? formatMinutes(i.switching.longestBlockMs) : '–'} />
        </Group>

        <Group
          title="Flow"
          status={statusOf(card('flow'))}
          note="Cycle time runs from the first move to Orchestrating until Done. Each speed figure sits beside the figure that keeps it honest. Flow efficiency is the share of a cycle that had your attention, or anyone's work.">
          <PairRow
            left={{
              label: 'Finished a week',
              kind: 'output',
              value: i.flow.throughputPerWeek === null ? '–' : i.flow.throughputPerWeek.toFixed(1),
              hint: `${i.flow.finished} finished`,
            }}
            right={{
              label: 'Came back after Done',
              kind: 'outcome',
              value: o.postDoneDefectRate === null ? '–' : formatShare(o.postDoneDefectRate),
              hint: needs(o.judged, 5, 'judged') ?? `Over ${o.judged} judged`,
            }}
          />
          <PairRow
            left={{
              label: 'Attention per feature',
              kind: 'effort',
              value: attnPerFinished === null ? '–' : formatMinutes(attnPerFinished),
              hint: `Over ${i.flow.finished} finished`,
            }}
            right={{
              label: 'Bounce-back rate',
              kind: 'outcome',
              value: i.flow.bounceBackRate === null ? '–' : formatShare(i.flow.bounceBackRate),
              hint: `Over ${i.flow.finished} finished`,
            }}
          />
          <Row
            label="Usual cycle time"
            kind="output"
            hint={i.flow.cycles > 0 ? `Over ${i.flow.cycles} finished` : undefined}
            value={formatDays(i.flow.cycleMedianMs)}
          />
          <Row
            label="4 in 5 finished within"
            kind="output"
            hint={i.flow.cycles < MIN_CYCLES ? `Needs ${MIN_CYCLES} finished, has ${i.flow.cycles}` : undefined}
            value={i.flow.cycles >= MIN_CYCLES ? formatDays(i.flow.cycleP80Ms) : '–'}
          />
          <Row
            label="Features in progress, on average"
            kind="effort"
            value={i.flow.wipAvg === null ? '–' : i.flow.wipAvg.toFixed(1)}
          />
          <Row
            label="Flow efficiency, yours"
            kind="effort"
            hint={needs(i.flow.cycles, MIN_CYCLES, 'cycles') ?? `Over ${i.flow.cycles} cycles`}
            value={i.flow.cycles >= MIN_CYCLES && i.flow.humanFlowEff !== null ? formatShare(i.flow.humanFlowEff) : '–'}
          />
          <Row
            label="Flow efficiency, with agents"
            kind="output"
            hint={needs(i.flow.cycles, MIN_CYCLES, 'cycles') ?? `Over ${i.flow.cycles} cycles`}
            value={i.flow.cycles >= MIN_CYCLES && i.flow.systemFlowEff !== null ? formatShare(i.flow.systemFlowEff) : '–'}
          />
          <Row
            label="Finished without a test session"
            kind="outcome"
            hint={`Over ${i.flow.finished} finished`}
            value={i.flow.untestedShare === null ? '–' : formatShare(i.flow.untestedShare)}
          />
        </Group>

        <Group
          title="Review queue"
          status={statusOf(card('reviewQueue'))}
          note="Things waiting on you (stopped agents, open reviews), sampled each hour you were at work.">
          <Row
            label="Most waiting at once, daily average"
            kind="effort"
            hint={`Over ${i.flow.reviewQueueDays} sampled days`}
            value={formatFigure('reviewQueue', card('reviewQueue')?.value ?? null)}
          />
          <Row
            label="Longest wait"
            kind="effort"
            value={i.flow.reviewQueue.length > 0 ? formatMinutes(Math.max(...i.flow.reviewQueue.map((d) => d.oldestMs))) : '–'}
          />
          <Row
            label="Trend"
            hint="Last third of the span against the first"
            value={i.flow.reviewQueueGrowing === null ? '–' : i.flow.reviewQueueGrowing ? 'Growing' : 'Steady'}
          />
        </Group>

        <Group
          title="Concurrency ceiling"
          status={ceilingStatus(card('ceiling'), i.ceiling, focus.by)}
          note={`Agent time stopped on you per tracked hour at each number of ${focus.by} at once. A ceiling is the first level where it jumps. This is correlational: days with more ${focus.by} at once may differ in other ways, so it does not show the number caused it.`}>
          {focus.levels.filter((l) => l.trackedMs > 0).length === 0 ? (
            <Row label={`Nothing tracked with ${focus.by} at once yet`} value="–" muted />
          ) : (
            focus.levels
              .filter((l) => l.trackedMs > 0)
              .map((l) => (
                <Row
                  key={l.level}
                  label={`${levelLabel(l.level, focus.by)} at once`}
                  kind="effort"
                  hint={
                    l.enough
                      ? `${formatLeadHours(l.trackedMs / HOUR)} tracked hours · missed signals ${l.missedSignalMinPerHour === null ? '–' : `${Math.round(l.missedSignalMinPerHour)}m`} per hour`
                      : `No reading yet: needs 10 tracked hours, has ${formatLeadHours(l.trackedMs / HOUR)}`
                  }
                  value={l.blockedPerHour === null ? '–' : formatMinutes(l.blockedPerHour)}
                  muted={!l.enough}
                />
              ))
          )}
        </Group>

        {i.flow.stalled.length > 0 ? (
          <Group title={`Stalled · ${i.flow.stalled.length}`} note="In progress, with nothing tracked and no stage move for a week or more.">
            {(allStalled ? i.flow.stalled : i.flow.stalled.slice(0, STALLED_SHOWN)).map((s) => (
              <Row
                key={s.featureId}
                label={featureName(s.featureId)}
                value={formatDays(s.quietMs)}
                onPress={() => router.push({ pathname: '/feature/[id]', params: { id: s.featureId } })}
              />
            ))}
            {!allStalled && i.flow.stalled.length > STALLED_SHOWN ? (
              <Pressable
                onPress={() => setAllStalled(true)}
                accessibilityRole="button"
                accessibilityLabel={`Show ${i.flow.stalled.length - STALLED_SHOWN} more stalled features`}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}>
                <Text style={[type.label, { color: colors.ink2 }]}>Show {i.flow.stalled.length - STALLED_SHOWN} more</Text>
              </Pressable>
            ) : null}
          </Group>
        ) : null}

        <Group
          title="Leverage and cost"
          status={statusOf(card('leverage'))}
          note={[
            'Leverage is agent working time over your attention; parallel agents add up. Wasted spend is token cost on features back in Idea or stalled a week or more.',
            cost,
          ]
            .filter(Boolean)
            .join(' ')}>
          <PairRow
            left={{
              label: 'Leverage',
              kind: 'output',
              value: formatTimes(i.leverage),
              hint: `${formatLeadHours(i.attentionMs / HOUR)} attention hours`,
            }}
            right={{
              label: 'Wasted spend',
              kind: 'outcome',
              value: a.wastedSpendShare === null ? '–' : formatShare(a.wastedSpendShare),
              hint: a.wastedSpendShare === null ? 'No priced token use yet' : 'Of priced cost',
            }}
          />
          <Row label="Agents worked" kind="output" value={formatMinutes(i.agentRunMs)} />
          <Row label="Your attention" kind="effort" value={formatMinutes(i.attentionMs)} />
          <Row label="Tokens" value={tokens.total > 0 ? formatTokens(tokens.total) : '–'} />
          <Row
            label="Cost per finished feature"
            kind="effort"
            hint="API-price equivalent of the span, over features finished"
            value={tokens.costUsd !== null && i.flow.finished > 0 ? formatUsd(tokens.costUsd / i.flow.finished) : '–'}
          />
        </Group>

        <Group
          title="Autonomy"
          status={needs(a.turns, AUTONOMY_MINIMUMS.turns, 'turns') ?? `Over ${a.turns} turns`}
          note="A turn runs from your prompt until the agent stops or asks. Attention spread is 0 on one feature and 1 for each doubling of equally shared features. Resumption lag runs from coming back to the desk to your next prompt.">
          <Row
            label="Usual turn"
            kind="output"
            hint={needs(a.turns, AUTONOMY_MINIMUMS.turns, 'turns') ?? `9 in 10 within ${a.turnP90Ms === null ? '–' : formatMinutes(a.turnP90Ms)}`}
            value={a.turns >= AUTONOMY_MINIMUMS.turns && a.turnP50Ms !== null ? formatMinutes(a.turnP50Ms) : '–'}
          />
          <Row
            label="Turns that asked you something"
            kind="effort"
            hint={needs(a.turns, AUTONOMY_MINIMUMS.turns, 'turns') ?? `Over ${a.turns} turns`}
            value={a.turns >= AUTONOMY_MINIMUMS.turns && a.clarificationRate !== null ? formatShare(a.clarificationRate) : '–'}
          />
          <Row
            label="Turns you interrupted"
            kind="effort"
            hint={needs(a.interventionTurns, AUTONOMY_MINIMUMS.turns, 'Claude Code turns') ?? `Over ${a.interventionTurns} Claude Code turns`}
            value={
              a.interventionTurns >= AUTONOMY_MINIMUMS.turns && a.interventionRate !== null ? formatShare(a.interventionRate) : '–'
            }
          />
          <Row
            label="Attention spread"
            kind="effort"
            hint={`${formatLeadHours(i.attentionMs / HOUR)} attention hours`}
            value={a.attentionEntropy === null ? '–' : `${a.attentionEntropy.toFixed(1)} bits`}
          />
          <Row
            label="Switches prompted by an agent"
            kind="effort"
            hint={
              needs(i.switching.switches, AUTONOMY_MINIMUMS.switches, 'switches') ??
              `Over ${i.switching.switches} switches, into a feature whose agent needed you`
            }
            value={
              i.switching.switches >= AUTONOMY_MINIMUMS.switches && a.promptedSwitchShare !== null
                ? formatShare(a.promptedSwitchShare)
                : '–'
            }
          />
          <Row
            label="Resumption lag"
            kind="effort"
            hint={
              needs(a.resumptions, AUTONOMY_MINIMUMS.resumptions, 'returns from idle') ??
              `9 in 10 within ${a.resumptionP90Ms === null ? '–' : formatMinutes(a.resumptionP90Ms)} · over ${a.resumptions} returns`
            }
            value={a.resumptions >= AUTONOMY_MINIMUMS.resumptions && a.resumptionP50Ms !== null ? formatMinutes(a.resumptionP50Ms) : '–'}
          />
        </Group>

        <Group
          title="Outcomes"
          status={statusOf(card('outcomes'))}
          note="A finished feature came back when its merged pull request was reverted, or it left Done, within 14 days. Only features finished 14 or more days ago are judged.">
          <Row
            label="Came back after Done"
            kind="outcome"
            hint={needs(o.judged, 5, 'judged') ?? `${o.defects} of ${o.judged} judged`}
            value={o.postDoneDefectRate === null ? '–' : formatShare(o.postDoneDefectRate)}
          />
          <Row label="Pull requests merged" kind="output" value={String(o.mergedPrs)} />
          <Row
            label="Usual size"
            kind="output"
            hint={needs(o.mergedPrs, AUTONOMY_MINIMUMS.prs, 'merged') ?? 'Lines added and removed'}
            value={o.mergedPrs >= AUTONOMY_MINIMUMS.prs && o.prSizeP50 !== null ? String(Math.round(o.prSizeP50)) : '–'}
          />
          <Row
            label="Commits per pull request"
            kind="output"
            value={o.mergedPrs >= AUTONOMY_MINIMUMS.prs && o.commitsPerPr !== null ? o.commitsPerPr.toFixed(1) : '–'}
          />
          <Row
            label="Review comments per pull request"
            kind="outcome"
            value={o.mergedPrs >= AUTONOMY_MINIMUMS.prs && o.reviewCommentsPerPr !== null ? o.reviewCommentsPerPr.toFixed(1) : '–'}
          />
        </Group>

        <Group
          title="Permissions"
          status={statusOf(card('permissions'))}
          note="Agent time stopped on a permission prompt while you were at work, and how many sessions let agents act without asking.">
          <Row
            label="Stopped on permission, per tracked hour"
            kind="effort"
            hint={`${formatLeadHours(i.trackedMs / HOUR)} tracked hours`}
            value={formatFigure('permissions', card('permissions')?.value ?? null)}
          />
          <Row label="Stopped on permission, in all" kind="effort" value={formatMinutes(o.permissionBlockedMs)} />
          <Row
            label="Sessions that act without asking"
            hint={needs(o.modeSessions, AUTONOMY_MINIMUMS.modeSessions, 'sessions with a mode') ?? `Over ${o.modeSessions} sessions`}
            value={
              o.modeSessions >= AUTONOMY_MINIMUMS.modeSessions && o.autoApproveShare !== null ? formatShare(o.autoApproveShare) : '–'
            }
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

/** A card's top line: its figure against the usual, or "No reading yet" and what is missing, then its n. */
function statusOf(card: RankedCard | undefined): string | undefined {
  if (!card) return undefined;
  return card.enough ? `${cardStatus(card)} ${nLine(card)}.` : cardStatus(card);
}

function ceilingStatus(
  card: RankedCard | undefined,
  ceilingOf: ConcurrencyCeiling,
  by: 'agents' | 'features',
): string | undefined {
  const ceiling = ceilingOf.ceiling;
  const named = ceiling
    ? `Agents stopped on you jumped at ${levelLabel(ceiling.level, ceiling.by)} at once.`
    : `No ceiling found by ${by} at once.`;
  if (!card) return named;
  return card.enough ? `${named} ${cardStatus(card, ceilingOf)} ${nLine(card)}.` : `${named} ${cardStatus(card)}`;
}

function Group({
  title,
  status,
  note,
  children,
}: {
  title: string;
  status?: string;
  note?: string;
  children: ReactNode;
}) {
  const colors = useColors();
  const rows = Children.toArray(children);
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {title.toUpperCase()}
      </Text>
      <List>
        {status ? (
          <View style={styles.status}>
            <Text style={[type.body, { color: colors.ink }]}>{status}</Text>
          </View>
        ) : null}
        {rows.map((row, index) => (
          <View key={index} style={index > 0 || status ? divider(colors) : undefined}>
            {row}
          </View>
        ))}
      </List>
      {note ? <Text style={[type.caption, styles.note, { color: colors.ink3 }]}>{note}</Text> : null}
    </View>
  );
}

/** "Effort · over 12 answered": the figure's kind first, so it reads without colour. */
function hintWithKind(kind: FigureKind | undefined, hint: string | undefined): string | undefined {
  if (!kind) return hint;
  return hint ? `${KIND_LABELS[kind]} · ${hint}` : KIND_LABELS[kind];
}

type Half = { label: string; value: string; kind: FigureKind; hint?: string };

/** A speed figure beside its counter-metric, side by side, so one is never read without the other. */
function PairRow({ left, right }: { left: Half; right: Half }) {
  const colors = useColors();
  const half = (h: Half) => (
    <View
      accessible
      accessibilityLabel={`${h.label}: ${h.value}, ${hintWithKind(h.kind, h.hint)}`}
      style={styles.half}>
      <Text style={[type.body, { color: colors.ink }]}>{h.label}</Text>
      <Text style={[type.number, styles.value, { color: colors.ink }]}>{h.value}</Text>
      <Text style={[type.caption, { color: colors.ink2 }]}>{hintWithKind(h.kind, h.hint)}</Text>
    </View>
  );
  return (
    <View style={styles.pair}>
      {half(left)}
      <View style={[styles.pairRule, { backgroundColor: colors.line }]} />
      {half(right)}
    </View>
  );
}

function Row({
  label,
  value,
  hint: rawHint,
  kind,
  muted,
  onPress,
}: {
  label: string;
  value: string;
  hint?: string;
  kind?: FigureKind;
  muted?: boolean;
  onPress?: () => void;
}) {
  const colors = useColors();
  const hint = hintWithKind(kind, rawHint);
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
  status: { padding: spacing.md },
  pair: { flexDirection: 'row', paddingVertical: spacing.smd },
  half: { flex: 1, paddingHorizontal: spacing.md, gap: spacing.xs },
  pairRule: { width: StyleSheet.hairlineWidth },
  grow: { flex: 1 },
  value: { fontSize: type.title.fontSize, lineHeight: type.title.lineHeight },
});
