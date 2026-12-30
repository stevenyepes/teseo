import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Project } from '@/db/schema';
import { radius, spacing, type, useColors } from '@/theme';

import { createProject } from './actions';
import { HiddenProjects, HideProject } from './project-visibility';

type Props = {
  projects: Project[];
  hiddenProjects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** The selected project was hidden, so the board needs another one. */
  onHidden: () => void;
};

/**
 * Project switcher for the board's header band: one pill per project, New project, and the
 * hidden ones. A project the CLI added from a repo has a dashed pill marked "auto".
 */
export function ProjectPicker({ projects, hiddenProjects, selectedId, onSelect, onHidden }: Props) {
  const colors = useColors();
  const [addingMore, setAdding] = useState(false);
  // With no project yet, the name field is the only thing to show.
  const adding = addingMore || projects.length === 0;
  const [name, setName] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const current = projects.find((p) => p.id === selectedId);
  const pill = [styles.pill, { backgroundColor: colors.paper, borderColor: colors.line }];

  async function add() {
    if (!name.trim()) return;
    onSelect(await createProject(name.trim()));
    setName('');
    setAdding(false);
  }

  return (
    <View style={styles.box}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {projects.map((p) => {
          const selected = p.id === selectedId;
          return (
            <Pressable
              key={p.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={p.auto_created ? `${p.name}, added automatically` : undefined}
              style={[pill, p.auto_created === 1 && styles.auto, selected && { backgroundColor: colors.courseTint, borderColor: colors.course }]}
              onPress={() => onSelect(p.id)}>
              <Text style={[type.label, { color: colors.ink }]}>{p.name}</Text>
              {p.auto_created ? <Text style={[type.caption, { color: colors.ink2 }]}>auto</Text> : null}
            </Pressable>
          );
        })}
        {adding ? null : (
          <Pressable accessibilityRole="button" style={pill} onPress={() => setAdding(true)}>
            <Text style={[type.label, { color: colors.ink2 }]}>+ New project</Text>
          </Pressable>
        )}
        {hiddenProjects.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showHidden }}
            style={pill}
            onPress={() => setShowHidden((s) => !s)}>
            <Text style={[type.label, { color: colors.ink2 }]}>Hidden · {hiddenProjects.length}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {adding ? (
        <View style={styles.row}>
          <TextInput
            style={[
              styles.input,
              type.body,
              { backgroundColor: colors.surface, borderColor: colors.line, color: colors.ink },
            ]}
            placeholder="New project (repo name)"
            placeholderTextColor={colors.ink3}
            value={name}
            onChangeText={setName}
            onSubmitEditing={add}
            autoFocus={projects.length > 0}
          />
          <Pressable accessibilityRole="button" style={pill} onPress={add}>
            <Text style={[type.label, { color: colors.ink }]}>Add</Text>
          </Pressable>
          {projects.length > 0 ? (
            <Pressable accessibilityRole="button" style={styles.cancel} onPress={() => setAdding(false)}>
              <Text style={[type.label, { color: colors.ink2 }]}>Cancel</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {showHidden && hiddenProjects.length > 0 ? <HiddenProjects projects={hiddenProjects} /> : null}
      {current ? <HideProject key={current.id} project={current} onHidden={onHidden} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm, marginTop: spacing.smd },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.xs + spacing.xs / 2,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  auto: { borderStyle: 'dashed' },
  cancel: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  input: {
    flex: 1,
    maxWidth: 420,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.sm,
  },
});
