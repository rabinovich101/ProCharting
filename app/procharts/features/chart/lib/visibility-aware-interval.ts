/**
 * A periodic timer that stops while the document is hidden.
 *
 * The chart already stops *drawing* for a backgrounded tab, because the paint
 * loop rides `requestAnimationFrame` and browsers suspend it outright. The
 * polling that feeds those pixels rode `setInterval`, which browsers only
 * throttle to about a second rather than stopping — so a hidden tab kept
 * fetching data nothing would render. Measured on an idle background tab: 23
 * requests in 60 seconds against 0 paints.
 *
 * This makes the two consistent. It also fixes the throttle distorting a fixed
 * cadence: a 50 ms replay step clamped to ~1000 ms runs the timeline twenty
 * times slow while hidden and then snaps back to speed, which silently changes
 * what the user is watching rather than merely delaying it.
 *
 * Cadence is preserved across a hide/show rather than restarted: the next run is
 * scheduled for whatever remains of the interval, so returning to a tab that was
 * away longer than one period refreshes immediately, and flicking between tabs
 * cannot burst the callback.
 *
 * The leading call belongs to the caller. Every existing site already runs its
 * loader once before starting a timer, and keeping that explicit means adopting
 * this cannot silently add or drop a first request.
 */

export interface VisibilityAwareIntervalVisibility {
  isHidden: () => boolean;
  /** Returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
}

export interface VisibilityAwareIntervalDeps {
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  visibility?: VisibilityAwareIntervalVisibility;
}

const browserVisibility = (): VisibilityAwareIntervalVisibility => ({
  isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  subscribe: (listener) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
});

/**
 * Starts the timer and returns its disposer.
 *
 * Drop-in for `window.setInterval` at a call site that already made its leading
 * call: swap the handle for this disposer and the cleanup keeps its shape.
 */
export const startVisibilityAwareInterval = (
  callback: () => void,
  intervalMs: number,
  deps: VisibilityAwareIntervalDeps = {},
): (() => void) => {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError('intervalMs must be a positive finite number.');
  }

  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ?? ((timerCallback, delayMs) => globalThis.setTimeout(timerCallback, delayMs));
  const clearTimer =
    deps.clearTimer ?? ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const visibility = deps.visibility ?? browserVisibility();

  let handle: unknown;
  // The caller's leading run counts as the first tick, so a site that loads and
  // then starts this timer keeps the exact cadence it had with setInterval.
  let lastRunAt = now();
  let stopped = false;

  const clear = () => {
    if (handle === undefined) return;
    clearTimer(handle);
    handle = undefined;
  };

  const schedule = () => {
    clear();
    if (stopped || visibility.isHidden()) return;
    handle = setTimer(run, Math.max(0, intervalMs - (now() - lastRunAt)));
  };

  function run() {
    handle = undefined;
    if (stopped) return;
    lastRunAt = now();
    // A throwing callback must not silently end the schedule.
    try {
      callback();
    } finally {
      schedule();
    }
  }

  const handleVisibilityChange = () => {
    if (stopped) return;
    if (visibility.isHidden()) {
      clear();
      return;
    }
    // A zero remainder still goes through the timer rather than running inline,
    // so resuming cannot re-enter the visibility listener that triggered it.
    schedule();
  };

  const unsubscribe = visibility.subscribe(handleVisibilityChange);
  schedule();

  return () => {
    stopped = true;
    clear();
    unsubscribe();
  };
};
