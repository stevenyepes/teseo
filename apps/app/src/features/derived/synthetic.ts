import { addDays, localDayBounds } from '@/timeline';

/**
 * T2.4 dev data: synthetic days to see Today and Week without real hooks. Every
 * row is labelled: the project is "Synthetic (dev)", features have slugs and
 * branches starting `synthetic-`, events come from machine `synthetic` with
 * session ids starting `synthetic-`. `clearSynthetic` removes exactly those rows.
 */
export const SYNTHETIC = {
  project: 'Synthetic (dev)',
  repoName: 'synthetic-repo',
  repoPath: '/synthetic/synthetic-repo',
  repoKey: 'local/synthetic-repo',
  machine: 'synthetic',
  /** V2.5: one auto-created feature per day, still named after its branch, worked on in a worktree. */
  autoBranch: (day: string) => `claude/synthetic-${day}-auto`,
  worktreePath: (day: string) => `/synthetic/synthetic-repo/.claude/worktrees/synthetic-${day}-auto`,
} as const;

export type SyntheticRows = {
  features: {
    id: string;
    title: string;
    slug: string;
    branch: string;
    stage: string;
    created_at: string;
    stage_changed_at: string;
  }[];
  stageChanges: { feature_id: string; from_stage: string | null; to_stage: string; changed_at: string }[];
  testingSessions: { feature_id: string; started_at: string; ended_at: string }[];
  events: { session_id: string; kind: string; branch: string; occurred_at: string }[];
};

const NAMES = ['Idea inbox', 'Focus report', 'Branch linker', 'Away detector'];

/**
 * One working day with `agents` features orchestrated in parallel (1 to 4): a
 * discovery morning, agent cycles before and after lunch, a stray Unassigned
 * session, then testing and Done for each feature. `id` makes feature ids.
 */
export function syntheticDay(
  day: string,
  agents: number,
  timeZone: string,
  id: (n: number) => string = (n) => `synthetic-${day}-${n}`,
): SyntheticRows {
  const base = localDayBounds(day, timeZone).start;
  const at = (minute: number) => new Date(base + Math.round(minute) * 60_000).toISOString();
  const clock = (h: number, m = 0) => h * 60 + m;
  const random = generator(day, agents);
  const rows: SyntheticRows = { features: [], stageChanges: [], testingSessions: [], events: [] };

  const features = Array.from({ length: agents }, (_, i) => {
    const slug = `synthetic-${day}-${i + 1}`;
    return { id: id(i), slug, branch: `${slug}`, title: `${NAMES[i % NAMES.length]} (synthetic ${day.slice(5)})` };
  });

  // Discovery on the first feature, then everything is orchestrated.
  features.forEach((f, i) => {
    rows.stageChanges.push({ feature_id: f.id, from_stage: null, to_stage: 'idea', changed_at: at(clock(8, 45)) });
    if (i === 0) {
      rows.stageChanges.push({ feature_id: f.id, from_stage: 'idea', to_stage: 'discovery', changed_at: at(clock(9)) });
    }
    rows.stageChanges.push({
      feature_id: f.id,
      from_stage: i === 0 ? 'discovery' : 'idea',
      to_stage: 'orchestrating',
      changed_at: at(clock(9, 50)),
    });
  });

  const lead = features[0];
  const session = (n: number, featureIndex: number) => `synthetic-${day}-s${n}-${featureIndex}`;
  const ev = (sessionId: string, branch: string, kind: string, minute: number) =>
    rows.events.push({ session_id: sessionId, kind, branch, occurred_at: at(minute) });

  // 09:00-09:50 discovery: short prompts with quick answers.
  const discovery = session(0, 0);
  ev(discovery, lead.branch, 'session_start', clock(9));
  for (let t = clock(9, 1); t < clock(9, 45); ) {
    ev(discovery, lead.branch, 'prompt_submitted', t);
    t += 4 + random() * 6;
    ev(discovery, lead.branch, 'agent_stopped', t);
    t += 1 + random() * 2;
  }

  // Agent cycles: the more agents, the longer each waits for an answer. Sessions stay
  // open over lunch, so the break shows as Away.
  const blocks: [number, number][] = [
    [clock(9, 55), clock(12)],
    [clock(13), clock(15)],
  ];
  blocks.forEach(([from, to], b) => {
    features.forEach((f, i) => {
      const s = session(1, i);
      let t = from + i * 3;
      if (b === 0) ev(s, f.branch, 'session_start', t);
      while (t < to - 10) {
        ev(s, f.branch, 'prompt_submitted', t);
        t += 8 + random() * 22;
        ev(s, f.branch, random() < 0.2 ? 'needs_input' : 'agent_stopped', Math.min(t, to));
        t += 1 + random() * 4 * agents;
      }
      if (b === blocks.length - 1) ev(s, f.branch, 'session_end', to);
    });
  });

  // A quick fix on main that no feature claims: Unassigned until assigned on Today.
  const stray = `synthetic-${day}-stray`;
  ev(stray, 'main', 'session_start', clock(11, 10));
  ev(stray, 'main', 'prompt_submitted', clock(11, 11));
  ev(stray, 'main', 'agent_stopped', clock(11, 24));
  ev(stray, 'main', 'session_end', clock(11, 30));

  // 15:00 on: test each feature in turn and finish it. The first bounces once with 2+ agents.
  let t = clock(15);
  features.forEach((f, i) => {
    rows.stageChanges.push({ feature_id: f.id, from_stage: 'orchestrating', to_stage: 'testing', changed_at: at(t) });
    const length = 12 + random() * 10;
    rows.testingSessions.push({ feature_id: f.id, started_at: at(t), ended_at: at(t + length) });
    t += length;
    if (i === 0 && agents > 1) {
      rows.stageChanges.push({ feature_id: f.id, from_stage: 'testing', to_stage: 'orchestrating', changed_at: at(t) });
      const fix = session(3, i);
      ev(fix, f.branch, 'session_start', t + 1);
      ev(fix, f.branch, 'prompt_submitted', t + 2);
      ev(fix, f.branch, 'agent_stopped', t + 14);
      ev(fix, f.branch, 'session_end', t + 16);
      t += 16;
      rows.stageChanges.push({ feature_id: f.id, from_stage: 'orchestrating', to_stage: 'testing', changed_at: at(t) });
      rows.testingSessions.push({ feature_id: f.id, started_at: at(t), ended_at: at(t + 10) });
      t += 10;
    }
    rows.stageChanges.push({ feature_id: f.id, from_stage: 'testing', to_stage: 'done', changed_at: at(t + 1) });
    t += 3;
  });

  rows.features = features.map((f) => {
    const last = rows.stageChanges.filter((c) => c.feature_id === f.id).at(-1);
    return { ...f, stage: last?.to_stage ?? 'idea', created_at: at(clock(8, 45)), stage_changed_at: last?.changed_at ?? at(0) };
  });
  return rows;
}

/** A synthetic week: Monday to Friday with 1, 2, 3, 1 and 2 features in parallel. */
export const SYNTHETIC_WEEK = [1, 2, 3, 1, 2];

export function syntheticWeekDays(weekStart: string): { day: string; agents: number }[] {
  return SYNTHETIC_WEEK.map((agents, i) => ({ day: addDays(weekStart, i), agents }));
}

/** Small seeded generator, so a day looks the same every time it is made. */
function generator(day: string, salt: number): () => number {
  let state = [...day].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, salt + 7);
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
