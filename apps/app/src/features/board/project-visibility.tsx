import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Project } from '@/db/schema';
import { divider, List, OutlineButton } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';

import { setProjectHidden } from './actions';

/** Where the selected project came from, and Hide project with what hiding does before it happens. */
export function HideProject({ project, onHidden }: { project: Project; onHidden: () => void }) {
  const colors = useColors();
  const [confirming, setConfirming] = useState(false);

  async function hide() {
    await setProjectHidden(project.id, true);
    onHidden();
  }

  if (confirming) {
    return (
      <View style={styles.confirm}>
        <Text style={[type.body, { color: colors.ink }]} accessibilityLiveRegion="polite">
          Hide {project.name}? Teseo stops recording agent work there until you unhide it. Work already recorded stays
          in Today, Week and Insights.
        </Text>
        <View style={styles.row}>
          <OutlineButton compact label="Hide" accessibilityLabel={`Hide ${project.name}`} onPress={hide} />
          <OutlineButton compact label="Cancel" onPress={() => setConfirming(false)} />
        </View>
      </View>
    );
  }
  return (
    <View style={styles.row}>
      {project.auto_created ? (
        <Text style={[type.caption, styles.shrink, { color: colors.ink2 }]}>
          Added automatically{project.repo_key ? ` from ${project.repo_key}` : ''}
        </Text>
      ) : null}
      <Pressable accessibilityRole="button" hitSlop={spacing.sm} onPress={() => setConfirming(true)}>
        <Text style={[type.label, { color: colors.ink2 }]}>Hide project</Text>
      </Pressable>
    </View>
  );
}

/** Hidden projects, each with Unhide. */
export function HiddenProjects({ projects }: { projects: Project[] }) {
  const colors = useColors();
  return (
    <View style={styles.hidden}>
      <List>
        {projects.map((p, i) => (
          <View key={p.id} style={[styles.hiddenRow, i > 0 && divider(colors)]}>
            <Text numberOfLines={1} style={[type.body, styles.name, { color: colors.ink }]}>
              {p.name}
            </Text>
            <OutlineButton
              compact
              label="Unhide"
              accessibilityLabel={`Unhide ${p.name}`}
              onPress={() => setProjectHidden(p.id, false)}
            />
          </View>
        ))}
      </List>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.smd },
  shrink: { flexShrink: 1 },
  confirm: { gap: spacing.sm, maxWidth: 560 },
  hidden: { maxWidth: 420 },
  hiddenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  name: { flex: 1 },
});
