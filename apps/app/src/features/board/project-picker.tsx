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

export function ProjectPicker({ projects, selectedId, onSelect }: Props) {
  const colors = useColors();
  const [name, setName] = useState('');
  const chip = [styles.chip, { borderColor: colors.line }];

  async function add() {
    if (!name.trim()) return;
    onSelect(await createProject(name.trim()));
    setName('');
  }

  return (
    <View style={styles.box}>
      <ScrollView horizontal contentContainerStyle={styles.row}>
        {projects.map((p) => (
          <Pressable
            key={p.id}
            style={[
              chip,
              p.id === selectedId && { backgroundColor: colors.courseTint, borderColor: colors.course },
            ]}
            onPress={() => onSelect(p.id)}>
            <Text style={[type.label, { color: colors.ink }]}>{p.name}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.row}>
        <TextInput
          style={[styles.input, type.body, { borderColor: colors.line, color: colors.ink }]}
          placeholder="New project (repo name)"
          placeholderTextColor={colors.ink3}
          value={name}
          onChangeText={setName}
          onSubmitEditing={add}
        />
        <Pressable style={chip} onPress={add}>
          <Text style={[type.label, { color: colors.ink }]}>Add</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  chip: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  input: { flex: 1, borderWidth: 1, borderRadius: radius.md, padding: spacing.smd },
});
