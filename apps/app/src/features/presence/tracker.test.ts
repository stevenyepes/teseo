import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  EXTEND_EVERY_MS,
  NEW_ROW_AFTER_MS,
  PresenceTracker,
  type PresenceWriter,
  stepOnForeground,
} from './tracker';

const T0 = Date.parse('2026-12-15T09:00:00.000Z');
const MIN = 60_000;

type Row = { id: string; started_at: string; ended_at: string };

function fakeWriter() {
  const rows: Row[] = [];
  const writer: PresenceWriter = {
    async start(startedAt) {
      const id = `row-${rows.length + 1}`;
      rows.push({ id, started_at: startedAt, ended_at: startedAt });
      return id;
    },
    async extend(id, endedAt) {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new Error(`no row ${id}`);
      row.ended_at = endedAt;
    },
  };
  return { rows, writer };
}

const at = (ms: number) => new Date(ms).toISOString();

describe('stepOnForeground', () => {
  it('starts a row when none is open', () => {
    expect(stepOnForeground(null, T0)).toEqual({ kind: 'start', startedAt: T0 });
  });

  it('extends the open row after a short gap', () => {
    const open = { id: 'a', startedAt: T0, endedAt: T0 + MIN };
    expect(stepOnForeground(open, T0 + MIN + NEW_ROW_AFTER_MS)).toEqual({
      kind: 'extend',
      id: 'a',
      endedAt: T0 + MIN + NEW_ROW_AFTER_MS,
    });
  });

  it('starts a new row after more than two minutes away', () => {
    const open = { id: 'a', startedAt: T0, endedAt: T0 + MIN };
    expect(stepOnForeground(open, T0 + MIN + NEW_ROW_AFTER_MS + 1)).toEqual({
      kind: 'start',
      startedAt: T0 + MIN + NEW_ROW_AFTER_MS + 1,
    });
  });

  it('starts a new row if the clock went backwards', () => {
    const open = { id: 'a', startedAt: T0, endedAt: T0 };
    expect(stepOnForeground(open, T0 - 1).kind).toBe('start');
  });
});

describe('PresenceTracker', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  async function advance(ms: number, tracker: PresenceTracker) {
    jest.advanceTimersByTime(ms);
    await tracker.flush();
  }

  it('opens one row in the foreground and extends it every minute', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(true);
    await tracker.flush();
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0), ended_at: at(T0) }]);

    await advance(EXTEND_EVERY_MS, tracker);
    expect(rows[0].ended_at).toBe(at(T0 + MIN));
    await advance(2 * EXTEND_EVERY_MS, tracker);
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0), ended_at: at(T0 + 3 * MIN) }]);
    tracker.stop();
  });

  it('extends on going to the background and stops ticking there', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(true);
    await advance(90_000, tracker);
    tracker.setForeground(false);
    await tracker.flush();
    expect(rows[0].ended_at).toBe(at(T0 + 90_000));

    await advance(10 * MIN, tracker);
    expect(rows[0].ended_at).toBe(at(T0 + 90_000));
  });

  it('keeps the same row after a short background', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(true);
    await advance(MIN, tracker);
    tracker.setForeground(false);
    await advance(2 * MIN, tracker);
    tracker.setForeground(true);
    await tracker.flush();
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0), ended_at: at(T0 + 3 * MIN) }]);
    tracker.stop();
  });

  it('starts a new row after more than two minutes in the background', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(true);
    await advance(MIN, tracker);
    tracker.setForeground(false);
    await advance(2 * MIN + 1, tracker);
    tracker.setForeground(true);
    await advance(MIN, tracker);
    expect(rows).toEqual([
      { id: 'row-1', started_at: at(T0), ended_at: at(T0 + MIN) },
      { id: 'row-2', started_at: at(T0 + 3 * MIN + 1), ended_at: at(T0 + 4 * MIN + 1) },
    ]);
    tracker.stop();
  });

  it('ignores repeated foreground and background signals', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(false);
    tracker.setForeground(true);
    tracker.setForeground(true);
    await advance(MIN, tracker);
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).toBe(at(T0 + MIN));
    tracker.stop();
  });

  it('writes nothing after stop', async () => {
    const { rows, writer } = fakeWriter();
    const tracker = new PresenceTracker(writer);
    tracker.setForeground(true);
    await tracker.flush();
    tracker.stop();
    await advance(5 * MIN, tracker);
    tracker.setForeground(false);
    tracker.setForeground(true);
    await tracker.flush();
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0), ended_at: at(T0) }]);
  });

  it('extends a row whose insert is still pending', async () => {
    const { rows, writer } = fakeWriter();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: PresenceWriter = {
      start: async (s) => {
        await gate;
        return writer.start(s);
      },
      extend: writer.extend,
    };
    const tracker = new PresenceTracker(slow);
    tracker.setForeground(true);
    jest.advanceTimersByTime(MIN);
    release();
    await tracker.flush();
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0), ended_at: at(T0 + MIN) }]);
    tracker.stop();
  });

  it('starts over when the insert failed', async () => {
    const { rows, writer } = fakeWriter();
    let fail = true;
    const flaky: PresenceWriter = {
      start: async (s) => {
        if (fail) throw new Error('offline');
        return writer.start(s);
      },
      extend: writer.extend,
    };
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const tracker = new PresenceTracker(flaky);
    tracker.setForeground(true);
    await tracker.flush();
    expect(rows).toEqual([]);

    fail = false;
    await advance(MIN, tracker);
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0 + MIN), ended_at: at(T0 + MIN) }]);
    await advance(MIN, tracker);
    expect(rows).toEqual([{ id: 'row-1', started_at: at(T0 + MIN), ended_at: at(T0 + 2 * MIN) }]);
    tracker.stop();
    warn.mockRestore();
  });
});
