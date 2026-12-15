import { deriveAgentRuns } from './agents';
import { deriveDay, type Interval, type TimelineInputs, type TimelineOptions } from './deriveTimeline';
import { linkWork } from './linkSessions';
import { byTimeThenKind } from './order';
import { stalledFeatures } from './stalled';
import { percentile } from './stats';
import { localDayBounds, minutes, roundToMinute, systemTimeZone, toIso, toMs } from './time';
import { tokenTotals } from './tokens';
import type { EventRow } from './types';

export type AutonomyOptions = TimelineOptions & {
  /** As `InsightsOptions.stalledDays`: a feature quiet this many days is stalled. Default 7. */
  stalledDays?: number;
};

export type Autonomy = {
  /** prompt_submitted → next agent_stopped, needs_input, agent_failed or agent_interrupted, per main run. */
  turns: number;
  turnP50Ms: number | null;
  turnP90Ms: number | null;
  /** needs_input (not idle_prompt) / turns. */
  clarificationRate: number | null;
  /** agent_interrupted with detail 'user' / turns; Claude Code turns only. */
  interventionRate: number | null;
  /** The denominator above. */
  interventionTurns: number;
  /** Cost on features back in Idea or stalled 7+ days / all priced cost. */
  wastedSpendShare: number | null;
  /** −Σ p log2 p over features' share of attention. */
  attentionEntropy: number | null;
  /** Switches into a feature whose agent was needs_you at that moment / switches. */
  promptedSwitchShare: number | null;
};

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
/** A run that needs him and sends nothing is closed after this long (agents.ts `MAX_SILENCE`). */
const MAX_SILENCE = minutes(180);
const ATTENTION = new Set(['discovery', 'testing', 'reviewing', 'steering']);
const TURN_ENDS = new Set(['agent_stopped', 'needs_input', 'agent_failed', 'agent_interrupted']);
/** Kinds after which a run's state is no longer `needs_you` (see `deriveAgentRuns`). */
const STATE_KINDS = new Set([
  'prompt_submitted',
  'agent_active',
  'subagent_started',
  'subagent_stopped',
  'git_commit',
  'git_push',
  'pr_created',
  'task_created',
  'task_completed',
  'cwd_changed',
  'session_start',
  'session_end',
  'agent_stopped',
  'agent_failed',
  'agent_interrupted',
]);

type Timed = EventRow & { at: number };

/**
 * How far agents get on their own, what parked work cost, and how attention spreads
 * (insights 3 and 7, the parts `insights()` lacks), over a span of local days.
 *
 * - A turn starts at a main run's `prompt_submitted` inside the span and ends at the
 *   run's next `agent_stopped`, `needs_input` (not `idle_prompt`, which is only a
 *   reminder), `agent_failed` or `agent_interrupted`. More prompts before the end join
 *   the turn. A turn the session closes or abandons without one of those is left out.
 *   Subagent events never start or end a turn.
 * - Clarification: turns that ended in `needs_input`. Intervention: turns that ended in
 *   `agent_interrupted` with detail `user`, over turns of Claude Code runs only (Codex
 *   sends no interrupt source).
 * - Wasted spend: API-price cost in the span (`tokenTotals`) of features now back in
 *   Idea (moved there from another stage) or stalled as `insights().flow.stalled`, over
 *   all priced cost. Unpriced models count on neither side. Null with no priced cost.
 * - Entropy: over attention stretches (Discovery, Testing, Reviewing, Steering) that
 *   have a feature, each feature's share. 0 for one feature, null with none.
 * - Switches are counted as in `insights().switching`. A switch is prompted when, at
 *   the new stretch's start, a run (main or subagent) linked to that feature was in
 *   `needs_you`: from its `needs_input` (not `idle_prompt`) until its next event that
 *   changes its state, for at most 180 minutes, the ends rounded to the minute like
 *   stretches and the end inclusive, since answering the agent is what starts the stretch.
 */
