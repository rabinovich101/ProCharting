import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_CANDLE_SERIES_LENGTH,
  canEvaluateCandleAlerts,
  createCandleSeriesAuthorityTracker,
  mergeOrderedCandleSeries,
  planCandleTailUpdate,
  preserveCandleViewRangeOnReplacement,
  replaceCanonicalCandleSeriesSuffix,
  updateOrderedCandleTail,
} from '../features/chart/lib/candle-series.ts';
import type { Candle } from '../features/chart/types/market.ts';

const candle = (time: number, close = time): Candle => ({
  time,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: time,
});

test('ordered batch merge is immutable, sorted, deduplicated, and incoming revisions win', () => {
  const existing = Object.freeze([
    Object.freeze(candle(1_000, 10)),
    Object.freeze(candle(2_000, 20)),
    Object.freeze(candle(4_000, 40)),
  ]);
  const incoming = Object.freeze([
    Object.freeze(candle(2_000, 21)),
    Object.freeze(candle(3_000, 30)),
    Object.freeze(candle(3_000, 31)),
    Object.freeze(candle(5_000, 50)),
  ]);

  const result = mergeOrderedCandleSeries(existing, incoming, { expectedIntervalMs: 1_000 });

  assert.deepEqual(
    result.candles.map(({ time, close }) => [time, close]),
    [
      [1_000, 10],
      [2_000, 21],
      [3_000, 31],
      [4_000, 40],
      [5_000, 50],
    ],
  );
  assert.deepEqual(result.metadata, {
    insertions: [
      { index: 2, count: 1 },
      { index: 4, count: 1 },
    ],
    replacedCount: 1,
    deduplicatedCount: 1,
    droppedFromStart: 0,
    gaps: [],
  });
  assert.equal(existing[1]?.close, 20);
  assert.equal(incoming[1]?.close, 30);
});

test('bounded merge reports retained insertion indexes, front drops, and real gaps', () => {
  const result = mergeOrderedCandleSeries(
    [candle(1_000), candle(2_000), candle(3_000)],
    [candle(5_000), candle(6_000)],
    { maximumLength: 4, expectedIntervalMs: 1_000 },
  );

  assert.deepEqual(
    result.candles.map(({ time }) => time),
    [2_000, 3_000, 5_000, 6_000],
  );
  assert.deepEqual(result.metadata.insertions, [{ index: 2, count: 2 }]);
  assert.equal(result.metadata.droppedFromStart, 1);
  assert.deepEqual(result.metadata.gaps, [
    {
      index: 2,
      previousTime: 3_000,
      currentTime: 5_000,
      missingBars: 1,
    },
  ]);
});

test('a gap whose left side was trimmed is not reported against the retained window', () => {
  const result = mergeOrderedCandleSeries([candle(1_000)], [candle(5_000), candle(6_000)], {
    maximumLength: 2,
    expectedIntervalMs: 1_000,
  });
  assert.deepEqual(
    result.candles.map(({ time }) => time),
    [5_000, 6_000],
  );
  assert.deepEqual(result.metadata.gaps, []);
});

test('tail planning is constant-shape and identifies duplicates, revisions, gaps, and late rows', () => {
  const last = candle(10_000, 10);
  assert.deepEqual(planCandleTailUpdate(undefined, last, 1_000), {
    kind: 'initialize',
    gap: null,
  });
  assert.deepEqual(planCandleTailUpdate(last, { ...last }, 1_000), {
    kind: 'duplicate',
    gap: null,
  });
  assert.deepEqual(planCandleTailUpdate(last, { ...last, close: 11 }, 1_000), {
    kind: 'replace',
    gap: null,
  });
  assert.deepEqual(planCandleTailUpdate(last, candle(9_000), 1_000), {
    kind: 'out-of-order',
    gap: null,
  });
  assert.deepEqual(planCandleTailUpdate(last, candle(13_000), 1_000), {
    kind: 'append',
    gap: {
      previousTime: 10_000,
      currentTime: 13_000,
      missingBars: 2,
    },
  });
});

