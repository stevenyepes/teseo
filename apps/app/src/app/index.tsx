import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { type Project, STAGES } from '@/db/schema';
import { AccountPanel } from '@/features/account/account-panel';
import { FeatureCard } from '@/features/board/feature-card';
import { ProjectPicker } from '@/features/board/project-picker';
import { BOARD_SQL, type BoardRow, PROJECTS_SQL } from '@/features/board/queries';
import { QuickCapture } from '@/features/board/quick-capture';
import { STAGE_LABELS } from '@/features/board/stages';

export default function BoardScreen() {
  const { data: projects } = useQuery<Project>(PROJECTS_SQL);
  const [chosenId, setChosenId] = useState<string | null>(null);
  // Default to the most recent project, so capture is one line and a tap.
  const projectId = chosenId ?? projects.at(-1)?.id ?? null;
  const { data: features } = useQuery<BoardRow>(BOARD_SQL, [projectId]);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <AccountPanel />
      <ProjectPicker projects={projects} selectedId={projectId} onSelect={setChosenId} />
      {projectId ? (
        <>
          <QuickCapture projectId={projectId} />
          <View style={styles.board}>
            {STAGES.map((stage) => {
              const inStage = features.filter((f) => f.stage === stage);
              return (
                <View key={stage} style={styles.column}>
                  <Text style={styles.columnTitle}>
                    {STAGE_LABELS[stage]} · {inStage.length}
                  </Text>
                  {inStage.map((f) => (
                    <FeatureCard key={f.id} feature={f} />
                  ))}
                </View>
              );
            })}
          </View>
        </>
      ) : (
        <Text style={styles.muted}>Add a project to start capturing ideas.</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 16, maxWidth: 1400, width: '100%', alignSelf: 'center' },
  board: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  column: { flexGrow: 1, flexBasis: 220, gap: 8 },
  columnTitle: { fontSize: 13, opacity: 0.7, textTransform: 'uppercase' },
  muted: { opacity: 0.7 },
});
