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
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Stage } from '@/db/schema';
import { type AgentSessionRow, agentLine, summarizeAgents } from '@/features/board/agents';
import { Course } from '@/features/board/course';
import { STAGE_LABELS } from '@/features/board/stages';
import { NeedsYouPill } from '@/features/board/stage-list';
import { useNow } from '@/features/board/use-now';
import { bounceBack, startTesting, stopTesting } from '@/features/board/actions';
import { HeaderBand } from '@/features/shell/header-band';
import { Icon } from '@/features/shell/icon';
import { divider, List, MainButton, OutlineButton, Section, StateSwatch, SWATCH } from '@/features/shell/ui';
import { radius, spacing, stateLine, type, useColors } from '@/theme';

import { type FeatureEdits, markSeen, moveTo, setProjectRepoName, updateFeature } from './actions';
import { type LinkHint, linkHint } from './link-hint';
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
  const insets = useSafeAreaInsets();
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
      contentContainerStyle={{ paddingBottom: spacing.xxl + insets.bottom }}>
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
  const hint = linkHint({
    stage: feature.stage as Stage,
    title: feature.title,
    slug: feature.slug,
    repo_path: feature.repo_path,
    branch: feature.branch,
    repo_name: feature.project_repo_name,
    agentHours: totals.steeringHours + totals.waitingHours,
  });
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
      {hint ? <NotLinkedHint hint={hint} feature={feature} /> : null}
    </View>
  );
}

/**
 * Why steering and waiting read 0: no agent session is linked yet. Says how to
 * link one and lets the project's repo folder name be fixed when it does not
 * match the folder `teseo start` runs in.
 */
function NotLinkedHint({ hint, feature }: { hint: LinkHint; feature: FeatureDetailRow }) {
  const colors = useColors();
  const [copied, setCopied] = useState(false);
  const [editingRepo, setEditingRepo] = useState(false);
  const [repoDraft, setRepoDraft] = useState(hint.repoName ?? '');

  const copy = async () => {
    await Clipboard.setStringAsync(hint.command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const saveRepo = async () => {
    if (!feature.project_id) return;
    await setProjectRepoName(feature.project_id, repoDraft);
    setEditingRepo(false);
  };
  const project = feature.project_name ?? 'this project';
  const muted = { color: colors.ink2 };

  return (
    <List>
      <View style={[styles.padded, styles.hint]} accessibilityRole="summary">
        <View style={styles.hintHead}>
          <Icon name="link" color={colors.ink2} size={18} />
          <Text style={[type.label, styles.grow, { color: colors.ink }]}>Not linked to agent work yet</Text>
        </View>
        <Text style={[type.caption, muted]}>
          Steering and waiting count once agent sessions link to this feature. To link the branch you are on, run
          this in {hint.repoName ? 'the repo folder named ' : 'its repo folder'}
          {hint.repoName ? <Text style={[styles.mono, styles.monoInline, { color: colors.ink }]}>{hint.repoName}</Text> : null}
          :
        </Text>
        <Pressable
          onPress={copy}
          accessibilityRole="button"
          accessibilityLabel={`Copy ${hint.command}`}
          style={({ pressed }) => [
            styles.command,
            { borderColor: colors.line, backgroundColor: pressed ? colors.surface2 : colors.paper },
          ]}>
          <Text selectable style={[styles.mono, styles.grow, { color: colors.ink }]}>
            {hint.command}
          </Text>
          <Icon name={copied ? 'check' : 'content_copy'} color={colors.ink2} size={18} />
          <Text style={[type.caption, muted]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
        {editingRepo ? (
          <View style={styles.finish}>
            <Field
              label={`Repo folder for ${project}`}
              value={repoDraft}
              onChange={setRepoDraft}
              placeholder="e.g. my-repo, the folder name only"
              onSubmit={saveRepo}
              autoFocus
            />
            <View style={styles.actions}>
              <MainButton label="Save" onPress={saveRepo} />
              <OutlineButton label="Cancel" onPress={() => setEditingRepo(false)} />
            </View>
          </View>
        ) : (
          <View style={styles.hintRow}>
            <Text style={[type.caption, styles.grow, muted]}>
              {hint.repoName
                ? `${project} matches the folder ${hint.repoName}. Is yours named differently?`
                : `${project} has no repo folder yet.`}
            </Text>
            <OutlineButton compact label="Change folder" onPress={() => setEditingRepo(true)} />
          </View>
        )}
        <Text style={[type.caption, muted]}>
          You can also fill in Repo and Branch below. Sessions that ran before linking show as Unassigned on Today,
          where you can assign them to this feature.
        </Text>
      </View>
    </List>
  );
}

const FIELDS: { key: keyof FeatureEdits; label: string; placeholder: string; multiline?: boolean }[] = [
  { key: 'title', label: 'Title', placeholder: 'What the feature is' },
  { key: 'why', label: 'Why', placeholder: 'Why it matters', multiline: true },
  { key: 'slug', label: 'Slug', placeholder: 'e.g. idea-inbox, matched in branch names' },
  { key: 'spec_url', label: 'Spec', placeholder: 'Link to the spec or discovery notes' },
  { key: 'repo_path', label: 'Repo', placeholder: 'e.g. /home/you/Projects/my-repo (full path)' },
  { key: 'branch', label: 'Branch', placeholder: 'e.g. feat/idea-inbox' },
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
    ? [...FIELDS, { key: 'done_ref' as const, label: 'PR or commit', placeholder: 'e.g. a PR link or commit sha' }]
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
  padded: { paddingHorizontal: spacing.md, paddingVertical: spacing.smd },
  grow: { flex: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  finish: { gap: spacing.smd },
  lead: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  leadUnit: { paddingBottom: spacing.xs },
  totalRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.smd },
  swatchBox: { width: SWATCH, alignItems: 'flex-start', justifyContent: 'center' },
  value: { fontSize: type.title.fontSize, lineHeight: type.title.lineHeight },
  field: { gap: spacing.xs },
  hint: { gap: spacing.sm },
  hintHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  hintRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  command: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.sm,
  },
  monoInline: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight },
  mono: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' }),
  },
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
});
