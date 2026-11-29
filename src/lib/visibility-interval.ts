/**
 * An interval that stops ticking while the window is hidden.
 *
 * Several background loops in this app end in an IPC round trip (birthday sync
 * progress, running-game reconciliation, the friends feed). A browser throttles
 * background timers to roughly one tick a minute, but a minimized Tauri window
 * is still a live window: every tick keeps the CPU busy and every tick still
 * asks the Rust side a question whose answer cannot have changed.
 *
 * So the timer is not scheduled at all while `document.hidden` is true, and the
 * work catches up once the window becomes visible again. That single catch-up
 * tick is what makes stopping the timer safe: state that changed while hidden is
 * reconciled before the user sees the page.
 */

/** The slice of `window` this scheduler needs, so tests can drive it headless. */
export type VisibilityHost = Pick<
  Window,
  "setInterval" | "clearInterval" | "addEventListener" | "removeEventListener"
>;

export interface VisibilityIntervalOptions {
  /** Run `task` once before the first interval elapses. Defaults to true. */
  immediate?: boolean;
  /** Override the timer surface (tests). Defaults to the global object. */
  host?: VisibilityHost;
  /** Override the visibility probe (tests). Defaults to `document.hidden`. */
  hidden?: () => boolean;
}

/**
 * Start `task` on a fixed interval while the window is visible.
 *
 * @returns a cleanup function that stops the timer and removes the listener.
 */
export function startVisibilityInterval(
  interval: number,
  task: () => void,
  options: VisibilityIntervalOptions = {},
): () => void {
  const host = options.host ?? (globalThis as unknown as VisibilityHost);
  const hidden =
    options.hidden ??
    (() => typeof document !== "undefined" && document.visibilityState === "hidden");
  const immediate = options.immediate ?? true;

  let stopped = false;
  let timer: number | undefined;

  const clear = () => {
    if (timer === undefined) return;
    host.clearInterval(timer);
    timer = undefined;
  };
  // The hidden check inside the tick is a second line of defence: the timer is
  // normally cleared on hide, but a tick already queued must not fire the work.
  const tick = () => {
    if (!stopped && !hidden()) task();
  };
  const schedule = () => {
    clear();
    timer = host.setInterval(tick, interval);
  };
  const onVisibility = () => {
    if (stopped) return;
    if (hidden()) clear();
    else {
      schedule();
      tick();
    }
  };

  if (!hidden()) {
    if (immediate) tick();
    schedule();
  }
  if (typeof host.addEventListener === "function") {
    host.addEventListener("visibilitychange", onVisibility);
  }

  return () => {
    stopped = true;
    clear();
    if (typeof host.removeEventListener === "function") {
      host.removeEventListener("visibilitychange", onVisibility);
    }
  };
}