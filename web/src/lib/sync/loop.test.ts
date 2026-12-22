import { describe, expect, it } from 'vitest';

import type { ClientSyncReport } from './client';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  POLL_MS,
  SyncLoop,
  WRITE_DEBOUNCE_MS,
  originLock,
  type SyncLoopDeps,
} from './loop';

/** A scheduler the test drives by hand: no sleeping, no wall clock. */
class FakeTimers {
  now = 0;
  private nextId = 1;
  pending = new Map<number, { at: number; fn: () => void; interval?: number }>();

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.pending.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown): void => {
    this.pending.delete(id as number);
  };
  setInterval = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.pending.set(id, { at: this.now + ms, fn, interval: ms });
    return id;
  };
  clearInterval = (id: unknown): void => {
    this.pending.delete(id as number);
  };

  /** Advances time, firing everything due, in order. */
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; interval?: number }] | undefined;
      for (const entry of this.pending) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      const [id, timer] = next;
      this.now = timer.at;
      if (timer.interval) timer.at = this.now + timer.interval;
      else this.pending.delete(id);
      timer.fn();
    }
    this.now = target;
  }
}

const ok = (): ClientSyncReport => ({
  pushed: 0,
  pulled: 0,
  conflicts: 0,
  failed: 0,
  resynced: false,
});

interface Harness {
  loop: SyncLoop;
  timers: FakeTimers;
  runs: number[];
  reports: ClientSyncReport[];
  failures: number;
  busy: number;
  /** Flip to make the next sync fail like a dropped connection. */
  fail: boolean;
}

function harness(overrides: Partial<SyncLoopDeps> = {}): Harness {
  const timers = new FakeTimers();
  const h: Harness = {
    loop: undefined as unknown as SyncLoop,
    timers,
    runs: [],
    reports: [],
    failures: 0,
    busy: 0,
    fail: false,
  };
  h.loop = new SyncLoop({
    sync: async () => {
      h.runs.push(timers.now);
      if (h.fail) throw new TypeError('offline');
      return ok();
    },
    acquire: async (run) => run(),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    random: () => 0.5,
    onReport: (report) => h.reports.push(report),
    onFailure: () => {
      h.failures++;
    },
    onBusy: () => {
      h.busy++;
    },
    ...overrides,
  });
  return h;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('the sync triggers', () => {
  it('happy: online, becoming visible and a write each run a sync', async () => {
    const h = harness();
    h.loop.start(true);
    await h.loop.now();
    expect(h.runs).toHaveLength(1);
    h.loop.online();
    await flush();
    expect(h.runs).toHaveLength(2);
    h.loop.setVisible(false);
    h.loop.setVisible(true);
    await flush();
    expect(h.runs).toHaveLength(3);
    h.loop.wrote();
    h.timers.advance(WRITE_DEBOUNCE_MS - 1);
    await flush();
    expect(h.runs).toHaveLength(3);
    h.timers.advance(1);
    await flush();
    expect(h.runs).toHaveLength(4);
  });

  it('happy: a burst of writes is one debounced sync', async () => {
    const h = harness();
    h.loop.start(true);
    h.loop.wrote();
    h.timers.advance(200);
    h.loop.wrote();
    h.timers.advance(200);
    h.loop.wrote();
    h.timers.advance(WRITE_DEBOUNCE_MS);
    await flush();
    expect(h.runs).toHaveLength(1);
  });

  it('happy: a manual sync drops the pending write debounce so the write is not sent twice', async () => {
    const h = harness();
    h.loop.start(true);
    h.loop.wrote();
    await h.loop.now();
    h.timers.advance(WRITE_DEBOUNCE_MS * 2);
    await flush();
    expect(h.runs).toHaveLength(1);
  });

  it('happy: polls every 30 s while visible and stops when hidden', async () => {
    const h = harness();
    h.loop.start(true);
    h.timers.advance(POLL_MS);
    await flush();
    expect(h.runs).toHaveLength(1);
    h.timers.advance(POLL_MS);
    await flush();
    expect(h.runs).toHaveLength(2);
    h.loop.setVisible(false);
    h.timers.advance(POLL_MS * 3);
    await flush();
    expect(h.runs).toHaveLength(2);
  });

  it('bad: a trigger while a sync is in flight queues exactly one more pass', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      sync: async () => {
        h.runs.push(h.timers.now);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return ok();
      },
    });
    h.loop.start(true);
    const first = h.loop.now();
    h.loop.wrote();
    h.timers.advance(WRITE_DEBOUNCE_MS);
    h.loop.wrote();
    h.timers.advance(WRITE_DEBOUNCE_MS);
    release?.();
    await first;
    await flush();
    release?.();
    await flush();
    expect(h.runs).toHaveLength(2);
  });

  it('sad: another tab holding the origin lock skips the pass without backing off', async () => {
    const h = harness({ acquire: async () => null });
    h.loop.start(true);
    await h.loop.now();
    expect(h.runs).toHaveLength(0);
    expect(h.busy).toBe(1);
    expect(h.failures).toBe(0);
    h.timers.advance(POLL_MS * 2);
    expect(h.runs).toHaveLength(0);
  });
});

