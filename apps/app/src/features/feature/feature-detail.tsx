import { useQuery } from '@powersync/react';
import { router, useFocusEffect } from 'expo-router';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';

import type { Stage } from '@/db/schema';
import { type AgentSessionRow, agentLine, summarizeAgents } from '@/features/board/agents';
import { Course } from '@/features/board/course';
import { STAGE_LABELS } from '@/features/board/stages';
import { NeedsYouPill } from '@/features/board/stage-list';
import { useNow } from '@/features/board/use-now';
import { bounceBack, startTesting, stopTesting } from '@/features/board/actions';
import { HeaderBand } from '@/features/shell/header-band';
import { Icon } from '@/features/shell/icon';
import { type Palette, radius, spacing, stateLine, type, useColors } from '@/theme';

import { type FeatureEdits, markSeen, moveTo, updateFeature } from './actions';
import { FEATURE_AGENTS_SQL, FEATURE_SQL, type FeatureDetailRow } from './queries';
import { formatHours, formatLeadHours } from './totals';
import { useFeatureTotals } from './use-totals';

/** Readable line length on wide screens. */
const MAX_WIDTH = 720;
/** Agent sessions older than this are not shown as live. */
const AGENT_WINDOW_MS = 24 * 60 * 60 * 1000;

type Props = { id: string };

/** J2 and J5: one feature, its stage controls, what it cost, and its editable details. */
export function FeatureDetail({ id }: Props) {
  const colors = useColors();
  const now = useNow();
  const { data, isLoading } = useQuery<FeatureDetailRow>(FEATURE_SQL, [id]);
  const feature = data[0];

  // Opening the feature clears its "Needs you" highlight (DESIGN.md rule 4).
  useFocusEffect(
    useCallback(() => {
      markSeen(id);
    }, [id]),
  );

  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace(feature ? { pathname: '/', params: { project: feature.project_id ?? '' } } : '/');
  };
  const leading = (
    <Pressable
      onPress={back}
      accessibilityRole="link"
      accessibilityLabel="Back to the board"
      hitSlop={spacing.sm}
      style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}>
      <Icon name="arrow_back" color={colors.ink2} size={18} />
      <Text style={[type.label, { color: colors.ink2 }]}>Board</Text>
    </Pressable>
  );

  if (!feature) {
    return (
      <ScrollView style={{ backgroundColor: colors.paper }}>
        <HeaderBand title={isLoading ? '' : 'Feature not found'} leading={leading} />
        {isLoading ? null : (
          <Text style={[type.body, styles.container, { color: colors.ink2 }]}>
            It may have been deleted on another device.
          </Text>
        )}
      </ScrollView>
    );
  }

  const stage = feature.stage as Stage;
  const subtitle = [feature.project_name, STAGE_LABELS[stage]].filter(Boolean).join(' · ');

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: spacing.xxl }}>
      <HeaderBand title={feature.title ?? 'Untitled'} subtitle={subtitle} leading={leading} />
      <View style={styles.container}>
        <StageSection feature={feature} now={now} />
        <TotalsSection feature={feature} now={now} />
        {/* Remount on another feature so the draft never leaks between them. */}
        <DetailsSection key={feature.id} feature={feature} />
      </View>
    </ScrollView>
  );
}

