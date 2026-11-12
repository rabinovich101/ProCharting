import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  getStockStreamTailBarLimit,
  parseStockStreamSubscriptions,
} from '../app/api/stocks/stream/_lib.ts';
import {
  applyCanonicalStockCandle,
  applyLegacyStockMinuteCandle,
  createCanonicalStockBarsDelta,
  createStockStreamSearchParams,
  parseCanonicalStockCandles,
  preserveCandleWindowAfterInsertion,
  STOCK_STREAM_POLL_MS,
  stockCandleRevision,
  stockSeriesKey,
  type CanonicalStockCandle,
} from '../lib/stock-stream.ts';

const uiFinal: CanonicalStockCandle = {
  time: Date.UTC(2026, 7, 21, 13, 30),
  open: 597,
  high: 597,
  low: 515,
  close: 559,
  volume: 448_400,
};

test('stock stream cadence is ten seconds and subscriptions isolate symbol plus timeframe', () => {
  assert.equal(STOCK_STREAM_POLL_MS, 10_000);
  assert.equal(getStockStreamTailBarLimit('1m'), 32);
  assert.equal(getStockStreamTailBarLimit('5m'), 10);
  assert.equal(getStockStreamTailBarLimit('1d'), 10);
  const url = new URL('https://example.test/api/stocks/stream');
  for (const series of ['UI|1d', 'UI|5m', 'MSFT|1d', 'UI|1d', 'bad/path|1d', 'UI|2m']) {
    url.searchParams.append('series', series);
  }

  assert.deepEqual(parseStockStreamSubscriptions(url), [
    { symbol: 'MSFT', timeframe: '1d' },
    { symbol: 'UI', timeframe: '1d' },
    { symbol: 'UI', timeframe: '5m' },
  ]);
  assert.notEqual(
    stockSeriesKey({ symbol: 'UI', timeframe: '1d' }),
    stockSeriesKey({ symbol: 'UI', timeframe: '5m' }),
  );
});

test('stock stream rollout query works with both new and previous relays', () => {
  const params = createStockStreamSearchParams([
    { symbol: 'UI', timeframe: '5m' },
    { symbol: 'MSFT', timeframe: '1d' },
    { symbol: 'UI', timeframe: '1d' },
    { symbol: 'UI', timeframe: '1d' },
  ]);

  assert.deepEqual(params.getAll('series'), ['MSFT|1d', 'UI|1d', 'UI|5m']);
  assert.equal(params.get('symbols'), 'MSFT,UI');
  assert.deepEqual(
    parseStockStreamSubscriptions(new URL(`https://example.test/api/stocks/stream?${params}`)),
    [
      { symbol: 'MSFT', timeframe: '1d' },
      { symbol: 'UI', timeframe: '1d' },
      { symbol: 'UI', timeframe: '5m' },
    ],
  );
  assert.deepEqual(
    parseStockStreamSubscriptions(
      new URL('https://example.test/api/stocks/stream?symbols=ui,MSFT,ui'),
    ),
    [
      { symbol: 'MSFT', timeframe: '1m' },
      { symbol: 'UI', timeframe: '1m' },
    ],
  );
});

test('canonical tuple parsing sorts and deduplicates valid rows', () => {
  assert.deepEqual(
    parseCanonicalStockCandles([
      [uiFinal.time + 60_000, 560, 562, 558, 561, 1_000],
      [uiFinal.time, 597, 597, 515, 540, 300_000],
      { ...uiFinal, revision: stockCandleRevision(uiFinal) },
    ]),
    [
      uiFinal,
      { time: uiFinal.time + 60_000, open: 560, high: 562, low: 558, close: 561, volume: 1_000 },
    ],
  );
});

test('canonical tuple parsing rejects a malformed batch atomically', () => {
  assert.equal(
    parseCanonicalStockCandles([
      [uiFinal.time, 597, 597, 515, 540, 300_000],
      ['bad', 1, 1, 1, 1, 1],
    ]),
    null,
  );
  assert.equal(parseCanonicalStockCandles({ candles: [] }), null);
  assert.equal(parseCanonicalStockCandles([[0, 1, 1, 1, 1, 1]]), null);
});

