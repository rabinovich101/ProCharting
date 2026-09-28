import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ASSET_PERFORMANCE_LOOKBACK_MS,
  computeAssetPerformance,
  getAssetPerformanceKind,
  getTradingViewPerformanceKind,
  type PerformanceCandle,
  type PerformanceLastPrice,
} from '../lib/asset-performance.ts';
import type { AssetPerformanceValues } from '../lib/assetDetails.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

interface FixtureSymbol {
  exchangeTimezoneName: string;
  instrumentType: string;
  bars: [number, number, number][];
}

/** Real Yahoo daily bars, trimmed to the bars around each anchor (see the fixture's `source`). */
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/asset-performance-yahoo-daily.json', import.meta.url), 'utf8'),
) as Record<'CRWV' | 'SOXX', FixtureSymbol>;

const toCandles = ({ bars }: FixtureSymbol): PerformanceCandle[] =>
  bars.map(([seconds, open, close]) => ({ time: seconds * 1000, open, close }));

/** The widget's display rounding: two decimals, rounded rather than truncated. */
const round2 = (value: number | null | undefined) =>
  typeof value === 'number' ? Math.round(value * 100) / 100 : value;

const assertClose = (actual: number | null | undefined, expected: number, tolerance: number) => {
  assert.equal(typeof actual, 'number', `expected a number near ${expected}, got ${actual}`);
  assert.ok(
    Math.abs((actual as number) - expected) <= tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );
};

/**
 * Weekday bars stamped 14:30Z, each open the bar's own day number, so a value names its anchor.
 * 14:30Z is 09:30 or 10:30 in New York, the same exchange date on either side of DST.
 */
const weekdaySeries = (from: string, to: string, lastClose: number): PerformanceCandle[] => {
  const candles: PerformanceCandle[] = [];
  for (let day = Date.parse(from) / DAY_MS; day <= Date.parse(to) / DAY_MS; day += 1) {
    const weekday = new Date(day * DAY_MS).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    candles.push({ time: day * DAY_MS + 14.5 * 60 * 60 * 1000, open: day, close: day });
  }
  candles[candles.length - 1] = { ...candles[candles.length - 1], close: lastClose };
  return candles;
};

/** Inverts `lastClose / open - 1` back to the anchor's ISO date for a `weekdaySeries`. */
const anchorDate = (value: number | null | undefined, lastClose: number) => {
  assert.equal(typeof value, 'number');
  const day = Math.round(lastClose / (1 + (value as number) / 100));
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
};

test('CRWV on 2026-09-25 matches the TradingView scanner Perf.* values', () => {
  const values = computeAssetPerformance(
    toCandles(fixture.CRWV),
    'performance',
    fixture.CRWV.exchangeTimezoneName,
  );
  assert.ok(values);
  assert.deepEqual(Object.keys(values), ['1W', '1M', '3M', '6M', 'YTD', '1Y']);
  // Scanner values; the residuals are Yahoo-vs-TradingView price differences, not the formula.
  assertClose(values['1W'], 9.72065639483904, 0.01);
  assertClose(values['1M'], 0.8056162964668003, 0.01);
  assertClose(values['3M'], -7.9743643622609826, 0.01);
  assertClose(values['6M'], 11.70769034561919, 0.01);
  assertClose(values.YTD, 18.476937643717022, 0.01);
  assertClose(values['1Y'], -32.66192581203151, 0.01);
});

test('CRWV on 2026-09-23 reproduces the recorded widget tiles', () => {
  // The recording was two sessions stale; dropping the last two bars makes L Wed 2026-09-23, which
  // moves 1M onto a Monday target and 3M onto a Thursday.
  const values = computeAssetPerformance(
    toCandles(fixture.CRWV).slice(0, -2),
    'performance',
    fixture.CRWV.exchangeTimezoneName,
  );
  assert.ok(values);
  assert.deepEqual(
    [values['1W'], values['1M'], values['3M'], values['6M'], values.YTD, values['1Y']].map(round2),
    [3.76, 2.04, -17.46, 10.83, 17.54, -35.97],
  );
});

test('SOXX Returns price tiles match TradingView, 5Y anchored after its weekend target', () => {
  const values = computeAssetPerformance(
    toCandles(fixture.SOXX),
    getAssetPerformanceKind(fixture.SOXX.instrumentType),
    fixture.SOXX.exchangeTimezoneName,
  );
  assert.ok(values);
  assert.deepEqual(Object.keys(values), ['1M', '3M', 'YTD', '1Y', '3Y', '5Y']);
  assert.deepEqual(
    [values['1M'], values['3M'], values.YTD, values['1Y'], values['3Y']].map(round2),
    [11.83, -4.78, 85.6, 116.45, 270.27],
  );
  // TradingView shows 267.30 from its own open (155.914444); Yahoo's split-adjusted open is
  // 155.913330. The Friday-before open would give 265.74, so this also pins the direction.
  assertClose(values['5Y'], 267.304007, 0.01);
});

