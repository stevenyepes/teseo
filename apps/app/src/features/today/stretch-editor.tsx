import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { TimeState } from '@/db/schema';
import { machineLabel } from '@/features/derived/machine';
import { deleteRange, reassignSession, setRange } from '@/features/derived/overrides';
import type { FeatureInfo } from '@/features/derived/use-timeline';
import { divider, OutlineButton } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';
import type { DaySession, RouteStretch } from '@/timeline';

import { STATE_LABELS } from './route-rows';

const STATES: TimeState[] = ['discovery', 'testing', 'steering', 'waiting', 'away'];

type Props = {
  stretch: RouteStretch;
  /** The agent sessions behind the stretch (Assign changes these). */
  sessions: DaySession[];
  /** Features to offer, most likely first. */
  features: FeatureInfo[];
  /** Project name by id, for "in <project>" on each agent session. */
  projectName?: (id: string) => string | null;
  /** Machine name by id (machines table), for each agent session's machine. */
  machineName?: (id: string) => string | null;
  onDone: () => void;
};

/**
 * T3.5: fix a stretch in two taps or fewer. Every choice adds an override; raw rows
 * are never changed. A stretch with agent sessions is assigned by reassigning those
 * sessions; one without (testing, or a painted range) by painting it for the feature.
 */
export function StretchEditor({ stretch, sessions, features, projectName, machineName, onDone }: Props) {
  const colors = useColors();
  const { start, end, state, featureId } = stretch;
  const run = (action: () => Promise<unknown>) => async () => {
    await action();
    onDone();
  };

  const featureChoices = (current: string | null, choose: (id: string | null) => Promise<unknown>) => (
    <View style={styles.chips}>
      {features.map((f) => (
        <OutlineButton
          key={f.id}
          compact
          label={f.title ?? 'Untitled'}
          selected={f.id === current}
          onPress={run(() => choose(f.id))}
        />
      ))}
      <OutlineButton compact label="Unassigned" selected={current === null} onPress={run(() => choose(null))} />
    </View>
  );

  return (
    <View style={[styles.editor, divider(colors), { backgroundColor: colors.surface2 }]}>
      <View style={styles.group}>
        <Text style={[type.section, { color: colors.ink2 }]}>THIS WAS</Text>
        <View style={styles.chips}>
          {STATES.map((s) => (
            <OutlineButton
              key={s}
              compact
              label={STATE_LABELS[s]}
              selected={s === state}
              onPress={run(() => (s === state ? Promise.resolve() : setRange(start, end, s, s === 'away' ? null : featureId)))}
            />
          ))}
        </View>
      </View>

      {state === 'away' ? null : sessions.length > 0 ? (
        sessions.map((s) => (
          <View key={s.sessionId} style={styles.group}>
            <Text style={[type.section, { color: colors.ink2 }]}>
              {sessionHeading(s, projectName, machineName)}
            </Text>
            <Text style={[type.caption, { color: colors.ink2 }]}>
              Assigning moves the whole session, every stretch it touched.
            </Text>
            {featureChoices(s.featureId, (id) => reassignSession(s.sessionId, id))}
          </View>
        ))
      ) : (
        <View style={styles.group}>
          <Text style={[type.section, { color: colors.ink2 }]}>FEATURE</Text>
          {featureChoices(featureId, (id) => setRange(start, end, state, id))}
        </View>
      )}

      <View style={styles.footer}>
        <Pressable
          onPress={run(() => deleteRange(start, end))}
          accessibilityRole="button"
          accessibilityLabel="Remove this stretch from the day"
          hitSlop={spacing.xs}
          style={({ pressed }) => pressed && { opacity: 0.6 }}>
          <Text style={[type.label, { color: colors.danger }]}>Remove from the day</Text>
        </Pressable>
        <OutlineButton compact label="Close" onPress={onDone} />
      </View>
    </View>
  );
}

/** "AGENT ON FEAT/X IN TESEO · STVCLOUDCACHY": the branch, project and machine it ran on. */
function sessionHeading(
  s: DaySession,
  projectName?: (id: string) => string | null,
  machineName?: (id: string) => string | null,
): string {
  const project = s.projectId ? projectName?.(s.projectId) : null;
  const machine = machineLabel({ machine: s.machine, machine_name: s.machineId ? machineName?.(s.machineId) : null });
  const where = `AGENT ON ${s.branch ?? 'no branch'}${project ? ` IN ${project}` : ''}`;
  return (machine ? `${where} · ${machine}` : where).toUpperCase();
}

const styles = StyleSheet.create({
  editor: { padding: spacing.md, gap: spacing.md },
  group: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
