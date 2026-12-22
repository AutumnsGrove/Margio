/**
 * The sync loop's triggers and pacing (S8a, docs/BUILD.md §5). DOM-free over injected timers, lock and
 * random, so Vitest drives it by hand with no sleeping and no wall clock.
 *
 * Triggers: startup and manual syncs from the session, `online`, `visibilitychange`→visible, a 30 s poll
 * while visible, and a 500 ms debounce after a local write. Network failures back off 2 s → 60 s (capped,
 * jittered) and reset on the first success. One flusher per origin: every pass runs under the Web Lock
 * `ink-sync` with `ifAvailable`, so a second tab skips instead of pushing the same outbox twice. Sync never
 * blocks editing: it runs beside the editor, not in front of it.
 */
import type { ClientSyncReport } from './client';

export const POLL_MS = 30_000;
export const WRITE_DEBOUNCE_MS = 500;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 60_000;
export const LOCK_NAME = 'ink-sync';

/** Opaque timer handle: the browser's number or Node's Timeout, whichever the host hands out. */
export type TimerId = unknown;

export interface SyncLoopDeps {
  /** One push-then-pull pass. Throwing means the network or the server failed. */
  sync: () => Promise<ClientSyncReport>;
  /** Runs the pass under the origin lock; resolves null when another tab holds it. */
  acquire: (run: () => Promise<ClientSyncReport>) => Promise<ClientSyncReport | null>;
  setTimeout: (fn: () => void, ms: number) => TimerId;
  clearTimeout: (id: TimerId) => void;
  setInterval: (fn: () => void, ms: number) => TimerId;
  clearInterval: (id: TimerId) => void;
  random: () => number;
  onStart?: () => void;
  onReport?: (report: ClientSyncReport) => void;
  onFailure?: (err: unknown) => void;
  onBusy?: () => void;
}

export class SyncLoop {
  private visible = false;
  private running = false;
  private again = false;
  private attempt = 0;
  private pollTimer: TimerId | null = null;
  private retryTimer: TimerId | null = null;
  private writeTimer: TimerId | null = null;

  constructor(private readonly deps: SyncLoopDeps) {}

  /** Starts the loop at the current visibility without syncing: the session runs the first pass itself. */
  start(visible: boolean): void {
    this.visible = visible;
    if (visible) this.startPoll();
  }

  /** A change of visibility: becoming visible syncs at once and starts the poll; hidden stops the poll. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) {
      this.startPoll();
      void this.run();
    } else {
      this.stopPoll();
    }
  }

  /** The connection came back: retry now and forget any pending backoff. */
  online(): void {
    this.cancelRetry();
    this.attempt = 0;
    void this.run();
  }

  /** A local write landed in the outbox: sync shortly, coalescing a burst of writes into one pass. */
  wrote(): void {
    if (this.writeTimer) this.deps.clearTimeout(this.writeTimer);
    this.writeTimer = this.deps.setTimeout(() => {
      this.writeTimer = null;
      void this.run();
    }, WRITE_DEBOUNCE_MS);
  }

  /** Manual sync: runs a pass now and resolves when it is done, dropping any pending write debounce. */
  async now(): Promise<void> {
    this.cancelRetry();
    if (this.writeTimer) {
      this.deps.clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    await this.run();
  }

  /** Stops every timer (teardown, tests). */
  stop(): void {
    this.stopPoll();
    this.cancelRetry();
    if (this.writeTimer) {
      this.deps.clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
  }

  private startPoll(): void {
    if (this.pollTimer) return;
    this.pollTimer = this.deps.setInterval(() => void this.run(), POLL_MS);
  }

  private stopPoll(): void {
    if (!this.pollTimer) return;
    this.deps.clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private cancelRetry(): void {
    if (!this.retryTimer) return;
    this.deps.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.attempt);
    const delay = Math.round(base * (0.8 + 0.2 * this.deps.random()));
    this.attempt++;
    this.cancelRetry();
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      void this.run();
    }, delay);
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.cancelRetry();
    this.deps.onStart?.();
    try {
      const report = await this.deps.acquire(() => this.deps.sync());
      if (report === null) {
        // Another tab holds the lock and is flushing this origin's outbox; not a failure.
        this.deps.onBusy?.();
        return;
      }
      this.attempt = 0;
      this.deps.onReport?.(report);
    } catch (err) {
      this.scheduleRetry();
      this.deps.onFailure?.(err);
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        void this.run();
      }
    }
  }
}

/**
 * The browser's origin lock: `navigator.locks.request('ink-sync', { ifAvailable: true })`. A browser without
 * Web Locks runs the pass directly — there is only one tab's outbox to flush, and never losing the sync is
 * worth more than the duplicate-push guard the lock adds.
 */
export function originLock<T>(
  locks: LockManager | undefined,
): (run: () => Promise<T>) => Promise<T | null> {
  return async (run) => {
    if (!locks) return run();
    return locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) return null;
      return run();
    }) as Promise<T | null>;
  };
}
