import { describe, expect, it } from '@jest/globals';

import type { TimelineInputs } from '@/timeline';
import type { EventRow, FeatureRow, StageChangeRow } from '@/timeline/types';

import { featureTotals, formatHours, formatLeadHours } from './totals';

// Bogota (UTC-5, no DST) so fixtures read like wall-clock days.
const TZ = 'America/Bogota';
const REPO = '/Users/steven/Projects/teseo';
const at = (day: string, clock: string) => new Date(`${day}T${clock}:00-05:00`).toISOString();

function feature(id: string, stage: string, branch: string): FeatureRow {
  return { id, project_id: 'p', slug: null, stage, repo_path: REPO, branch, stage_changed_at: null };
}

let n = 0;
function session(id: string, branch: string, day: string, steps: [string, string][]): EventRow[] {
  return steps.map(([clock, kind]) => ({
    id: `e${++n}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch,
    occurred_at: at(day, clock),
  }));
}

function change(day: string, clock: string, from: string | null, to: string): StageChangeRow {
  return { feature_id: 'f1', from_stage: from, to_stage: to, changed_at: at(day, clock) };
}

const changes = [
  change('2026-12-08', '08:00', null, 'idea'),
  change('2026-12-08', '08:30', 'idea', 'orchestrating'),
  change('2026-12-10', '13:55', 'orchestrating', 'testing'),
  change('2026-12-10', '14:10', 'testing', 'orchestrating'),
  change('2026-12-10', '14:20', 'orchestrating', 'testing'),
  change('2026-12-10', '14:50', 'testing', 'done'),
];

function inputs(stage: string): TimelineInputs {
  return {
    features: [feature('f1', stage, 'feat/one'), feature('f2', 'orchestrating', 'feat/two')],
    stageChanges: changes,
    events: [
      // Day one: 30 min waiting, then a stop answered 10 min later, then 20 min waiting.
      ...session('s1', 'feat/one', '2026-12-08', [
        ['09:00', 'prompt_submitted'],
        ['09:30', 'agent_stopped'],
        ['09:40', 'prompt_submitted'],
        ['10:00', 'agent_stopped'],
        ['10:01', 'session_end'],
      ]),
      // Another feature's session never counts for f1.
      ...session('s2', 'feat/two', '2026-12-09', [
        ['09:00', 'prompt_submitted'],
        ['11:00', 'agent_stopped'],
        ['11:01', 'session_end'],
      ]),
    ],
    testingSessions: [
      { id: 't1', feature_id: 'f1', started_at: at('2026-12-10', '14:00'), ended_at: at('2026-12-10', '14:10') },
      { id: 't2', feature_id: 'f1', started_at: at('2026-12-10', '14:20'), ended_at: at('2026-12-10', '14:50') },
    ],
    overrides: [],
  };
}

describe('featureTotals', () => {
  const now = at('2026-12-11', '12:00');

  it('sums each state attributed to the feature over its lifetime', () => {
    const totals = featureTotals('f1', inputs('done'), { now, timeZone: TZ });
    expect(totals).toMatchObject({
      waitingHours: 50 / 60,
      steeringHours: 11 / 60,
      testingHours: 40 / 60,
      discoveryHours: 0,
      focusHours: 40 / 60,
      // f2's 2-hour run never counts here.
      trackedHours: 101 / 60,
      // The 09:30 stop sat 10 min: 8 past the 2 min grace.
      missedSignalMinutes: 8,
      bounces: 1,
    });
  });

  it('counts calendar days from leaving Idea to Done, both ends included', () => {
    expect(featureTotals('f1', inputs('done'), { now, timeZone: TZ }).calendarDays).toBe(3);
  });

  it('runs calendar days to today while the feature is in flight', () => {
    const open = inputs('testing');
    open.stageChanges = changes.slice(0, -1);
    expect(featureTotals('f1', open, { now, timeZone: TZ }).calendarDays).toBe(4);
  });

  it('has no calendar days for an idea', () => {
    const idea = inputs('idea');
    idea.stageChanges = changes.slice(0, 1);
    expect(featureTotals('f1', idea, { now, timeZone: TZ }).calendarDays).toBeNull();
  });

  it('returns zeros for an unknown feature', () => {
    expect(featureTotals('nope', inputs('done'), { now, timeZone: TZ })).toMatchObject({
      waitingHours: 0,
      calendarDays: null,
    });
  });
});

describe('formatting', () => {
  it('formats minutes and lead hours', () => {
    expect(formatHours(0)).toBe('0 min');
    expect(formatHours(0.75)).toBe('45 min');
    expect(formatHours(2)).toBe('2 h');
    expect(formatHours(200 / 60)).toBe('3 h 20 min');
    expect(formatLeadHours(0)).toBe('0');
    expect(formatLeadHours(1.5)).toBe('1.5');
    expect(formatLeadHours(2)).toBe('2');
  });
});
