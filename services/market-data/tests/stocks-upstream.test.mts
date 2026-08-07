import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  aggregateCandles,
  clampYahooStart,
  parseYahooCandles,
  supportsAlpacaIntradayHistory,
  YAHOO_MAX_LOOKBACK_MS,
} from '../src/upstream/stocks.ts';

const DAY = 24 * 60 * 60 * 1000;

const yahooPayload = (timestamps: number[], closes: number[]) => ({
  chart: {
    result: [
      {
        timestamp: timestamps,
        indicators: {
          quote: [
            {
              open: closes,
              high: closes.map((close) => close + 1),
              low: closes.map((close) => close - 1),
              close: closes,
              volume: closes.map(() => 1000),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

test('parseYahooCandles converts seconds to sorted millisecond candles', () => {
  const candles = parseYahooCandles(yahooPayload([1_700_000_200, 1_700_000_000, 1_700_000_100], [3, 1, 2]), 'AAPL');
  assert.equal(candles.length, 3);
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [1_700_000_000_000, 1_700_000_100_000, 1_700_000_200_000],
  );
  assert.deepEqual(
    candles.map((candle) => candle.close),
    [1, 2, 3],
  );
  assert.equal(candles[0]!.high, 2);
  assert.equal(candles[0]!.low, 0);
  assert.equal(candles[0]!.volume, 1000);
});

test('parseYahooCandles drops bars with null prices', () => {
  const payload = yahooPayload([1_700_000_000, 1_700_000_100], [10, 20]);
  (payload.chart.result[0]!.indicators.quote[0]!.open as (number | null)[])[1] = null;
  const candles = parseYahooCandles(payload, 'AAPL');
  assert.equal(candles.length, 1);
  assert.equal(candles[0]!.close, 10);
});

test('parseYahooCandles throws on an empty or broken payload', () => {
  assert.throws(() => parseYahooCandles({ chart: { result: [], error: { description: 'No data' } } }, 'AAPL'));
  assert.throws(() => parseYahooCandles(yahooPayload([], []), 'AAPL'));
});

test('aggregateCandles folds 60m bars into 4h buckets', () => {
  const hour = 60 * 60 * 1000;
  const base = Math.floor(1_700_000_000_000 / (4 * hour)) * (4 * hour);
  const bars = [0, 1, 2, 3, 4].map((index) => ({
    time: base + index * hour,
    open: 100 + index,
    high: 110 + index,
    low: 90 - index,
    close: 105 + index,
    volume: 10,
  }));

  const aggregated = aggregateCandles(bars, 4 * hour);
  assert.equal(aggregated.length, 2);
  assert.deepEqual(aggregated[0], {
    time: base,
    open: 100,
    high: 113,
    low: 87,
    close: 108,
    volume: 40,
  });
  assert.deepEqual(aggregated[1], { ...bars[4] });
});

test('clampYahooStart clamps to the per-interval lookback cap', () => {
  const end = 1_800_000_000_000;
  assert.equal(clampYahooStart('1m', 0, end), end - YAHOO_MAX_LOOKBACK_MS['1m']!);
  assert.equal(clampYahooStart('5m', 0, end), end - 60 * DAY);
  assert.equal(clampYahooStart('1h', 0, end), end - 730 * DAY);
  // Daily and up are uncapped: the requested start passes through.
  assert.equal(clampYahooStart('1d', 0, end), 0);
  assert.equal(clampYahooStart('1d', 1_000_000_000_000, end), 1_000_000_000_000);
});

test('supportsAlpacaIntradayHistory only matches US intraday symbols', () => {
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1m'), true);
  assert.equal(supportsAlpacaIntradayHistory('BRK.B', '15m'), true);
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1d'), false);
  assert.equal(supportsAlpacaIntradayHistory('^GSPC', '1m'), false);
  assert.equal(supportsAlpacaIntradayHistory('000001.SS', '1m'), false);
});
