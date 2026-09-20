import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  advanceSettledThrough,
  canEvaluateCandleAlerts,
  clampSettledThroughToSeries,
  createCandleSeriesAuthorityTracker,
  isPaneTailStale,
  MAX_CANDLE_SERIES_LENGTH,
  mergeOrderedCandleSeries,
  PANE_STALE_GRACE_MS,
  PANE_STALE_MAX_TAIL_AGE_MS,
  planCandleTailUpdate,
  preserveCandleViewRangeOnReplacement,
  reconcileFeedUnconfirmedSince,
  reconcileSettledHorizon,
  replaceCanonicalCandleSeriesSuffix,
  resolveSettledThrough,
  reviseFormingCandleFromQuote,
  selectFormingCandle,
  selectOpenBarClose,
  selectSettledCandlePrefix,
  settledHorizonThrough,
  updateOrderedCandleTail,
} from '../features/chart/lib/candle-series.ts';
import { DAY_MS, HOUR_MS } from '../features/chart/lib/timeframes.ts';
import { CRYPTO_WEBSOCKET_VENUES } from '../features/chart/lib/crypto-websocket-coordinator.ts';
import { VENUE_PREFIXES, getSymbolVenue } from '../features/chart/lib/symbol-venue.ts';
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

/** A feed lapse that began `since`, for a series the fixtures never change. */
const lapse = (since: number) => ({ seriesKey: 'series', since });

test('a pane painting a closed interval on a feed that stopped vouching says so', () => {
  // The opening-bell report (PR #454), replayed: STRL daily rows one session behind, a
  // wall clock five minutes into the 2026-09-17 regular session, and a feed that has
  // reported it is not vouching for the pane for a full delivery grace.
  const behind = [
    { ...candle(Date.UTC(2026, 8, 15, 13, 30)), close: 470.07 },
    { ...candle(Date.UTC(2026, 8, 16, 13, 30)), close: 482.67 },
  ];
  const current = [...behind, { ...candle(Date.UTC(2026, 8, 17, 13, 30)), close: 497.8 }];
  const bell = Date.UTC(2026, 8, 17, 13, 35);
  const stale = (over: Partial<Parameters<typeof isPaneTailStale>[0]> = {}) =>
    isPaneTailStale({
      candles: behind,
      timeframe: '1d',
      symbol: 'STOCK:STRL',
      feedUnconfirmedSince: lapse(bell - PANE_STALE_GRACE_MS),
      now: bell,
      ...over,
    });

  // The state the legend could not previously report: green dot, stale bar, dead feed.
  assert.equal(stale(), true);
  // ...and the same pane once the forming bar lands.
  assert.equal(stale({ candles: current }), false);

  // Positive evidence first. A feed that is vouching is never stale, however old the bar
  // on screen: this is the thin symbol with no print, the commodity future inside the CME
  // halt, and the weekend, all at once -- every one of them scores `fresh` in the lake
  // because its tail window is anchored to the stored newest bar and always returns it.
  assert.equal(stale({ feedUnconfirmedSince: null }), false);

  // ...and the lapse must be at least one grace old. The relay's 14-minute stream
  // deadline drops every pane offline for a second or two, a hundred times a night.
  assert.equal(stale({ feedUnconfirmedSince: lapse(bell) }), false);
  assert.equal(stale({ feedUnconfirmedSince: lapse(bell - PANE_STALE_GRACE_MS + 1) }), false);
  assert.equal(stale({ feedUnconfirmedSince: lapse(bell - PANE_STALE_GRACE_MS) }), true);

  // An empty pane is loading, not stale -- the skeleton owns that state.
  assert.equal(stale({ candles: [] }), false);

  // Bar replay truncates the series at the user's cursor, so its tail is closed
  // by construction and says nothing about the feed.
  assert.equal(stale({ replayTruncated: true }), false);

  // Only the CLOCK moves and the series is byte-identical: the genuine-outage shape,
  // where no candle and no event arrives to re-render from.
  const lapsed = lapse(bell - 60_000);
  assert.equal(stale({ feedUnconfirmedSince: lapsed, now: bell - 60_000 + 1 }), false);
  assert.equal(stale({ feedUnconfirmedSince: lapsed, now: bell }), true);
});

