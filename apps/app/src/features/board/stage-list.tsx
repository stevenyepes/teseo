import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Stage } from '@/db/schema';
import { leadPr } from '@/features/prs/labels';
import { PrBadge } from '@/features/prs/pr-badge';
import type { PrSummary } from '@/timeline';
import { type Palette, radius, spacing, type, useColors } from '@/theme';

import { bounceBack, moveStage, startTesting, stopTesting } from './actions';
import { agentLine, type AgentStatus, byAgentAttention } from './agents';
import type { BoardRow } from './queries';

type Action = { label: string; run: () => Promise<unknown> };

function actionsFor(f: BoardRow): Action[] {
  const stage = f.stage as Stage;
  switch (stage) {
    case 'idea':
      return [{ label: 'Start discovery', run: () => moveStage(f.id, stage, 'discovery') }];
    case 'discovery':
      return [{ label: 'Orchestrate', run: () => moveStage(f.id, stage, 'orchestrating') }];
    case 'orchestrating':
      return [{ label: 'Start testing', run: () => startTesting(f.id, stage) }];
    case 'testing':
      return [
        f.testing_active
          ? { label: 'Testing done', run: () => stopTesting(f.id) }
          : { label: 'Resume testing', run: () => startTesting(f.id, stage) },
        { label: 'Found a bug', run: () => bounceBack(f.id) },
        { label: 'Done', run: () => moveStage(f.id, stage, 'done') },
      ];
    default:
      return [];
  }
}

/** Dot colour: what is happening to the feature right now. The status line says it in words. */
function dotColor(f: BoardRow, agent: AgentStatus | undefined, colors: Palette): string {
  if (agent?.needsYou) return colors.course;
  if (agent?.working) return colors.waiting;
  if (agent?.stopped) return colors.steering;
  if (f.stage === 'testing') return colors.testing;
  if (f.stage === 'discovery') return colors.discovery;
  return colors.ink3;
}

function statusLine(f: BoardRow, agent: AgentStatus | undefined, now: number): string | null {
  const parts: string[] = [];
  // Auto-created features say so, with the branch they came from (V2.5).
  if (f.origin === 'auto_branch') parts.push(f.link_branch ? `Auto · ${f.link_branch}` : 'Auto');
  if (agent) parts.push(agentLine(agent, now));
  else if (f.why) parts.push(f.why);
  if (f.testing_active) parts.push('Testing now');
  if (f.bounces > 0) parts.push(`Bounced back ${f.bounces === 1 ? 'once' : `${f.bounces} times`}`);
  return parts.length ? parts.join(' · ') : null;
}

type Props = {
  features: BoardRow[];
  agents: Map<string, AgentStatus>;
  now: number;
  /** PRs by feature id (V2.14), for the card's PR badge. */
  prs?: Map<string, PrSummary[]>;
  /** Narrow web columns stack the pill under the text instead of beside it. */
  narrow?: boolean;
};

/** One grouped list (DESIGN.md rule 5): rows split by hairlines, not a card per feature. */
export function StageList({ features, agents, now, prs, narrow = false }: Props) {
  const colors = useColors();
  return (
    <View style={[styles.list, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      {byAgentAttention(features, agents).map((f, i) => (
        <FeatureRow
          key={f.id}
          feature={f}
          agent={agents.get(f.id)}
          pr={leadPr(prs?.get(f.id) ?? [])}
          now={now}
          narrow={narrow}
          last={i === features.length - 1}
        />
      ))}
    </View>
  );
}

type RowProps = {
  feature: BoardRow;
  agent: AgentStatus | undefined;
  pr: PrSummary | null;
  now: number;
  narrow: boolean;
  last: boolean;
};

function FeatureRow({ feature, agent, pr, now, narrow, last }: RowProps) {
  const colors = useColors();
  const needsYou = agent?.needsYou ?? false;
  const line = statusLine(feature, agent, now);
  const actions = actionsFor(feature);
  const nameMe = !!feature.title_generated;
  const statePill = needsYou ? <NeedsYouPill /> : nameMe ? <NameMePill featureId={feature.id} /> : null;
  const pill =
    statePill || pr ? (
      <View style={narrow ? styles.pillsRow : styles.pills}>
        {statePill}
        {pr ? <PrBadge state={pr.state} /> : null}
      </View>
    ) : null;

  return (
    <View
      style={[
        styles.row,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
        // A waiting agent stays lit (DESIGN.md rule 4).
        needsYou && { backgroundColor: colors.courseTint },
        // A title made from a branch name: a dashed card until Steven names it.
        nameMe && [styles.nameMe, { borderColor: colors.ink3 }],
      ]}>
      <View style={[styles.dot, { backgroundColor: dotColor(feature, agent, colors) }]} />
      <View style={styles.body}>
        {/* Opening the feature clears its Needs you highlight. */}
        <Pressable
          onPress={() => router.push({ pathname: '/feature/[id]', params: { id: feature.id } })}
          accessibilityRole="link"
          accessibilityHint="Opens the feature"
          style={({ pressed }) => [styles.open, pressed && { opacity: 0.6 }]}>
          <Text style={[type.label, { color: colors.ink }]}>{feature.title}</Text>
          {line ? <Text style={[type.caption, { color: colors.ink2 }]}>{line}</Text> : null}
        </Pressable>
        {narrow && pill ? <View style={styles.pillBelow}>{pill}</View> : null}
        {actions.length ? (
          <View style={styles.actions}>
            {actions.map((a) => (
              <Pressable
                key={a.label}
                onPress={a.run}
                accessibilityRole="button"
                hitSlop={spacing.xs}
                style={({ pressed }) => [
                  styles.action,
                  { borderColor: colors.line, backgroundColor: pressed ? colors.surface2 : undefined },
                ]}>
                <Text style={[type.caption, { color: colors.ink }]}>{a.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
      {!narrow && pill}
    </View>
  );
}

export function NeedsYouPill() {
  const colors = useColors();
  return (
    <View style={[styles.pill, { backgroundColor: colors.course }]}>
      <Text style={[type.caption, styles.pillText, { color: colors.onCourse }]}>Needs you</Text>
    </View>
  );
}

/** Marks a feature whose title was made from its branch; opens it with the name field focused. */
function NameMePill({ featureId }: { featureId: string }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/feature/[id]', params: { id: featureId, rename: '1' } })}
      accessibilityRole="button"
      accessibilityLabel="Name me: give this auto-created feature a name"
      hitSlop={spacing.xs}
      style={({ pressed }) => [
        styles.pill,
        styles.nameMePill,
        { borderColor: colors.ink2, backgroundColor: pressed ? colors.surface2 : undefined },
      ]}>
      <Text style={[type.caption, styles.pillText, { color: colors.ink2 }]}>Name me</Text>
    </Pressable>
  );
}

const DOT = 10;

const styles = StyleSheet.create({
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  // Centred on the first line of the title (type.label line height 20).
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, marginTop: (20 - DOT) / 2 },
  body: { flex: 1 },
  open: { alignSelf: 'stretch' },
  pillBelow: { flexDirection: 'row', marginTop: spacing.xs },
  pills: { gap: spacing.xs, alignItems: 'flex-end' },
  pillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs / 2,
    borderRadius: radius.full,
    alignSelf: 'flex-start',
  },
  pillText: { fontFamily: type.label.fontFamily },
  nameMe: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: radius.md, margin: spacing.xs },
  nameMePill: { borderWidth: 1, borderStyle: 'dashed' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  action: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
});
