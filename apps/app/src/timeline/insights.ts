import { deriveDay, type Interval, type Segment, type TimelineInputs, type TimelineOptions } from './deriveTimeline';
import { localDayBounds, minutes, systemTimeZone, toMs } from './time';

export type InsightsOptions = TimelineOptions & {
  /** A stretch on one feature counts as a focus block from this many minutes. Default 25. */
  focusBlockMinutes?: number;
  /** A feature in progress with no tracked time and no stage move for this many days is stalled. Default 7. */
  stalledDays?: number;
};

export type DayInsight = {
  day: string;
  trackedMs: number;
  attentionMs: number;
  blockedMs: number;
  finished: number;
};

export type ProjectInsight = {
  /** Null for work outside any known project. */
  projectId: string | null;
  attentionMs: number;
  blockedMs: number;
  agentRunMs: number;
};

export type Insights = {
  byDay: DayInsight[];
  /** Everything but Away. */
  trackedMs: number;
  /** Discovery, Testing, Reviewing and Steering: time that needed him. Waiting is left out. */
  attentionMs: number;
  blocked: {
    /**
     * Agent time spent stopped and waiting on Steven while he was present. Two agents
     * blocked in the same minute count twice. Time he was away is left out, and so is a
     * fresh session that has not been prompted yet.
     */
    totalMs: number;
    /** Hand-backs: times an agent stopped and signalled him. */
    waits: number;
    /** Hand-backs he answered before the session went quiet (180 minutes). */
    answered: number;
    /** Hand-back to his answer, over the answered ones. Null with none. */
    medianMs: number | null;
    p90Ms: number | null;
    /** Most agents blocked at the same moment while he was present. */
    peak: number;
  };
  /** Agent time spent working, summed over sessions, so parallel agents add up. */
  agentRunMs: number;
  /** `agentRunMs / attentionMs`: agent hours bought per hour of attention. Null with no attention. */
  leverage: number | null;
  switching: {
    /** Moves from one feature to another within a day, over tracked stretches that have a feature. */
    switches: number;
    perTrackedHour: number | null;
    /** Unbroken stretches on one feature of at least `focusBlockMinutes`. */
    focusBlocks: number;
    longestBlockMs: number;
  };
  /** Most attention first. */
  projects: ProjectInsight[];
  flow: {
    /** Features whose last move to Done is in the span. */
    finished: number;
    /** First move to Orchestrating (else out of Idea) until Done, over finished features that have one. */
    cycles: number;
    cycleMedianMs: number | null;
    cycleP80Ms: number | null;
    /** Features in progress with nothing tracked and no stage move lately, longest quiet first. */
    stalled: { featureId: string; quietMs: number }[];
  };
};

/** Events this far outside a day still decide its sessions (the engine's 180 minute gap). */
const MARGIN = minutes(180);
const ATTENTION = new Set(['discovery', 'testing', 'reviewing', 'steering']);
const IN_PROGRESS = new Set(['discovery', 'orchestrating', 'testing']);

/**
 * Numbers for the Insights view over a span of local days, usually several weeks.
 * Each day is derived from the events around it only, so the cost grows with the
 * span, not with its square. `inputs.events` should cover the span plus a few hours
 * before it; `inputs.stageChanges` should hold each feature's whole history.
 */