describe('backoff on network failure', () => {
  it('sad: retries 2 s, 4 s, 8 s and so on, capped at 60 s, then resets after a success', async () => {
    const h = harness({ random: () => 0.5 }); // jitter factor 0.9
    h.fail = true;
    h.loop.start(false);
    await h.loop.now();
    expect(h.failures).toBe(1);
    const expected = [
      BACKOFF_BASE_MS,
      BACKOFF_BASE_MS * 2,
      BACKOFF_BASE_MS * 4,
      BACKOFF_BASE_MS * 8,
      BACKOFF_BASE_MS * 16,
      BACKOFF_CAP_MS,
      BACKOFF_CAP_MS,
    ].map((ms) => Math.round(Math.min(ms, BACKOFF_CAP_MS) * 0.9));
    for (let i = 0; i < expected.length; i++) {
      const before = h.runs[h.runs.length - 1];
      h.timers.advance(expected[i] - 1);
      await flush();
      expect(h.runs, `attempt ${i} fired early`).toHaveLength(i + 1);
      h.timers.advance(1);
      await flush();
      expect(h.runs, `attempt ${i} did not fire`).toHaveLength(i + 2);
      expect(h.runs[h.runs.length - 1] - before, `attempt ${i} delay`).toBe(expected[i]);
    }
    expect(h.failures).toBe(1 + expected.length);
    h.fail = false;
    h.timers.advance(expected[expected.length - 1]);
    await flush();
    expect(h.reports).toHaveLength(1);
    // After a success the next failure starts over at the base delay.
    h.fail = true;
    h.loop.online();
    await flush();
    const before = h.runs[h.runs.length - 1];
    h.timers.advance(Math.round(BACKOFF_BASE_MS * 0.9));
    await flush();
    expect(h.runs[h.runs.length - 1] - before).toBe(Math.round(BACKOFF_BASE_MS * 0.9));
  });

  it('happy: the online event retries at once and clears the pending retry', async () => {
    const h = harness();
    h.fail = true;
    h.loop.start(false);
    await h.loop.now();
    expect(h.runs).toHaveLength(1);
    h.fail = false;
    h.loop.online();
    await flush();
    expect(h.runs).toHaveLength(2);
    h.timers.advance(BACKOFF_CAP_MS);
    await flush();
    expect(h.runs).toHaveLength(2);
  });

  it('sad: stop() clears the poll and the retry timers', async () => {
    const h = harness();
    h.fail = true;
    h.loop.start(true);
    h.loop.setVisible(false);
    await h.loop.now();
    h.loop.stop();
    h.timers.advance(BACKOFF_CAP_MS * 4);
    await flush();
    expect(h.runs).toHaveLength(1);
  });
});

describe('the origin lock', () => {
  it('happy: runs the pass under the ink-sync lock when it is free', async () => {
    const requested: { name: string; ifAvailable: boolean }[] = [];
    const locks = {
      request: async (
        name: string,
        options: { ifAvailable?: boolean },
        fn: (lock: unknown) => Promise<unknown>,
      ) => {
        requested.push({ name, ifAvailable: options.ifAvailable === true });
        return fn({ name });
      },
    };
    const acquire = originLock(locks as unknown as LockManager);
    const result = await acquire(async () => 'ran');
    expect(result).toBe('ran');
    expect(requested).toEqual([{ name: 'ink-sync', ifAvailable: true }]);
  });

  it('bad: another tab holding the lock means this one skips the pass', async () => {
    const locks = {
      request: async (_name: string, _options: unknown, fn: (lock: unknown) => Promise<unknown>) =>
        fn(null),
    };
    const acquire = originLock(locks as unknown as LockManager);
    expect(await acquire(async () => 'ran')).toBeNull();
  });

  it('sad: a browser without Web Locks still syncs, directly', async () => {
    const acquire = originLock(undefined);
    expect(await acquire(async () => 'ran')).toBe('ran');
  });
});
