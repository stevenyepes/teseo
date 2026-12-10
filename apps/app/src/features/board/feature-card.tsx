import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Stage } from '@/db/schema';
import { radius, spacing, type, useColors } from '@/theme';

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
  const colors = useColors();
  const muted = [type.caption, { color: colors.ink2 }];
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      <Text style={[type.label, { color: colors.ink }]}>{feature.title}</Text>
      {feature.why ? <Text style={muted}>{feature.why}</Text> : null}
      {feature.testing_active ? (
        <Text style={[type.caption, { color: colors.testing }]}>● Testing now</Text>
      ) : null}
      {feature.bounces > 0 ? (
        <Text style={muted}>
          {feature.bounces} bounce-back{feature.bounces > 1 ? 's' : ''}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {actionsFor(feature).map((a) => (
          <Pressable
            key={a.label}
            style={[styles.button, { borderColor: colors.line }]}
            onPress={a.run}>
            <Text style={[type.caption, { color: colors.ink }]}>{a.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.xs, padding: spacing.smd, borderRadius: radius.md, borderWidth: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  button: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    borderWidth: 1,
  },
});
