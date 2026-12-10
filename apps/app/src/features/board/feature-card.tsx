import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Stage } from '@/db/schema';

import { bounceBack, moveStage, startTesting, stopTesting } from './actions';
import type { BoardRow } from './queries';

type Action = { label: string; run: () => Promise<unknown> };

function actionsFor(f: BoardRow): Action[] {
  const stage = f.stage as Stage;
  switch (stage) {
    case 'idea':
      return [{ label: 'Start discovery', run: () => moveStage(f.id, stage, 'discovery') }];
    case 'discovery':
      return [{ label: 'Orchestrate', run: () => moveStage(f.id, stage, 'orchestrating') }];
    case 'orchestrating':
      return [{ label: 'Testing', run: () => startTesting(f.id, stage) }];
    case 'testing':
      return [
        f.testing_active
          ? { label: 'Testing done', run: () => stopTesting(f.id) }
          : { label: 'Resume testing', run: () => startTesting(f.id, stage) },
        { label: 'Found a bug', run: () => bounceBack(f.id) },
        { label: 'Done', run: () => moveStage(f.id, stage, 'done') },
      ];
    case 'done':
      return [];
  }
}

export function FeatureCard({ feature }: { feature: BoardRow }) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{feature.title}</Text>
      {feature.why ? <Text style={styles.muted}>{feature.why}</Text> : null}
      {feature.testing_active ? <Text style={styles.live}>● Testing now</Text> : null}
      {feature.bounces > 0 ? (
        <Text style={styles.muted}>
          {feature.bounces} bounce-back{feature.bounces > 1 ? 's' : ''}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {actionsFor(feature).map((a) => (
          <Pressable key={a.label} style={styles.button} onPress={a.run}>
            <Text>{a.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 4, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#d0d7de' },
  title: { fontSize: 16, fontWeight: '600' },
  muted: { opacity: 0.7 },
  live: { color: '#16a34a' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  button: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#d0d7de',
  },
});
