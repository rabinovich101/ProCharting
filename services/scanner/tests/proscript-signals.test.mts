import assert from 'node:assert/strict';
import { test } from 'node:test';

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

test('a signal keeps its calendar day however much history is handed to the study', () => {
  // The warm-up artifact this guards: `compareValues` returns a finite 0 for a non-finite operand,
  // so a condition built on averages that have not filled yet is false-but-finite, and
  // `crossover(state, 0.5)` fires at a fixed offset from the START of the array it is given --
  // a different calendar day for every window. Only bars two differently-started passes agree on
  // are kept, so what survives is a real flip rather than the array's own beginning.
  const full = series(600);
  const answers = new Set<number | undefined>();
  for (const drop of [0, 1, 3, 11, 40]) {
    const values = scannerProScriptSignalSnapshotValues(full.slice(drop), [set()]);
    answers.add(values[scannerProScriptSignalColumn('sell', ID, HASH)]);
  }
  assert.equal(answers.size, 1, `the sell day moved with the window start: ${[...answers]}`);
  assert.ok([...answers][0] !== undefined);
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
