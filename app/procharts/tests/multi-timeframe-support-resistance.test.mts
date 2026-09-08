import assert from 'node:assert/strict';
import test from 'node:test';
import type { Candle } from '../../../packages/scanner-core/src/indicators.ts';
import {
  SNR_DEFAULT_PERIOD,
  SNR_TIMEFRAMES,
  aggregateSupportResistanceCandles,
  calculateMultiTimeframeSupportResistance,
  calculateSupportResistanceSnapshot,
  calculateSupportResistanceSeries,
  type SupportResistanceTimeframe,
} from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';

const candle = (date: string, high: number, low = high / 2): Candle => ({
  time: Date.parse(date),
  open: (high + low) / 2,
  high,
  low,
  close: (high + low) / 2,
  volume: 100,
});

const sources = (
  overrides: Partial<Record<SupportResistanceTimeframe, readonly Candle[]>>,
): Record<SupportResistanceTimeframe, readonly Candle[]> => ({
  '1D': [],
  '1W': [],
  '1M': [],
  ...overrides,
});

test('SNR retains the event after it leaves the rolling window and accepts equal extremes', () => {
  const highs = [20, 18, 16, 15, 16, 16, 14, 13];
  const lows = [2, 4, 6, 7, 6, 6, 8, 9];
  const input = highs.map((high, index) => candle(`2026-01-${index + 10}`, high, lows[index]));
  assert.deepEqual(calculateSupportResistanceSeries(input, 3), {
    resistance: [20, 20, 20, 20, 16, 16, 16, 16],
    support: [2, 2, 2, 2, 6, 6, 6, 6],
  });
});

test('SNR uses available history for a young listing and normalizes the zero-length Pine input', () => {
  const input = [candle('2026-01-02', 20, 2), candle('2026-01-05', 18, 4)];
  assert.equal(SNR_DEFAULT_PERIOD, 34);
  assert.deepEqual(SNR_TIMEFRAMES, ['1D', '1W', '1M']);
  assert.deepEqual(calculateSupportResistanceSeries([]), { resistance: [], support: [] });
  assert.deepEqual(calculateSupportResistanceSeries(input), {
    resistance: [20, 20],
    support: [2, 2],
  });
  assert.deepEqual(calculateSupportResistanceSeries(input, 0), {
    resistance: [20, 18],
    support: [2, 4],
  });
  assert.deepEqual(
    calculateSupportResistanceSeries(input, Number.NaN),
    calculateSupportResistanceSeries(input),
  );
});

test('SNR agrees with a literal valuewhen reference on deterministic price paths', () => {
  let randomState = 932_019;
  const random = (): number => {
    randomState = (Math.imul(randomState, 1_664_525) + 1_013_904_223) >>> 0;
    return randomState / 2 ** 32;
  };
  const input = Array.from({ length: 1_000 }, (_, index) => {
    const high = 100 + Math.floor(random() * 100);
    const low = 10 + Math.floor(random() * 50);
    return { ...candle('2026-01-01', high, low), time: index * 86_400_000 };
  });
  for (const period of [1, 2, 34, 100, 500]) {
    const actual = calculateSupportResistanceSeries(input, period);
    let resistance: number | null = null;
    let support: number | null = null;
    input.forEach((bar, index) => {
      const window = input.slice(Math.max(0, index - period + 1), index + 1);
      if (bar.high >= Math.max(...window.map((item) => item.high))) resistance = bar.high;
      if (bar.low <= Math.min(...window.map((item) => item.low))) support = bar.low;
      assert.equal(actual.resistance[index], resistance, `resistance ${period}/${index}`);
      assert.equal(actual.support[index], support, `support ${period}/${index}`);
    });
  }
});

