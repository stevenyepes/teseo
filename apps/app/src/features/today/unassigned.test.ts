import { describe, expect, it } from '@jest/globals';

import { unassignedLabel } from './unassigned';

const names: Record<string, string> = { p1: 'teseo', p2: 'orfeo', p3: 'leteo' };
const name = (id: string) => names[id] ?? null;

describe('unassignedLabel', () => {
  const sessions = [
    { sessionId: 's1', projectId: 'p1' },
    { sessionId: 's2', projectId: 'p2' },
    { sessionId: 's3', projectId: null },
    { sessionId: 's4', projectId: 'p3' },
    { sessionId: 's5', projectId: 'gone' },
  ];

  it('names the project of the stretch sessions', () => {
    expect(unassignedLabel({ sessionIds: ['s1'] }, sessions, name)).toBe('Unassigned in teseo');
    expect(unassignedLabel({ sessionIds: ['s1', 's3'] }, sessions, name)).toBe('Unassigned in teseo');
  });

  it('lists several projects', () => {
    expect(unassignedLabel({ sessionIds: ['s1', 's2'] }, sessions, name)).toBe('Unassigned in orfeo and teseo');
    expect(unassignedLabel({ sessionIds: ['s1', 's2', 's4'] }, sessions, name)).toBe(
      'Unassigned in leteo, orfeo and teseo',
    );
  });

  it('falls back to Unassigned outside known projects', () => {
    expect(unassignedLabel({ sessionIds: ['s3', 's5'] }, sessions, name)).toBe('Unassigned');
    expect(unassignedLabel({ sessionIds: [] }, sessions, name)).toBe('Unassigned');
  });
});
