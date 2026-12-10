import { useQuery } from '@powersync/react';
import { useGlobalSearchParams } from 'expo-router';
import { createContext, type ReactNode, use, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Project } from '@/db/schema';
import { PROJECTS_SQL } from '@/features/board/queries';
import { QuickCapture } from '@/features/board/quick-capture';
import { radius, spacing, type, useColors } from '@/theme';

const CaptureContext = createContext<() => void>(() => {});

/** Opens the New idea capture from anywhere in the shell (FAB, rail). */
export function useOpenCapture() {
  return use(CaptureContext);
}

/**
 * Holds the New idea sheet. For now it wraps the existing quick capture;
 * T3.2 replaces it with the full capture sheet.
 */
export function CaptureProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <CaptureContext value={() => setOpen(true)}>
      {children}
      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}>
        <CaptureSheet onClose={() => setOpen(false)} />
      </Modal>
    </CaptureContext>
  );
}

function CaptureSheet({ onClose }: { onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { project } = useGlobalSearchParams<{ project?: string }>();
  const { data: projects } = useQuery<Project>(PROJECTS_SQL);
  // The board's project when one is chosen, otherwise the most recent one.
  const target = projects.find((p) => p.id === project) ?? projects.at(-1);

  return (
    <View style={styles.root}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        onPress={onClose}
        accessibilityLabel="Close"
      />
      <View
        style={[
          styles.sheet,
          { backgroundColor: colors.surface, paddingBottom: spacing.lg + insets.bottom },
        ]}>
        <View style={[styles.handle, { backgroundColor: colors.line }]} />
        <Text style={[type.title, { color: colors.ink }]}>New idea</Text>
        {target ? (
          <>
            <Text style={[type.caption, { color: colors.ink2 }]}>For {target.name}</Text>
            <QuickCapture projectId={target.id} onSaved={onClose} autoFocus />
          </>
        ) : (
          <Text style={[type.body, { color: colors.ink2 }]}>
            Add a project on the Board first, then capture ideas for it here.
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    gap: spacing.smd,
    padding: spacing.md,
    paddingTop: spacing.sm,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  handle: { width: 32, height: 4, borderRadius: radius.full, alignSelf: 'center' },
});
