import { describe, expect, it } from '@jest/globals';

import { linkSessions } from './linkSessions';
import type { EventRow, FeatureRow, OverrideRow, ProjectRow } from './types';

const REPO = '/Users/steven/Projects/teseo';

function feature(id: string, fields: Partial<FeatureRow> = {}): FeatureRow {
  return {
    id,
    project_id: 'p-teseo',
    slug: null,
    stage: 'orchestrating',
    repo_path: null,
    branch: null,
    stage_changed_at: '2026-12-01T10:00:00.000Z',
    ...fields,
  };
}

let nextEvent = 0;
function event(session: string, branch: string | null, at: string, repo: string | null = REPO): EventRow {
  nextEvent += 1;
  return {
    id: `e${nextEvent}`,
    kind: 'prompt_submitted',
    session_id: session,
    repo_path: repo,
    branch,
    occurred_at: at,
  };
}

function reassign(session: string, featureId: string | null, createdAt: string): OverrideRow {
  return {
    id: `o-${session}-${createdAt}`,
    kind: 'reassign_session',
    session_id: session,
    feature_id: featureId,
    state: null,
    starts_at: null,
    ends_at: null,
    created_at: createdAt,
  };
}

const T = '2026-12-10T15:00:00.000Z';

const started = feature('f-started', { repo_path: REPO, branch: 'main', slug: 'board' });
const inbox = feature('f-inbox', { slug: 'idea-inbox' });
const api = feature('f-api', { slug: 'api' });

type Case = {
  name: string;
  events: EventRow[];
  features: FeatureRow[];
  overrides?: OverrideRow[];
  projects?: ProjectRow[];
  expected: string | null;
};

const cases: Case[] = [
  {
    name: 'rule 1: repo and branch match a teseo start link',
    events: [event('s', 'main', T)],
    features: [started, inbox],
    expected: 'f-started',
  },
  {
    name: 'rule 1: trailing slash on the repo path still matches',
    events: [event('s', 'main', T, `${REPO}/`)],
    features: [started],
    expected: 'f-started',
  },
  {
    name: 'rule 1: same branch in another repo does not match',
    events: [event('s', 'main', T, '/Users/steven/Projects/orfeo')],
    features: [started],
    expected: null,
  },
  {
    name: 'rule 1 beats rule 2 when the linked branch also contains another slug',
    events: [event('s', 'feat/idea-inbox', T)],
    features: [inbox, feature('f-linked', { repo_path: REPO, branch: 'feat/idea-inbox' })],
    expected: 'f-linked',
  },
  {
    name: 'rule 2: branch contains a feature slug',
    events: [event('s', 'feat/idea-inbox', T)],
    features: [started, inbox],
    expected: 'f-inbox',
  },
  {
    name: 'rule 2: slug match ignores case',
    events: [event('s', 'feat/Idea-Inbox', T)],
    features: [inbox],
    expected: 'f-inbox',
  },
  {
    name: 'rule 2: slug must be a whole word, not part of one',
    events: [event('s', 'fix/rapid-sync', T)],
    features: [api],
    expected: null,
  },
  {
    name: 'rule 2: the longest matching slug wins',
    events: [event('s', 'feat/idea-inbox', T)],
    features: [feature('f-inbox-short', { slug: 'inbox' }), inbox],
    expected: 'f-inbox',
  },
  {
    name: 'rule 2: equal slugs prefer the project of the repo folder',
    events: [event('s', 'feat/api', T)],
    features: [feature('f-orfeo-api', { slug: 'api', project_id: 'p-orfeo' }), api],
    projects: [
      { id: 'p-teseo', repo_name: 'teseo' },
      { id: 'p-orfeo', repo_name: 'orfeo' },
    ],
    expected: 'f-api',
  },
  {
    name: 'rule 2: equal slugs without project info go to the latest stage change',
    events: [event('s', 'feat/api', T)],
    features: [api, feature('f-api-newer', { slug: 'api', stage_changed_at: '2026-12-09T10:00:00.000Z' })],
    expected: 'f-api-newer',
  },
  {
    name: 'rule 3: nothing matches, so Unassigned',
    events: [event('s', 'chore/deps', T)],
    features: [started, inbox],
    expected: null,
  },
  {
    name: 'rule 3: no branch or repo reported',
    events: [event('s', null, T, null)],
    features: [started, inbox],
    expected: null,
  },
  {
    name: 'a teseo start link on an older branch beats a slug on the newest one',
    events: [event('s', 'main', '2026-12-10T14:00:00.000Z'), event('s', 'feat/idea-inbox', T)],
    features: [feature('f-main', { repo_path: REPO, branch: 'main' }), inbox],
    expected: 'f-main',
  },
  {
    name: 'a session that changed branch falls back to an older branch',
    events: [event('s', 'feat/idea-inbox', '2026-12-10T14:00:00.000Z'), event('s', 'chore/deps', T)],
    features: [inbox],
    expected: 'f-inbox',
  },
  {
    name: 'override: reassign_session wins over rule 1',
    events: [event('s', 'main', T)],
    features: [started, inbox],
    overrides: [reassign('s', 'f-inbox', '2026-12-10T20:00:00.000Z')],
    expected: 'f-inbox',
  },
  {
    name: 'override: the latest reassignment wins',
    events: [event('s', 'main', T)],
    features: [started, inbox, api],
    overrides: [
      reassign('s', 'f-api', '2026-12-10T21:00:00.000Z'),
      reassign('s', 'f-inbox', '2026-12-10T20:00:00.000Z'),
    ],
    expected: 'f-api',
  },
  {
    name: 'override: reassigning to no feature makes it Unassigned',
    events: [event('s', 'feat/idea-inbox', T)],
    features: [inbox],
    overrides: [reassign('s', null, '2026-12-10T20:00:00.000Z')],
    expected: null,
  },
  {
    name: 'override for another session changes nothing',
    events: [event('s', 'feat/idea-inbox', T)],
    features: [inbox, api],
    overrides: [reassign('other', 'f-api', '2026-12-10T20:00:00.000Z')],
    expected: 'f-inbox',
  },
];

describe('linkSessions', () => {
  it.each(cases)('$name', ({ events, features, overrides = [], projects = [], expected }) => {
    const links = linkSessions(events, features, overrides, projects);
    expect(links.get('s')).toBe(expected);
  });

  it('returns one entry per session, including Unassigned ones', () => {
    const links = linkSessions(
      [event('a', 'main', T), event('a', 'main', T), event('b', 'chore/x', T)],
      [started],
      [],
    );
    expect([...links.entries()].sort()).toEqual([
      ['a', 'f-started'],
      ['b', null],
    ]);
  });
});
