import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import type { FocusBlock, WorkMode } from '@/db/schema';
import { AccountPanel } from '@/features/account/account-panel';
import { formatDuration, MODE_LABELS } from '@/features/focus/format';
import {
  ACTIVE_BLOCK_SQL,
  endFocusBlock,
  RECENT_BLOCKS_SQL,
  startFocusBlock,
} from '@/features/focus/queries';

const MODES = Object.keys(MODE_LABELS) as WorkMode[];

export default function FocusScreen() {
  const { data: active } = useQuery<FocusBlock>(ACTIVE_BLOCK_SQL);
  const { data: recent } = useQuery<FocusBlock>(RECENT_BLOCKS_SQL);
  const [mode, setMode] = useState<WorkMode>('single');
  const current = active[0];

  return (
    <View style={styles.container}>
      <AccountPanel />
      {current ? (
        <View style={styles.card}>
          <Text style={styles.label}>In focus</Text>
          <Text style={styles.title}>{MODE_LABELS[current.mode as WorkMode]}</Text>
          <Text>{formatDuration(current.started_at!)} so far</Text>
          <Text style={styles.label}>How much got done?</Text>
          <View style={styles.row}>
            {[1, 2, 3, 4, 5].map((rating) => (
              <Pressable
                key={rating}
                style={styles.chip}
                onPress={() => endFocusBlock(current.id, rating)}>
                <Text>{rating}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.label}>Start a focus block</Text>
          <View style={styles.row}>
            {MODES.map((m) => (
              <Pressable
                key={m}
                style={[styles.chip, m === mode && styles.chipSelected]}
                onPress={() => setMode(m)}>
                <Text>{MODE_LABELS[m]}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable
            style={styles.primary}
            onPress={() => startFocusBlock(mode, mode === 'single' ? 1 : 2)}>
            <Text style={styles.primaryText}>Start</Text>
          </Pressable>
        </View>
      )}

      <Text style={styles.label}>Recent blocks</Text>
      <FlatList
        data={recent}
        keyExtractor={(b) => b.id}
        ListEmptyComponent={<Text>No blocks yet.</Text>}
        renderItem={({ item }) => (
          <View style={styles.listRow}>
            <Text>{MODE_LABELS[item.mode as WorkMode]}</Text>
            <Text>
              {formatDuration(item.started_at!, item.ended_at)} · output {item.output_rating ?? '-'}
              /5
            </Text>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  card: { gap: 8, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: '#d0d7de' },
  label: { fontSize: 13, opacity: 0.7, textTransform: 'uppercase' },
  title: { fontSize: 22, fontWeight: '600' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: '#d0d7de' },
  chipSelected: { backgroundColor: '#dbeafe', borderColor: '#3b82f6' },
  primary: { alignItems: 'center', padding: 12, borderRadius: 8, backgroundColor: '#1f2937' },
  primaryText: { color: 'white', fontWeight: '600' },
  listRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8 },
});
