import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_CCI_LENGTH,
  SCANNER_DMI_LENGTH,
  averageTrueRangeValues,
  calculateCommodityChannelIndexValues,
  calculateDmiSeries,
  calculateMacdSeries,
  calculateMoneyFlowIndexValues,
  calculateRsiValues,
  calculateStochasticRsiSeries,
  calculateStochasticSeries,
  exponentialMovingAverageValues,
  scannerIndicatorColumn,
  scannerMacdPivotDivergenceValues,
  scannerExtremeColumn,
  scannerSupertrendValues,
  simpleMovingAverageValues,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';
import { computeSeriesMetrics, previousPeriodCloses } from '../src/metrics.ts';
import {
  AAPL_DAILY_BARS,
  TRADINGVIEW_AAPL,
  TRADINGVIEW_AAPL_TOLERANCE,
} from './fixtures/aapl-daily.ts';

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

test('performance matches TradingView: the open of the bar on or before the date N days back', () => {
  // Real CRWV lake bars around each anchor, as `[time, open, high, low, close, volume]`. The
  // expected values were returned by `scanner.tradingview.com/america/scan` for NASDAQ:CRWV after
  // the 2026-09-25 close. The Monday after each weekend target is present so an "on or after"
  // reading would pick it.
  const bars: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [1758720600000, 132.82, 133.8, 124.0601, 133.4, 26409243], // 2025-09-24
    [1758807000000, 130.075, 138.95, 125.8, 126.66, 48895644], // 2025-09-25: Y
    [1758893400000, 127.915, 129.38, 119.5, 120.34, 29939282],
    [1767191400000, 73.49, 73.675, 70.43, 71.61, 18122831], // 2025-12-31
    [1767364200000, 73.93, 81.17, 73.16, 79.32, 30050016], // 2026-01-02: YTD
    [1774531800000, 86.85, 88.26, 80.16, 80.45, 18468525],
    [1774618200000, 78.41, 79.4, 73.22, 74.81, 22249516], // 2026-03-27: 6M (03-29 is a Sunday)
    [1774877400000, 75.31, 75.46, 67.1501, 69.15, 27322027],
    [1782394200000, 105.28, 106.54, 98.42, 98.76, 21775782],
    [1782480600000, 95.18, 98.09, 93.5, 96.58, 47710996], // 2026-06-26: 3M (06-27 is a Saturday)
    [1782739800000, 98.38, 98.47, 89.55, 95.51, 21983453],
    [1787664600000, 88.27, 90.25, 87.5, 88.04, 14224404],
    [1787751000000, 86.89, 89.9107, 86.75, 88.01, 14058068], // 2026-08-26: 1M
    [1787837400000, 90.75, 91.81, 86.51, 86.8, 19874007],
    [1789651800000, 81.45, 82.43, 78.27, 79.88, 79521618],
    [1789738200000, 79.83, 81.74, 79.16, 81.36, 66344211], // 2026-09-18: W
    [1790256600000, 88.905, 91.1225, 85.9362, 90.13, 33687935],
    [1790343000000, 90.365, 90.91, 86.8, 87.59, 23558051], // 2026-09-25
  ];
  const candles = bars.map(([time, open, high, low, close, volume]) => ({
    time, open, high, low, close, volume,
  }));
  const metrics = computeSeriesMetrics(candles, null, 'America/New_York');
  assert.ok(metrics);
  const tradingView = {
    'Perf.W': 9.72065639483904,
    'Perf.1M': 0.8056162964668003,
    'Perf.3M': -7.9743643622609826,
    'Perf.6M': 11.70769034561919,
    'Perf.Y': -32.66192581203151,
    'Perf.YTD': 18.476937643717022,
  };
  for (const [key, expected] of Object.entries(tradingView)) {
    assert.ok(Math.abs(metrics.values[key] - expected) < 1e-9, `${key}: ${metrics.values[key]}`);
  }
});