test('a listing younger than the window reports since-inception', () => {
  // CRWV listed 2025-03-28; TradingView reports Perf.3Y = Perf.5Y = Perf.All = 124.589744.
  const values = computeAssetPerformance(
    toCandles(fixture.CRWV),
    'returns',
    fixture.CRWV.exchangeTimezoneName,
  );
  assert.ok(values);
  assertClose(values['3Y'], 124.589744, 0.01);
  assertClose(values['5Y'], 124.589744, 0.01);

  // Two years of history: both long windows start at the first bar; 1Y still has a real anchor.
  const lastClose = 1_000_000;
  const twoYears = computeAssetPerformance(
    weekdaySeries('2024-09-23', '2026-09-25', lastClose),
    'returns',
  );
  assert.ok(twoYears);
  assert.equal(anchorDate(twoYears['3Y'], lastClose), '2024-09-23');
  assert.equal(anchorDate(twoYears['5Y'], lastClose), '2024-09-23');
  assert.equal(anchorDate(twoYears['1Y'], lastClose), '2025-09-25');
});

test('weekend targets resolve backward, except 5Y which resolves forward', () => {
  const lastClose = 1_000_000;
  const candles = weekdaySeries('2021-09-01', '2026-09-25', lastClose);
  const stock = computeAssetPerformance(candles, 'performance');
  const fund = computeAssetPerformance(candles, 'returns');
  assert.ok(stock && fund);
  // L is Fri 2026-09-25: 3M's target is Sat 06-27 and 6M's is Sun 03-29.
  assert.equal(anchorDate(stock['3M'], lastClose), '2026-06-26');
  assert.equal(anchorDate(stock['6M'], lastClose), '2026-03-27');
  assert.equal(anchorDate(stock['1W'], lastClose), '2026-09-18');
  assert.equal(anchorDate(stock.YTD, lastClose), '2026-01-01');
  // 1826 days before is Sat 2021-09-25; TradingView's US funds take the Monday after.
  assert.equal(anchorDate(fund['5Y'], lastClose), '2021-09-27');
  assert.equal(anchorDate(fund['3Y'], lastClose), '2023-09-26');
});

test('anchors compare exchange dates, so a DST change cannot shift them by a session', () => {
  // Yahoo stamps New York bars at 14:30Z in winter and 13:30Z in summer. From Mon 2026-06-01 13:30Z,
  // 180 days back is Wed 2025-12-03 13:30Z -- earlier than that Wednesday's 14:30Z stamp, so a
  // millisecond comparison would anchor on Tuesday.
  const winter = (date: string, open: number) => ({
    time: Date.parse(`${date}T14:30:00Z`),
    open,
    close: open,
  });
  const candles = [
    winter('2025-12-02', 100),
    winter('2025-12-03', 200),
    winter('2025-12-04', 400),
    { time: Date.parse('2026-06-01T13:30:00Z'), open: 390, close: 400 },
  ];
  const values = computeAssetPerformance(candles, 'performance', 'America/New_York');
  assert.ok(values);
  assert.equal(values['6M'], 100);
});

test('a first-session listing has only YTD, and every period is still present', () => {
  const single = [{ time: Date.parse('2026-09-25T13:30:00Z'), open: 25, close: 21.89 }];
  const stock = computeAssetPerformance(single, 'performance', 'America/New_York');
  const fund = computeAssetPerformance(single, 'returns', 'America/New_York');
  assert.ok(stock && fund);
  const ytd = (21.89 / 25 - 1) * 100;
  assert.deepEqual(stock, { '1W': null, '1M': null, '3M': null, '6M': null, YTD: ytd, '1Y': null });
  assert.deepEqual(fund, { '1M': null, '3M': null, YTD: ytd, '1Y': null, '3Y': null, '5Y': null });
});

test('a non-positive anchor open is a missing value, not a division result', () => {
  const lastClose = 1_000_000;
  const openOverrides = new Map([
    [Date.parse('2026-08-26T14:30:00Z'), 0],
    [Date.parse('2026-09-18T14:30:00Z'), -1],
  ]);
  const candles = weekdaySeries('2025-09-01', '2026-09-25', lastClose).map((candle) => ({
    ...candle,
    open: openOverrides.get(candle.time) ?? candle.open,
  }));
  const values = computeAssetPerformance(candles, 'performance');
  assert.ok(values);
  assert.equal(values['1W'], null);
  assert.equal(values['1M'], null);
  assert.equal(anchorDate(values['3M'], lastClose), '2026-06-26');
});

