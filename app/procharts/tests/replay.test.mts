import assert from 'node:assert/strict';

import {
  advanceReplay,
  buildFormingCandle,
  createReplayState,
  findReplayCursorIndex,
  getReplayCandles,
  getReplaySpeedLabel,
  getReplaySubBarKey,
  getReplaySubStepCount,
  isReplayTruncating,
  isSavedReplay,
  REPLAY_SPEEDS,
  type ReplayState,
} from '../lib/replay.ts';
// Type-only: lib/indicators.ts has runtime imports the strip-types loader cannot resolve.
import type { Candle } from '../lib/indicators.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;

const candle = (time: number, open: number, high: number, low: number, close: number, volume = 10): Candle => ({
  time,
  open,
  high,
  low,
  close,
  volume,
});

const series: Candle[] = [
  candle(0 * DAY, 10, 12, 9, 11),
  candle(1 * DAY, 11, 14, 10, 13),
  candle(2 * DAY, 13, 15, 12, 14),
  candle(3 * DAY, 14, 18, 13, 17),
  candle(4 * DAY, 17, 19, 15, 16),
];

const replayAt = (cursorTime: number, overrides: Partial<ReplayState> = {}): ReplayState => ({
  ...createReplayState(),
  cursorTime,
  picking: false,
  ...overrides,
});

// ---------- cursor lookup ----------

assert.equal(findReplayCursorIndex(series, 2 * DAY), 2, 'exact bar time lands on that bar');
assert.equal(findReplayCursorIndex(series, 2 * DAY + HOUR), 2, 'mid-bar time lands on the bar it falls in');
assert.equal(findReplayCursorIndex(series, -DAY), 0, 'before the first bar clamps to the first');
assert.equal(findReplayCursorIndex(series, 99 * DAY), 4, 'after the last bar clamps to the last');
assert.equal(findReplayCursorIndex([], 0), -1, 'an empty series has no cursor');

// ---------- truncation ----------

assert.equal(getReplayCandles(series, null, undefined), series, 'replay off returns the same array');
assert.equal(
  getReplayCandles(series, replayAt(2 * DAY, { picking: true }), undefined).length,
  3,
  'truncation is by cursor, not by picking state — the caller decides when to skip it'
);

const truncated = getReplayCandles(series, replayAt(2 * DAY), undefined);
assert.equal(truncated.length, 3, 'cursor at index 2 shows three bars');
assert.deepEqual(truncated[2], series[2], 'the cursor bar is shown complete');
assert.equal(series.length, 5, 'the source array is never mutated');

// Truncating from the right is what keeps index space intact — the bar at index 1 must
// stay at index 1, or every drawing anchor and view range would shift under replay.
assert.deepEqual(truncated[1], series[1], 'earlier bars keep their index');

// ---------- is the displayed series actually cut short? ----------

// `isReplayTruncating` is the caller's half of the split asserted above: `getReplayCandles`
// cuts by cursor alone, and this decides when the caller skips it. `ChartWorkspace` passes
// the one value to both `displayPanes` and the legend's Stale chip, so the chip can only
// be suppressed on a series that is genuinely cut short — suppressing it on a live one
// would hide a dead feed for as long as the trader leaves the picker armed.
assert.equal(isReplayTruncating(null), false, 'replay off is not truncating');
assert.equal(isReplayTruncating(createReplayState()), false, 'an armed replay has no cursor yet');
assert.equal(
  isReplayTruncating(replayAt(2 * DAY, { picking: true })),
  false,
  'the picker shows the whole series again, so the pane is live'
);
assert.equal(isReplayTruncating(replayAt(2 * DAY)), true, 'a placed cursor cuts the series');
assert.equal(
  isReplayTruncating(replayAt(2 * DAY, { playing: false })),
  true,
  'pausing does not put the future back'
);

// The picking case is the one `getReplayCandles` cannot speak for — it would happily cut
// there — so the predicate is load-bearing rather than a restatement of the cut itself.
assert.equal(
  getReplayCandles(series, replayAt(2 * DAY, { picking: true }), undefined).length,
  3,
  'the cut still happens under picking; only the caller declines it'
);
for (const state of [null, createReplayState()]) {
  assert.equal(
    getReplayCandles(series, state, undefined),
    series,
    'without a cursor there is nothing to cut, by either route'
  );
}

// ---------- forming bar ----------

const subBars: Candle[] = [
  candle(3 * DAY + 0 * HOUR, 14, 15, 13, 14.5, 3),
  candle(3 * DAY + 6 * HOUR, 14.5, 16, 14, 15.5, 4),
  candle(3 * DAY + 12 * HOUR, 15.5, 18, 15, 16.5, 2),
  candle(3 * DAY + 18 * HOUR, 16.5, 18, 16, 17, 1),
];