test('performance anchors by exchange date, so a winter bar an hour later is still that day', () => {
  // A daily bar is stamped at the New York open: 14:30Z in winter, 13:30Z in summer. From
  // 2026-04-01, one month back is 2026-03-02, whose bar sits an hour past the same instant.
  const bar = (time: number, open: number, close: number): Candle => ({
    time, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 1_000,
  });
  const candles = [
    bar(Date.UTC(2026, 1, 27, 14, 30), 50, 51),
    bar(Date.UTC(2026, 2, 2, 14, 30), 60, 61),
    bar(Date.UTC(2026, 3, 1, 13, 30), 70, 72),
  ];
  const metrics = computeSeriesMetrics(candles, null, 'America/New_York');
  assert.ok(metrics);
  assert.equal(metrics.values['Perf.1M'], ((72 - 60) / 60) * 100);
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

test('the price extremes are the window own high and low, measured by the calendar', () => {
  // 400 daily bars ending 2021-02-03, so every window below is covered except All Time.
  const candles = buildCandles(400);
  const metrics = computeSeriesMetrics(candles);
  assert.notEqual(metrics, null);
  const asOf = candles[candles.length - 1].time;

  for (const [period, opened] of [
    ['52W', asOf - 364 * DAY_MS],
    ['1M', Date.UTC(2021, 0, 3)],
    ['3M', Date.UTC(2020, 10, 3)],
    ['6M', Date.UTC(2020, 7, 3)],
  ] as const) {
    const inWindow = candles.filter((candle) => candle.time >= opened);
    assert.equal(
      metrics!.values[scannerExtremeColumn('high', period)],
      Math.max(...inWindow.map((candle) => candle.high)),
      `${period} high`,
    );
    assert.equal(
      metrics!.values[scannerExtremeColumn('low', period)],
      Math.min(...inWindow.map((candle) => candle.low)),
      `${period} low`,
    );
  }

  // Longer windows cannot be tighter than shorter ones, which is the cheapest guard against a
  // window quietly reading the wrong slice of the series.
  assert.ok(
    metrics!.values['High.52W'] >= metrics!.values['High.6M'] &&
      metrics!.values['High.6M'] >= metrics!.values['High.3M'] &&
      metrics!.values['High.3M'] >= metrics!.values['High.1M'],
  );
  assert.ok(
    metrics!.values['Low.52W'] <= metrics!.values['Low.6M'] &&
      metrics!.values['Low.6M'] <= metrics!.values['Low.3M'] &&
      metrics!.values['Low.3M'] <= metrics!.values['Low.1M'],
  );
});

test('month windows clamp month-end and preserve leap-day boundaries', () => {
  for (const [asOf, period, opened] of [
    [Date.UTC(2024, 2, 31), '1M', Date.UTC(2024, 1, 29)],
    [Date.UTC(2025, 2, 31), '1M', Date.UTC(2025, 1, 28)],
    [Date.UTC(2024, 4, 31), '3M', Date.UTC(2024, 1, 29)],
    [Date.UTC(2024, 7, 31), '6M', Date.UTC(2024, 1, 29)],
  ] as const) {
    const candles = buildCandles(400, asOf - 399 * DAY_MS).map((candle) => ({
      ...candle,
      high: candle.time === opened - DAY_MS ? 900 : candle.time === opened ? 200 : 100,
      low: candle.time === opened - DAY_MS ? 1 : candle.time === opened ? 20 : 50,
    }));
    const metrics = computeSeriesMetrics(candles)!;
    assert.equal(metrics.values[`High.${period}`], 200, `${period} includes its calendar boundary`);
    assert.equal(metrics.values[`Low.${period}`], 20, `${period} excludes the preceding date`);
  }
});

test('a window the history does not reach back through is absent, never a shorter one', () => {
  // Roughly six and a half months of bars: the 52-week window has no honest answer, the rest do.
  const candles = buildCandles(200);
  const metrics = computeSeriesMetrics(candles);
  assert.notEqual(metrics, null);
  assert.equal(metrics!.values['High.52W'], undefined);
  assert.equal(metrics!.values['Low.52W'], undefined);
  assert.equal(typeof metrics!.values['High.6M'], 'number');
  assert.equal(typeof metrics!.values['High.1M'], 'number');
  // A young listing has no 52-week high; writing its six-month high under that name would make
  // it answer a screen it cannot answer, which is the rule `Perf.Y` already follows.
  assert.notEqual(metrics!.values['High.6M'], metrics!.values['High.52W']);
});

test('All Time is written only when the whole-history aggregate is supplied', () => {
  const candles = buildCandles(400);
  assert.equal(computeSeriesMetrics(candles)!.values['High.All'], undefined);
  assert.equal(computeSeriesMetrics(candles)!.values['Low.All'], undefined);

  // The aggregate outruns the tail on purpose: the snapshot reads a bounded number of bars, so
  // an all-time high taken from it would silently be a four-year high.
  const withAll = computeSeriesMetrics(candles, { high: 999, low: 3 });
  assert.equal(withAll!.values['High.All'], 999);
  assert.equal(withAll!.values['Low.All'], 3);
  assert.ok(withAll!.values['High.All'] > withAll!.values['High.52W']);
});

test('a gap longer than the window leaves the window reading only the bars inside it', () => {
  // A year of history, then a nine-month hole, then a week of trading: the 1-month window sees
  // only the recent week even though the series is long.
  const older = buildCandles(250, Date.UTC(2019, 0, 1)).map((candle) => ({
    ...candle,
    high: 500,
    low: 400,
  }));
  const recent = buildCandles(5, Date.UTC(2020, 6, 1)).map((candle) => ({
    ...candle,
    high: 50,
    low: 40,
  }));
  const metrics = computeSeriesMetrics([...older, ...recent]);
  assert.equal(metrics!.values['High.1M'], 50);
  assert.equal(metrics!.values['Low.1M'], 40);
  assert.equal(metrics!.values['High.52W'], 500);
});

test('the Stochastic is written for all five served input sets, both plots', () => {
  const candles = buildCandles(600);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);

  // The reference screener writes an input set `%K length, %K smoothing, %D smoothing`, which is
  // the order `calculateStochasticSeries` takes. Recomputing each set here is what proves the
  // parsing in `computeSeriesMetrics` did not transpose two of the three.
  for (const parameters of SCANNER_INDICATOR_LENGTHS.stochastic) {
    const [period, kSmoothing, dSmoothing] = parameters.split(',').map(Number);
    const expected = calculateStochasticSeries(candles, period, kSmoothing, dSmoothing);
    const kColumn = scannerIndicatorColumn('stochastic', parameters, undefined, 0, 'k');
    const dColumn = scannerIndicatorColumn('stochastic', parameters, undefined, 0, 'd');
    assert.equal(metrics.values[kColumn], expected.k.at(-1), `${parameters} %K`);
    assert.equal(metrics.values[dColumn], expected.d.at(-1), `${parameters} %D`);
    assert.equal(metrics.previousValues[kColumn], expected.k.at(-2), `${parameters} %K previous`);
    assert.equal(metrics.previousValues[dColumn], expected.d.at(-2), `${parameters} %D previous`);
    // A bounded oscillator that leaves 0-100 is a formula bug, not an unusual market.
    for (const value of [metrics.values[kColumn], metrics.values[dColumn]]) {
      assert.ok(value >= 0 && value <= 100, `${parameters} must stay inside 0-100, got ${value}`);
    }
  }

  // TradingView's bare `Stoch.K`/`Stoch.D` are its 14,3,3 oscillator, and the other four sets
  // carry their own suffix. The five are genuinely different numbers, not aliases.
  assert.ok('Stoch.K' in metrics.values && 'Stoch.D' in metrics.values);
  assert.ok('Stoch.K_14_1_3' in metrics.values && 'Stoch.K_5_3_3' in metrics.values);
  assert.equal('Stoch.K_14_3_3' in metrics.values, false);
  assert.equal(
    new Set(
      SCANNER_INDICATOR_LENGTHS.stochastic.map(
        (parameters) => metrics.values[scannerIndicatorColumn('stochastic', parameters, undefined, 0, 'k')],
      ),
    ).size,
    SCANNER_INDICATOR_LENGTHS.stochastic.length,
  );
});

test('the Stochastic RSI and Money Flow are written at their shipped parameters', () => {
  const candles = buildCandles(600);
  const closes = candles.map((candle) => candle.close);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);

  // 14/14/3/3, which the filter panel states as the reference writes it: `3,3,14,14`.
  const stochasticRsi = calculateStochasticRsiSeries(closes, 14, 14, 3, 3);
  assert.equal(metrics.values['Stoch.RSI.K'], stochasticRsi.k.at(-1));
  assert.equal(metrics.values['Stoch.RSI.D'], stochasticRsi.d.at(-1));
  assert.equal(metrics.previousValues['Stoch.RSI.K'], stochasticRsi.k.at(-2));
  assert.equal(metrics.previousValues['Stoch.RSI.D'], stochasticRsi.d.at(-2));

  const moneyFlow = calculateMoneyFlowIndexValues(candles, 14);
  assert.equal(metrics.values.MoneyFlow, moneyFlow.at(-1));
  assert.equal(metrics.previousValues.MoneyFlow, moneyFlow.at(-2));

  for (const key of ['Stoch.RSI.K', 'Stoch.RSI.D', 'MoneyFlow'] as const) {
    const value = metrics.values[key];
    assert.ok(value >= 0 && value <= 100, `${key} must stay inside 0-100, got ${value}`);
  }
});