test('weekly history updates on the final daily bar, with no future weekly values on earlier bars', () => {
  const chart = ['2026-01-05', '2026-01-09', '2026-01-12', '2026-01-13'].map((date) =>
    candle(date, 10),
  );
  const history = sources({
    '1D': chart,
    '1W': [candle('2026-01-05', 20), candle('2026-01-12', 40), candle('2026-01-19', 400)],
  });
  const historical = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1d',
  });
  assert.deepEqual(historical['1W'].resistance, [null, 20, 20, 20]);
  assert.deepEqual(historical['1D'].resistance, [10, 10, 10, 10]);
  const live = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1d',
    live: true,
  });
  assert.deepEqual(live['1W'].resistance, [null, 20, 20, 40]);
  assert.deepEqual(live['1W'].support, [null, 10, 10, 20]);
  assert.deepEqual(live['1M'].resistance, [null, null, null, null]);
});

test('daily higher timeframe values appear only on the last historical intraday bar', () => {
  const chart = [
    '2026-03-06T14:30:00Z',
    '2026-03-06T20:30:00Z',
    '2026-03-09T13:30:00Z',
    '2026-03-09T19:30:00Z',
  ].map((date) => candle(date, 10));
  const history = sources({
    '1D': [candle('2026-03-06T14:30:00Z', 20), candle('2026-03-09T13:30:00Z', 40)],
  });
  const result = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1h',
  });
  assert.deepEqual(result['1D'].resistance, [null, 20, 20, 20]);
});

test('monthly alignment uses calendar boundaries across leap February and a year change', () => {
  const chart = ['2023-12-29', '2024-01-02', '2024-01-31', '2024-02-29', '2024-03-01'].map((date) =>
    candle(date, 10),
  );
  const history = sources({
    '1M': [
      candle('2023-12-01', 20),
      candle('2024-01-01', 40),
      candle('2024-02-01', 60),
      candle('2024-03-01', 80),
    ],
  });
  const result = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1d',
  });
  assert.deepEqual(result['1M'].resistance, [20, 20, 40, 60, 60]);
});

test('lower timeframe mapping chooses the last completed source candle inside a chart period', () => {
  const chart = [candle('2026-01-01', 10), candle('2026-02-01', 10)];
  const history = sources({
    '1D': [candle('2026-01-29', 20), candle('2026-01-30', 40), candle('2026-02-02', 60)],
    '1W': [candle('2026-01-19', 80), candle('2026-01-26', 100), candle('2026-02-02', 120)],
  });
  const result = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1M',
  });
  assert.deepEqual(result['1D'].resistance, [40, 60]);
  assert.deepEqual(result['1W'].resistance, [80, 120]);
});

test('SNR calculations preserve source candles and completed historical prefixes', () => {
  const chart = ['2026-01-05', '2026-01-09', '2026-01-12', '2026-01-16', '2026-01-19'].map((date) =>
    Object.freeze(candle(date, 10)),
  );
  const history = sources({
    '1W': Object.freeze([candle('2026-01-05', 20), candle('2026-01-12', 40)]),
  });
  const before = structuredClone(history);
  const earlier = calculateMultiTimeframeSupportResistance(chart.slice(0, 3), history, 1);
  const later = calculateMultiTimeframeSupportResistance(chart, history, 1);
  assert.deepEqual(later['1W'].resistance.slice(0, 3), earlier['1W'].resistance);
  assert.deepEqual(history, before);
});

test('a partial replay bar replaces the finished same-timeframe provider candle', () => {
  const chart = [candle('2026-01-05T14:30:00Z', 20), candle('2026-01-06T14:30:00Z', 30)];
  const history = sources({
    '1D': [chart[0], candle('2026-01-06T14:30:00Z', 900), candle('2026-01-07T14:30:00Z', 999)],
  });
  const result = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1d',
    asOfTime: Date.parse('2026-01-06T15:30:00Z'),
  });
  assert.deepEqual(result['1D'].resistance, [20, 30]);
  assert.equal(history['1D'][1].high, 900);
});