test('OHLCV revision includes every field and is independent of object property order', () => {
  assert.equal(
    stockCandleRevision(uiFinal),
    stockCandleRevision({
      volume: uiFinal.volume,
      close: uiFinal.close,
      low: uiFinal.low,
      high: uiFinal.high,
      open: uiFinal.open,
      time: uiFinal.time,
    }),
  );
  for (const field of ['time', 'open', 'high', 'low', 'close', 'volume'] as const) {
    const revised = { ...uiFinal, [field]: uiFinal[field] + 1 };
    assert.notEqual(stockCandleRevision(revised), stockCandleRevision(uiFinal), field);
  }
});

test('canonical same-time rows replace exactly and never add cumulative volume', () => {
  const stale = { ...uiFinal, high: 595, close: 540, volume: 300_000 };
  const first = applyCanonicalStockCandle([stale], uiFinal);
  assert.equal(first.appended, false);
  assert.equal(first.insertedAt, null);
  assert.deepEqual(first.candles, [uiFinal]);
  assert.equal(first.candles[0]!.volume, 448_400);

  const repeated = applyCanonicalStockCandle(first.candles, { ...uiFinal });
  assert.equal(repeated.candles, first.candles);

  const newer = { ...uiFinal, time: uiFinal.time + 24 * 60 * 60 * 1000, close: 560 };
  const appended = applyCanonicalStockCandle(first.candles, newer);
  assert.equal(appended.appended, true);
  assert.equal(appended.insertedAt, 1);
  assert.deepEqual(appended.candles, [uiFinal, newer]);

  const missingOlder = { ...uiFinal, time: uiFinal.time - 24 * 60 * 60 * 1000 };
  const healed = applyCanonicalStockCandle(appended.candles, missingOlder);
  assert.equal(healed.appended, false);
  assert.equal(healed.insertedAt, 0);
  assert.deepEqual(healed.candles, [missingOlder, uiFinal, newer]);

  const visibleRange = { startIndex: 1, endIndex: 3, candlesPerView: 2 };
  assert.deepEqual(preserveCandleWindowAfterInsertion(visibleRange, healed.insertedAt), {
    startIndex: 2,
    endIndex: 4,
    candlesPerView: 2,
  });
  assert.equal(preserveCandleWindowAfterInsertion(visibleRange, 2), visibleRange);
});

test('an authoritative stream tail replaces rows removed by the canonical lake', () => {
  const previousDay = { ...uiFinal, time: uiFinal.time - 24 * 60 * 60 * 1_000 };
  const removed = { ...uiFinal, time: uiFinal.time - 12 * 60 * 60 * 1_000 };
  const revisions = new Map(
    [previousDay, removed, uiFinal].map((candle) => [candle.time, stockCandleRevision(candle)]),
  );

  const delta = createCanonicalStockBarsDelta(revisions, [previousDay, uiFinal], true);
  assert.deepEqual(delta, {
    replaceFrom: previousDay.time,
    candles: [previousDay, uiFinal].map((candle) => ({
      ...candle,
      revision: stockCandleRevision(candle),
    })),
  });
  assert.equal(revisions.has(removed.time), false);

  const degradedRevisions = new Map([[removed.time, stockCandleRevision(removed)]]);
  assert.equal(createCanonicalStockBarsDelta(degradedRevisions, [], false), null);
  assert.equal(
    degradedRevisions.has(removed.time),
    true,
    'a degraded partial tail cannot remove a previously canonical row',
  );

  const shiftedOut = { ...previousDay, time: previousDay.time - 24 * 60 * 60 * 1_000 };
  const appended = { ...uiFinal, time: uiFinal.time + 24 * 60 * 60 * 1_000 };
  const rollingRevisions = new Map(
    [shiftedOut, previousDay, uiFinal].map((candle) => [candle.time, stockCandleRevision(candle)]),
  );
  assert.deepEqual(
    createCanonicalStockBarsDelta(rollingRevisions, [previousDay, uiFinal, appended], true),
    {
      candles: [{ ...appended, revision: stockCandleRevision(appended) }],
    },
    'normal eviction from a rolling latest-N tail must not delete client history',
  );
});