function StageSection({ feature, now }: { feature: FeatureDetailRow; now: number }) {
  const colors = useColors();
  const stage = feature.stage as Stage;
  const [finishing, setFinishing] = useState(false);
  const [doneRef, setDoneRef] = useState('');
  const cutoff = new Date(now - AGENT_WINDOW_MS).toISOString();
  const { data: sessions } = useQuery<AgentSessionRow>(FEATURE_AGENTS_SQL, [feature.id, cutoff]);
  const agent = useMemo(() => summarizeAgents(sessions).get(feature.id), [sessions, feature.id]);

  const onCourse = (to: Stage) => {
    if (to === 'done') setFinishing(true);
    else moveTo(feature.id, stage, to);
  };
  const finish = async () => {
    await moveTo(feature.id, stage, 'done', doneRef.trim() || undefined);
    setFinishing(false);
    setDoneRef('');
  };

  const actions: { label: string; run: () => unknown }[] = [];
  if (stage === 'idea') actions.push({ label: 'Start discovery', run: () => moveTo(feature.id, stage, 'discovery') });
  if (stage === 'discovery') actions.push({ label: 'Orchestrate', run: () => moveTo(feature.id, stage, 'orchestrating') });
  if (stage === 'orchestrating') actions.push({ label: 'Start testing', run: () => startTesting(feature.id, stage) });
  if (stage === 'testing') {
    actions.push(
      feature.testing_active
        ? { label: 'Testing done', run: () => stopTesting(feature.id) }
        : { label: 'Resume testing', run: () => startTesting(feature.id, stage) },
      { label: 'Found a bug', run: () => bounceBack(feature.id) },
    );
  }
  if (stage !== 'done' && !finishing) actions.push({ label: 'Done…', run: () => setFinishing(true) });

  return (
    <Section title="Stage">
      <View style={styles.padded}>
        <Course selected={stage} onSelect={onCourse} />
      </View>
      {agent || feature.testing_active ? (
        <View style={[styles.padded, styles.statusRow, divider(colors)]}>
          <Text style={[type.caption, styles.grow, { color: colors.ink2 }]}>
            {[agent ? agentLine(agent, now) : null, feature.testing_active ? 'Testing now' : null]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {agent?.needsYou ? <NeedsYouPill /> : null}
        </View>
      ) : null}
      {actions.length ? (
        <View style={[styles.padded, styles.actions, divider(colors)]}>
          {actions.map((a) => (
            <OutlineButton key={a.label} label={a.label} onPress={a.run} />
          ))}
        </View>
      ) : null}
      {finishing ? (
        <View style={[styles.padded, styles.finish, divider(colors)]}>
          <Field
            label="PR or commit (optional)"
            value={doneRef}
            onChange={setDoneRef}
            placeholder="https://github.com/… or a commit sha"
            onSubmit={finish}
            autoFocus
          />
          <View style={styles.actions}>
            <MainButton label="Mark done" onPress={finish} />
            <OutlineButton label="Cancel" onPress={() => setFinishing(false)} />
          </View>
        </View>
      ) : null}
    </Section>
  );
}

type TotalRow = { label: string; value: string; line?: keyof typeof stateLine };

function TotalsSection({ feature, now }: { feature: FeatureDetailRow; now: number }) {
  const colors = useColors();
  const totals = useFeatureTotals(feature.id, feature.created_at, now);
  const rows: TotalRow[] = [
    { label: 'Discovery', value: formatHours(totals.discoveryHours), line: 'discovery' },
    { label: 'Testing', value: formatHours(totals.testingHours), line: 'testing' },
    { label: 'Steering', value: formatHours(totals.steeringHours), line: 'steering' },
    { label: 'Waiting on agents', value: formatHours(totals.waitingHours), line: 'waiting' },
    {
      label: 'Bounce-backs',
      value: String(totals.bounces),
    },
    {
      label: 'Calendar days',
      value: totals.calendarDays == null ? 'Not started' : String(totals.calendarDays),
    },
  ];

  return (
    <View style={styles.section}>
      {/* One lead number per screen (DESIGN.md rule 5): focus is what the feature cost you. */}
      <View style={styles.lead}>
        <Text style={[type.display, { color: colors.ink }]}>{formatLeadHours(totals.focusHours)}</Text>
        <Text style={[type.label, styles.leadUnit, { color: colors.ink2 }]}>
          focus hours{feature.stage === 'done' ? '' : ' so far'}
        </Text>
      </View>
      <List>
        {rows.map((r, i) => (
          <View
            key={r.label}
            accessible
            accessibilityLabel={`${r.label}: ${r.value}`}
            style={[styles.padded, styles.totalRow, i > 0 && divider(colors)]}>
            <View style={styles.swatchBox}>{r.line ? <StateSwatch state={r.line} /> : null}</View>
            <Text style={[type.body, styles.grow, { color: colors.ink }]}>{r.label}</Text>
            <Text style={[type.number, styles.value, { color: colors.ink }]}>{r.value}</Text>
          </View>
        ))}
      </List>
    </View>
  );
}

/** A short piece of the state's line form, so totals read without colour (DESIGN.md rule 3). */
function StateSwatch({ state }: { state: keyof typeof stateLine }) {
  const colors = useColors();
  const { width, dash } = stateLine[state];
  const color = colors[state];
  // Dashes as separate views: dashed borders on one side are unreliable on Android.
  const count = dash ? Math.floor((SWATCH + dash[1]) / (dash[0] + dash[1])) : 1;
  const pieces = Array.from({ length: count }, (_, i) => i);
  return (
    <View style={styles.swatch}>
      {pieces.map((p) => (
        <View
          key={p}
          style={{
            width: dash ? dash[0] : SWATCH,
            height: width,
            marginRight: dash ? dash[1] : 0,
            backgroundColor: color,
            borderRadius: dash ? 1 : width / 2,
          }}
        />
      ))}
    </View>
  );
}

const FIELDS: { key: keyof FeatureEdits; label: string; placeholder: string; multiline?: boolean }[] = [
  { key: 'title', label: 'Title', placeholder: 'What the feature is' },
  { key: 'why', label: 'Why', placeholder: 'Why it matters', multiline: true },
  { key: 'slug', label: 'Slug', placeholder: 'idea-inbox, matched in branch names' },
  { key: 'spec_url', label: 'Spec', placeholder: 'Link to the spec or discovery notes' },
  { key: 'repo_path', label: 'Repo', placeholder: '/Users/you/Projects/repo' },
  { key: 'branch', label: 'Branch', placeholder: 'feat/idea-inbox' },
];

function editsOf(f: FeatureDetailRow): FeatureEdits {
  return {
    title: f.title ?? '',
    why: f.why,
    slug: f.slug,
    spec_url: f.spec_url,
    repo_path: f.repo_path,
    branch: f.branch,
    done_ref: f.done_ref,
  };
}

function DetailsSection({ feature }: { feature: FeatureDetailRow }) {
  const colors = useColors();
  // Null while untouched, so changes synced from another device show straight away.
  const [draft, setDraft] = useState<FeatureEdits | null>(null);
  const [saving, setSaving] = useState(false);
  const values = draft ?? editsOf(feature);
  const canSave = draft != null && values.title.trim().length > 0 && !saving;
  const fields = feature.stage === 'done' || feature.done_ref
    ? [...FIELDS, { key: 'done_ref' as const, label: 'PR or commit', placeholder: 'Link or commit sha' }]
    : FIELDS;

  const set = (key: keyof FeatureEdits, text: string) =>
    setDraft({ ...values, [key]: key === 'title' ? text : text || null });

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      const trim = (v: string | null) => v?.trim() || null;
      await updateFeature(feature.id, {
        title: values.title.trim(),
        why: trim(values.why),
        slug: trim(values.slug),
        spec_url: trim(values.spec_url),
        repo_path: trim(values.repo_path),
        branch: trim(values.branch),
        done_ref: trim(values.done_ref),
      });
      setDraft(null);
    } finally {
      setSaving(false);
    }
  }

  const specUrl = values.spec_url?.trim();
  const openable = specUrl && /^https?:\/\//.test(specUrl);

  return (
    <Section title="Details">
      {fields.map((f, i) => (
        <View key={f.key} style={[styles.padded, i > 0 && divider(colors)]}>
          <Field
            label={f.label}
            value={values[f.key] ?? ''}
            onChange={(t) => set(f.key, t)}
            placeholder={f.placeholder}
            multiline={f.multiline}
            trailing={
              f.key === 'spec_url' && openable ? (
                <Pressable
                  onPress={() => Linking.openURL(specUrl)}
                  accessibilityRole="link"
                  accessibilityLabel="Open the spec"
                  hitSlop={spacing.sm}
                  style={({ pressed }) => pressed && { opacity: 0.6 }}>
                  <Icon name="open_in_new" color={colors.ink2} size={20} />
                </Pressable>
              ) : null
            }
          />
        </View>
      ))}
      <View style={[styles.padded, styles.actions, divider(colors)]}>
        <MainButton label={saving ? 'Saving…' : 'Save'} onPress={save} disabled={!canSave} />
        {draft ? <OutlineButton label="Discard" onPress={() => setDraft(null)} /> : null}
      </View>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.section, { color: colors.ink2 }]}>
        {title.toUpperCase()}
      </Text>
      <List>{children}</List>
    </View>
  );
}

