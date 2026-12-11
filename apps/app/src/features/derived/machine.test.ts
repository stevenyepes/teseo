import { describe, expect, it } from '@jest/globals';

import { machineLabel, machineLabels } from './machine';

describe('machineLabel', () => {
  it('shows the short hostname', () => {
    expect(machineLabel({ machine: 'STVCloudCachy' })).toBe('STVCloudCachy');
    expect(machineLabel({ machine: 'Stevens-MacBook-Pro.local' })).toBe('Stevens-MacBook-Pro');
    expect(machineLabel({ machine: 'vdi-042.corp.example.com' })).toBe('vdi-042');
    expect(machineLabel({ machine: '  ' })).toBeNull();
    expect(machineLabel({ machine: null })).toBeNull();
  });

  it('lists distinct machines', () => {
    expect(machineLabels([{ machine: 'b.local' }, { machine: 'a' }, { machine: 'b' }, {}])).toEqual(['a', 'b']);
  });
});