test('unusable input yields no block; unusable rows are skipped', () => {
  assert.equal(computeAssetPerformance([], 'performance'), null);
  assert.equal(computeAssetPerformance([{ time: 0, open: Number.NaN, close: 1 }], 'returns'), null);

  // A NaN open on the 1M anchor drops that row, so 1M falls back to the session before it.
  const lastClose = 1_000_000;
  const candles = weekdaySeries('2025-09-01', '2026-09-25', lastClose).map((candle) =>
    candle.time === Date.parse('2026-08-26T14:30:00Z') ? { ...candle, open: Number.NaN } : candle,
  );
  const values = computeAssetPerformance(candles, 'performance');
  assert.ok(values);
  assert.equal(anchorDate(values['1M'], lastClose), '2026-08-25');
});

test('two rows on one session date keep the later one', () => {
  const candles = [
    { time: Date.parse('2026-01-02T14:30:00Z'), open: 50, close: 50 },
    { time: Date.parse('2026-01-02T20:59:00Z'), open: 80, close: 80 },
    { time: Date.parse('2026-09-25T13:30:00Z'), open: 150, close: 160 },
  ];
  const values = computeAssetPerformance(candles, 'performance', 'America/New_York');
  assert.ok(values);
  // YTD anchors on 01-02, whose later row opens at 80.
  assert.equal(values.YTD, 100);
});

test('session dates come from the exchange zone, not UTC', () => {
  // Sydney opens at 10:00, which is 23:00Z the day before under AEDT but 00:00Z the same day under
  // AEST. From Mon 2026-06-15 (AEST), 6M's target is Wed 2025-12-17 (AEDT); read in UTC, Thursday's
  // session (2025-12-17T23:00Z) would qualify and be taken instead.
  const summer = (date: string, open: number) => ({
    time: Date.parse(`${date}T23:00:00Z`),
    open,
    close: open,
  });
  const candles = [
    summer('2025-12-15', 100), // Tue 12-16 session
    summer('2025-12-16', 200), // Wed 12-17 session
    summer('2025-12-17', 400), // Thu 12-18 session
    { time: Date.parse('2026-06-15T00:00:00Z'), open: 390, close: 400 },
  ];
  const values = computeAssetPerformance(candles, 'performance', 'Australia/Sydney');
  assert.ok(values);
  assert.equal(values['6M'], 100);
});

test('an unknown time zone falls back to New York instead of throwing', () => {
  const candles = weekdaySeries('2026-01-02', '2026-09-25', 1_000_000);
  const expected: AssetPerformanceValues | null = computeAssetPerformance(candles, 'performance');
  assert.deepEqual(computeAssetPerformance(candles, 'performance', 'Not/AZone'), expected);
  assert.deepEqual(computeAssetPerformance(candles, 'performance', ''), expected);
});

test("TradingView's type and typespecs pick the block the way its widget's isEtf does", () => {
  const cases: [string, string[], 'performance' | 'returns'][] = [
    ['fund', ['etf'], 'returns'],
    ['fund', ['mutual'], 'returns'],
    ['fund', ['closedend'], 'performance'],
    ['fund', ['unit'], 'performance'],
    ['fund', ['reit'], 'performance'],
    ['fund', [], 'performance'],
    ['stock', ['common'], 'performance'],
    ['stock', ['preferred'], 'performance'],
    ['stock', ['fund', 'etf'], 'returns'],
    ['stock', ['fund'], 'performance'],
    ['stock', ['etf'], 'performance'],
    ['structured', ['etn'], 'returns'],
    ['structured', [], 'performance'],
    ['dr', [], 'performance'],
    // Exact strings, as the widget compares them.
    ['Fund', ['etf'], 'performance'],
    ['fund', ['ETF'], 'performance'],
  ];
  for (const [type, typespecs, expected] of cases) {
    assert.equal(
      getTradingViewPerformanceKind(type, typespecs),
      expected,
      `${type} / [${typespecs.join(', ')}]`,
    );
  }
});

test('Yahoo instrument type picks the fallback block, and the fetch range covers 5Y with margin', () => {
  assert.equal(getAssetPerformanceKind('ETF'), 'returns');
  assert.equal(getAssetPerformanceKind('MUTUALFUND'), 'returns');
  assert.equal(getAssetPerformanceKind('EQUITY'), 'performance');
  assert.equal(getAssetPerformanceKind(undefined), 'performance');
  assert.ok(ASSET_PERFORMANCE_LOOKBACK_MS >= (1826 + 7) * DAY_MS);
});