export function autonomy(days: readonly string[], inputs: TimelineInputs, options: AutonomyOptions = {}): Autonomy {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const dayBounds = days.map((d) => localDayBounds(d, timeZone));
  const first = dayBounds[0]?.start ?? 0;
  const last = dayBounds[dayBounds.length - 1]?.end ?? 0;
  const until = Math.min(last, now);
  const inSpan = (t: number) => t <= now && dayBounds.some((b) => t >= b.start && t < b.end);

  const timed: Timed[] = [];
  for (const e of inputs.events) {
    const at = toMs(e.occurred_at);
    if (Number.isFinite(at) && at <= now) timed.push({ ...e, at });
  }
  timed.sort((a, b) => byTimeThenKind(a, b) || a.id.localeCompare(b.id));

  // Turns, per main run.
  const toolOf = new Map(deriveAgentRuns(inputs, toIso(now)).map((r) => [r.sessionId, r.tool]));
  const durations: number[] = [];
  let clarifications = 0;
  let interventionTurns = 0;
  let interventions = 0;
  const bySession = new Map<string, Timed[]>();
  for (const e of timed) {
    if (!e.session_id) continue;
    const list = bySession.get(e.session_id) ?? [];
    list.push(e);
    bySession.set(e.session_id, list);
  }
  for (const [sessionId, list] of bySession) {
    const claudeCode = toolOf.get(sessionId) === 'claude-code';
    let promptAt: number | null = null;
    for (const e of list) {
      if (e.agent_id) continue;
      if (e.kind === 'prompt_submitted') {
        promptAt ??= e.at;
        continue;
      }
      if (e.kind === 'session_start' || e.kind === 'session_end') {
        promptAt = null;
        continue;
      }
      if (promptAt === null || !TURN_ENDS.has(e.kind ?? '')) continue;
      if (e.kind === 'needs_input' && e.detail === 'idle_prompt') continue;
      if (inSpan(promptAt)) {
        durations.push(e.at - promptAt);
        if (e.kind === 'needs_input') clarifications += 1;
        if (claudeCode) {
          interventionTurns += 1;
          if (e.kind === 'agent_interrupted' && e.detail === 'user') interventions += 1;
        }
      }
      promptAt = null;
    }
  }
  durations.sort((a, b) => a - b);
  const turns = durations.length;

  // When each feature had an agent that needed him.
  const links = linkWork(inputs.events, inputs.features, inputs.overrides, inputs.projects, inputs.featureBranches);
  const needsYou = new Map<string, Interval[]>();
  for (const list of bySession.values()) {
    const open = new Map<string, { since: number; featureId: string }>();
    const shut = (key: string, at: number) => {
      const o = open.get(key);
      if (!o) return;
      open.delete(key);
      const end = Math.min(at, o.since + MAX_SILENCE);
      const spans = needsYou.get(o.featureId) ?? [];
      spans.push({ start: roundToMinute(o.since), end: roundToMinute(end) });
      needsYou.set(o.featureId, spans);
    };
    for (const e of list) {
      const key = e.agent_id ?? '';
      if (e.kind === 'needs_input' && e.detail !== 'idle_prompt') {
        const linkKey = links.keys.get(e.id);
        const featureId = linkKey ? links.features.get(linkKey) : null;
        if (!open.has(key) && featureId) open.set(key, { since: e.at, featureId });
        continue;
      }
      if (!STATE_KINDS.has(e.kind ?? '')) continue;
      shut(key, e.at);
      if (e.kind === 'session_end' && !e.agent_id) for (const k of [...open.keys()]) shut(k, e.at);
    }
    for (const k of [...open.keys()]) shut(k, now);
  }
  const prompted = (featureId: string, at: number) =>
    (needsYou.get(featureId) ?? []).some((i) => at >= i.start && at <= i.end);

  // Attention by feature, switches, and when each feature was last tracked.
  const attention = new Map<string, number>();
  const lastTracked = new Map<string, number>();
  let switches = 0;
  let promptedSwitches = 0;
  days.forEach((day, index) => {
    const bounds = dayBounds[index];
    if (bounds.start > now) return;
    const events = inputs.events.filter((e) => {
      const at = toMs(e.occurred_at);
      return at >= bounds.start - MARGIN && at < bounds.end + MARGIN;
    });
    let lastFeature: string | null = null;
    for (const s of deriveDay(day, { ...inputs, events }, options).stretches) {
      if (s.state === 'away' || !s.featureId) continue;
      if (ATTENTION.has(s.state)) attention.set(s.featureId, (attention.get(s.featureId) ?? 0) + s.end - s.start);
      lastTracked.set(s.featureId, Math.max(lastTracked.get(s.featureId) ?? 0, s.end));
      if (lastFeature !== null && lastFeature !== s.featureId) {
        switches += 1;
        if (prompted(s.featureId, s.start)) promptedSwitches += 1;
      }
      lastFeature = s.featureId;
    }
  });

  const attentionTotal = [...attention.values()].reduce((n, ms) => n + ms, 0);
  let entropy: number | null = null;
  if (attentionTotal > 0) {
    let sum = 0;
    for (const ms of attention.values()) {
      const p = ms / attentionTotal;
      if (p > 0) sum += p * Math.log2(p);
    }
    entropy = sum === 0 ? 0 : -sum;
  }

  // Spend on parked work.
  let wastedSpendShare: number | null = null;
  if (until > first) {
    const wasted = new Set(
      stalledFeatures(inputs.features, inputs.stageChanges, lastTracked, until, now, options.stalledDays ?? 7).map(
        (s) => s.featureId,
      ),
    );
    const idea = new Set(inputs.features.filter((f) => f.stage === 'idea').map((f) => f.id));
    for (const c of inputs.stageChanges) {
      const t = toMs(c.changed_at);
      if (!c.feature_id || !idea.has(c.feature_id) || !(t <= now)) continue;
      if (c.to_stage === 'idea' && c.from_stage && c.from_stage !== 'idea') wasted.add(c.feature_id);
    }
    const tokens = tokenTotals(inputs, { from: toIso(first), to: toIso(until), timeZone });
    const all = tokens.all.costUsd;
    if (all !== null && all > 0) {
      let spent = 0;
      for (const featureId of wasted) spent += tokens.byFeature.get(featureId)?.costUsd ?? 0;
      wastedSpendShare = spent / all;
    }
  }

  return {
    turns,
    turnP50Ms: percentile(durations, 0.5),
    turnP90Ms: percentile(durations, 0.9),
    clarificationRate: turns > 0 ? clarifications / turns : null,
    interventionRate: interventionTurns > 0 ? interventions / interventionTurns : null,
    interventionTurns,
    wastedSpendShare,
    attentionEntropy: entropy,
    promptedSwitchShare: switches > 0 ? promptedSwitches / switches : null,
  };
}
