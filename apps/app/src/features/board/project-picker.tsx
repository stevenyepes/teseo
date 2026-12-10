import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Project } from '@/db/schema';

import { createProject } from './actions';

type Props = {
  projects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

export function ProjectPicker({ projects, selectedId, onSelect }: Props) {
  const [name, setName] = useState('');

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
            style={[styles.chip, p.id === selectedId && styles.selected]}
            onPress={() => onSelect(p.id)}>
            <Text>{p.name}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.row}>
        <TextInput
          style={styles.input}
          placeholder="New project (repo name)"
          value={name}
          onChangeText={setName}
          onSubmitEditing={add}
        />
        <Pressable style={styles.chip} onPress={add}>
          <Text>Add</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#d0d7de',
  },
  selected: { backgroundColor: '#dbeafe', borderColor: '#3b82f6' },
  input: { flex: 1, borderWidth: 1, borderColor: '#d0d7de', borderRadius: 8, padding: 10 },
});