test('tail updates enforce the cap and fall back to ordered insertion for a late revision', () => {
  const appended = updateOrderedCandleTail(
    [candle(1_000), candle(2_000), candle(3_000)],
    candle(4_000),
    { maximumLength: 3, expectedIntervalMs: 1_000 },
  );
  assert.deepEqual(
    appended.candles.map(({ time }) => time),
    [2_000, 3_000, 4_000],
  );
  assert.deepEqual(appended.metadata.insertions, [{ index: 2, count: 1 }]);
  assert.equal(appended.metadata.droppedFromStart, 1);

  const late = updateOrderedCandleTail(appended.candles, candle(2_500), { maximumLength: 3 });
  assert.deepEqual(
    late.candles.map(({ time }) => time),
    [2_500, 3_000, 4_000],
  );
  assert.equal(late.metadata.droppedFromStart, 1);
  assert.deepEqual(late.metadata.insertions, [{ index: 0, count: 1 }]);
});

test('series bounds and ordered input contracts reject unsafe values', () => {
  assert.equal(MAX_CANDLE_SERIES_LENGTH, 50_000);
  assert.throws(
    () => mergeOrderedCandleSeries([candle(2_000), candle(1_000)], []),
    /ordered by ascending timestamp/,
  );
  assert.throws(() => mergeOrderedCandleSeries([], [], { maximumLength: 0 }), /maximumLength/);
  assert.throws(
    () => planCandleTailUpdate(candle(1_000), candle(2_000), Number.NaN),
    /expectedIntervalMs/,
  );
});

test('alert evaluation requires an authoritative series and enough candles for a crossing', () => {
  assert.equal(canEvaluateCandleAlerts(true, 2), true);
  assert.equal(canEvaluateCandleAlerts(true, 1), false);
  assert.equal(canEvaluateCandleAlerts(false, 5_000), false);
  assert.equal(canEvaluateCandleAlerts(true, Number.NaN), false);
});

test('a newer transport authority invalidates only older work for the same series', () => {
  const tracker = createCandleSeriesAuthorityTracker();
  const btcSeries = 'binance-spot\u0000BTCUSDT\u00001m';
  const ethSeries = 'binance-spot\u0000ETHUSDT\u00001m';
  const btcBootstrap = tracker.capture(btcSeries);
  const ethBootstrap = tracker.capture(ethSeries);

  assert.equal(tracker.isCurrent(btcSeries, btcBootstrap), true);
  assert.equal(tracker.advance(btcSeries), 1);
  assert.equal(tracker.isCurrent(btcSeries, btcBootstrap), false);
  assert.equal(tracker.isCurrent(ethSeries, ethBootstrap), true);
  assert.equal(
    tracker.isCurrent(btcSeries, tracker.capture(btcSeries)),
    true,
  );
});

test('canonical latest-N replacement removes missing suffix rows and treats empty as a tombstone', () => {
  const existing = [candle(100), candle(200), candle(300), candle(400)];
  assert.deepEqual(
    replaceCanonicalCandleSeriesSuffix(existing, [candle(250), candle(400, 401)]),
    [candle(100), candle(200), candle(250), candle(400, 401)],
  );
  assert.deepEqual(replaceCanonicalCandleSeriesSuffix(existing, []), []);
});

test('replacement viewport mapping preserves a manual time anchor and latest-follow offset', () => {
  const existing = [candle(100), candle(200), candle(300), candle(400)];
  const manualRange = { startIndex: 1.25, endIndex: 3.25, candlesPerView: 2 };
  assert.deepEqual(
    preserveCandleViewRangeOnReplacement(
      existing,
      [candle(50), ...existing, candle(500)],
      manualRange,
      false,
    ),
    { startIndex: 2.25, endIndex: 4.25, candlesPerView: 2 },
  );
  assert.deepEqual(
    preserveCandleViewRangeOnReplacement(
      existing,
      [candle(100), candle(300), candle(400)],
      manualRange,
      false,
    ),
    { startIndex: 1.25, endIndex: 3.25, candlesPerView: 2 },
  );

  const latestRange = { startIndex: 1, endIndex: 5, candlesPerView: 4 };
  assert.deepEqual(
    preserveCandleViewRangeOnReplacement(
      existing,
      [...existing, candle(500), candle(600)],
      latestRange,
      true,
    ),
    { startIndex: 3, endIndex: 7, candlesPerView: 4 },
  );
  assert.strictEqual(
    preserveCandleViewRangeOnReplacement(existing, [], manualRange, false),
    manualRange,
  );
});
