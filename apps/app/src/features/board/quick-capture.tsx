import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { createIdea } from './actions';

/** J1: one line, project preselected, saved locally (works offline). */
export function QuickCapture({ projectId }: { projectId: string }) {
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');

  async function save() {
    if (!title.trim()) return;
    await createIdea(projectId, title.trim(), why.trim() || null);
    setTitle('');
    setWhy('');
  }

  return (
    <View style={styles.box}>
      <TextInput
        style={styles.input}
        placeholder="New idea"
        value={title}
        onChangeText={setTitle}
        onSubmitEditing={save}
        returnKeyType="done"
      />
      <TextInput
        style={styles.input}
        placeholder="Why it matters (optional)"
        value={why}
        onChangeText={setWhy}
        onSubmitEditing={save}
      />
      <Pressable style={styles.save} onPress={save}>
        <Text style={styles.saveText}>Save idea</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8 },
  input: { borderWidth: 1, borderColor: '#d0d7de', borderRadius: 8, padding: 10 },
  save: { alignItems: 'center', padding: 10, borderRadius: 8, backgroundColor: '#1f2937' },
  saveText: { color: 'white', fontWeight: '600' },
});
