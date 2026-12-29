import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { toolLabel } from '@/features/board/agents';
import { localDay } from '@/features/derived/dates';
import { SyntheticDataTools } from '@/features/derived/dev-tools';
import { MACHINES_SQL, machineLabel } from '@/features/derived/machine';
import { reassignSession } from '@/features/derived/overrides';
import type { FeatureInfo } from '@/features/derived/use-timeline';
import { useFabScroll } from '@/features/shell/fab-scroll';
import { FAB_CLEARANCE } from '@/features/shell/fab-visibility';
import { HeaderBand } from '@/features/shell/header-band';
import { divider, List, OutlineButton } from '@/features/shell/ui';
import { SyncNotice } from '@/features/sync/sync-notice';
import { spacing, type, useColors } from '@/theme';
import { formatTokens } from '@/features/tokens/format';
import { agentMetrics, localDayBounds, tokenTotals } from '@/timeline';
import { systemTimeZone } from '@/timeline/time';

import { detailLabel, OUTCOMES, stateWithTime, whereLabel } from './labels';
import { useAgents } from './provider';
import { OutcomeGrid, RunDot } from './run-parts';
import type { AgentRun } from './runs';
import { seedLiveAgents } from './seed-live';

/** Readable line length on wide screens. */
const MAX_WIDTH = 720;
const ATTENTION: Record<string, number> = { needs_you: 0, failed: 1, working: 2, interrupted: 3, finished_turn: 4 };

/** V2.11: every live agent run, grouped by project, and how today's closed runs ended. */
export function AgentsScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const { runs, inputs, now, seen, isLoading } = useAgents();
  const { data: machines } = useQuery<{ id: string; name: string | null }>(MACHINES_SQL);
  const machineNames = useMemo(() => new Map(machines.map((m) => [m.id, m.name])), [machines]);
  const features = useMemo(() => new Map(inputs.features.map((f) => [f.id, f])), [inputs.features]);
  const projectNames = useMemo(() => new Map(inputs.projects.map((p) => [p.id, p.name])), [inputs.projects]);

  const live = runs.filter((r) => r.state !== 'closed');
  const groups = useMemo(() => groupByProject(live), [live]);
  const timeZone = systemTimeZone();
  const today = localDay(now, timeZone);
  const closed = useMemo(
    () => agentMetrics([today], inputs, { timeZone, now: new Date(now) }),
    [today, inputs, timeZone, now],
  );
  const tokensToday = useMemo(() => {
    const b = localDayBounds(today, timeZone);
    return tokenTotals(inputs, { from: new Date(b.start).toISOString(), to: new Date(b.end).toISOString(), timeZone }).all;
  }, [today, inputs, timeZone]);
  const closedCount = OUTCOMES.reduce((n, o) => n + closed.runsByOutcome[o], 0);
  const latestFailure =
    runs
      .filter((r) => r.outcome === 'failed' && r.endedAt && localDay(Date.parse(r.endedAt), timeZone) === today)
      .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0] ?? null;

  const count = (s: AgentRun['state']) => live.filter((r) => r.state === s).length;
  const needsYou = live.filter(
    (r) => r.state === 'needs_you' && !(r.featureId && (seen.get(r.featureId) ?? '') >= r.stateSince),
  ).length;
  const subtitle = live.length
    ? [
        count('working') && `${count('working')} working`,
        count('needs_you') && `${count('needs_you')} need${count('needs_you') === 1 ? 's' : ''} you`,
        count('finished_turn') && `${count('finished_turn')} idle`,
        count('failed') && `${count('failed')} failed`,
        count('interrupted') && `${count('interrupted')} interrupted`,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'No agent running';

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      {...fabScroll}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title="Agents" subtitle={subtitle} />
      <View style={styles.container}>
        <SyncNotice />
        <View style={styles.lead}>
          <Text style={[type.display, { color: colors.ink }]}>{live.length}</Text>
          <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>
            running now{needsYou ? ` · ${needsYou} waiting on you` : ''}
          </Text>
        </View>

        {groups.map(({ projectId, runs: group }) => {
          const name = projectId ? (projectNames.get(projectId) ?? 'Deleted project') : 'Outside projects';
          return (
            <View key={projectId ?? 'none'} style={styles.section}>
              <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
                {`${name} · ${group.length} agent${group.length === 1 ? '' : 's'}`.toUpperCase()}
              </Text>
              <List>
                {group.map((run, i) => (
                  <AgentRow
                    key={run.key}
                    run={run}
                    first={i === 0}
                    now={now}
                    title={
                      run.featureId
                        ? (features.get(run.featureId)?.title ?? 'Deleted feature')
                        : projectId
                          ? `Unassigned in ${name}`
                          : 'Unassigned'
                    }
                    lit={run.state === 'needs_you' && !(run.featureId && (seen.get(run.featureId) ?? '') >= run.stateSince)}
                    machine={machineLabel({
                      machine: run.machine,
                      machine_name: run.machineId ? machineNames.get(run.machineId) : null,
                    })}
                    choices={assignChoices(inputs.features, projectId)}
                  />
                ))}
              </List>
            </View>
          );
        })}

        {!isLoading && live.length === 0 ? (
          <Text style={[type.body, { color: colors.ink2 }]}>
            No agent is running. Sessions show up here as soon as a Claude Code or Codex hook fires.
          </Text>
        ) : null}

        <View style={styles.section}>
          <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
            {`Closed today · ${closedCount} run${closedCount === 1 ? '' : 's'}`.toUpperCase()}
          </Text>
          <OutcomeGrid
            metrics={closed}
            latestFailure={latestFailure}
            footnote={tokensToday.total ? `${formatTokens(tokensToday.total)} tokens today` : null}
          />
        </View>
        <SyntheticDataTools label="Add synthetic live agents" seed={seedLiveAgents} />
      </View>
    </ScrollView>
  );
}