test('a series too short for an oscillator omits its key rather than writing a placeholder', () => {
  // 20 daily bars cannot fill a 14-period Stochastic RSI (14 RSI bars, then a 14-bar stochastic
  // window over them, then two smoothings), and an absent key is the honest answer: a filter
  // cannot match it, where a zero would read as "extremely oversold".
  const metrics = computeSeriesMetrics(buildCandles(20));
  assert.ok(metrics);
  assert.equal('Stoch.RSI.K' in metrics.values, false);
  assert.equal('Stoch.RSI.D' in metrics.values, false);
  // A 14-period Money Flow and a 5,3,3 Stochastic both fit inside twenty bars.
  assert.ok(Number.isFinite(metrics.values.MoneyFlow));
  assert.ok(Number.isFinite(metrics.values['Stoch.K_5_3_3']));
});

test('a flat series leaves the Stochastic undefined instead of reading zero', () => {
  // Every high equals every low, so the %K denominator is zero. That is "no range to measure",
  // not "at the bottom of the range", and writing 0 would make every halted symbol look oversold.
  const flat: Candle[] = Array.from({ length: 60 }, (_, index) => ({
    time: Date.UTC(2020, 0, 1) + index * DAY_MS,
    open: 50,
    high: 50,
    low: 50,
    close: 50,
    volume: 1_000,
  }));
  const metrics = computeSeriesMetrics(flat);
  assert.ok(metrics);
  assert.equal('Stoch.K' in metrics.values, false);
  assert.equal('Stoch.D' in metrics.values, false);
  assert.equal('Stoch.K_14_1_3' in metrics.values, false);
  assert.equal('Stoch.RSI.K' in metrics.values, false);
  // Typical price never moves, so neither flow side accumulates and the ratio is 0/0. The
  // implementation reports 100 for a zero negative side, matching the chart's own MFI.
  assert.equal(metrics.values.MoneyFlow, 100);
});