/** A grouped list (DESIGN.md rule 5): one surface, rows split by hairlines. */
function List({ children }: { children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.list, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      {children}
    </View>
  );
}

type FieldProps = {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  multiline?: boolean;
  autoFocus?: boolean;
  onSubmit?: () => void;
  trailing?: ReactNode;
};

function Field({ label, value, onChange, placeholder, multiline, autoFocus, onSubmit, trailing }: FieldProps) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={[type.caption, { color: focused ? colors.ink : colors.ink2 }]}>{label}</Text>
      <View
        style={[styles.inputRow, { borderColor: focused ? colors.ink2 : colors.line }]}>
        <TextInput
          style={[type.body, styles.input, { color: colors.ink }]}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.ink3}
          accessibilityLabel={label}
          multiline={multiline}
          autoFocus={autoFocus}
          autoCapitalize={label === 'Title' || label === 'Why' ? 'sentences' : 'none'}
          autoCorrect={label === 'Title' || label === 'Why'}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={onSubmit}
          submitBehavior={multiline ? 'newline' : 'blurAndSubmit'}
        />
        {trailing}
      </View>
    </View>
  );
}

function MainButton({ label, onPress, disabled }: { label: string; onPress: () => unknown; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: disabled ? colors.surface2 : colors.course, opacity: pressed ? 0.8 : 1 },
      ]}>
      <Text style={[type.label, { color: disabled ? colors.ink3 : colors.onCourse }]}>{label}</Text>
    </Pressable>
  );
}

