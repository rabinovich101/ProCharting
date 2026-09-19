import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_CANDLE_SERIES_LENGTH,
  canEvaluateCandleAlerts,
  createCandleSeriesAuthorityTracker,
  mergeOrderedCandleSeries,
  advanceSettledThrough,
  clampSettledThroughToSeries,
  planCandleTailUpdate,
  preserveCandleViewRangeOnReplacement,
  reconcileSettledHorizon,
  replaceCanonicalCandleSeriesSuffix,
  resolveSettledThrough,
  selectFormingCandle,
  reviseFormingCandleFromQuote,
  PANE_STALE_GRACE_MS,
  isPaneTailStale,
  selectOpenBarClose,
  selectSettledCandlePrefix,
  settledHorizonThrough,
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

test('the settled horizon only advances, so losing authority cannot un-close a bar', () => {
  assert.equal(advanceSettledThrough(null, null), null);
  assert.equal(advanceSettledThrough(null, 3_000), 3_000);
  assert.equal(advanceSettledThrough(3_000, null), 3_000);
  assert.equal(advanceSettledThrough(3_000, 5_000), 5_000);

  // A socket drop clears `confirmedThrough`, but bars that closed stay closed:
  // an older observation must never drag the horizon backwards.
  assert.equal(advanceSettledThrough(5_000, 3_000), 5_000);
});

test('the horizon is clamped to rows that still exist after a truncation', () => {
  const series = [candle(1_000), candle(2_000), candle(3_000)];

  assert.equal(clampSettledThroughToSeries(2_000, series), 2_000);
  // An authoritative replacement that drops the tail must pull the horizon back
  // with it, or the boundary would point past the end of the series.
  assert.equal(clampSettledThroughToSeries(9_000, series), 3_000);
  assert.equal(clampSettledThroughToSeries(2_000, []), null);
  assert.equal(clampSettledThroughToSeries(null, series), null);

  // A truncating replacement passes `previous: null` so a stale higher mark
  // cannot survive rows that no longer exist.
  assert.equal(resolveSettledThrough(9_000, 2_000, series), 3_000);
  assert.equal(resolveSettledThrough(null, 2_000, series), 2_000);
});

test('settled prefix and forming bar are exact complements', () => {
  const settled = [candle(1_000), candle(2_000), candle(3_000)];
  const forming = candle(4_000, 9_999);
  const series = [...settled, forming];

  assert.deepEqual(selectSettledCandlePrefix(series, 3_000), settled);
  assert.equal(selectFormingCandle(series, 3_000), forming);

  // A fully settled series has history and no bar in progress, and the prefix
  // comes back by reference so the settled case allocates nothing.
  assert.equal(selectSettledCandlePrefix(settled, 3_000), settled);
  assert.equal(selectFormingCandle(settled, 3_000), null);

  // No authority yet: nothing is proven history, and the tail is in progress.
  assert.deepEqual(selectSettledCandlePrefix(series, null), []);
  assert.equal(selectFormingCandle(series, null), forming);

  // Rows between the horizon and the tail are unconfirmed history, not the
  // forming bar -- only the newest row is ever forming.
  assert.deepEqual(selectSettledCandlePrefix(series, 1_000), [candle(1_000)]);
  assert.equal(selectFormingCandle(series, 1_000), forming);

  assert.deepEqual(selectSettledCandlePrefix([], 3_000), []);
  assert.equal(selectFormingCandle([], 3_000), null);
});

test('a reconnect anchors on the settled horizon, not on the forming bar', () => {
  // The regression this model exists for. A pane that went degraded has
  // `confirmedThrough === null`, so the old anchor fell back to the newest row
  // -- the forming bar -- and concluded it was caught up.
  const series = [candle(1_000), candle(2_000), candle(3_000), candle(4_000)];
  const settledThrough = resolveSettledThrough(2_000, null, series);

  assert.equal(settledThrough, 2_000, 'the horizon survives the degradation');
  assert.equal(selectFormingCandle(series, settledThrough)!.time, 4_000);
  // Repair must cover everything after the horizon, not just the newest bar.
  assert.equal(
    series.length - selectSettledCandlePrefix(series, settledThrough).length,
    2,
  );
});

test('a tagged horizon cannot validate another series rows', () => {
  const btc = 'binance-spot\u0000BTCUSDT\u00001d\u00000';
  const eth = 'binance-spot\u0000ETHUSDT\u00001d\u00000';
  const series = [candle(1_000), candle(2_000), candle(3_000)];

  const settled = reconcileSettledHorizon(null, btc, 2_000, series);
  assert.deepEqual(settled, { seriesKey: btc, through: 2_000 });
  assert.equal(settledHorizonThrough(settled, btc), 2_000);

  // A pane keeps its old candles while a new symbol loads. Without the tag,
  // BTC's horizon would mark ETH's rows as proven history.
  assert.equal(settledHorizonThrough(settled, eth), null);
  assert.equal(reconcileSettledHorizon(settled, eth, null, series), null);

  // Same series, authority lost: the horizon survives.
  assert.equal(reconcileSettledHorizon(settled, btc, null, series), settled);
});