test('the lapse stamp starts once, carries through a repair, and clears on a verified live tick', () => {
  const key = 'STOCK:AAPL|1d\u00000';
  const t0 = Date.UTC(2026, 8, 17, 14, 0);

  // Nothing wrong: a verified live feed never stamps, and a fresh load is not evidence.
  assert.equal(reconcileFeedUnconfirmedSince(null, key, 'live', false, t0), null);
  assert.equal(reconcileFeedUnconfirmedSince(null, key, 'connecting', false, t0), null);

  // The FIRST tick the feed stops vouching is the instant that ages -- never the latest.
  const started = reconcileFeedUnconfirmedSince(null, key, 'degraded', false, t0);
  assert.deepEqual(started, { seriesKey: key, since: t0 });
  assert.equal(
    reconcileFeedUnconfirmedSince(started, key, 'degraded', false, t0 + 10_000),
    started,
  );
  assert.equal(reconcileFeedUnconfirmedSince(started, key, 'offline', false, t0 + 20_000), started);

  // A repair in flight carries it. A flapping outage passes through `connecting` on every
  // retry; clearing here would mean it never reaches one grace.
  assert.equal(
    reconcileFeedUnconfirmedSince(started, key, 'connecting', false, t0 + 25_000),
    started,
  );

  // `live` over an unverified tail is not vouching either: the empty-chart outage shape,
  // which the relay's `state` reports as live on purpose.
  assert.equal(reconcileFeedUnconfirmedSince(started, key, 'live', true, t0 + 30_000), started);
  assert.deepEqual(reconcileFeedUnconfirmedSince(null, key, 'live', true, t0), {
    seriesKey: key,
    since: t0,
  });

  // A verified live tick clears it. If it did not, the relay's stream-deadline blips
  // would accumulate into a false positive by morning.
  assert.equal(reconcileFeedUnconfirmedSince(started, key, 'live', false, t0 + 2_000), null);

  // A pane restored from an older persisted shape has no stamp at all. That is "not
  // lapsed", never a throw inside the one updater every transport shares.
  const legacy = undefined as unknown as null;
  assert.equal(reconcileFeedUnconfirmedSince(legacy, key, 'live', false, t0), null);
  assert.deepEqual(reconcileFeedUnconfirmedSince(legacy, key, 'degraded', false, t0), {
    seriesKey: key,
    since: t0,
  });

  // A new series never inherits the old one's lapse: dropped on `connecting`, restarted
  // from now on evidence.
  const other = 'STOCK:MSFT|1d\u00000';
  assert.equal(
    reconcileFeedUnconfirmedSince(started, other, 'connecting', false, t0 + 5_000),
    null,
  );
  assert.deepEqual(reconcileFeedUnconfirmedSince(started, other, 'degraded', false, t0 + 5_000), {
    seriesKey: other,
    since: t0 + 5_000,
  });
});

test('a tail that closed more than a week ago is a series that ended, not a stale one', () => {
  // A delisted symbol answers "no bars" for ever and its chart is correct; so does one
  // halted past Yahoo's seven-day intraday retention. On the wire both are byte-identical
  // to a dark upstream, so the tail's own age is what separates them -- and a chip lit for
  // months on a correct chart would be the overclaim this feature was born from.
  const now = Date.UTC(2026, 8, 17, 13, 35);
  const since = lapse(now - 10 * PANE_STALE_GRACE_MS);
  const daily = (closedAgo: number) =>
    isPaneTailStale({
      candles: [candle(now - closedAgo - DAY_MS)],
      timeframe: '1d',
      symbol: 'STOCK:CCRN',
      feedUnconfirmedSince: since,
      now,
    });
  assert.equal(daily(HOUR_MS), true);
  assert.equal(daily(PANE_STALE_MAX_TAIL_AGE_MS - HOUR_MS), true);
  assert.equal(daily(PANE_STALE_MAX_TAIL_AGE_MS + HOUR_MS), false);
  // CCRN as found in production: two months stale, upstream frozen.
  assert.equal(daily(60 * DAY_MS), false);

  // Floored at two intervals: a monthly pane whose forming bar is missing has a tail that
  // closed up to a month ago and must still be judged.
  const monthly = (open: number) =>
    isPaneTailStale({
      candles: [candle(open)],
      timeframe: '1M',
      symbol: 'STOCK:AAPL',
      feedUnconfirmedSince: since,
      now: Date.UTC(2026, 8, 20),
    });
  // August's bar closed on 1 September, nineteen days before `now`: behind, and judged.
  assert.equal(monthly(Date.UTC(2026, 7, 1)), true);
  // June's closed on 1 July, eighty-one days before: ended.
  assert.equal(monthly(Date.UTC(2026, 5, 1)), false);
});

