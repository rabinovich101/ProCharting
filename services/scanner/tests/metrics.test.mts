import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SCANNER_INDICATOR_LENGTHS,
  averageTrueRangeValues,
  calculateMacdSeries,
  calculateRsiValues,
  exponentialMovingAverageValues,
  scannerIndicatorColumn,
  scannerMacdPivotDivergenceValues,
  scannerSupertrendValues,
  simpleMovingAverageValues,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A deterministic but non-trivial series: a drifting sine, so no indicator degenerates. */
const buildCandles = (count: number, start = Date.UTC(2020, 0, 1)): Candle[] =>
  Array.from({ length: count }, (_, index) => {
    const base = 100 + index * 0.15 + Math.sin(index / 7) * 6 + Math.cos(index / 3) * 2;
    const high = base + 1.5 + Math.abs(Math.sin(index / 5));
    const low = base - 1.5 - Math.abs(Math.cos(index / 4));
    return {
      time: start + index * DAY_MS,
      open: base - 0.4,
      high,
      low,
      close: base,
      volume: 1_000_000 + (index % 17) * 25_000,
    };
  });

test('a series shorter than two candles produces no metrics at all', () => {
  assert.equal(computeSeriesMetrics([]), null);
  assert.equal(computeSeriesMetrics(buildCandles(1)), null);
  assert.notEqual(computeSeriesMetrics(buildCandles(2)), null);
});

test('every metric equals the shared core computed over the same candles', () => {
  const candles = buildCandles(600);
  const closes = candles.map((candle) => candle.close);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);

  // The snapshot must be the last value of the very series the chart draws, not an approximation
  // of it. Anything else and a scanner hit stops describing the event on the chart.
  for (const length of ['20', '50', '200'] as const) {
    const sma = simpleMovingAverageValues(closes, Number(length));
    assert.equal(metrics.values[`SMA${length}`], sma.at(-1));
    assert.equal(metrics.previousValues[`SMA${length}`], sma.at(-2));
    const ema = exponentialMovingAverageValues(closes, Number(length));
    assert.equal(metrics.values[`EMA${length}`], ema.at(-1));
  }
  assert.equal(metrics.values.RSI, calculateRsiValues(closes, 14).at(-1));
  assert.equal(metrics.values.ATR, averageTrueRangeValues(candles, 14).at(-1));
});

test('the whole selectable length grid is present, so no offered filter reads a missing key', () => {
  const metrics = computeSeriesMetrics(buildCandles(700));
  assert.ok(metrics);
  for (const length of SCANNER_INDICATOR_LENGTHS.sma) {
    assert.ok(`SMA${length}` in metrics.values, `SMA${length} is missing`);
    assert.ok(`EMA${length}` in metrics.values, `EMA${length} is missing`);
  }
  for (const length of SCANNER_INDICATOR_LENGTHS.rsi) {
    const key = length === '14' ? 'RSI' : `RSI${length}`;
    assert.ok(key in metrics.values, `${key} is missing`);
  }
  for (const key of [
    'HullMA9',
    'VWMA',
    'VWAP',
    'BB.upper',
    'BB.basis',
    'BB.lower',
    'BB.upper_50',
    'DonchCh20.Upper',
    'KltChnl.upper',
    'Ichimoku.CLine',
    'Ichimoku.Lead1',
    'P.SAR',
    'ADX',
    'MACD.macd',
    // Precomputed rather than rebuilt per scan, under the exact keys the filters read.
    'STD',
    'STA',
  ]) {
    assert.ok(key in metrics.values, `${key} is missing`);
  }
});

test('both MACD plots reach the filters, on the current bar and the one before', () => {
  const candles = buildCandles(120);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  const macd = calculateMacdSeries(
    candles.map((candle) => candle.close),
    12,
    26,
    9,
    'EMA',
    'EMA',
  );
  // The signal line was always stored; the `signal` plot is what finally reads it, and the
  // crossover conditions need the bar before it on both plots.
  for (const [key, series] of [
    ['MACD.macd', macd.macd],
    ['MACD.signal', macd.signal],
  ] as const) {
    assert.equal(metrics.values[key], series.at(-1));
    assert.equal(metrics.previousValues[key], series.at(-2));
  }
  // The column names the app builds are exactly the keys the snapshot writes.
  assert.equal(scannerIndicatorColumn('macd', undefined, '1D', 0, 'level'), 'MACD.macd');
  assert.equal(scannerIndicatorColumn('macd', undefined, '1D', 0, 'signal'), 'MACD.signal');
});

