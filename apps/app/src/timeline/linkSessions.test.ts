import { describe, expect, it } from '@jest/globals';

import { linkSessions, linkWork } from './linkSessions';
import type { EventRow, FeatureBranchRow, FeatureRow, OverrideRow, ProjectRow } from './types';

const REPO = '/Users/me/Projects/teseo';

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
    events: [event('s', 'main', T, '/Users/me/Projects/orfeo')],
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

// v2 rules (docs/TASKS-v2.md, V2.3): repo keys, feature_branches, unassigned branches, pieces.

const KEY = 'github.com/stevenyepes/teseo';
const v2Projects: ProjectRow[] = [
  { id: 'p-teseo', repo_name: 'teseo', repo_key: KEY, default_branch: 'trunk' },
  { id: 'p-orfeo', repo_name: 'orfeo', repo_key: null, default_branch: null },
];

function v2(session: string, branch: string | null, at: string, fields: Partial<EventRow> = {}): EventRow {
  return { ...event(session, branch, at), repo_key: KEY, ...fields };
}

function branchLink(featureId: string, branch: string, projectId = 'p-teseo', createdAt = T): FeatureBranchRow {
  return {
    feature_id: featureId,
    project_id: projectId,
    branch,
    created_at: createdAt,
  };
}

const at = (clock: string) => `2026-12-10T${clock}:00.000Z`;