test('replay and expression panes are never called stale', () => {
  // Two ways the first cut lit the chip on a perfectly healthy pane. The tail closed on
  // Wednesday, inside the age cap for every clock below.
  const week = [candle(Date.UTC(2026, 8, 14, 13, 30)), candle(Date.UTC(2026, 8, 15, 13, 30))];
  const friday = Date.UTC(2026, 8, 18, 20, 0);
  const since = lapse(friday - PANE_STALE_GRACE_MS);

  // Replay: the series is truncated at the cursor on purpose, so its tail closed
  // days ago by construction. Without the guard every replayed pane, on every
  // venue, showed the chip for the whole session.
  for (const symbol of ['BTCUSDT', 'STOCK:AAPL']) {
    const input = {
      candles: week,
      timeframe: '1d',
      symbol,
      feedUnconfirmedSince: since,
      now: friday,
    };
    assert.equal(isPaneTailStale({ ...input, replayTruncated: true }), false);
    // ...and the same pane outside replay is still judged normally.
    assert.equal(isPaneTailStale(input), true);
  }

  // Expressions: `AAPL/MSFT` has no feed of its own. It is never subscribed to the relay
  // and holds no socket, so "nothing vouched" is true of it by construction and says
  // nothing about its legs -- and its one `degraded` writer, the bootstrap's
  // expression-only branch, has nothing that ever writes `live` back.
  const saturday = Date.UTC(2026, 8, 19, 14, 0);
  for (const now of [friday, saturday, Date.UTC(2026, 8, 20, 12, 0)]) {
    assert.equal(
      isPaneTailStale({
        candles: week,
        timeframe: '1d',
        symbol: 'AAPL/MSFT',
        feedUnconfirmedSince: since,
        now,
      }),
      false,
    );
  }
});

test('every continuously-traded venue is judged, not just the one the tests chart', () => {
  // The allow-list is derived from CRYPTO_WEBSOCKET_VENUES, but a hand-copied one stayed
  // correct only by luck: dropping five of its six members left the whole suite green,
  // because every other test charts BTCUSDT. Each venue's own prefix is exercised here, so
  // a venue silently falling out of the list fails instead.
  // Two hourly buckets back, so it is behind by an hour even after the delivery grace.
  const behind = Date.UTC(2026, 8, 17, 12, 0);
  const now = Date.UTC(2026, 8, 17, 14, 0);
  const since = lapse(now - PANE_STALE_GRACE_MS);
  // Built from VENUE_PREFIXES itself, so the fixtures cannot drift from the source of
  // truth. binance-spot has no prefix -- it is getSymbolVenue's fallback.
  for (const venue of CRYPTO_WEBSOCKET_VENUES) {
    const symbol = `${VENUE_PREFIXES[venue] ?? ''}BTCUSDT`;
    assert.equal(getSymbolVenue(symbol), venue, `${symbol} should resolve to ${venue}`);
    // Judged on its own socket's lapse, because these venues never close...
    assert.equal(
      isPaneTailStale({
        candles: [candle(behind)],
        timeframe: '1h',
        symbol,
        feedUnconfirmedSince: since,
        now,
      }),
      true,
      `${venue} should report a stale tail`,
    );
    // ...and a current tail on the same venue stays quiet.
    assert.equal(
      isPaneTailStale({
        candles: [candle(now)],
        timeframe: '1h',
        symbol,
        feedUnconfirmedSince: since,
        now,
      }),
      false,
      `${venue} should stay quiet on a current tail`,
    );
  }
});