test('the three oscillators reproduce TradingView on real AAPL bars', () => {
  const candles: Candle[] = AAPL_DAILY_BARS.map(([time, open, high, low, close, volume]) => ({
    time, open, high, low, close, volume,
  }));
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  assert.equal(metrics.close, 319.97);

  // Every Stochastic set is fully determined by the last few bars, so these must land on
  // TradingView's own number to floating-point noise. A change here is a formula regression,
  // not market movement: the bars are frozen in the fixture.
  for (const column of [
    'Stoch.K', 'Stoch.D',
    'Stoch.K_14_1_3', 'Stoch.D_14_1_3',
    'Stoch.K_5_3_3', 'Stoch.D_5_3_3',
    'Stoch.K_6_3_3', 'Stoch.D_6_3_3',
    'Stoch.K_8_3_3', 'Stoch.D_8_3_3',
  ] as const) {
    const delta = Math.abs(metrics.values[column] - TRADINGVIEW_AAPL[column]);
    assert.ok(delta < 1e-9, `${column}: ours ${metrics.values[column]}, TradingView ${TRADINGVIEW_AAPL[column]}`);
  }

  // The other two carry a seed from history this fixture does not reach back to, so they are
  // pinned to a tolerance that is still far tighter than any threshold a filter screens on.
  for (const [column, tolerance] of [
    ['Stoch.RSI.K', 0.05],
    ['Stoch.RSI.D', 0.05],
    ['MoneyFlow', 0.01],
  ] as const) {
    const delta = Math.abs(metrics.values[column] - TRADINGVIEW_AAPL[column]);
    assert.ok(delta < tolerance, `${column}: ours ${metrics.values[column]}, TradingView ${TRADINGVIEW_AAPL[column]}, delta ${delta}`);
  }
});