test('legacy one-minute bars replace 1m rows and roll into larger panes', () => {
  const firstMinute = {
    time: Date.UTC(2026, 7, 21, 13, 30),
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 1_000,
  };
  const revisedMinute = { ...firstMinute, high: 103, close: 102, volume: 1_200 };
  assert.deepEqual(applyLegacyStockMinuteCandle([firstMinute], revisedMinute, 60_000).candles, [
    revisedMinute,
  ]);

  const fiveMinute = { ...firstMinute, volume: 5_000 };
  const laterMinute = {
    time: firstMinute.time + 2 * 60_000,
    open: 101,
    high: 104,
    low: 98,
    close: 103,
    volume: 700,
  };
  const rolled = applyLegacyStockMinuteCandle([fiveMinute], laterMinute, 5 * 60_000);
  assert.equal(rolled.appended, false);
  assert.deepEqual(rolled.candles, [
    {
      ...fiveMinute,
      high: 104,
      low: 98,
      close: 103,
    },
  ]);

  const nextMinute = {
    ...laterMinute,
    time: firstMinute.time + 3 * 60_000,
    close: 102,
    volume: 300,
  };
  const advanced = applyLegacyStockMinuteCandle(
    rolled.candles,
    nextMinute,
    5 * 60_000,
    laterMinute,
  );
  assert.deepEqual(advanced.candles, [
    {
      ...fiveMinute,
      high: 104,
      low: 98,
      close: 102,
      volume: 5_300,
    },
  ]);

  const nextBucket = { ...laterMinute, time: firstMinute.time + 5 * 60_000 };
  const appended = applyLegacyStockMinuteCandle(
    advanced.candles,
    nextBucket,
    5 * 60_000,
    nextMinute,
  );
  assert.equal(appended.appended, true);
  assert.equal(appended.candles.at(-1)?.time, nextBucket.time);

  const sessionAnchoredHour = { ...firstMinute, volume: 10_000 };
  const withinHour = { ...laterMinute, time: firstMinute.time + 45 * 60_000 };
  const hourly = applyLegacyStockMinuteCandle([sessionAnchoredHour], withinHour, 60 * 60_000);
  assert.equal(hourly.appended, false);
  assert.equal(hourly.candles[0]?.time, sessionAnchoredHour.time);
  assert.equal(hourly.candles[0]?.close, withinHour.close);
});

test('an extended series rides a third token segment, only where extended hours exist', async () => {
  const { isValidStockSymbol, normalizeStockSymbol } = await import('../app/api/stocks/_lib.ts');
  const params = createStockStreamSearchParams([
    { symbol: 'UI', timeframe: '5m', tradingHours: 'extended' },
    { symbol: 'UI', timeframe: '5m' },
  ]);
  assert.deepEqual(params.getAll('series'), ['UI|5m', 'UI|5m|extended']);
  assert.equal(params.get('symbols'), 'UI');

  const url = new URL(`https://example.test/api/stocks/stream?${params}`);
  // No extended hours on a daily series or a foreign listing; a third segment means only that.
  for (const series of ['UI|1d|extended', 'VOD.L|5m|extended', 'UI|5m|overnight', 'UI|5m|extended|x']) {
    url.searchParams.append('series', series);
  }
  assert.deepEqual(parseStockStreamSubscriptions(url), [
    { symbol: 'UI', timeframe: '5m' },
    { symbol: 'UI', timeframe: '5m', tradingHours: 'extended' },
  ]);
  assert.notEqual(
    stockSeriesKey({ symbol: 'UI', timeframe: '5m' }),
    stockSeriesKey({ symbol: 'UI', timeframe: '5m', tradingHours: 'extended' }),
  );
  // A relay that predates the segment split each token at its last `|`: the symbol it reads,
  // `UI|5m`, fails its symbol check, so it drops the series instead of serving regular bars.
  assert.equal(isValidStockSymbol(normalizeStockSymbol('UI|5m')), false);
});