function OutlineButton({ label, onPress }: { label: string; onPress: () => unknown }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        styles.outline,
        { borderColor: colors.line, backgroundColor: pressed ? colors.surface2 : undefined },
      ]}>
      <Text style={[type.label, { color: colors.ink }]}>{label}</Text>
    </Pressable>
  );
}

function divider(colors: Palette) {
  return { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line };
}

const SWATCH = 28;

const styles = StyleSheet.create({
  container: {
    padding: spacing.md,
    gap: spacing.lg,
    maxWidth: MAX_WIDTH,
    width: '100%',
    alignSelf: 'center',
  },
  back: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start', marginBottom: spacing.xs },
  section: { gap: spacing.sm },
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: 'hidden' },
  padded: { paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  grow: { flex: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  finish: { gap: spacing.smd },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  leadUnit: { paddingBottom: spacing.xs },
  totalRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.smd },
  swatchBox: { width: SWATCH, alignItems: 'flex-start', justifyContent: 'center' },
  swatch: { flexDirection: 'row', alignItems: 'center', width: SWATCH, overflow: 'hidden' },
  value: { fontSize: type.title.fontSize, lineHeight: type.title.lineHeight },
  field: { gap: spacing.xs },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.smd,
  },
  input: {
    flex: 1,
    paddingVertical: spacing.sm,
    // The row border shows focus on the web; RN types do not list outlineStyle 'none'.
    ...Platform.select({ web: { outlineStyle: 'none' } as unknown as TextStyle }),
  },
  button: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outline: { borderWidth: 1 },
});