test('an intraday pane waiting on the relay poll is not stale', () => {
  // Stock bars arrive on the /api/stocks/stream poll, so at the top of every minute a 1m
  // pane is legitimately holding the previous bar until the next tick. Without the grace
  // on the BAR the chip would light for the first seconds of every minute on any stock
  // whose feed had lapsed -- and the legend re-renders every 5s on the quote poll, so it
  // would visibly blink.
  const open = Date.UTC(2026, 8, 17, 14, 0);
  const justClosed = [candle(open - 60_000)];
  const since = lapse(open - 10 * PANE_STALE_GRACE_MS);
  const at = (now: number) =>
    isPaneTailStale({
      candles: justClosed,
      timeframe: '1m',
      symbol: 'STOCK:AAPL',
      feedUnconfirmedSince: since,
      now,
    });

  // One delivery behind: the bar is late, not missing.
  assert.equal(at(open), false);
  assert.equal(at(open + PANE_STALE_GRACE_MS - 1), false);
  // Past the grace, nothing has delivered and it is worth saying so.
  assert.equal(at(open + PANE_STALE_GRACE_MS), true);

  // The grace never rescues the case this exists for: a daily pane at the opening bell
  // is a whole session behind, which dwarfs any delivery delay.
  assert.equal(
    isPaneTailStale({
      candles: [candle(Date.UTC(2026, 8, 16, 13, 30))],
      timeframe: '1d',
      symbol: 'STOCK:STRL',
      feedUnconfirmedSince: lapse(Date.UTC(2026, 8, 17, 13, 0)),
      now: Date.UTC(2026, 8, 17, 13, 35),
    }),
    true,
  );
});

test('an hourly-aggregated stock bucket is judged on its real end, not its nominal one', () => {
  // The lake builds 4h/8h/12h Yahoo-venue candles from hourly rows inside EPOCH-aligned
  // buckets, while the hourly rows are anchored to the 13:30 UTC session open. So the
  // 12:00 bucket's last constituent is the 15:30 row, which closes at 16:30, and the
  // 16:00 bucket cannot exist until that row lands. Judged on the nominal 16:00 close, a
  // healthy pane read as delayed for that half hour -- every trading day.
  const noonBucket = [candle(Date.UTC(2026, 8, 17, 8, 0)), candle(Date.UTC(2026, 8, 17, 12, 0))];
  const since = lapse(Date.UTC(2026, 8, 17, 15, 0));
  const fourHour = (now: number, symbol = 'STOCK:AAPL', timeframe = '4h') =>
    isPaneTailStale({ candles: noonBucket, timeframe, symbol, feedUnconfirmedSince: since, now });

  // The whole 16:00-16:30 window the first cut got wrong, plus the grace after the real end.
  for (const minute of [0, 1, 15, 29, 59]) {
    assert.equal(fourHour(Date.UTC(2026, 8, 17, 16, minute)), false);
  }
  assert.equal(fourHour(Date.UTC(2026, 8, 17, 17, 0, 29)), false);
  assert.equal(fourHour(Date.UTC(2026, 8, 17, 17, 0, 30)), true);
  // Indices take the same lake path, so they take the same allowance.
  assert.equal(fourHour(Date.UTC(2026, 8, 17, 16, 15), 'INDEX:^GSPC'), false);
  // 8h and 12h are aggregated the same way.
  assert.equal(
    isPaneTailStale({
      candles: [candle(Date.UTC(2026, 8, 17, 8, 0))],
      timeframe: '8h',
      symbol: 'STOCK:AAPL',
      feedUnconfirmedSince: since,
      now: Date.UTC(2026, 8, 17, 16, 15),
    }),
    false,
  );
  // Crypto buckets are epoch-aligned all the way down, so a 4h key is a real 4h of
  // source data and takes no allowance.
  assert.equal(fourHour(Date.UTC(2026, 8, 17, 16, 0, 30), 'BTCUSDT'), true);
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
