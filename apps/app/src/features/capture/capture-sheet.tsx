import { useQuery } from '@powersync/react';
import { useGlobalSearchParams } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';
import Animated, { SlideInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Project } from '@/db/schema';
import { createIdea } from '@/features/board/actions';
import { PROJECTS_SQL } from '@/features/board/queries';
import { motion, radius, spacing, type, useColors } from '@/theme';

import { rememberProject, useLastProject } from './last-project';
import { pickProject } from './pick-project';

/** Widest the sheet gets on the web, so the idea line stays readable. */
const SHEET_MAX_WIDTH = 560;

type Props = { onClose: () => void };

/**
 * J1: capture an idea in under 10 seconds. Idea field focused, last project
 * preselected, optional why line, Enter saves. Writes go to local SQLite, so it
 * works offline and syncs later.
 */
export function CaptureSheet({ onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { project: boardProject } = useGlobalSearchParams<{ project?: string }>();
  const { data: projects, isLoading } = useQuery<Project>(PROJECTS_SQL);
  const last = useLastProject();

  const [chosenId, setChosenId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState(false);
  const ideaRef = useRef<ComponentRef<typeof TextInput>>(null);

  const target =
    projects.find((p) => p.id === chosenId) ?? pickProject(projects, last.id, boardProject);
  const canSave = target != null && title.trim().length > 0 && !saving;

  // autoFocus inside a Modal is unreliable on Android; focus once the sheet is in.
  useEffect(() => {
    const t = setTimeout(() => ideaRef.current?.focus(), motion.fast);
    return () => clearTimeout(t);
  }, []);

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      await createIdea(target.id, title.trim(), why.trim() || null);
      rememberProject(target.id);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const ready = !isLoading && last.loaded;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close New idea"
      />
      <Animated.View
        entering={SlideInDown.duration(motion.base)}
        accessibilityViewIsModal
        style={[
          styles.sheet,
          {
            backgroundColor: colors.surface,
            borderColor: colors.line,
            paddingBottom: spacing.md + insets.bottom,
          },
        ]}>
        <View style={[styles.handle, { backgroundColor: colors.line }]} />

        <View style={styles.header}>
          <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
            New idea
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            hitSlop={spacing.sm}
            style={({ pressed }) => [styles.textButton, pressed && { opacity: 0.6 }]}>
            <Text style={[type.label, { color: colors.ink2 }]}>Cancel</Text>
          </Pressable>
        </View>

        {ready && !target ? (
          <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>
            Add a project on the Board first, then capture ideas for it here.
          </Text>
        ) : (
          <>
            <View style={styles.field}>
              <Text style={[type.section, { color: colors.ink2 }]}>PROJECT</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.chips}
                role="radiogroup">
                {projects.map((p) => {
                  const selected = ready && p.id === target?.id;
                  return (
                    <Pressable
                      key={p.id}
                      onPress={() => {
                        setChosenId(p.id);
                        // Keep typing flowing: picking a project never costs the cursor.
                        ideaRef.current?.focus();
                      }}
                      role="radio"
                      aria-checked={selected}
                      style={[
                        styles.chip,
                        { borderColor: colors.line },
                        selected && {
                          backgroundColor: colors.courseTint,
                          borderColor: colors.course,
                        },
                      ]}>
                      <Text
                        numberOfLines={1}
                        style={[type.label, { color: selected ? colors.ink : colors.ink2 }]}>
                        {p.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>

            {/* One field group; its border shows focus instead of each input's browser ring. */}
            <View style={[styles.inputs, { borderColor: focused ? colors.ink2 : colors.line }]}>
              <TextInput
                ref={ideaRef}
                style={[type.title, styles.input, { color: colors.ink }]}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                placeholder="What's the idea?"
                placeholderTextColor={colors.ink3}
                value={title}
                onChangeText={setTitle}
                onSubmitEditing={save}
                returnKeyType="done"
                accessibilityLabel="Idea"
                maxLength={200}
              />
              <View style={[styles.divider, { backgroundColor: colors.line }]} />
              <TextInput
                style={[type.body, styles.input, { color: colors.ink }]}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                placeholder="Why it matters (optional)"
                placeholderTextColor={colors.ink3}
                value={why}
                onChangeText={setWhy}
                onSubmitEditing={save}
                returnKeyType="done"
                accessibilityLabel="Why it matters"
                maxLength={280}
              />
            </View>

            <View style={styles.footer}>
              <Text style={[type.caption, styles.hint, { color: colors.ink3 }]}>
                Saved on this device first. It syncs when you are online.
              </Text>
              <Pressable
                onPress={save}
                disabled={!canSave}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canSave }}
                style={({ pressed }) => [
                  styles.save,
                  { backgroundColor: canSave ? colors.course : colors.line },
                  pressed && { opacity: 0.88 },
                ]}>
                <Text style={[type.label, { color: canSave ? colors.onCourse : colors.ink3 }]}>
                  Save idea
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    width: '100%',
    maxWidth: SHEET_MAX_WIDTH,
    alignSelf: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
  },
  handle: { width: 32, height: 4, borderRadius: radius.full, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  textButton: { paddingVertical: spacing.xs, paddingHorizontal: spacing.xs },
  empty: { paddingBottom: spacing.md },
  field: { gap: spacing.sm },
  chips: { gap: spacing.sm },
  chip: {
    maxWidth: 200,
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  inputs: { borderWidth: 1, borderRadius: radius.md },
  input: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.smd,
    // The group border shows focus on the web; RN types do not list outlineStyle 'none'.
    ...Platform.select({ web: { outlineStyle: 'none' } as unknown as TextStyle }),
  },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: spacing.smd },
  footer: { flexDirection: 'row', alignItems: 'center', gap: spacing.smd },
  hint: { flex: 1 },
  save: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
  },
});
