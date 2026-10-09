import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getQuietWindowRemainingMs, isInQuietWindow } from '../src/quiet-window.ts';

const at = (iso: string): number => Date.parse(iso);

/**
 * Israel moved to summer time at 02:00 local on 2026-03-27 and back at 02:00 local on 2026-10-25
 * (read from `Intl` for Asia/Jerusalem). 07:55 local is 05:55 UTC in winter (UTC+2) and 04:55 UTC
 * in summer (UTC+3), so a fixed UTC window would be an hour wrong for half the year.
 */
test('the window is 07:55 to 08:50 Asia/Jerusalem in winter time', () => {
  assert.equal(isInQuietWindow(at('2026-01-15T05:54:59.999Z')), false);
  assert.equal(isInQuietWindow(at('2026-01-15T05:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-01-15T06:00:00.000Z')), true, '08:00, the reboot');
  assert.equal(isInQuietWindow(at('2026-01-15T06:49:59.999Z')), true);
  assert.equal(isInQuietWindow(at('2026-01-15T06:50:00.000Z')), false);
});

test('the window is 07:55 to 08:50 Asia/Jerusalem in summer time', () => {
  assert.equal(isInQuietWindow(at('2026-07-15T04:54:59.999Z')), false);
  assert.equal(isInQuietWindow(at('2026-07-15T04:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-07-15T05:49:59.999Z')), true);
  assert.equal(isInQuietWindow(at('2026-07-15T05:50:00.000Z')), false);
  // The winter UTC instants are 08:55 and 06:55 local in summer.
  assert.equal(isInQuietWindow(at('2026-07-15T05:55:00.000Z')), false);
});

test('the window follows the spring change on 2026-03-27', () => {
  // The day before: still UTC+2.
  assert.equal(isInQuietWindow(at('2026-03-26T05:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-03-26T04:55:00.000Z')), false);
  // The day of the change: UTC+3 from 02:00 local, five hours before the window.
  assert.equal(isInQuietWindow(at('2026-03-27T04:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-03-27T05:50:00.000Z')), false);
  assert.equal(isInQuietWindow(at('2026-03-27T05:55:00.000Z')), false);
  // The skipped local hour itself is an ordinary instant outside the window.
  assert.equal(isInQuietWindow(at('2026-03-27T00:30:00.000Z')), false);
});

test('the window follows the autumn change on 2026-10-25', () => {
  // The day before: still UTC+3.
  assert.equal(isInQuietWindow(at('2026-10-24T04:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-10-24T05:50:00.000Z')), false);
  // The day of the change: UTC+2 from 02:00 local.
  assert.equal(isInQuietWindow(at('2026-10-25T04:55:00.000Z')), false);
  assert.equal(isInQuietWindow(at('2026-10-25T05:55:00.000Z')), true);
  assert.equal(isInQuietWindow(at('2026-10-25T06:49:59.999Z')), true);
  assert.equal(isInQuietWindow(at('2026-10-25T06:50:00.000Z')), false);
  // 01:00-02:00 local happens twice that night; both are far from the window.
  assert.equal(isInQuietWindow(at('2026-10-24T22:30:00.000Z')), false);
  assert.equal(isInQuietWindow(at('2026-10-24T23:30:00.000Z')), false);
});

test('the remaining time counts down to 08:50 local and is 0 outside the window', () => {
  assert.equal(getQuietWindowRemainingMs(at('2026-01-15T05:55:00.000Z')), 55 * 60_000);
  assert.equal(getQuietWindowRemainingMs(at('2026-01-15T06:49:30.250Z')), 29_750);
  assert.equal(getQuietWindowRemainingMs(at('2026-07-15T04:55:00.000Z')), 55 * 60_000);
  assert.equal(getQuietWindowRemainingMs(at('2026-10-25T06:00:00.000Z')), 50 * 60_000);
  assert.equal(getQuietWindowRemainingMs(at('2026-01-15T05:54:59.999Z')), 0);
  assert.equal(getQuietWindowRemainingMs(at('2026-01-15T06:50:00.000Z')), 0);
  assert.equal(getQuietWindowRemainingMs(at('2026-01-15T12:00:00.000Z')), 0);
});
