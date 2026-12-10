import { useQuery } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { type Project, STAGES } from '@/db/schema';
import { AccountPanel } from '@/features/account/account-panel';
import { FeatureCard } from '@/features/board/feature-card';
import { ProjectPicker } from '@/features/board/project-picker';
import { BOARD_SQL, type BoardRow, PROJECTS_SQL } from '@/features/board/queries';
import { STAGE_LABELS } from '@/features/board/stages';
import { HeaderBand } from '@/features/shell/header-band';
import { spacing, type, useColors } from '@/theme';

/** Room below the content so the New idea FAB never covers the last card. */
const FAB_CLEARANCE = 96;

export default function BoardScreen() {
  const colors = useColors();
  const { project } = useLocalSearchParams<{ project?: string }>();
  const { data: projects } = useQuery<Project>(PROJECTS_SQL);
  // The chosen project lives in the URL (?project=), so the side rail can select it too.
  // Default to the most recent project, so capture is one line and a tap.
  const current = projects.find((p) => p.id === project) ?? projects.at(-1);
  const projectId = current?.id ?? null;
  const { data: features } = useQuery<BoardRow>(BOARD_SQL, [projectId]);

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}>
      <HeaderBand title="Board" subtitle={current?.name ?? 'No project yet'} />
      <View style={styles.container}>
        <AccountPanel />
        <ProjectPicker
          projects={projects}
          selectedId={projectId}
          onSelect={(id) => router.setParams({ project: id })}
        />
        {projectId ? (
          <View style={styles.board}>
            {STAGES.map((stage) => {
              const inStage = features.filter((f) => f.stage === stage);
              return (
                <View key={stage} style={styles.column}>
                  <Text style={[type.section, { color: colors.ink2 }]}>
                    {STAGE_LABELS[stage].toUpperCase()} · {inStage.length}
                  </Text>
                  {inStage.map((f) => (
                    <FeatureCard key={f.id} feature={f} />
                  ))}
                </View>
              );
            })}
          </View>
        ) : (
          <Text style={[type.body, { color: colors.ink2 }]}>
            Add a project to start capturing ideas.
          </Text>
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
  board: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.smd },
  column: { flexGrow: 1, flexBasis: 220, gap: spacing.sm },
});
