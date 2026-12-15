/**
 * App presence (I.7): while the app is in the foreground, keep one `presence_intervals`
 * row open and extend its `ended_at`. Pure logic plus timers; the hook supplies the
 * foreground signal and a writer that talks to PowerSync.
 */

/** How often an open row is extended while the app stays in the foreground. */
export const EXTEND_EVERY_MS = 60_000;
/** A foreground after a longer gap than this starts a new row instead of extending. */
export const NEW_ROW_AFTER_MS = 2 * 60_000;

export type OpenInterval = { id: string; startedAt: number; endedAt: number };

export type PresenceStep =
  | { kind: 'start'; startedAt: number }
  | { kind: 'extend'; id: string; endedAt: number };

/**
 * What a foreground at `now` does: extend the last row if it ended at most
 * `NEW_ROW_AFTER_MS` ago, otherwise start a new one.
 */
export function stepOnForeground(open: OpenInterval | null, now: number): PresenceStep {
  if (open && now - open.endedAt <= NEW_ROW_AFTER_MS && now >= open.startedAt) {
    return { kind: 'extend', id: open.id, endedAt: now };
  }
  return { kind: 'start', startedAt: now };
}

export type PresenceWriter = {
  /** Inserts a row with `started_at = ended_at = startedAt` and returns its id. */
  start(startedAt: string): Promise<string>;
  extend(id: string, endedAt: string): Promise<void>;
};

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Drives one user's app presence. Writes are serialised, so an extend never races
 * the insert of its own row. A failed write is dropped; the next one retries.
 */
export class PresenceTracker {
  private open: OpenInterval | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly writer: PresenceWriter,
    private readonly clock: () => number = Date.now,
  ) {}

  setForeground(foreground: boolean) {
    if (this.stopped) return;
    if (foreground) {
      if (this.timer) return;
      this.apply(stepOnForeground(this.open, this.clock()));
      this.timer = setInterval(() => this.extendOpen(), EXTEND_EVERY_MS);
    } else {
      if (!this.timer) return;
      clearInterval(this.timer);
      this.timer = null;
      this.extendOpen();
    }
  }

  /** Stops timers and further writes, for sign-out or unmount. Pending writes still finish. */
  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Resolves once every write queued so far has settled. */
  flush(): Promise<void> {
    return this.queue;
  }

  private extendOpen() {
    const now = this.clock();
    if (this.open) {
      this.apply({ kind: 'extend', id: this.open.id, endedAt: now });
    } else if (this.timer) {
      // The last insert failed while in the foreground: try again from now.
      this.apply({ kind: 'start', startedAt: now });
    }
  }

  private apply(step: PresenceStep) {
    if (step.kind === 'start') {
      // Placeholder until the insert answers, so ticks in between have something to extend.
      const pending: OpenInterval = { id: '', startedAt: step.startedAt, endedAt: step.startedAt };
      this.open = pending;
      this.enqueue(async () => {
        try {
          pending.id = await this.writer.start(iso(step.startedAt));
        } catch (error) {
          if (this.open === pending) this.open = null;
          throw error;
        }
      });
    } else {
      const open = this.open;
      if (!open) return;
      open.endedAt = step.endedAt;
      this.enqueue(async () => {
        if (open.id) await this.writer.extend(open.id, iso(open.endedAt));
      });
    }
  }

  private enqueue(write: () => Promise<void>) {
    this.queue = this.queue.then(write).catch((error: unknown) => {
      console.warn('presence: write failed', error);
    });
  }
}
