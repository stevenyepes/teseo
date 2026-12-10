import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { radius, spacing, type, useColors } from '@/theme';

import { createIdea } from './actions';

type Props = { projectId: string; onSaved?: () => void; autoFocus?: boolean };

/** J1: one line, project preselected, saved locally (works offline). */
export function QuickCapture({ projectId, onSaved, autoFocus }: Props) {
  const colors = useColors();
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');

  async function save() {
    if (!title.trim()) return;
    await createIdea(projectId, title.trim(), why.trim() || null);
    setTitle('');
    setWhy('');
    onSaved?.();
  }

  const input = [
    styles.input,
    type.body,
    { borderColor: colors.line, color: colors.ink, backgroundColor: colors.paper },
  ];

  return (
    <View style={styles.box}>
      <TextInput
        style={input}
        placeholder="New idea"
        placeholderTextColor={colors.ink3}
        value={title}
        onChangeText={setTitle}
        onSubmitEditing={save}
        returnKeyType="done"
        autoFocus={autoFocus}
      />
      <TextInput
        style={input}
        placeholder="Why it matters (optional)"
        placeholderTextColor={colors.ink3}
        value={why}
        onChangeText={setWhy}
        onSubmitEditing={save}
      />
      <Pressable
        style={[styles.save, { backgroundColor: colors.course }]}
        onPress={save}
        accessibilityRole="button">
        <Text style={[type.label, { color: colors.onCourse }]}>Save idea</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  input: { borderWidth: 1, borderRadius: radius.md, padding: spacing.smd },
  save: { alignItems: 'center', padding: spacing.smd, borderRadius: radius.md },
});
