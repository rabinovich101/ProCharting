import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scannerCandlestickPatternValues, type Candle } from '../../../packages/scanner-core/src/index.ts';
import {
  aggregateScannerSessionCandles,
  scannerSessionCandlestickValues,
} from '../src/candlestick-timeframes.ts';

const candle = (time: string, open = 10, close = 12): Candle => ({
  time: Date.parse(time),
  open,
  high: 16,
  low: 4,
  close,
  volume: 100,
});

test('two-hour candles retain the New York session anchor across DST', () => {
  const source = [
    candle('2026-03-06T14:30:00Z', 10, 12),
    candle('2026-03-06T15:30:00Z', 12, 14),
    candle('2026-03-09T13:30:00Z', 14, 12),
    candle('2026-03-09T14:30:00Z', 12, 10),
  ];
  const before = structuredClone(source);
  const result = aggregateScannerSessionCandles(source, 2);
  assert.deepEqual(result, [
    { ...source[0], close: 14, volume: 200 },
    { ...source[2], close: 10, volume: 200 },
  ]);
  assert.deepEqual(source, before, 'aggregation does not mutate hourly source candles');
});

test('a truncated leading bucket is excluded while the forming trailing bucket remains', () => {
  const source = [
    candle('2026-09-24T14:30:00Z'), // 10:30 NY: 09:30 source was outside the loaded tail.
    candle('2026-09-24T15:30:00Z', 12, 13),
    candle('2026-09-24T16:30:00Z', 13, 14),
    candle('2026-09-24T17:30:00Z', 14, 15),
  ];
  assert.deepEqual(aggregateScannerSessionCandles(source, 2), [
    { ...source[1], close: 14, volume: 200 },
    source[3],
  ]);
});

test('gaps do not shift subsequent buckets and sessions never merge', () => {
  const source = [
    candle('2026-09-24T13:30:00Z'),
    candle('2026-09-24T16:30:00Z'), // Missing hours retain the 11:30 NY bucket anchor.
    candle('2026-09-24T19:30:00Z'), // The final regular-session candle is only 30 minutes.
    candle('2026-09-25T13:30:00Z'),
  ];
  assert.deepEqual(
    aggregateScannerSessionCandles(source, 2).map(({ time }) => time),
    [
      Date.parse('2026-09-24T13:30:00Z'),
      Date.parse('2026-09-24T15:30:00Z'),
      Date.parse('2026-09-24T19:30:00Z'),
      Date.parse('2026-09-25T13:30:00Z'),
    ],
  );
});

test('two-hour patterns derive merged OHLC values instead of reusing hourly flags', () => {
  const source = [candle('2026-09-24T13:30:00Z', 10, 14), candle('2026-09-24T14:30:00Z', 14, 10)];
  assert.equal(scannerCandlestickPatternValues(source)['Candle.Doji'], 0);
  const values = scannerSessionCandlestickValues(source, 'stocks', 1_000);
  assert.equal(values['Candle.Doji|120'], 1);
  assert.equal(values['Candle.Ready|120'], 1);
  assert.equal(values['Candle.Doji'], undefined);
});

test('four-hour candles use 09:30 and 13:30 session buckets rather than UTC boundaries', () => {
  const source = Array.from({ length: 7 }, (_, hour) => ({
    ...candle('2026-09-24T13:30:00Z', 10 + hour, 11 + hour),
    time: Date.parse('2026-09-24T13:30:00Z') + hour * 60 * 60_000,
    high: 20,
  }));
  assert.deepEqual(aggregateScannerSessionCandles(source, 4), [
    { ...source[0], close: 14, volume: 400 },
    { ...source[4], close: 17, volume: 300 },
  ]);
});

test('unknown index sessions and tails with no valid bucket leave readiness absent', () => {
  assert.deepEqual(scannerSessionCandlestickValues([candle('2026-09-24T13:30:00Z')], 'indices', 1_000), {});
  assert.deepEqual(scannerSessionCandlestickValues([candle('2026-09-24T14:30:00Z')], 'stocks', 1_000), {});
  assert.deepEqual(scannerSessionCandlestickValues([], 'stocks', 1_000), {});
});