test('weekly-chart replay excludes daily values after its revealed sub-bar cutoff', () => {
  const chart = [candle('2026-01-05', 20)];
  const history = sources({
    '1D': [candle('2026-01-05', 20), candle('2026-01-06', 40), candle('2026-01-07', 999)],
  });
  const options = { chartTimeframe: '1w', asOfTime: Date.parse('2026-01-06T18:00:00Z') };
  const replay = calculateMultiTimeframeSupportResistance(chart, history, 1, options);
  assert.deepEqual(replay['1D'].resistance, [20]);
  const live = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    ...options,
    live: true,
  });
  assert.deepEqual(live['1D'].resistance, [40]);
});

test('live chart extremes refresh only the terminal forming higher-timeframe level', () => {
  const chart = [candle('2026-01-05', 15), candle('2026-01-06', 35, 3)];
  const history = sources({
    '1W': [candle('2025-12-29', 10), candle('2026-01-05', 20)],
  });
  const before = structuredClone(history);
  const result = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1d',
    live: true,
    asOfTime: Date.parse('2026-01-06T18:00:00Z'),
  });
  assert.deepEqual(result['1W'].resistance, [10, 35]);
  assert.deepEqual(result['1W'].support, [5, 3]);
  assert.deepEqual(history, before);
});

test('a weekly bar spanning two months cannot transfer later-month extremes into the prior month', () => {
  const chart = [candle('2026-01-26', 999)];
  const history = sources({
    '1M': [candle('2025-12-01', 10), candle('2026-01-01', 20), candle('2026-02-01', 30)],
  });
  const live = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1w',
    live: true,
    asOfTime: Date.parse('2026-02-01T18:00:00Z'),
  });
  assert.deepEqual(live['1M'].resistance, [30]);
  const replay = calculateMultiTimeframeSupportResistance(chart, history, 1, {
    chartTimeframe: '1w',
    asOfTime: Date.parse('2026-01-30T18:00:00Z'),
  });
  assert.deepEqual(replay['1M'].resistance, [10]);
});

test('shared daily aggregation preserves full OHLCV across holiday weeks and calendar months', () => {
  const daily = [
    candle('2025-12-31T14:30:00Z', 20, 10),
    candle('2026-01-02T14:30:00Z', 30, 5),
    candle('2026-01-05T14:30:00Z', 40, 4),
    candle('2026-01-06T14:30:00Z', 25, 6),
  ].map((bar) => Object.freeze(bar));
  const before = structuredClone(daily);
  assert.deepEqual(aggregateSupportResistanceCandles(daily, '1D'), daily);
  assert.deepEqual(aggregateSupportResistanceCandles(daily, '1W'), [
    {
      time: Date.parse('2025-12-29'),
      open: 15,
      high: 30,
      low: 5,
      close: 17.5,
      volume: 200,
    },
    {
      time: Date.parse('2026-01-05'),
      open: 22,
      high: 40,
      low: 4,
      close: 15.5,
      volume: 200,
    },
  ]);
  const monthly = aggregateSupportResistanceCandles(daily, '1M');
  assert.deepEqual(
    monthly.map((bar) => bar.time),
    [Date.parse('2025-12-01'), Date.parse('2026-01-01')],
  );
  assert.equal(monthly[1].open, 17.5);
  assert.equal(monthly[1].high, 40);
  assert.equal(monthly[1].low, 4);
  assert.equal(monthly[1].close, 15.5);
  assert.equal(monthly[1].volume, 300);
  assert.deepEqual(daily, before);
});

test('shared aggregation uses the session date through US daylight-saving shifts', () => {
  const daily = [
    candle('2026-03-06T14:30:00Z', 20),
    candle('2026-03-09T13:30:00Z', 30),
    candle('2026-03-10T13:30:00Z', 40),
  ];
  const weekly = aggregateSupportResistanceCandles(daily, '1W');
  assert.deepEqual(
    weekly.map((bar) => bar.time),
    [Date.parse('2026-03-02'), Date.parse('2026-03-09')],
  );
  assert.deepEqual(
    weekly.map((bar) => bar.high),
    [20, 40],
  );
  for (const timeframe of SNR_TIMEFRAMES) {
    assert.deepEqual(aggregateSupportResistanceCandles([], timeframe), []);
  }
});