export function insights(days: readonly string[], inputs: TimelineInputs, options: InsightsOptions = {}): Insights {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime();
  const timeZone = options.timeZone ?? systemTimeZone();
  const dayBounds = days.map((d) => localDayBounds(d, timeZone));
  const blockMin = minutes(options.focusBlockMinutes ?? 25);
  const projectOf = new Map(inputs.features.map((f) => [f.id, f.project_id ?? null]));
  const timed = inputs.events.map((e) => ({ e, at: toMs(e.occurred_at) }));

  const byDay: DayInsight[] = [];
  const projects = new Map<string | null, ProjectInsight>();
  const project = (id: string | null) => {
    let p = projects.get(id);
    if (!p) projects.set(id, (p = { projectId: id, attentionMs: 0, blockedMs: 0, agentRunMs: 0 }));
    return p;
  };
  const latencies: number[] = [];
  const lastTracked = new Map<string, number>();
  let waits = 0;
  let peak = 0;
  let switches = 0;
  let focusBlocks = 0;
  let longestBlockMs = 0;

  days.forEach((day, index) => {
    const bounds = dayBounds[index];
    if (bounds.start > now) {
      byDay.push({ day, trackedMs: 0, attentionMs: 0, blockedMs: 0, finished: 0 });
      return;
    }
    const events = timed.filter((t) => t.at >= bounds.start - MARGIN && t.at < bounds.end + MARGIN).map((t) => t.e);
    const derived = deriveDay(day, { ...inputs, events }, options);
    const end = Math.min(bounds.end, now);
    const row: DayInsight = { day, trackedMs: 0, attentionMs: 0, blockedMs: 0, finished: 0 };

    // Attention, and the blocks of unbroken time on one feature.
    let block: { featureId: string; start: number; end: number } | null = null;
    const closeBlock = () => {
      if (!block) return;
      const length = block.end - block.start;
      if (length >= blockMin) focusBlocks += 1;
      longestBlockMs = Math.max(longestBlockMs, length);
    };
    let lastFeature: string | null = null;
    const present: Interval[] = [];
    for (const s of derived.stretches) {
      if (s.state === 'away') continue;
      const length = s.end - s.start;
      present.push({ start: s.start, end: s.end });
      row.trackedMs += length;
      if (ATTENTION.has(s.state)) {
        row.attentionMs += length;
        project(s.featureId ? (projectOf.get(s.featureId) ?? null) : null).attentionMs += length;
      }
      if (!s.featureId) continue;
      lastTracked.set(s.featureId, Math.max(lastTracked.get(s.featureId) ?? 0, s.end));
      if (lastFeature !== null && lastFeature !== s.featureId) switches += 1;
      lastFeature = s.featureId;
      if (block && block.featureId === s.featureId && block.end === s.start) block.end = s.end;
      else {
        closeBlock();
        block = { featureId: s.featureId, start: s.start, end: s.end };
      }
    }
    closeBlock();

    // Agents working, and agents stopped on him while he was there.
    const blockedNow: Interval[] = [];
    for (const seg of derived.segments) {
      const from = Math.max(seg.start, bounds.start);
      const to = Math.min(seg.end, end);
      if (to <= from) continue;
      const featureId = derived.links.get(seg.sessionId);
      const p = project(featureId ? (projectOf.get(featureId) ?? null) : (derived.projectLinks.get(seg.sessionId) ?? null));
      if (seg.mode === 'working') {
        p.agentRunMs += to - from;
      } else if (seg.signalSince !== null) {
        for (const here of present) {
          const s = Math.max(from, here.start);
          const e = Math.min(to, here.end);
          if (e <= s) continue;
          row.blockedMs += e - s;
          p.blockedMs += e - s;
          blockedNow.push({ start: s, end: e });
        }
      }
    }
    peak = Math.max(peak, mostAtOnce(blockedNow));

    for (const wait of handBacks(derived.segments)) {
      if (wait.since < bounds.start || wait.since >= end) continue;
      waits += 1;
      if (wait.answered) latencies.push(wait.end - wait.since);
    }
    byDay.push(row);
  });

  // Finished features and how long each took.
  const first = dayBounds[0]?.start ?? 0;
  const last = dayBounds[dayBounds.length - 1]?.end ?? 0;
  const doneAt = new Map<string, number>();
  const startedAt = new Map<string, number>();
  const leftIdeaAt = new Map<string, number>();
  const lastMove = new Map<string, number>();
  for (const c of inputs.stageChanges) {
    const t = toMs(c.changed_at);
    if (!c.feature_id || !Number.isFinite(t) || t > now) continue;
    lastMove.set(c.feature_id, Math.max(t, lastMove.get(c.feature_id) ?? 0));
    if (c.to_stage === 'orchestrating' && !startedAt.has(c.feature_id)) startedAt.set(c.feature_id, t);
    if (c.to_stage && c.to_stage !== 'idea' && !leftIdeaAt.has(c.feature_id)) leftIdeaAt.set(c.feature_id, t);
    if (c.to_stage === 'done' && t >= first && t < last) doneAt.set(c.feature_id, Math.max(t, doneAt.get(c.feature_id) ?? 0));
  }
  const cycles: number[] = [];
  for (const [featureId, t] of doneAt) {
    const i = dayBounds.findIndex((b) => t >= b.start && t < b.end);
    if (i >= 0) byDay[i].finished += 1;
    const start = startedAt.get(featureId) ?? leftIdeaAt.get(featureId);
    if (start !== undefined && start < t) cycles.push(t - start);
  }

  const quietFor = minutes((options.stalledDays ?? 7) * 24 * 60);
  const until = Math.min(last, now);
  const stalled = inputs.features
    .filter((f) => IN_PROGRESS.has(f.stage ?? ''))
    .map((f) => {
      const seen = Math.max(lastTracked.get(f.id) ?? 0, lastMove.get(f.id) ?? 0, toMs(f.stage_changed_at) || 0);
      return { featureId: f.id, quietMs: until - seen };
    })
    .filter((s) => s.quietMs >= quietFor && s.quietMs < until)
    .sort((a, b) => b.quietMs - a.quietMs || a.featureId.localeCompare(b.featureId));

  const sum = (pick: (d: DayInsight) => number) => byDay.reduce((n, d) => n + pick(d), 0);
  const trackedMs = sum((d) => d.trackedMs);
  const attentionMs = sum((d) => d.attentionMs);
  const agentRunMs = [...projects.values()].reduce((n, p) => n + p.agentRunMs, 0);
  latencies.sort((a, b) => a - b);
  cycles.sort((a, b) => a - b);

  return {
    byDay,
    trackedMs,
    attentionMs,
    blocked: {
      totalMs: sum((d) => d.blockedMs),
      waits,
      answered: latencies.length,
      medianMs: percentile(latencies, 0.5),
      p90Ms: percentile(latencies, 0.9),
      peak,
    },
    agentRunMs,
    leverage: attentionMs > 0 ? agentRunMs / attentionMs : null,
    switching: {
      switches,
      perTrackedHour: trackedMs > 0 ? switches / (trackedMs / minutes(60)) : null,
      focusBlocks,
      longestBlockMs,
    },
    projects: [...projects.values()]
      .filter((p) => p.attentionMs > 0 || p.blockedMs > 0 || p.agentRunMs > 0)
      .sort(
        (a, b) =>
          b.attentionMs - a.attentionMs || b.agentRunMs - a.agentRunMs || (a.projectId ?? '').localeCompare(b.projectId ?? ''),
      ),
    flow: {
      finished: doneAt.size,
      cycles: cycles.length,
      cycleMedianMs: percentile(cycles, 0.5),
      cycleP80Ms: percentile(cycles, 0.8),
      stalled,
    },
  };
}

