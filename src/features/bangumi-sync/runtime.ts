import { startVisibilityInterval } from '../../lib/visibility-interval.ts';
import type { VisibilityHost } from '../../lib/visibility-interval.ts';

/** Shared guard survives React StrictMode's effect setup/cleanup cycle. */
let running: Promise<unknown> | null = null;
export function runExclusive(run: () => Promise<unknown>): Promise<unknown> {
  if (running) return running;
  running = Promise.resolve().then(run).finally(() => { running = null; });
  return running;
}

export const SYNC_POLL_INTERVAL_MS = 10_000;

/** Background polling is only useful while an account is connected and auto sync is on. */
export function shouldPollSync(status: { connected?: boolean | null; enabled?: boolean | null } | null | undefined): boolean {
  return status?.connected === true && status?.enabled === true;
}

export interface SyncPollingOptions {
  /** Start ticking immediately; runtime flips this as the status changes. */
  active?: boolean;
  /** Visibility probe override for tests. Defaults to document.visibilityState. */
  hidden?: () => boolean;
  /** Interval override for tests. Defaults to 10 seconds. */
  intervalMs?: number;
}

export interface SyncPollingHandle {
  /** Stop polling and release listeners. Safe to call more than once. */
  (): void;
  /** Start or stop the visibility-aware interval as connection/enabled state changes. */
  setActive(active: boolean): void;
  isActive(): boolean;
}

/**
 * Status polling for the Bangumi sync runtime.
 *
 * The 10-second tick only exists while the poller is active (connected AND
 * auto sync enabled) and the window is visible. It is delegated to
 * startVisibilityInterval, so a hidden window schedules no timer at all and
 * catches up with one tick when it becomes visible again. Inactive pollers own
 * no timer and no event listener; setActive() starts or stops them dynamically.
 * Every trigger goes through runExclusive(), so overlapping ticks and a
 * StrictMode remount share one in-flight sync request.
 */
export function startSyncPolling(
  run: () => Promise<unknown>,
  host: VisibilityHost,
  options: SyncPollingOptions = {},
): SyncPollingHandle {
  let alive = true;
  let active = options.active ?? false;
  let stop: (() => void) | undefined;
  const interval = options.intervalMs ?? SYNC_POLL_INTERVAL_MS;

  const tick = () => {
    if (!alive || !active) return;
    void runExclusive(run).catch(() => { /* Backend persists actionable errors in status. */ });
  };
  const apply = () => {
    if (!alive || !active) {
      stop?.();
      stop = undefined;
      return;
    }
    if (stop) return;
    stop = startVisibilityInterval(interval, tick, { host, hidden: options.hidden, immediate: true });
  };

  const handle = (() => {
    alive = false;
    active = false;
    stop?.();
    stop = undefined;
  }) as SyncPollingHandle;
  handle.setActive = next => {
    if (!alive || active === next) return;
    active = next;
    apply();
  };
  handle.isActive = () => alive && active;

  apply();
  return handle;
}