/** Projects with a run that needs Steven first, then by latest activity. */
function groupByProject(runs: AgentRun[]): { projectId: string | null; runs: AgentRun[] }[] {
  const byProject = new Map<string | null, AgentRun[]>();
  for (const r of runs) byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
  const groups = [...byProject].map(([projectId, list]) => ({
    projectId,
    runs: list.sort(
      (a, b) => (ATTENTION[a.state] ?? 9) - (ATTENTION[b.state] ?? 9) || b.lastEventAt.localeCompare(a.lastEventAt),
    ),
  }));
  const rank = (g: (typeof groups)[number]) => (g.runs.some((r) => r.state === 'needs_you') ? 0 : 1);
  const latest = (g: (typeof groups)[number]) => g.runs.reduce((m, r) => (r.lastEventAt > m ? r.lastEventAt : m), '');
  return groups.sort((a, b) => rank(a) - rank(b) || latest(b).localeCompare(latest(a)));
}

/** In-flight features of the run's project, most recently moved first. */
function assignChoices(features: FeatureInfo[], projectId: string | null): FeatureInfo[] {
  return features
    .filter((f) => (projectId ? f.project_id === projectId : true))
    .filter((f) => f.stage === 'discovery' || f.stage === 'orchestrating' || f.stage === 'testing')
    .sort((a, b) => (b.stage_changed_at ?? '').localeCompare(a.stage_changed_at ?? ''))
    .slice(0, 8);
}

type RowProps = {
  run: AgentRun;
  title: string;
  first: boolean;
  now: number;
  lit: boolean;
  machine: string | null;
  choices: FeatureInfo[];
};

function AgentRow({ run, title, first, now, lit, machine, choices }: RowProps) {
  const colors = useColors();
  const [assigning, setAssigning] = useState(false);
  const why = run.state === 'needs_you' || run.state === 'failed' || run.state === 'interrupted' ? detailLabel(run.detail) : null;
  const tokens = run.tokens?.total ? `${formatTokens(run.tokens.total)} tokens` : null;
  const meta = [toolLabel(run.tool), whereLabel(run), why, tokens, machine].filter(Boolean).join(' · ');
  const running = run.subagents.filter((s) => s.state === 'working');
  const done = run.tasks.filter((t) => t.done).length;
  const current = run.tasks.find((t) => !t.done);
  const accent = run.state === 'needs_you' ? colors.course : run.state === 'failed' ? colors.danger : colors.ink;

  const body = (
    <>
      <View style={styles.dotBox}>
        <RunDot state={run.state} />
      </View>
      <View style={styles.body}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={[type.label, styles.grow, { color: colors.ink }]}>
            {title}
          </Text>
          <Text style={[type.label, { color: accent }]}>{stateWithTime(run, now)}</Text>
        </View>
        {meta ? <Text style={[type.caption, { color: colors.ink2 }]}>{meta}</Text> : null}
        {running.length ? (
          <View style={styles.subs}>
            {running.map((s) => (
              <View key={s.key} style={[styles.subDot, { borderColor: colors.steering }]} />
            ))}
            <Text style={[type.caption, { color: colors.ink2 }]}>
              {running.length} subagent{running.length === 1 ? '' : 's'}:{' '}
              {running.map((s) => s.agentType ?? 'subagent').join(', ')}
            </Text>
          </View>
        ) : null}
        {run.tasks.length ? (
          <Text numberOfLines={1} style={[type.caption, { color: colors.ink2 }]}>
            Tasks {done} of {run.tasks.length}
            {current ? ` · ${current.label}` : ''}
          </Text>
        ) : null}
      </View>
    </>
  );

  return (
    <View style={[!first && divider(colors), lit && { backgroundColor: colors.courseTint }]}>
      {run.featureId ? (
        <Pressable
          onPress={() => router.push({ pathname: '/feature/[id]', params: { id: run.featureId! } })}
          accessibilityRole="link"
          accessibilityHint="Opens the feature"
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}>
          {body}
        </Pressable>
      ) : (
        <View style={styles.row}>{body}</View>
      )}
      {run.featureId ? null : (
        <View style={styles.assign}>
          {assigning ? (
            <View style={styles.chips}>
              {choices.length === 0 ? (
                <Text style={[type.caption, { color: colors.ink2 }]}>No feature in flight in this project yet.</Text>
              ) : (
                choices.map((f) => (
                  <OutlineButton
                    key={f.id}
                    compact
                    label={f.title ?? 'Untitled'}
                    onPress={async () => {
                      await reassignSession(run.sessionId, f.id);
                      setAssigning(false);
                    }}
                  />
                ))
              )}
              <OutlineButton compact label="Cancel" onPress={() => setAssigning(false)} />
            </View>
          ) : (
            <OutlineButton
              compact
              label="Assign"
              accessibilityLabel={`Assign this ${toolLabel(run.tool)} session to a feature`}
              onPress={() => setAssigning(true)}
            />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: spacing.md, gap: spacing.lg, maxWidth: MAX_WIDTH, width: '100%', alignSelf: 'center' },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' },
  leadUnit: { paddingBottom: spacing.xs },
  section: { gap: spacing.sm },
  row: {
    flexDirection: 'row',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
  },
  // Centred on the first line of the title (type.label line height 20).
  dotBox: { height: 20, justifyContent: 'center' },
  body: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  subs: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 },
  subDot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  assign: { alignItems: 'flex-start', paddingLeft: spacing.md + 12 + spacing.smd, paddingRight: spacing.md, paddingBottom: spacing.smd },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
