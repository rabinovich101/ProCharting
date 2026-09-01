import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  startVisibilityAwareInterval,
  type VisibilityAwareIntervalVisibility,
} from '../features/chart/lib/visibility-aware-interval.ts';

/** Deterministic clock + timer queue so cadence is asserted, not slept for. */
const createHarness = (startHidden = false) => {
  let clock = 1_000;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  let hidden = startHidden;
  const listeners = new Set<() => void>();

  const visibility: VisibilityAwareIntervalVisibility = {
    isHidden: () => hidden,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  // A real timer callback that throws reaches the global error handler, not the
  // code that advanced the clock, so the harness isolates throws the same way.
  const thrown: unknown[] = [];

  return {
    thrown,
    deps: {
      now: () => clock,
      setTimer: (callback: () => void, delayMs: number) => {
        const handle = nextHandle++;
        timers.set(handle, { at: clock + delayMs, run: callback });
        return handle;
      },
      clearTimer: (handle: unknown) => void timers.delete(handle as number),
      visibility,
    },
    /** Advance the clock, firing every timer whose deadline passed. */
    advance(ms: number) {
      const target = clock + ms;
      for (;;) {
        let due: [number, { at: number; run: () => void }] | undefined;
        for (const entry of timers) {
          if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        }
        if (!due) break;
        timers.delete(due[0]);
        clock = due[1].at;
        try {
          due[1].run();
        } catch (error) {
          thrown.push(error);
        }
      }
      clock = target;
    },
    setHidden(next: boolean) {
      hidden = next;
      for (const listener of [...listeners]) listener();
    },
    get pendingTimers() {
      return timers.size;
    },
    get listenerCount() {
      return listeners.size;
    },
  };
};

test('a visible tab keeps the requested cadence and never makes a leading call', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  // The leading call belongs to the caller, so adopting this cannot add a request.
  assert.equal(runs, 0);

  harness.advance(4_999);
  assert.equal(runs, 0);
  harness.advance(1);
  assert.equal(runs, 1);
  harness.advance(15_000);
  assert.equal(runs, 4);

  stop();
});

test('hiding stops the timer entirely rather than throttling it', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  harness.advance(5_000);
  assert.equal(runs, 1);

  harness.setHidden(true);
  assert.equal(harness.pendingTimers, 0, 'no timer is left armed while hidden');

  // This is the measured defect: an hour of background polling for pixels that
  // are never painted.
  harness.advance(60 * 60_000);
  assert.equal(runs, 1);

  stop();
});

test('returning after longer than one period refreshes immediately', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  harness.setHidden(true);
  harness.advance(60_000);
  assert.equal(runs, 0);

  harness.setHidden(false);
  // Scheduled at zero delay rather than run inline, so resuming cannot re-enter
  // the visibility listener that triggered it.
  assert.equal(runs, 0);
  harness.advance(0);
  assert.equal(runs, 1, 'stale data is refreshed the moment the tab is looked at');

  // And the normal cadence resumes from there.
  harness.advance(5_000);
  assert.equal(runs, 2);

  stop();
});

test('flicking between tabs cannot burst the callback', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  harness.advance(1_000);
  // Ten hide/show cycles well inside one period must not fire ten times: the
  // remainder of the interval is preserved, not restarted.
  for (let cycle = 0; cycle < 10; cycle++) {
    harness.setHidden(true);
    harness.advance(100);
    harness.setHidden(false);
    harness.advance(100);
  }
  assert.equal(runs, 0);

  harness.advance(5_000);
  assert.equal(runs, 1);

  stop();
});

test('starting hidden arms nothing until the tab is looked at', () => {
  const harness = createHarness(true);
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  assert.equal(harness.pendingTimers, 0);
  harness.advance(30_000);
  assert.equal(runs, 0);

  harness.setHidden(false);
  harness.advance(0);
  assert.equal(runs, 1);

  stop();
});

test('stopping clears the timer and unsubscribes', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => runs++, 5_000, harness.deps);

  assert.equal(harness.listenerCount, 1);
  stop();
  assert.equal(harness.pendingTimers, 0);
  assert.equal(harness.listenerCount, 0);

  harness.advance(60_000);
  assert.equal(runs, 0);
  // A visibility event after teardown must not resurrect the schedule.
  harness.setHidden(true);
  harness.setHidden(false);
  harness.advance(60_000);
  assert.equal(runs, 0);
});

test('a throwing callback does not end the schedule', () => {
  const harness = createHarness();
  let runs = 0;
  const stop = startVisibilityAwareInterval(() => {
    runs++;
    throw new Error('poll failed');
  }, 5_000, harness.deps);

  harness.advance(5_000);
  assert.equal(runs, 1);
  assert.equal(harness.thrown.length, 1);
  // The next tick is still armed, so one failed poll cannot silently stop
  // updates for the rest of the session.
  harness.advance(5_000);
  assert.equal(runs, 2);
  assert.equal(harness.thrown.length, 2);

  stop();
});

test('a non-positive interval is rejected rather than spinning', () => {
  const harness = createHarness();
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => startVisibilityAwareInterval(() => {}, bad, harness.deps), RangeError);
  }
});
