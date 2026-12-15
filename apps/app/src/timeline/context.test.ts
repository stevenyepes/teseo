import { describe, expect, it } from '@jest/globals';

import { deriveAgentRuns } from './agents';
import { contextFor, createDerivationContext } from './context';
import { deriveDay, type TimelineInputs } from './deriveTimeline';
import { linkWork } from './linkSessions';
import { addDays, daySlots } from './metrics';
import { derivePullRequests } from './pullRequests';
import { localDayBounds } from './time';
import type { EventRow, FeatureRow } from './types';

// Fixtures are in Bogota wall-clock time (UTC-5, no DST).
const TZ = 'America/Bogota';
const DAY = '2026-12-07';
const REPO = '/Users/steven/Projects/teseo';
const OPTIONS = { timeZone: TZ, now: '2027-01-01T00:00:00Z' };
const MARGIN = 180 * 60_000;

function at(clock: string, day = DAY): string {
  return new Date(`${day}T${clock}:00-05:00`).toISOString();
}

const f1: FeatureRow = {
  id: 'f1',
  project_id: 'p1',
  slug: null,
  stage: 'orchestrating',
  repo_path: REPO,
  branch: 'feat/one',
  stage_changed_at: at('08:00'),
};

let n = 0;
function session(id: string, steps: [string, string][], day = DAY): EventRow[] {
  return steps.map(([clock, kind]) => ({
    id: `e${++n}`,
    kind,
    session_id: id,
    repo_path: REPO,
    branch: 'feat/one',
    occurred_at: at(clock, day),
  }));
}

// Events out of time order across sessions and days, as rows can arrive.
const events = [
  ...session('s2', [
    ['22:30', 'prompt_submitted'],
    ['23:50', 'agent_stopped'],
  ]),
  ...session('s1', [
    ['09:00', 'prompt_submitted'],
    ['09:30', 'agent_stopped'],
    ['09:40', 'prompt_submitted'],
    ['10:30', 'session_end'],
  ]),
  ...session('s3', [['00:20', 'prompt_submitted']], addDays(DAY, 1)),
  { id: 'bad', kind: 'prompt_submitted', session_id: 's4', repo_path: REPO, branch: 'feat/one', occurred_at: 'nope' },
];
const inputs: TimelineInputs = {
  events,
  features: [f1],
  stageChanges: [{ feature_id: 'f1', from_stage: 'idea', to_stage: 'orchestrating', changed_at: at('08:59') }],
  testingSessions: [{ id: 't1', feature_id: 'f1', started_at: at('10:00'), ended_at: null }],
  overrides: [],
};

/** A day's inputs as each module windows them: the day plus 180 minutes either side. */
function windowed(day: string): TimelineInputs {
  const { start, end } = localDayBounds(day, TZ);
  return {
    ...inputs,
    events: events.filter((e) => {
      const t = Date.parse(e.occurred_at ?? '');
      return t >= start - MARGIN && t < end + MARGIN;
    }),
  };
}

describe('createDerivationContext', () => {
  it('derives each day as deriveDay does from the day and its margin, once', () => {
    const ctx = createDerivationContext(inputs);
    for (const day of [addDays(DAY, -1), DAY, addDays(DAY, 1)]) {
      expect(ctx.day(day, OPTIONS)).toEqual(deriveDay(day, windowed(day), OPTIONS));
      expect(ctx.slots(day, OPTIONS)).toEqual(daySlots(day, windowed(day), OPTIONS));
    }
    expect(ctx.day(DAY, OPTIONS)).toBe(ctx.day(DAY, { ...OPTIONS, now: new Date(OPTIONS.now) }));
    expect(ctx.slots(DAY, OPTIONS)).toBe(ctx.slots(DAY, OPTIONS));
  });

  it('keys days by every option deriveDay and daySlots read', () => {
    const ctx = createDerivationContext(inputs);
    const base = ctx.day(DAY, OPTIONS);
    expect(ctx.day(DAY, { ...OPTIONS, awayThresholdMinutes: 5 })).not.toBe(base);
    expect(ctx.day(DAY, { ...OPTIONS, awayThresholdMinutes: 5 })).toEqual(
      deriveDay(DAY, windowed(DAY), { ...OPTIONS, awayThresholdMinutes: 5 }),
    );
    expect(ctx.day(DAY, { ...OPTIONS, now: at('09:35') })).toEqual(deriveDay(DAY, windowed(DAY), { ...OPTIONS, now: at('09:35') }));
    expect(ctx.slots(DAY, { ...OPTIONS, missedSignalGraceMinutes: 0 })).toEqual(
      daySlots(DAY, windowed(DAY), { ...OPTIONS, missedSignalGraceMinutes: 0 }),
    );
  });

  it('does not keep days derived against the clock', () => {
    const ctx = createDerivationContext(inputs);
    const options = { timeZone: TZ };
    expect(ctx.day(DAY, options)).not.toBe(ctx.day(DAY, options));
    expect(ctx.day(DAY, options)).toEqual(deriveDay(DAY, windowed(DAY), options));
  });

  it('windows events in their input order and leaves out times that do not parse', () => {
    const ctx = createDerivationContext(inputs);
    const { start, end } = localDayBounds(DAY, TZ);
    expect(ctx.eventsBetween(start - MARGIN, end + MARGIN)).toEqual(windowed(DAY).events);
    expect(ctx.eventsBetween(start, start)).toEqual([]);
  });

  it('answers the whole-input derivations as the plain functions do', () => {
    const ctx = createDerivationContext(inputs);
    const now = OPTIONS.now;
    expect(ctx.agentRuns(now)).toEqual(deriveAgentRuns(inputs, now));
    expect(ctx.agentRuns(now)).toBe(ctx.agentRuns(now));
    expect(ctx.pullRequests(now)).toEqual(derivePullRequests(inputs, now));
    expect(ctx.links()).toEqual(linkWork(events, inputs.features, inputs.overrides));
  });

  it('is only reused for the inputs it was made for', () => {
    const ctx = createDerivationContext(inputs);
    expect(contextFor(inputs, ctx)).toBe(ctx);
    const other = { ...inputs, events: [] };
    expect(contextFor(other, ctx)).not.toBe(ctx);
    expect(contextFor(other, ctx).inputs).toBe(other);
    expect(contextFor(inputs).inputs).toBe(inputs);
  });
});