/** Whole days since the epoch for an ISO date: the open `weekdaySeries` gives that date's bar. */
const dayNumber = (date: string) => Date.parse(date) / DAY_MS;

test("a last price from the last bar's session replaces that bar's close", () => {
  const lastClose = 1_000_000;
  const candles = weekdaySeries('2025-09-01', '2026-09-25', lastClose);
  // 16:00 in New York on Fri 2026-09-25, the last bar's session.
  const quote = { price: 1_000_500, time: Date.parse('2026-09-25T20:00:00Z') };
  const values = computeAssetPerformance(candles, 'performance', 'America/New_York', quote);
  const barsOnly = computeAssetPerformance(candles, 'performance', 'America/New_York');
  assert.ok(values && barsOnly);
  // The anchors stay where the bars put them; only the numerator changes.
  assert.equal(values['1W'], (quote.price / dayNumber('2026-09-18') - 1) * 100);
  assert.equal(barsOnly['1W'], (lastClose / dayNumber('2026-09-18') - 1) * 100);
  assert.equal(values.YTD, (quote.price / dayNumber('2026-01-01') - 1) * 100);
  assert.equal(values['1Y'], (quote.price / dayNumber('2025-09-25') - 1) * 100);
});

test('a last price from a later session becomes the last session', () => {
  const lastClose = 1_000_000;
  // While Monday trades, its Yahoo row is still null-filled, so the bars end on Friday.
  const candles = weekdaySeries('2025-09-01', '2026-09-25', lastClose);
  const quote = { price: 1_000_500, time: Date.parse('2026-09-28T15:00:00Z') };
  const values = computeAssetPerformance(candles, 'performance', 'America/New_York', quote);
  assert.ok(values);
  // L is Mon 09-28. 1W's target is Mon 09-21, where Friday's L would have given 09-18.
  assert.equal(values['1W'], (quote.price / dayNumber('2026-09-21') - 1) * 100);
  // 1M's target is Sat 08-29, so it resolves back to Fri 08-28.
  assert.equal(values['1M'], (quote.price / dayNumber('2026-08-28') - 1) * 100);
  assert.equal(values.YTD, (quote.price / dayNumber('2026-01-01') - 1) * 100);
});

test("a quote on the year's first session leaves YTD missing instead of guessing an open", () => {
  const lastClose = 1_000_000;
  const candles = weekdaySeries('2025-06-02', '2025-12-31', lastClose);
  const firstSession = { price: 1_000_500, time: Date.parse('2026-01-02T15:00:00Z') };
  const values = computeAssetPerformance(candles, 'performance', 'America/New_York', firstSession);
  assert.ok(values);
  // YTD would anchor on the quote's own session, which has no open.
  assert.equal(values.YTD, null);
  // Every other window anchors on an earlier, real bar.
  assert.equal(values['1W'], (firstSession.price / dayNumber('2025-12-26') - 1) * 100);
  assert.equal(values['1M'], (firstSession.price / dayNumber('2025-12-03') - 1) * 100);

  // A session later, 01-02 is a real bar and YTD reads its open again.
  const withFirstBar = [
    ...candles,
    { time: Date.parse('2026-01-02T14:30:00Z'), open: dayNumber('2026-01-02'), close: 1_000_500 },
  ];
  const secondSession = { price: 1_000_700, time: Date.parse('2026-01-05T15:00:00Z') };
  const later = computeAssetPerformance(
    withFirstBar,
    'performance',
    'America/New_York',
    secondSession,
  );
  assert.ok(later);
  assert.equal(later.YTD, (secondSession.price / dayNumber('2026-01-02') - 1) * 100);
});

test('a last price older than the last bar, or not a positive number, is ignored', () => {
  const candles = weekdaySeries('2025-09-01', '2026-09-25', 1_000_000);
  const barsOnly = computeAssetPerformance(candles, 'performance', 'America/New_York');
  assert.ok(barsOnly);
  const closeTime = Date.parse('2026-09-25T20:00:00Z');
  const ignored: PerformanceLastPrice[] = [
    // Thursday's price against Friday's bar.
    { price: 1_000_500, time: Date.parse('2026-09-24T20:00:00Z') },
    { price: 0, time: closeTime },
    { price: -5, time: closeTime },
    { price: Number.NaN, time: closeTime },
    { price: Number.POSITIVE_INFINITY, time: closeTime },
    { price: 1_000_500, time: Number.NaN },
    { price: 1_000_500 },
    { time: closeTime },
    {},
  ];
  for (const lastPrice of ignored) {
    assert.deepEqual(
      computeAssetPerformance(candles, 'performance', 'America/New_York', lastPrice),
      barsOnly,
      `${lastPrice.price} at ${lastPrice.time}`,
    );
  }
});
