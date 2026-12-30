import { useQuery } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { type Project, type Stage, STAGES } from '@/db/schema';
import { AccountPanel } from '@/features/account/account-panel';
import { useAgents } from '@/features/agents/provider';
import { WaitingOnYou } from '@/features/agents/waiting-list';
import { summarizeRuns } from '@/features/board/agents';
import { Course } from '@/features/board/course';
import { ProjectPicker } from '@/features/board/project-picker';
import { BOARD_SQL, type BoardRow, HIDDEN_PROJECTS_SQL, PROJECTS_SQL } from '@/features/board/queries';
import { StageList } from '@/features/board/stage-list';
import { STAGE_LABELS } from '@/features/board/stages';
import { prsByFeature } from '@/features/prs/labels';
import { useFabScroll } from '@/features/shell/fab-scroll';
import { FAB_CLEARANCE } from '@/features/shell/fab-visibility';
import { HeaderBand } from '@/features/shell/header-band';
import { RAIL_BREAKPOINT } from '@/features/shell/nav';
import { radius, spacing, type, useColors } from '@/theme';

/** Narrowest web column before the board scrolls sideways. */
const COLUMN_MIN = 200;
const IN_FLIGHT: Stage[] = ['discovery', 'orchestrating', 'testing'];

export default function BoardScreen() {
  const colors = useColors();
  const fabScroll = useFabScroll();
  const wide = useWindowDimensions().width >= RAIL_BREAKPOINT;
  const { runs, waiting, prs, inputs, seen, now } = useAgents();
  const { project } = useLocalSearchParams<{ project?: string }>();
  const { data: projects } = useQuery<Project>(PROJECTS_SQL);
  const { data: hiddenProjects } = useQuery<Project>(HIDDEN_PROJECTS_SQL);
  // The chosen project lives in the URL (?project=), so the side rail can select it too.
  // Default to the most recent project, so capture is one line and a tap.
  const current = projects.find((p) => p.id === project) ?? projects.at(-1);
  const projectId = current?.id ?? null;
  const { data: features } = useQuery<BoardRow>(BOARD_SQL, [projectId]);
  // Agent status per feature comes from the engine's runs (V2.10), over the last day.
  const agents = useMemo(() => summarizeRuns(runs, seen), [runs, seen]);
  const prsOf = useMemo(() => prsByFeature(prs), [prs]);
  const featureInfo = useMemo(() => new Map(inputs.features.map((f) => [f.id, f])), [inputs.features]);
  const projectInfo = useMemo(() => new Map(inputs.projects.map((p) => [p.id, p])), [inputs.projects]);
  const waitingOn = (
    <WaitingOnYou items={waiting} runs={runs} prs={prs} features={featureInfo} projects={projectInfo} now={now} />
  );
  const [selected, setSelected] = useState<Stage | null>(null);

  const byStage = useMemo(() => {
    const groups = Object.fromEntries(STAGES.map((s) => [s, [] as BoardRow[]])) as Record<
      Stage,
      BoardRow[]
    >;
    for (const f of features) groups[f.stage as Stage]?.push(f);
    return groups;
  }, [features]);
  const counts = Object.fromEntries(STAGES.map((s) => [s, byStage[s].length])) as Record<
    Stage,
    number
  >;
  const inFlight = IN_FLIGHT.reduce((n, s) => n + counts[s], 0);
  const toggle = (stage: Stage) => setSelected((s) => (s === stage ? null : stage));

  const subtitle = current
    ? `${features.length} feature${features.length === 1 ? '' : 's'} · ${inFlight} in flight`
    : 'No project yet';

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      {...fabScroll}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title={current?.name ?? 'Board'} subtitle={subtitle}>
        <ProjectPicker
          projects={projects}
          hiddenProjects={hiddenProjects}
          selectedId={projectId}
          onSelect={(id) => router.setParams({ project: id })}
          onHidden={() => router.setParams({ project: undefined })}
        />
      </HeaderBand>
      <View style={styles.container}>
        <AccountPanel />
        {waitingOn}
        {!projectId ? (
          <Text style={[type.body, { color: colors.ink2 }]}>
            Add a project to start capturing ideas.
          </Text>
        ) : wide ? (
          <ScrollView horizontal contentContainerStyle={styles.wideScroll}>
            <View style={[styles.wide, { minWidth: COLUMN_MIN * STAGES.length }]}>
              <Course counts={counts} selected={selected} onSelect={toggle} labels={false} />
              <View style={styles.columns}>
                {STAGES.map((stage) => (
                  <View key={stage} style={styles.column}>
                    <Text
                      style={[
                        type.section,
                        styles.columnLabel,
                        { color: stage === selected ? colors.ink : colors.ink2 },
                      ]}>
                      {STAGE_LABELS[stage]} · {counts[stage]}
                    </Text>
                    {counts[stage] ? (
                      <StageList features={byStage[stage]} agents={agents} prs={prsOf} now={now} narrow />
                    ) : (
                      <View style={[styles.empty, { borderColor: colors.line }]}>
                        <Text style={[type.caption, { color: colors.ink3 }]}>Nothing here</Text>
                      </View>
                    )}
                  </View>
                ))}
              </View>
            </View>
          </ScrollView>
        ) : (
          <View style={styles.compact}>
            <Course counts={counts} selected={selected} onSelect={toggle} />
            {features.length === 0 ? (
              <Text style={[type.body, { color: colors.ink2 }]}>
                No ideas yet. Tap New idea to capture one.
              </Text>
            ) : (
              STAGES.filter((s) => (selected ? s === selected : counts[s] > 0)).map((stage) => (
                <View key={stage} style={styles.group}>
                  <Text style={[type.section, { color: colors.ink2 }]}>
                    {STAGE_LABELS[stage]} · {counts[stage]}
                  </Text>
                  {counts[stage] ? (
                    <StageList features={byStage[stage]} agents={agents} prs={prsOf} now={now} />
                  ) : (
                    <Text style={[type.caption, { color: colors.ink3 }]}>
                      Nothing in {STAGE_LABELS[stage]}. Tap it again to see every stage.
                    </Text>
                  )}
                </View>
              ))
            )}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: spacing.md,
    gap: spacing.md,
    maxWidth: 1400,
    width: '100%',
    alignSelf: 'center',
  },
  compact: { gap: spacing.lg },
  group: { gap: spacing.sm },
  wideScroll: { flexGrow: 1 },
  wide: { flex: 1, gap: spacing.md },
  // Columns use padding, not gap, so each is exactly one fifth and sits under its control.
  columns: { flexDirection: 'row' },
  column: { flex: 1, flexBasis: 0, gap: spacing.sm, paddingHorizontal: spacing.sm },
  columnLabel: { textAlign: 'center' },
  empty: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: radius.lg,
    padding: spacing.md,
    alignItems: 'center',
  },
});