test('the previous-bar reading is the value the series produced one bar ago', () => {
  // What every cross condition compares against. Recomputing the whole snapshot over the series
  // with its last bar removed is the only definition of "previous" that cannot drift.
  const candles: Candle[] = AAPL_DAILY_BARS.map(([time, open, high, low, close, volume]) => ({
    time, open, high, low, close, volume,
  }));
  const full = computeSeriesMetrics(candles);
  const truncated = computeSeriesMetrics(candles.slice(0, -1));
  assert.ok(full && truncated);

  const columns = [
    ...SCANNER_INDICATOR_LENGTHS.stochastic.flatMap((parameters) =>
      ['k', 'd'].map((line) => scannerIndicatorColumn('stochastic', parameters, undefined, 0, line)),
    ),
    ...['srK', 'srD'].map((line) => scannerIndicatorColumn('stochasticRsi', undefined, undefined, 0, line)),
    scannerIndicatorColumn('mfi'),
  ];
  let checked = 0;
  for (const column of columns) {
    if (!(column in full.previousValues)) continue;
    assert.equal(full.previousValues[column], truncated.values[column], column);
    checked += 1;
  }
  assert.equal(checked, columns.length);
});

test('the Commodity channel index and both directional lines are written at their stated periods', () => {
  const candles = buildCandles(600);
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);

  // The panel states one period for each of these, and this is where that statement is held to
  // the maths behind it: the same constant, recomputed independently, has to land on the value
  // the snapshot stored.
  const cci = calculateCommodityChannelIndexValues(
    candles.map((candle) => (candle.high + candle.low + candle.close) / 3),
    Number(SCANNER_CCI_LENGTH),
  );
  assert.equal(metrics.values.CCI20, cci.at(-1));
  assert.equal(metrics.previousValues.CCI20, cci.at(-2));
  assert.equal(scannerIndicatorColumn('cci'), 'CCI20');

  const dmi = calculateDmiSeries(candles, Number(SCANNER_DMI_LENGTH), Number(SCANNER_DMI_LENGTH));
  assert.equal(metrics.values['ADX+DI'], dmi.plusDi.at(-1));
  assert.equal(metrics.values['ADX-DI'], dmi.minusDi.at(-1));
  assert.equal(metrics.previousValues['ADX+DI'], dmi.plusDi.at(-2));
  assert.equal(metrics.previousValues['ADX-DI'], dmi.minusDi.at(-2));
  // The average is smoothed from the very pair now stored beside it, so folding three columns
  // into one call cannot have changed what `ADX` means.
  assert.equal(metrics.values.ADX, dmi.adx.at(-1));

  for (const key of ['ADX', 'ADX+DI', 'ADX-DI'] as const) {
    const value = metrics.values[key];
    assert.ok(value >= 0 && value <= 100, `${key} must stay inside 0-100, got ${value}`);
  }
});