const firstQuarter = buildFormingCandle(series[3]!, subBars, 0);
assert.equal(firstQuarter.open, 14, 'the forming bar opens where the real bar opens');
assert.equal(firstQuarter.close, 14.5, 'and closes at the latest sub-bar');
assert.equal(firstQuarter.high, 15, 'high is the running extreme so far');
assert.equal(firstQuarter.low, 13, 'low is the running extreme so far');
assert.equal(firstQuarter.volume, 3, 'volume accumulates');
assert.equal(firstQuarter.time, 3 * DAY, 'a partial bar keeps the chart bar’s slot on the axis');

const halfway = buildFormingCandle(series[3]!, subBars, 1);
assert.equal(halfway.high, 16, 'the high extends as sub-bars fold in');
assert.equal(halfway.volume, 7, 'volume is the running sum');

// The final sub-bar closes the real bar, so re-aggregating would only add rounding drift.
assert.deepEqual(buildFormingCandle(series[3]!, subBars, 3), series[3], 'the last step is the real bar');
assert.deepEqual(buildFormingCandle(series[3]!, undefined, 0), series[3], 'no sub-bars falls back to the real bar');
assert.deepEqual(buildFormingCandle(series[3]!, [], 0), series[3], 'an empty sub-bar list falls back too');

const forming = getReplayCandles(series, replayAt(3 * DAY, { updateInterval: '6h', subStep: 1 }), subBars);
assert.equal(forming.length, 4, 'the forming bar still occupies its slot');
assert.equal(forming[3]!.close, 15.5, 'the visible close is the forming close');

// ---------- sub-step counting ----------

assert.equal(getReplaySubStepCount(DAY, null), 1, 'no sub-interval is a single step');
assert.equal(getReplaySubStepCount(DAY, DAY), 1, 'the chart’s own interval is a single step');
assert.equal(getReplaySubStepCount(DAY, HOUR), 24, '1h steps through a daily bar 24 times');
assert.equal(getReplaySubStepCount(DAY, 2 * DAY), 1, 'a coarser interval cannot subdivide a bar');

// ---------- advancing ----------

const wholeBar = advanceReplay(series, replayAt(1 * DAY), 1);
assert.equal(wholeBar?.cursorTime, 2 * DAY, 'with no sub-interval a step moves one whole bar');
assert.equal(wholeBar?.subStep, 0);
assert.equal(wholeBar?.atLiveEdge, false);

const intoSubBar = advanceReplay(series, replayAt(1 * DAY, { subStep: 0, updateInterval: '6h' }), 4);
assert.equal(intoSubBar?.cursorTime, 1 * DAY, 'an incomplete bar fills in before the cursor moves');
assert.equal(intoSubBar?.subStep, 1);

const rollOver = advanceReplay(series, replayAt(1 * DAY, { subStep: 3, updateInterval: '6h' }), 4);
assert.equal(rollOver?.cursorTime, 2 * DAY, 'a complete bar rolls onto the next one');
assert.equal(rollOver?.subStep, 0, 'and the next bar starts empty');

const atEdge = advanceReplay(series, replayAt(4 * DAY), 1);
assert.equal(atEdge?.atLiveEdge, true, 'the newest bar has nothing left to reveal');
assert.equal(atEdge?.cursorTime, 4 * DAY, 'and the cursor stays put');

assert.equal(advanceReplay(series, replayAt(0, { cursorTime: null } as Partial<ReplayState>), 1), null);
assert.equal(advanceReplay([], replayAt(0), 1), null, 'an empty series cannot advance');

// ---------- speeds ----------

assert.equal(REPLAY_SPEEDS.length, 9, 'nine speeds, matching the reference menu');
assert.equal(getReplaySpeedLabel(200), '5x');
assert.equal(getReplaySpeedLabel(10_000), '0.1x');
assert.equal(getReplaySpeedLabel(12_345), '1x', 'an unknown speed reads as 1x rather than blank');

// ---------- saved replay ----------

const saved = {
  symbol: 'BTCUSDT',
  timeframe: '1d',
  cursorTime: 3 * DAY,
  subStep: 0,
  speedMs: 200,
  updateInterval: null,
  savedAt: 1,
};
assert.equal(isSavedReplay(saved), true);
assert.equal(isSavedReplay({ ...saved, cursorTime: 'nope' }), false, 'a bad cursor is rejected');
assert.equal(isSavedReplay({ ...saved, updateInterval: '1h' }), true, 'a sub-interval is allowed');
assert.equal(isSavedReplay(null), false);
assert.equal(isSavedReplay('{}'), false);

// Sub-bars are scoped by session: an extended bar is built from extended sub-bars only, and a
// regular key is the one it always was.
assert.equal(getReplaySubBarKey('STOCK:AAPL', '1h', '1m', 1000), 'STOCK:AAPL|1h|1m|1000');
assert.equal(
  getReplaySubBarKey('STOCK:AAPL', '1h', '1m', 1000, 'extended'),
  'STOCK:AAPL|1h|1m|1000|extended',
);
assert.equal(isSavedReplay({ ...saved, tradingHours: 'extended' }), true, 'a session rides along');

console.log('replay tests passed');
