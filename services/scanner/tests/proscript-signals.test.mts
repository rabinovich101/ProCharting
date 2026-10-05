import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  runProScriptIndicator,
  type StrategyCandle,
} from '../../../packages/proscript/src/index.ts';

import {
  PROSCRIPT_SIGNAL_WINDOW_BARS,
  scannerProScriptSignalOfShape,
  scannerProScriptSignalSnapshotValues,
} from '../src/proscript-signals.ts';
import {
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
} from '../../../packages/scanner-core/src/index.ts';

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const HASH = 'f18a3415af9b';

/** The published "Boris Roitbreg 50/150" study, verbatim from `GET /api/indicators`. */
const ROITBERG = `indicator "Boris Roitbreg 50/150"
overlay = true
fast = sma(close, 50)
slow = sma(close, 150)
slow_avg = sma(slow, 30)
pole_high = highest(close, 15)
pole_low = lowest(low, 40)
atr_fast = atr(20)
atr_slow = atr(100)

trend_ok = (fast >= slow)
slope_ok = (slow > slow_avg)
pole_ok = (pole_high >= (pole_low * 1.3))
atr_ratio = (atr_fast / atr_slow)
squeeze_ok = (atr_ratio <= 0.9)
above_ok = (close >= slow)
sell_line = (slow * 0.9)

buy_state = (trend_ok and slope_ok and pole_ok and squeeze_ok and above_ok)
buy_signal = crossover(buy_state, 0.5)
sell_signal = crossunder(close, sell_line)

plotshape buy_signal triangle_up below
plotshape sell_signal triangle_down above`;

const DAY = 86_400_000;
const set = (sourceHash = HASH, source = ROITBERG) => ({ indicatorId: ID, sourceHash, source });

/**
 * A rising series that breaks down hard at `breakAt`, so the study's sell rule (a close under
 * `sma(close,150) * 0.9`) has a definite bar to fire on, and its warm-up has long since ended.
 */
const series = (bars: number, breakAt = bars - 5) =>
  Array.from({ length: bars }, (_, index) => {
    // The breakdown is proportional, not a fixed number of points: the sell rule is a close under
    // 90% of a 150-bar average, so a fixed drop stops clearing it once the series has risen enough.
    const risen = 100 + Math.min(index, breakAt) * 0.5;
    const close = index < breakAt ? risen : Math.max(risen * 0.8 ** (index - breakAt + 1), 1);
    return {
      time: Date.UTC(2020, 0, 1) + index * DAY,
      open: close,
      high: close * 1.005,
      low: close * 0.995,
      close,
      volume: 1_000,
    };
  });

/** Constant closes followed by a 40% breakout, with a two-point daily range. */
const buildBreakoutSeries = (bars: number, breakoutAt: number): StrategyCandle[] =>
  Array.from({ length: bars }, (_, index) => {
    const close = index < breakoutAt ? 100 : 140;
    return {
      time: Date.UTC(2020, 0, 1) + index * DAY,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1_000,
    };
  });

test('a study that has run is marked ready even when it found nothing to say', () => {
  // The defect this pins: a marker written only when there is a signal leaves every thin series
  // unmarked, and one unmarked row holds the whole universe at "still being calculated" forever.
  for (const bars of [0, 1, 5, 40]) {
    const values = scannerProScriptSignalSnapshotValues(series(bars), [set()]);
    assert.equal(
      values[scannerProScriptReadyColumn(ID, HASH)],
      1,
      `a ${bars}-bar series must still be marked ready`,
    );
    assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], undefined);
    assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], undefined);
  }
});

test('a study that no longer compiles is marked ready rather than left pending', () => {
  const values = scannerProScriptSignalSnapshotValues(series(400), [
    set(HASH, 'indicator "broken"\nthis is not proscript'),
  ]);
  assert.equal(values[scannerProScriptReadyColumn(ID, HASH)], 1);
  assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], undefined);
});

test('no registered studies means no keys at all', () => {
  assert.deepEqual(scannerProScriptSignalSnapshotValues(series(400), []), {});
});

test('the stored value is the bar time of the most recent marker of that side', () => {
  const candles = series(400);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  const sell = values[scannerProScriptSignalColumn('sell', ID, HASH)];
  assert.ok(typeof sell === 'number', 'the breakdown must fire the study’s sell rule');
  // A bar time, not a flag and not an index: the filter's window is typed by the person scanning,
  // so one stored value has to answer every lookback they can name.
  assert.ok(
    candles.some((candle) => candle.time === sell),
    'the value must be one of the series’ own bar times',
  );
  assert.equal(sell, Math.max(...candles.filter((c) => c.time === sell).map((c) => c.time)));
  assert.ok(sell > candles[300].time, 'and it must be the latest such bar, not the first');
});

test('each study writes under its own key, and an edit writes under a different one', () => {
  const candles = series(400);
  const edited = `${ROITBERG}\n`;
  const values = scannerProScriptSignalSnapshotValues(candles, [
    set(),
    set('0123456789ab', edited),
  ]);
  assert.equal(values[scannerProScriptReadyColumn(ID, HASH)], 1);
  assert.equal(values[scannerProScriptReadyColumn(ID, '0123456789ab')], 1);
  // The point of the hash in the key: a filter built against one source can never read values
  // computed from another, so an edited study reports as pending instead of answering wrongly.
  assert.notEqual(
    scannerProScriptSignalColumn('sell', ID, HASH),
    scannerProScriptSignalColumn('sell', ID, '0123456789ab'),
  );
});