test('each new column appears only once its own window is filled', () => {
  // An absent key is the honest answer for a listing too young to have the reading: a filter
  // cannot match it, where a zero would read as "sitting exactly on its own average". The three
  // boundaries differ, and the average is the deepest of them because it is smoothed from the
  // pair rather than measured directly -- fourteen bars for the lines, fourteen more for it.
  const at = (bars: number): Record<string, boolean> => {
    const metrics = computeSeriesMetrics(buildCandles(bars));
    assert.ok(metrics);
    return {
      cci: 'CCI20' in metrics.values,
      di: 'ADX+DI' in metrics.values,
      adx: 'ADX' in metrics.values,
    };
  };
  assert.deepEqual(at(14), { cci: false, di: false, adx: false });
  assert.deepEqual(at(15), { cci: false, di: true, adx: false });
  assert.deepEqual(at(20), { cci: true, di: true, adx: false });
  assert.deepEqual(at(30), { cci: true, di: true, adx: true });
});

test('a window with no deviation reads the Commodity channel index as zero, not as infinity', () => {
  // Every typical price identical, so the mean absolute deviation is zero and the ratio is 0/0.
  // Zero is the reading the chart and TradingView both draw: the source is on its own average.
  const flat: Candle[] = Array.from({ length: 60 }, (_, index) => ({
    time: Date.UTC(2020, 0, 1) + index * DAY_MS,
    open: 50, high: 50, low: 50, close: 50, volume: 1_000,
  }));
  const metrics = computeSeriesMetrics(flat);
  assert.ok(metrics);
  assert.equal(metrics.values.CCI20, 0);
  // No directional movement at all: neither line can be computed, so neither is written.
  assert.equal('ADX+DI' in metrics.values, false);
  assert.equal('ADX-DI' in metrics.values, false);
});

test('the Commodity channel index and the DMI family reproduce TradingView on real AAPL bars', () => {
  const candles: Candle[] = AAPL_DAILY_BARS.map(([time, open, high, low, close, volume]) => ({
    time, open, high, low, close, volume,
  }));
  const metrics = computeSeriesMetrics(candles);
  assert.ok(metrics);
  assert.equal(metrics.close, 319.97);

  // Tolerances rather than equality, and the fixture states exactly why for each column: two
  // divergent bars for the index, ninety bars of Wilder seeding for the directional family.
  // Neither is loose enough to hide a formula change -- 0.4 on a reading of 103, 0.7 on 25.
  for (const [column, ours] of [
    ['CCI20', metrics.values.CCI20],
    ['CCI20[1]', metrics.previousValues.CCI20],
    ['ADX', metrics.values.ADX],
    ['ADX+DI', metrics.values['ADX+DI']],
    ['ADX-DI', metrics.values['ADX-DI']],
  ] as const) {
    const theirs = TRADINGVIEW_AAPL[column];
    const tolerance = TRADINGVIEW_AAPL_TOLERANCE[column];
    const delta = Math.abs(ours - theirs);
    assert.ok(delta < tolerance, `${column}: ours ${ours}, TradingView ${theirs}, delta ${delta}`);
  }

  // The sign of the spread is the whole point of the pair, and it is not a tolerance question:
  // AAPL closed this session with the positive line above the negative one.
  assert.ok(metrics.values['ADX+DI'] > metrics.values['ADX-DI']);
  assert.equal(
    metrics.values['ADX+DI'] > metrics.values['ADX-DI'],
    TRADINGVIEW_AAPL['ADX+DI'] > TRADINGVIEW_AAPL['ADX-DI'],
  );
});