test('normalizing an unchanged transition returns the same reference', () => {
  const key = 'k';
  const series = [candle(1_000), candle(2_000)];
  const settled = reconcileSettledHorizon(null, key, 2_000, series);

  // Normalizing every state transition must not churn React by itself.
  assert.equal(reconcileSettledHorizon(settled, key, 2_000, series), settled);
  assert.equal(reconcileSettledHorizon(settled, key, 1_000, series), settled);
  assert.equal(reconcileSettledHorizon(null, key, null, series), null);

  // A tombstone drops the horizon with the rows it described.
  assert.equal(reconcileSettledHorizon(settled, key, null, []), null);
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

test('a bar whose interval has closed is not a live price, whatever delivered it', () => {
  // The 2026-09-01 recording, replayed. STRL daily bars off /api/stocks, and a
  // wall clock inside the 2026-09-01 session.
  const daily = [
    { ...candle(Date.UTC(2026, 7, 28, 13, 30)), close: 470.52 },
    { ...candle(Date.UTC(2026, 7, 31, 13, 30)), close: 470.07 },
    { ...candle(Date.UTC(2026, 8, 1, 13, 30)), close: 455.48 },
  ];
  const now = Date.UTC(2026, 8, 1, 19, 47);

  // Today's bar is open, so its close is the price.
  assert.equal(selectOpenBarClose(daily, '1d', now), 455.48);

  // The two shapes a stale tail arrives in -- a settled-only snapshot repaint,
  // and a series one session behind. Both used to be republished as the live
  // price, which is the 470.07 and 470.52 the recording caught.
  assert.equal(selectOpenBarClose(daily.slice(0, 2), '1d', now), null);
  assert.equal(selectOpenBarClose(daily.slice(0, 1), '1d', now), null);

  // Weekly: the 1D -> 1W switch painted the last *settled* week, whose close is
  // 2026-08-28's 470.52. The open week is a price; the closed one is not.
  const weekly = [
    { ...candle(Date.UTC(2026, 7, 24, 4, 0)), close: 470.52 },
    { ...candle(Date.UTC(2026, 7, 31, 4, 0)), close: 455.48 },
  ];
  assert.equal(selectOpenBarClose(weekly, '1w', now), 455.48);
  assert.equal(selectOpenBarClose(weekly.slice(0, 1), '1w', now), null);

  // Calendar months, not 30-day blocks: an August bar is closed on 1 September
  // even though fewer than 30 days have passed since it opened on the 3rd.
  assert.equal(selectOpenBarClose([candle(Date.UTC(2026, 7, 3))], '1M', now), null);
  assert.equal(
    selectOpenBarClose([{ ...candle(Date.UTC(2026, 8, 1)), close: 12 }], '1M', now),
    12,
  );

  // Nothing to read from, and a row whose close never parsed.
  assert.equal(selectOpenBarClose([], '1d', now), null);
  assert.equal(
    selectOpenBarClose([{ ...candle(now), close: Number.NaN }], '1d', now),
    null,
  );

  // Exactly at the boundary the bar has closed: `>` not `>=`.
  const open = Date.UTC(2026, 8, 1);
  assert.equal(selectOpenBarClose([candle(open)], '1d', open + 86_400_000), null);
  assert.equal(selectOpenBarClose([candle(open)], '1d', open + 86_399_999), open);
});

test('a pane painting a closed interval into an open market says so', () => {
  // The opening-bell report (PR #454), replayed. STRL daily rows one session
  // behind, and a wall clock five minutes into the 2026-09-17 regular session.
  const behind = [
    { ...candle(Date.UTC(2026, 8, 15, 13, 30)), close: 470.07 },
    { ...candle(Date.UTC(2026, 8, 16, 13, 30)), close: 482.67 },
  ];
  const current = [...behind, { ...candle(Date.UTC(2026, 8, 17, 13, 30)), close: 497.8 }];
  const bell = Date.UTC(2026, 8, 17, 13, 35);

  // The state the legend could not previously report: green dot, stale bar.
  assert.equal(isPaneTailStale(behind, '1d', 'regular', bell), true);
  // ...and the same pane once the forming bar lands.
  assert.equal(isPaneTailStale(current, '1d', 'regular', bell), false);

  // Only while the market is open. Outside the regular session nothing is
  // expected to tick, so a settled tail is the correct picture, not a fault --
  // this is what stops the chip being lit every night and all weekend.
  for (const session of ['pre', 'post', 'closed'] as const) {
    assert.equal(isPaneTailStale(behind, '1d', session, bell), false);
  }

  // An unreported session must not read as "open". The glyph falls back to
  // 'regular' so a pane always has a mark; feeding that default in here would
  // light the chip on every weekend cache-seeded first paint.
  assert.equal(isPaneTailStale(behind, '1d', undefined, bell), false);

  // An empty pane is loading, not stale -- the skeleton owns that state.
  assert.equal(isPaneTailStale([], '1d', 'regular', bell), false);

  // Continuous venues pass 'regular' outright and are judged the same way.
  const minute = Date.UTC(2026, 8, 17, 13, 35);
  assert.equal(isPaneTailStale([candle(minute)], '1m', 'regular', minute), false);
  assert.equal(
    isPaneTailStale([candle(minute - 60_000)], '1m', 'regular', minute + PANE_STALE_GRACE_MS),
    true,
  );
});

test('an intraday pane waiting on the relay poll is not delayed', () => {
  // The case that decides whether this is a signal or noise. Stock bars arrive on the
  // /api/stocks/stream poll, so at the top of every minute a 1m pane is legitimately
  // holding the previous bar until the next tick. Without the grace the chip would
  // light for the first seconds of every minute on every stock -- and the legend
  // re-renders every 5s on the quote poll, so it would visibly blink.
  const open = Date.UTC(2026, 8, 17, 14, 0);
  const justClosed = [candle(open - 60_000)];

  // One delivery behind: the bar is late, not missing.
  assert.equal(isPaneTailStale(justClosed, '1m', 'regular', open), false);
  assert.equal(isPaneTailStale(justClosed, '1m', 'regular', open + PANE_STALE_GRACE_MS - 1), false);

  // Past the grace, nothing has delivered and it is worth saying so.
  assert.equal(isPaneTailStale(justClosed, '1m', 'regular', open + PANE_STALE_GRACE_MS), true);

  // The grace never rescues the case this exists for: a daily pane at the opening bell
  // is a whole session behind, which dwarfs any delivery delay.
  const bell = Date.UTC(2026, 8, 17, 13, 35);
  assert.equal(
    isPaneTailStale([candle(Date.UTC(2026, 8, 16, 13, 30))], '1d', 'regular', bell),
    true,
  );
});

test('the quote poll may only drive a bar that a silent stream could still be forming', () => {
  // The 2026-09-02 recording, replayed. VST daily bars ending on 2026-09-01 because the
  // current-day bar had not arrived, and a wall clock three minutes into 2026-09-02's
  // session -- the state in which the poll rewrote yesterday's bar with today's price.
  const daily = [
    { time: Date.UTC(2026, 7, 31, 13, 30), open: 136.79, high: 137.94, low: 135.62, close: 137.37, volume: 4_146_600 },
    { time: Date.UTC(2026, 8, 1, 13, 30), open: 136.5, high: 139.28, low: 134.9, close: 138.08, volume: 4_288_600 },
  ];
  const now = Date.UTC(2026, 8, 2, 13, 33);
  const options = { streamed: true, timeframe: '1d', quote: 137.65, quietPolls: 2, now };

  assert.equal(
    reviseFormingCandleFromQuote(daily, options),
    null,
    'yesterday closed at 138.08 and stays there: a closed bar is not a live price',
  );
  assert.equal(
    reviseFormingCandleFromQuote(daily, { ...options, streamed: false }),
    null,
    'a Yahoo venue has no exchange socket to fall silent in the first place',
  );

  // Once today's bar exists it is genuinely forming, so a silent stream may be repaired.
  const withToday = [
    ...daily,
    { time: Date.UTC(2026, 8, 2, 13, 30), open: 137.82, high: 138.15, low: 136.99, close: 137.9, volume: 141_260 },
  ];
  assert.deepEqual(reviseFormingCandleFromQuote(withToday, options)?.at(-1), {
    time: Date.UTC(2026, 8, 2, 13, 30),
    open: 137.82,
    high: 138.15,
    low: 136.99,
    close: 137.65,
    volume: 141_260,
  });
});

test('the quote poll waits for a genuinely quiet stream and widens only where it must', () => {
  const now = Date.UTC(2026, 8, 2, 13, 33);
  const forming = [
    candle(Date.UTC(2026, 8, 2, 13, 0), 100),
    { time: Date.UTC(2026, 8, 2, 13, 30), open: 100, high: 102, low: 99, close: 101, volume: 5 },
  ];
  const options = { streamed: true, timeframe: '30m', quote: 104, quietPolls: 2, now };

  assert.equal(
    reviseFormingCandleFromQuote(forming, { ...options, quietPolls: 1 }),
    null,
    'one quiet poll is a slow tick, not a dead socket',
  );
  assert.equal(
    reviseFormingCandleFromQuote(forming, { ...options, quote: 101 }),
    null,
    'a poll agreeing with the drawn close proves nothing needs repairing',
  );
  assert.equal(reviseFormingCandleFromQuote(forming, { ...options, quote: undefined }), null);
  assert.equal(reviseFormingCandleFromQuote(forming, { ...options, quote: Number.NaN }), null);
  assert.equal(reviseFormingCandleFromQuote([], options), null);

  assert.deepEqual(reviseFormingCandleFromQuote(forming, options)?.at(-1), {
    time: Date.UTC(2026, 8, 2, 13, 30),
    open: 100,
    high: 104,
    low: 99,
    close: 104,
    volume: 5,
  });
  assert.deepEqual(
    reviseFormingCandleFromQuote(forming, { ...options, quote: 97 })?.at(-1),
    { time: Date.UTC(2026, 8, 2, 13, 30), open: 100, high: 102, low: 97, close: 97, volume: 5 },
    'a quote below the bar extends the low, never the high',
  );
});