describe('linkWork', () => {
  const sync = feature('f-sync', { slug: null });
  const link = (
    events: EventRow[],
    features: FeatureRow[],
    featureBranches: FeatureBranchRow[] = [],
    overrides: OverrideRow[] = [],
  ) => linkWork(events, features, overrides, v2Projects, featureBranches);

  it('links a branch through feature_branches in the project of the repo key', () => {
    const { features, projects } = link([v2('s', 'fix/sync-race', T)], [sync], [branchLink('f-sync', 'fix/sync-race')]);
    expect(features.get('s')).toBe('f-sync');
    expect(projects.get('s')).toBe('p-teseo');
  });

  it('ignores feature_branches of another project or of a missing feature', () => {
    const { features } = link(
      [v2('s', 'fix/sync-race', T)],
      [sync],
      [branchLink('f-sync', 'fix/sync-race', 'p-orfeo'), branchLink('f-gone', 'fix/sync-race')],
    );
    expect(features.get('s')).toBeNull();
  });

  it('a teseo start link beats feature_branches, which beats a slug match', () => {
    const started = feature('f-started', {
      repo_path: REPO,
      branch: 'feat/idea-inbox',
    });
    const both = [inbox, sync];
    expect(
      link([v2('s', 'feat/idea-inbox', T)], both, [branchLink('f-sync', 'feat/idea-inbox')]).features.get('s'),
    ).toBe('f-sync');
    expect(
      link([v2('s', 'feat/idea-inbox', T)], [...both, started], [branchLink('f-sync', 'feat/idea-inbox')]).features.get(
        's',
      ),
    ).toBe('f-started');
  });

  it('an override beats a feature_branches link', () => {
    const { features } = link(
      [v2('s', 'fix/sync-race', T)],
      [sync, inbox],
      [branchLink('f-sync', 'fix/sync-race')],
      [reassign('s', 'f-inbox', '2026-12-10T20:00:00.000Z')],
    );
    expect(features.get('s')).toBe('f-inbox');
  });

  it.each(['main', 'master', 'develop', 'release/1.2', 'trunk'])(
    'sessions on %s stay Unassigned in their project',
    (branch) => {
      const { features, projects } = link(
        [v2('s', branch, T)],
        [
          feature('f-main', { slug: 'main' }),
          feature('f-release', { slug: 'release' }),
          feature('f-trunk', { slug: 'trunk' }),
        ],
        [branchLink('f-main', branch)],
      );
      expect(features.get('s')).toBeNull();
      expect(projects.get('s')).toBe('p-teseo');
    },
  );

  it('detached HEAD stays Unassigned in its project', () => {
    const { features, projects } = link([v2('s', null, T)], [sync], [branchLink('f-sync', 'HEAD')]);
    expect(features.get('s')).toBeNull();
    expect(projects.get('s')).toBe('p-teseo');
  });

  it('a teseo start link on main still wins', () => {
    const started = feature('f-started', { repo_path: REPO, branch: 'main' });
    expect(link([v2('s', 'main', T)], [started]).features.get('s')).toBe('f-started');
  });

  it('falls back to the repo folder for v1 rows and projects without a repo key', () => {
    const orfeo = link([event('s', 'main', T, '/Users/me/Projects/orfeo')], []);
    expect(orfeo.projects.get('s')).toBe('p-orfeo');
    // A project with a repo key is found by key only, not by its folder name.
    const v1Row = link([event('s', 'main', T)], []);
    expect(v1Row.projects.get('s')).toBeNull();
  });

  it('a repo key no project has yet gives no project', () => {
    const { projects } = link(
      [
        v2('s', 'main', T, {
          repo_key: 'github.com/someone/else',
          repo_path: '/tmp/else',
        }),
      ],
      [],
    );
    expect(projects.get('s')).toBeNull();
  });

  it('outside git there is no project', () => {
    const { features, projects } = link([event('s', null, T, '/Users/me/Downloads')], []);
    expect(features.get('s')).toBeNull();
    expect(projects.get('s')).toBeNull();
  });

  it('the project follows the linked feature', () => {
    const { projects } = link(
      [v2('s', 'fix/sync-race', T)],
      [feature('f-x', { project_id: 'p-orfeo' })],
      [],
      [reassign('s', 'f-x', '2026-12-10T20:00:00.000Z')],
    );
    expect(projects.get('s')).toBe('p-orfeo');
  });

  it('slug matches prefer the project of the repo key', () => {
    const { features } = link(
      [v2('s', 'feat/api', T)],
      [
        feature('f-orfeo-api', {
          slug: 'api',
          project_id: 'p-orfeo',
          stage_changed_at: '2026-12-09T00:00:00.000Z',
        }),
        api,
      ],
    );
    expect(features.get('s')).toBe('f-api');
  });

  describe('pieces', () => {
    const one = feature('f-one');
    const two = feature('f-two');
    const branches = [branchLink('f-one', 'feat/one'), branchLink('f-two', 'feat/two')];

    it('splits a session at a branch switch', () => {
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', 'feat/one', at('10:10'), { id: 'a2' }),
        v2('s', 'feat/two', at('10:20'), { id: 'b1' }),
        v2('s', 'feat/two', at('10:30'), { id: 'b2' }),
      ];
      const { features, keys } = link(events, [one, two], branches);
      expect([...features.entries()]).toEqual([
        ['s', 'f-one'],
        ['s#b1', 'f-two'],
      ]);
      expect(keys.get('a2')).toBe('s');
      expect(keys.get('b2')).toBe('s#b1');
    });

    it('switching back to a branch starts a new piece', () => {
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', 'main', at('10:10'), { id: 'm1' }),
        v2('s', 'feat/one', at('10:20'), { id: 'a2' }),
      ];
      expect([...link(events, [one], branches).features.entries()]).toEqual([
        ['s', 'f-one'],
        ['s#m1', null],
        ['s#a2', 'f-one'],
      ]);
    });

    it('events without repo or branch stay in the current piece', () => {
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', null, at('10:10'), {
          id: 'x',
          repo_path: null,
          repo_key: null,
        }),
      ];
      const { features, keys } = link(events, [one], branches);
      expect([...features.keys()]).toEqual(['s']);
      expect(keys.get('x')).toBe('s');
    });

    it('subagent events count toward the parent piece', () => {
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', 'feat/one', at('10:05'), {
          id: 'sub1',
          agent_id: 'agent-1',
          kind: 'agent_active',
        }),
        v2('s', null, at('10:06'), {
          id: 'sub2',
          agent_id: 'agent-1',
          repo_path: null,
          repo_key: null,
        }),
      ];
      const { features, keys } = link(events, [one], branches);
      expect([...features.keys()]).toEqual(['s']);
      expect(keys.get('sub1')).toBe('s');
      expect(keys.get('sub2')).toBe('s');
    });

    it('a subagent in its own worktree branch gets its own piece and does not split the parent', () => {
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', 'feat/two', at('10:05'), {
          id: 'w1',
          agent_id: 'agent-1',
          kind: 'agent_active',
        }),
        v2('s', 'feat/one', at('10:06'), { id: 'a2', kind: 'agent_active' }),
        v2('s', 'feat/two', at('10:07'), {
          id: 'w2',
          agent_id: 'agent-1',
          kind: 'agent_active',
        }),
      ];
      const { features, keys } = link(events, [one, two], branches);
      expect([...features.entries()]).toEqual([
        ['s', 'f-one'],
        ['s#w1', 'f-two'],
      ]);
      expect(keys.get('a2')).toBe('s');
      expect(keys.get('w2')).toBe('s#w1');
    });

    it('helper agents in their own worktrees stay in the piece of the session that started them', () => {
      const helper = (n: number) => `worktree-agent-a2ad66611349c88a${n}`;
      const events = [
        v2('s', 'feat/one', at('10:00'), { id: 'a1' }),
        v2('s', helper(1), at('10:05'), { id: 'h1', agent_id: 'agent-1', kind: 'agent_active' }),
        v2('s', helper(2), at('10:06'), { id: 'h2', agent_id: 'agent-2', kind: 'agent_active' }),
        v2('s', 'feat/one', at('10:07'), { id: 'a2', kind: 'agent_active' }),
      ];
      // A link an older CLI made for the helper's branch doesn't count.
      const old = [...branches, branchLink('f-two', helper(1))];
      const { features, keys } = link(events, [one, two], old);
      expect([...features.entries()]).toEqual([['s', 'f-one']]);
      expect([...keys.values()]).toEqual(['s', 's', 's', 's']);
    });

    it('a helper seen before its session takes the place the session reports next', () => {
      const events = [
        v2('s', 'worktree-agent-a2ad66611349c88af', at('10:00'), { id: 'h1', agent_id: 'agent-1' }),
        v2('s', 'feat/one', at('10:05'), { id: 'a1' }),
      ];
      const { features, keys } = link(events, [one], branches);
      expect([...features.entries()]).toEqual([['s', 'f-one']]);
      expect(keys.get('h1')).toBe('s');
    });

    it('an override on the whole session covers every piece, and one on a piece only that piece', () => {
      const events = [v2('s', 'feat/one', at('10:00'), { id: 'a1' }), v2('s', 'feat/two', at('10:20'), { id: 'b1' })];
      const whole = link(events, [one, two, inbox], branches, [reassign('s', 'f-inbox', '2026-12-10T20:00:00.000Z')]);
      expect([...whole.features.values()]).toEqual(['f-inbox', 'f-inbox']);
      const piece = link(events, [one, two, inbox], branches, [
        reassign('s', 'f-inbox', '2026-12-10T20:00:00.000Z'),
        reassign('s#b1', null, '2026-12-10T21:00:00.000Z'),
      ]);
      expect([...piece.features.entries()]).toEqual([
        ['s', 'f-inbox'],
        ['s#b1', null],
      ]);
    });
  });

  it('linkSessions passes feature_branches through', () => {
    const links = linkSessions([v2('s', 'fix/sync-race', T)], [sync], [], v2Projects, [
      branchLink('f-sync', 'fix/sync-race'),
    ]);
    expect(links.get('s')).toBe('f-sync');
  });
});