test('the previous-bar reading of the new columns is the value one bar ago', () => {
  const candles: Candle[] = AAPL_DAILY_BARS.map(([time, open, high, low, close, volume]) => ({
    time, open, high, low, close, volume,
  }));
  const full = computeSeriesMetrics(candles);
  const truncated = computeSeriesMetrics(candles.slice(0, -1));
  assert.ok(full && truncated);

  const columns = [
    scannerIndicatorColumn('cci'),
    scannerIndicatorColumn('adx'),
    ...['plusDi', 'minusDi'].map((line) => scannerIndicatorColumn('dmi', undefined, undefined, 0, line)),
  ];
  for (const column of columns) {
    assert.equal(full.previousValues[column], truncated.values[column], column);
  }
});

/** New York sessions keyed at 09:30 (14:30 UTC in winter), closing at 100 + the day of the month. */
const newYorkSessions = (dates: ReadonlyArray<readonly [number, number]>): Candle[] =>
  dates.map(([month, day]) => {
    const close = 100 + day + month * 0.01;
    return {
      time: Date.UTC(2026, month, day, month >= 10 ? 14 : 13, 30),
      open: close - 1,
      high: close + 1,
      low: close - 2,
      close,
      volume: 1_000_000,
    };
  });

test('previous_week_close and previous_month_close are the closes before the last bar’s week and month', () => {
  // 2026-11-16 to 2026-12-10, without Thanksgiving (Thursday 11-26).
  const november = [16, 17, 18, 19, 20, 23, 24, 25, 27, 30].map((day) => [10, day] as const);
  const december = [1, 2, 3, 4, 7, 8, 9, 10].map((day) => [11, day] as const);
  const candles = newYorkSessions([...november, ...december]);
  const thursday = previousPeriodCloses(candles, 'America/New_York');
  // Friday 12-04 closes the week before; Monday 11-30 is November's last session.
  assert.equal(thursday.previous_week_close, 100 + 4 + 0.11);
  assert.equal(thursday.previous_month_close, 100 + 30 + 0.1);

  // On a week's first session the reference is the session before it; a holiday Thursday does not
  // move a week's last session.
  const monday = previousPeriodCloses(newYorkSessions([...november, [11, 1], [11, 2], [11, 3], [11, 4], [11, 7]]), 'America/New_York');
  assert.equal(monday.previous_week_close, 100 + 4 + 0.11);
  const afterThanksgiving = previousPeriodCloses(newYorkSessions(november.slice(0, 9)), 'America/New_York');
  assert.equal(afterThanksgiving.previous_week_close, 100 + 20 + 0.1);

  // A tail that starts inside the last bar's month has no month reference.
  const decemberOnly = previousPeriodCloses(newYorkSessions(december), 'America/New_York');
  assert.equal(decemberOnly.previous_month_close, undefined);
  assert.equal(decemberOnly.previous_week_close, 100 + 4 + 0.11);
});

/** One New York session per [month, day, close], keyed at 09:30 (EST from November). */
const sessionsWithCloses = (sessions: ReadonlyArray<readonly [number, number, number]>): Candle[] =>
  sessions.map(([month, day, close]) => ({
    time: Date.UTC(2026, month, day, month >= 10 || month <= 1 ? 14 : 13, 30),
    open: close,
    high: close,
    low: close,
    close,
    volume: 1_000,
  }));

