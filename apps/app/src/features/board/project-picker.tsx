import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Project } from '@/db/schema';
import { radius, spacing, type, useColors } from '@/theme';

import { createProject } from './actions';

type Props = {
  projects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

/** Project switcher for the board's header band: one pill per project, then New project. */
export function ProjectPicker({ projects, selectedId, onSelect }: Props) {
  const colors = useColors();
  const [addingMore, setAdding] = useState(false);
  // With no project yet, the name field is the only thing to show.
  const adding = addingMore || projects.length === 0;
  const [name, setName] = useState('');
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
              style={[pill, selected && { backgroundColor: colors.courseTint, borderColor: colors.course }]}
              onPress={() => onSelect(p.id)}>
              <Text style={[type.label, { color: colors.ink }]}>{p.name}</Text>
            </Pressable>
          );
        })}
        {adding ? null : (
          <Pressable accessibilityRole="button" style={pill} onPress={() => setAdding(true)}>
            <Text style={[type.label, { color: colors.ink2 }]}>+ New project</Text>
          </Pressable>
        )}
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
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm, marginTop: spacing.smd },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  pill: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.xs + spacing.xs / 2,
    borderRadius: radius.full,
    borderWidth: 1,
  },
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