/**
 * Each time an agent stopped and signalled him: from the signal until the session's
 * next event that set it working again (`answered`), or until the session went quiet.
 */
function handBacks(segments: readonly Segment[]): { since: number; end: number; answered: boolean }[] {
  const bySession = new Map<string, Segment[]>();
  for (const seg of segments) {
    const session = seg.sessionId.split('#')[0];
    const list = bySession.get(session) ?? [];
    list.push(seg);
    bySession.set(session, list);
  }
  const out: { since: number; end: number; answered: boolean }[] = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.start - b.start);
    let open: { since: number; end: number } | null = null;
    for (const seg of list) {
      const signalled = seg.mode === 'idle' && seg.signalSince !== null;
      if (open && signalled && seg.signalSince === open.since && seg.start === open.end) {
        open.end = seg.end;
        continue;
      }
      if (open) out.push({ ...open, answered: seg.mode === 'working' && seg.start === open.end });
      open = signalled ? { since: seg.signalSince as number, end: seg.end } : null;
    }
    if (open) out.push({ ...open, answered: false });
  }
  return out;
}

/** The most intervals covering one instant. */
function mostAtOnce(intervals: readonly Interval[]): number {
  const edges = intervals.flatMap((i) => [
    { at: i.start, step: 1 },
    { at: i.end, step: -1 },
  ]);
  edges.sort((a, b) => a.at - b.at || a.step - b.step);
  let open = 0;
  let most = 0;
  for (const e of edges) {
    open += e.step;
    most = Math.max(most, open);
  }
  return most;
}

/** Nearest-rank percentile of an ascending list, or null when it is empty. */
function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