test('a real Roitberg buy after warm-up is not suppressed by a shifted history', () => {
  const candles = buildBreakoutSeries(230, 180).map((candle, index) =>
    index < 140 ? { ...candle, high: 120, low: 80 } : candle,
  );
  // At 179 the slope and pole gates are false. At 180 SMA50=100.8, SMA150=100.2667,
  // its 30-bar average=100.0089, pole=140/99, and ATR20/ATR100=0.3117: all gates pass.
  assert.deepEqual(runProScriptIndicator(ROITBERG, candles).shapes[0].indexes, [180]);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], candles[180].time);
});

test('Roitberg ATR seeds do not discard buys after both histories have warmed up', () => {
  const candles = buildBreakoutSeries(260, 200).map((candle, index) =>
    index < 7 ? { ...candle, high: 200 } : candle,
  );
  // The original ATR ratio is 0.8066 at the breakout. Dropping the first seven bars changes
  // Wilder's seed and gives 1.6527 on the same day, even though both histories are warmed up.
  assert.deepEqual(runProScriptIndicator(ROITBERG, candles).shapes[0].indexes, [200]);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], candles[200].time);
});

test('the scanner preserves the published first fully initialized Roitberg buy', () => {
  const candles = buildBreakoutSeries(220, 178).map((candle, index) =>
    index < 140 ? { ...candle, high: 120, low: 80 } : candle,
  );
  // The published conjunction becomes true when SMA(SMA150,30) first exists. Its crossover
  // is a chart marker, so the scanner must preserve it instead of imposing another warm-up.
  assert.deepEqual(runProScriptIndicator(ROITBERG, candles).shapes[0].indexes, [178]);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], candles[178].time);
});

test('a Roitberg sell is preserved while a shifted SMA would still be warming up', () => {
  const candles = buildBreakoutSeries(180, 180).map((candle, index) =>
    index < 151 ? candle : { ...candle, open: 80, high: 81, low: 79, close: 80 },
  );
  // The prior close is 100 >= 90 and the breakdown close is 80 < 99.8667 * 0.9.
  assert.deepEqual(runProScriptIndicator(ROITBERG, candles).shapes[1].indexes, [151]);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], candles[151].time);
});

test('a short history can fire a published marker without a scanner-only minimum', () => {
  const source = `indicator "Short history"
buy = crossover(close, 120)
plotshape buy triangle_up below`;
  const candles = buildBreakoutSeries(2, 1);
  const values = scannerProScriptSignalSnapshotValues(candles, [set(HASH, source)]);
  assert.equal(values[scannerProScriptReadyColumn(ID, HASH)], 1);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], candles[1].time);
});

test('several markers on the same side retain the latest time regardless of declaration order', () => {
  const source = `indicator "Several markers"
first = (close == 100)
second = (close == 140)
other = (close > 0)
plotshape first triangle_up below
plotshape second triangle_up below
plotshape other cross above`;
  const candles = buildBreakoutSeries(5, 5).map((candle, index) =>
    index % 2 === 0 ? candle : { ...candle, open: 140, high: 141, low: 139, close: 140 },
  );
  const values = scannerProScriptSignalSnapshotValues(candles, [set(HASH, source)]);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], candles[4].time);
  assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], undefined);
});

test('the marker, not the series name, decides which side a signal is', () => {
  // A study is free to call its series anything; the scanner reads the shape the chart paints.
  assert.equal(scannerProScriptSignalOfShape('triangle_up'), 'buy');
  assert.equal(scannerProScriptSignalOfShape('triangle_down'), 'sell');
  assert.equal(scannerProScriptSignalOfShape('cross'), undefined);

  const named = ROITBERG
    .replace('plotshape buy_signal triangle_up below', 'plotshape sell_signal triangle_up below')
    .replace('plotshape sell_signal triangle_down above', 'plotshape buy_signal triangle_down above');
  const values = scannerProScriptSignalSnapshotValues(series(400), [set(HASH, named)]);
  // The rule fired is unchanged; only which marker it draws moved, and so does the side it lands on.
  assert.ok(values[scannerProScriptSignalColumn('buy', ID, HASH)] !== undefined);
  assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], undefined);
});

test('the evaluation window is bounded, so cost does not grow with a symbol’s whole history', () => {
  assert.equal(PROSCRIPT_SIGNAL_WINDOW_BARS, 1_500);
  const long = series(PROSCRIPT_SIGNAL_WINDOW_BARS + 900);
  const values = scannerProScriptSignalSnapshotValues(long, [set()]);
  const sell = values[scannerProScriptSignalColumn('sell', ID, HASH)];
  assert.ok(typeof sell === 'number');
  assert.ok(
    sell >= long[long.length - PROSCRIPT_SIGNAL_WINDOW_BARS].time,
    'a signal has to come from inside the window the study was actually run over',
  );
});

test('the bounded evaluation matches the chart runtime on the identical 1500 bars', () => {
  const candles = buildBreakoutSeries(PROSCRIPT_SIGNAL_WINDOW_BARS + 900, 1_100).map(
    (candle, index) => (index >= 900 && index < 907 ? { ...candle, high: 200 } : candle),
  );
  const window = candles.slice(-PROSCRIPT_SIGNAL_WINDOW_BARS);
  const chart = runProScriptIndicator(ROITBERG, window);
  assert.deepEqual(chart.shapes[0].indexes, [200]);
  const values = scannerProScriptSignalSnapshotValues(candles, [set()]);
  assert.equal(values[scannerProScriptSignalColumn('buy', ID, HASH)], window[200].time);
  assert.equal(values[scannerProScriptSignalColumn('sell', ID, HASH)], undefined);
});
