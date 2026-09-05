import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAxisTimeLabel, formatReplayBadgeDate } from '../features/chart/lib/time-format.ts';

// Run under TZ=UTC: the labels render in the viewer's own zone by design, so the expected
// strings are only stable with the clock pinned.

// A stock daily bar is stamped at the New York session open, not at midnight — the case
// that put a `16:30` on a bar covering the whole of Friday 5 September.
const SESSION_OPEN = Date.parse('2025-09-05T13:30:00.000Z');

test('a daily-or-longer bar is labelled by date alone', () => {
  for (const timeframe of ['1d', '1w', '1M']) {
    const label = formatAxisTimeLabel(SESSION_OPEN, timeframe);
    assert.equal(label, "Fri 5 Sep '25", `${timeframe} label`);
    assert.ok(!label.includes(':'), `${timeframe} label must carry no clock: ${label}`);
  }
});

test('an intraday bar keeps its clock', () => {
  for (const timeframe of ['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h']) {
    assert.equal(formatAxisTimeLabel(SESSION_OPEN, timeframe), 'Sep 5, 13:30', `${timeframe} label`);
  }
});

test('the replay badge date is unchanged and stays UTC-anchored', () => {
  assert.equal(formatReplayBadgeDate(Date.parse('2025-09-27T00:00:00.000Z')), "Sat 27 Sep '25");
  // 23:30 UTC is the next day in the viewer's zone east of UTC; the reference bar's own day wins.
  assert.equal(formatReplayBadgeDate(Date.parse('2025-09-27T23:30:00.000Z')), "Sat 27 Sep '25");
});