test('a length longer than the history is absent rather than zero', () => {
  const metrics = computeSeriesMetrics(buildCandles(40));
  assert.ok(metrics);
  assert.ok('SMA20' in metrics.values);
  // Writing a zero here would make a young listing look like a stock trading at nothing, and every
  // "below its 200-day average" filter would match it.
  assert.ok(!('SMA200' in metrics.values));
  assert.ok(!('SMA300' in metrics.values));
});

test('quote derivatives follow the previous settled candle', () => {
  const candles = buildCandles(30);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  const last = candles.at(-1)!;
  const prior = candles.at(-2)!;
  assert.equal(metrics.values.change_abs, last.close - prior.close);
  assert.equal(metrics.values.change, ((last.close - prior.close) / prior.close) * 100);
  assert.equal(metrics.values.gap, ((last.open - prior.close) / prior.close) * 100);
  assert.equal(
    metrics.values.change_from_open,
    ((last.close - last.open) / last.open) * 100,
  );
  assert.equal(metrics.values['Volatility.D'], ((last.high - last.low) / last.low) * 100);
});

test('relative volume is measured against the ten-bar average', () => {
  const candles = buildCandles(30);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  const lastTen = candles.slice(-10);
  const average = lastTen.reduce((total, candle) => total + candle.volume, 0) / 10;
  assert.equal(metrics.values.average_volume_10d_calc, average);
  assert.equal(metrics.values.relative_volume_10d_calc, candles.at(-1)!.volume / average);
});

test('performance windows are calendar-anchored and absent when history is short', () => {
  const candles = buildCandles(500);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  assert.ok('Perf.W' in metrics.values);
  assert.ok('Perf.Y' in metrics.values);

  // A young listing has no one-year performance. It does not have zero.
  const young = computeSeriesMetrics(buildCandles(20));
  assert.ok(young);
  assert.ok('Perf.W' in young.values);
  assert.ok(!('Perf.Y' in young.values));
});

test('atrPercent has no stored key, because both sides derive it from ATR and price', () => {
  const metrics = computeSeriesMetrics(buildCandles(300));
  assert.ok(metrics);
  assert.ok('ATR' in metrics.values);
  assert.ok(!('ATR.percent' in metrics.values));
});

test('the Ichimoku leads report the cloud at the last candle, not the projected tip', () => {
  const candles = buildCandles(300);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  // The displaced spans run past the final bar; reading their raw tail would report a value that
  // belongs 25 bars in the future.
  const shorter = computeSeriesMetrics(candles.slice(0, -1));
  assert.ok(shorter);
  assert.notEqual(metrics.values['Ichimoku.Lead1'], shorter.values['Ichimoku.Lead1']);
});

test('supertrend is stored under the keys the filter reads, with its direction convention', () => {
  const candles = buildCandles(400);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  // Written by the shared helper, not by a second local implementation: Pine reports -1 while the
  // uptrend line is active, and the helper inverts it. Recomputing it here would be free to disagree.
  assert.deepEqual(
    { STD: metrics.values.STD, STA: metrics.values.STA },
    scannerSupertrendValues(candles, { timeframe: '1D' }),
  );
  assert.ok(metrics.values.STD === 1 || metrics.values.STD === -1);
  assert.ok(Number.isInteger(metrics.values.STA) && metrics.values.STA >= 1);
});

test('the MACD pivot divergence is precomputed, so it is never subject to a candidate cap', () => {
  const candles = buildCandles(400);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  // Its periods are fixed constants with no filter-facing parameter, which is exactly why it belongs
  // in the snapshot: evaluated per scan it only ever saw the most-traded candidates, and a bullish
  // divergence lives in thinly traded names.
  assert.deepEqual(
    { MPD: metrics.values.MPD },
    scannerMacdPivotDivergenceValues(candles, { field: 'macdDivergence', timeframe: '1D' }),
  );
  assert.ok([-1, 0, 1].includes(metrics.values.MPD));
});

test('a history too short for the divergence leaves the key absent, not neutral', () => {
  const short = computeSeriesMetrics(buildCandles(60));
  assert.ok(short);
  // A present 0 means "evaluated and neutral"; absence means "could not be evaluated". Collapsing
  // the two would let an unevaluable symbol read as a confirmed non-signal.
  assert.ok(!('MPD' in short.values));
});