test('adaptive snapshots reject an ancient retained event missing from a truncated daily tail', () => {
  const daily = Array.from({ length: 100 }, (_, index) => ({
    ...candle('2026-01-01', 1_000 - index, 500 - index),
    time: Date.parse('2026-01-01') + index * 86_400_000,
  }));
  const truncated = calculateSupportResistanceSnapshot(daily.slice(-40), '1D', 34, false);
  assert.deepEqual(truncated, { resistance: null, support: 401, complete: false });
  assert.deepEqual(calculateSupportResistanceSnapshot(daily, '1D', 34, true), {
    resistance: 1_000,
    support: 401,
    complete: true,
  });
});

test('certified adaptive snapshots equal full-history calculations after both complete-window events', () => {
  const daily = [40, 35, 30, 25, 20, 22, 24, 26, 28, 30].map((high, index) => ({
    ...candle('2026-01-01', high, 10 - index),
    time: Date.parse('2026-01-01') + index * 86_400_000,
  }));
  const full = calculateSupportResistanceSnapshot(daily, '1D', 3, true);
  const tail = calculateSupportResistanceSnapshot(daily.slice(4), '1D', 3, false);
  assert.equal(tail.complete, true);
  assert.deepEqual(tail, full);
});

test('adaptive monthly snapshots discard the incomplete first source bucket', () => {
  const daily = [
    candle('2026-01-01', 100, 1),
    candle('2026-01-30', 10, 5),
    candle('2026-02-02', 20, 4),
    candle('2026-03-02', 30, 3),
  ];
  const truncated = calculateSupportResistanceSnapshot(daily.slice(1), '1M', 3, false);
  assert.deepEqual(truncated, { resistance: null, support: null, complete: false });
  const full = calculateSupportResistanceSnapshot(daily, '1M', 3, true);
  assert.deepEqual(full, { resistance: 100, support: 1, complete: true });
  assert.deepEqual(calculateSupportResistanceSnapshot(daily.slice(1), '1M', 2, false), {
    resistance: 30,
    support: 3,
    complete: true,
  });
});

test('full-history snapshot accepts young listings and distinguishes unknown history from empty history', () => {
  const daily = [candle('2026-01-06', 20, 5)];
  for (const timeframe of SNR_TIMEFRAMES) {
    assert.deepEqual(calculateSupportResistanceSnapshot(daily, timeframe, 34, true), {
      resistance: 20,
      support: 5,
      complete: true,
    });
    assert.deepEqual(calculateSupportResistanceSnapshot(daily, timeframe, 34, false), {
      resistance: null,
      support: null,
      complete: false,
    });
    assert.deepEqual(calculateSupportResistanceSnapshot([], timeframe, 34, true), {
      resistance: null,
      support: null,
      complete: true,
    });
  }
});

test('every certified adaptive side agrees with the full daily-origin oracle across all timeframes', () => {
  const daily = Array.from({ length: 1_200 }, (_, index) => ({
    ...candle('2020-01-01', 100 + ((index * 37) % 23), 50 - ((index * 17) % 11)),
    time: Date.parse('2020-01-01') + index * 86_400_000,
  }));
  let certified = 0;
  for (const timeframe of SNR_TIMEFRAMES) {
    for (const period of [1, 2, 5, 34]) {
      const full = calculateSupportResistanceSnapshot(daily, timeframe, period, true);
      for (const length of [1, 40, 100, 500]) {
        const tail = calculateSupportResistanceSnapshot(
          daily.slice(-length),
          timeframe,
          period,
          false,
        );
        for (const side of ['resistance', 'support'] as const) {
          if (tail[side] === null) continue;
          certified += 1;
          assert.equal(tail[side], full[side], `${timeframe}/${period}/${length}/${side}`);
        }
      }
    }
  }
  assert.ok(certified > 50, 'exercise a substantial set of independently certified sides');
});