test('AVGO: the daily closes TradingView reports as close[1]|1W and close[1]|1M', () => {
  // Monday 11-30 closed November at 324.30 and Friday 12-04 closed the week at 317.18; the row is
  // Wednesday 12-09.
  const candles = sessionsWithCloses([
    [10, 27, 330], [10, 30, 324.3], [11, 1, 322], [11, 2, 320], [11, 3, 318], [11, 4, 317.18],
    [11, 7, 316], [11, 8, 315], [11, 9, 316.37],
  ]);
  assert.deepEqual(previousPeriodCloses(candles, 'America/New_York'), {
    previous_week_close: 317.18,
    previous_month_close: 324.3,
  });
});

test('a Monday holiday and a month opening on a weekend keep the period before', () => {
  // Monday 2026-01-19 (Martin Luther King Jr. Day) is closed: Tuesday's week closed Friday 01-16.
  const afterHoliday = sessionsWithCloses([[0, 15, 10], [0, 16, 11], [0, 20, 12]]);
  assert.equal(previousPeriodCloses(afterHoliday, 'America/New_York').previous_week_close, 11);
  // 2026-11-01 is a Sunday: Monday 11-02 is November's first session and Friday 10-30 closed October.
  const newMonth = sessionsWithCloses([[9, 29, 20], [9, 30, 21], [10, 2, 22]]);
  const closes = previousPeriodCloses(newMonth, 'America/New_York');
  assert.equal(closes.previous_month_close, 21);
  assert.equal(closes.previous_week_close, 21);
});

test('a tail with no bar before the period has no reference', () => {
  const thisWeek = sessionsWithCloses([[11, 7, 1], [11, 8, 2], [11, 9, 3]]);
  assert.deepEqual(previousPeriodCloses(thisWeek, 'America/New_York'), {});
  assert.deepEqual(previousPeriodCloses([], 'America/New_York'), {});
});

test('a UTC calendar (crypto) dates the week by UTC, not New York', () => {
  // Bars at 02:00 UTC, 2026-12-01 to 2026-12-07: the last is Monday in UTC, Sunday evening in New York.
  const candles = Array.from({ length: 7 }, (_, index) => ({
    time: Date.UTC(2026, 11, 1 + index, 2),
    open: 100,
    high: 102,
    low: 98,
    close: 100 + index,
    volume: 1_000,
  }));
  assert.equal(previousPeriodCloses(candles).previous_week_close, 105);
  assert.equal(previousPeriodCloses(candles, 'Etc/UTC').previous_week_close, 105);
  assert.equal(previousPeriodCloses(candles, 'America/New_York').previous_week_close, undefined);
});

test('previous_values.average_volume_10d_calc is the mean of the 10 bars before the last (GPI)', () => {
  // GPI's last 11 daily volumes on 2026-12-10, oldest first. TradingView: Rel vol 3.24-3.28.
  const volumes = [136_350, 68_882, 217_902, 143_707, 175_936, 109_508, 129_928, 163_177, 152_165, 133_015, 469_862];
  const candles = buildCandles(30).map((candle, index, all) => ({
    ...candle,
    volume: index >= all.length - volumes.length ? volumes[index - (all.length - volumes.length)] : 100_000,
  }));
  const metrics = computeSeriesMetrics(candles)!;
  const previousTen = volumes.slice(0, 10).reduce((sum, volume) => sum + volume, 0) / 10;
  assert.equal(metrics.previousValues.average_volume_10d_calc, previousTen);
  assert.equal(previousTen, 143_057);
  assert.equal((469_862 / previousTen).toFixed(2), '3.28');
  // The stored relative volume and the current mean are unchanged: their mean includes the bar.
  const lastTen = volumes.slice(1).reduce((sum, volume) => sum + volume, 0) / 10;
  assert.equal(metrics.values.average_volume_10d_calc, lastTen);
  assert.equal(metrics.values.relative_volume_10d_calc, 469_862 / lastTen);

  // Ten bars have a mean of their own but none before the last.
  const short = computeSeriesMetrics(buildCandles(10))!;
  assert.equal(typeof short.values.average_volume_10d_calc, 'number');
  assert.equal(short.previousValues.average_volume_10d_calc, undefined);
});
