import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { toolLabel } from '@/features/board/agents';
import { Icon } from '@/features/shell/icon';
import { formatTokens } from '@/features/tokens/format';
import { divider, OutlineButton, Section } from '@/features/shell/ui';
import { spacing, type, useColors } from '@/theme';

import { formatMinutes, outcomeLabel, runDuration, whereLabel } from './labels';
import { RunDot } from './run-parts';
import type { AgentRun } from './runs';

/** Runs listed before "Show all". */
const FIRST = 8;

type Props = { runs: AgentRun[]; featureId: string; now: number };

/**
 * V2.11 Feature detail "Agent runs": each run with its outcome and duration, its
 * subagents, and the agent's own task list as progress.
 */
export function AgentRunsSection({ runs, featureId, now }: Props) {
  const colors = useColors();
  const [all, setAll] = useState(false);
  if (runs.length === 0) return null;
  const shown = all ? runs : runs.slice(0, FIRST);
  return (
    <Section title={`Agent runs · ${runs.length}`}>
      {shown.map((run, i) => (
        <RunRow key={run.key} run={run} featureId={featureId} now={now} first={i === 0} />
      ))}
      {runs.length > shown.length ? (
        <View style={[styles.more, divider(colors)]}>
          <OutlineButton compact label={`Show all ${runs.length}`} onPress={() => setAll(true)} />
        </View>
      ) : null}
    </Section>
  );
}

function RunRow({ run, featureId, now, first }: { run: AgentRun; featureId: string; now: number; first: boolean }) {
  const colors = useColors();
  const failed = run.outcome === 'failed' || run.state === 'failed';
  const where = whereLabel(run);
  // A run on another feature that sent a subagent here: only that subagent's work is shown.
  const subagents = run.featureId === featureId ? run.subagents : run.subagents.filter((s) => s.featureId === featureId);
  const done = run.tasks.filter((t) => t.done).length;

  return (
    <View
      style={[styles.run, !first && divider(colors)]}
      accessible
      accessibilityLabel={`${toolLabel(run.tool)}, ${outcomeLabel(run)}, ${formatMinutes(runDuration(run, now))}${run.tokens?.total ? `, ${run.tokens.total} tokens` : ''}`}>
      <View style={styles.head}>
        <RunDot state={run.state === 'closed' && failed ? 'failed' : run.state} size={10} />
        <Text style={[type.label, styles.grow, { color: failed ? colors.danger : colors.ink }]}>
          {toolLabel(run.tool)} · {outcomeLabel(run)}
        </Text>
        <Text style={[type.label, styles.num, { color: colors.ink }]}>
          {formatMinutes(runDuration(run, now))}
          {run.tokens?.total ? ` · ${formatTokens(run.tokens.total)}` : ''}
        </Text>
      </View>
      {where || run.model ? (
        <Text style={[type.caption, styles.indent, { color: colors.ink2 }]}>
          {[where, run.model].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      {subagents.length ? (
        <View style={[styles.nested, { borderLeftColor: colors.line }]}>
          {subagents.map((s) => (
            <Text key={s.key} style={[type.caption, { color: colors.ink2 }]}>
              {s.agentType ?? 'Subagent'} subagent ·{' '}
              {s.state === 'working' ? `running ${formatMinutes(now - Date.parse(s.startedAt))}` : formatMinutes(runDuration(s, now))}
              {s.tokens?.total ? ` · ${formatTokens(s.tokens.total)} tokens` : ''}
            </Text>
          ))}
        </View>
      ) : null}
      {run.tasks.length ? (
        <View style={[styles.nested, { borderLeftColor: colors.line }]}>
          <Text style={[type.caption, { color: colors.ink2 }]}>
            Tasks {done} of {run.tasks.length}
          </Text>
          {run.tasks.map((t) => (
            <View key={t.id} style={styles.task}>
              <Icon name={t.done ? 'check_circle' : 'radio_button_unchecked'} size={14} color={t.done ? colors.discovery : colors.ink3} />
              <Text
                numberOfLines={1}
                style={[
                  type.caption,
                  styles.grow,
                  { color: t.done ? colors.ink2 : colors.ink },
                  t.done && styles.doneText,
                ]}>
                {t.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  run: { paddingHorizontal: spacing.md, paddingVertical: spacing.smd, gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  num: { fontVariant: ['tabular-nums'] },
  indent: { paddingLeft: 10 + spacing.sm },
  nested: { marginLeft: 10 + spacing.sm, paddingLeft: spacing.smd, borderLeftWidth: 2, gap: 2 },
  task: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 },
  doneText: { textDecorationLine: 'line-through' },
  more: { padding: spacing.smd, alignItems: 'flex-start' },
});
