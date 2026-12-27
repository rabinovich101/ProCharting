import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  readChartRows,
  renderVerifiedList,
  verifyOldBars,
} from '../../../scripts/verify-index-bars-at-old-times.mjs';
import type { Interval } from '../src/intervals.ts';
import { fetchStockCandlesForPersistence } from '../src/upstream/stocks.ts';

interface Bar {
  venue: string;
  symbol: string;
  interval: string;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface YahooChart {
  chart: {
    result: [
      {
        timestamp: number[];
        indicators: {
          quote: [Record<'open' | 'high' | 'low' | 'close' | 'volume', (number | null)[]>];
        };
      },
    ];
  };
}

interface SeriesResult {
  symbol: string;
  interval: string;
  verified: { bar: Bar; newBars: Bar[] }[];
  unverified: { bar: Bar; reason: string }[];
  olderCount: number;
}

// Yahoo's charts of 2026-12-23 and of the short 2026-12-24, as in overlapping-hours.test.mts.
const charts = JSON.parse(
  readFileSync(
    new URL('./fixtures/yahoo-overlapping-hours-2026-12-24.json', import.meta.url),
    'utf8',
  ),
) as Record<string, YahooChart>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FULL_DAY = Date.parse('2026-12-23T05:00:00Z');
const NOW = Date.parse('2026-12-26T12:00:00Z');
const FOUR_AM = FULL_DAY + 4 * 60 * MINUTE;
const NEW_MINUTES = { '^VIX': [15, 45], '^TNX': [5, 20, 35, 50] };

/** A chart as Yahoo would send it without the prices of these times. */
const withoutPrices = (name: string, times: readonly number[]): YahooChart => {
  const chart = structuredClone(charts[name]!);
  const { timestamp, indicators } = chart.chart.result[0];
  timestamp.forEach((time, index) => {
    if (!times.includes(time * 1000)) return;
    for (const prices of Object.values(indicators.quote[0])) prices[index] = null;
  });
  return chart;
};

/** The bars Yahoo's own rows give at its old times, which is what the lake stored before. */
const readOldBars = (symbol: '^VIX' | '^TNX', interval: string): Bar[] => {
  const { timestamp, indicators } = charts[`${symbol} ${interval}`]!.chart.result[0];
  const { open, high, low, close } = indicators.quote[0];
  return timestamp.flatMap((seconds, index): Bar[] => {
    const time = seconds * 1000;
    const isNight = new Date(time).getUTCHours() * 60 + new Date(time).getUTCMinutes() < 870;
    const isOld =
      symbol === '^VIX'
        ? isNight
        : !NEW_MINUTES[symbol].includes(new Date(time).getUTCMinutes()) && open[index] !== null;
    if (!isOld || open[index] === null) return [];
    const prices = {
      open: open[index]!,
      high: high[index]!,
      low: low[index]!,
      close: close[index]!,
    };
    return [{ venue: 'x', symbol, interval, time, ...prices, volume: 0 }];
  });
};

/** What the lake makes of the chart now. */
const readNewBars = async (
  symbol: string,
  interval: Interval,
  chart: YahooChart,
): Promise<Bar[]> => {
  const { fetch: originalFetch } = globalThis;
  const { now: originalNow } = Date;
  Date.now = () => NOW;
  globalThis.fetch = (async () => new Response(JSON.stringify(chart))) as typeof fetch;
  try {
    const { candles } = await fetchStockCandlesForPersistence(
      symbol,
      interval,
      FULL_DAY,
      FULL_DAY + 2 * DAY,
      500,
      1_000,
    );
    return candles.map(({ time, open, high, low, close, volume }) => ({
      ...{ venue: 'x', symbol, interval, time, open, high, low, close, volume },
    }));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

const verify = (bars: Bar[], symbol: string, interval: string, chart: YahooChart): SeriesResult =>
  (verifyOldBars(bars, { [symbol]: readChartRows(chart) }) as SeriesResult[]).find(
    (result) => result.symbol === symbol && result.interval === interval,
  )!;

/** The lake with old and new bars, both checked against the same answer of Yahoo. */
const verifyVix = async (
  chart: YahooChart,
  change: (bars: Bar[]) => Bar[] = (bars) => bars,
): Promise<SeriesResult> => {
  const bars = [...readOldBars('^VIX', '30m'), ...(await readNewBars('^VIX', '30m', chart))];
  return verify(change(bars), '^VIX', '30m', chart);
};

const timesOf = (entries: readonly { bar: Bar }[]): number[] => entries.map(({ bar }) => bar.time);

test('old bars whose prices the new ones hold are verified', async () => {
  const { verified, unverified } = await verifyVix(charts['^VIX 5m']!);
  // 03:00 to 09:00 on both days. 03:00 lies in the bar of 03:15 alone, the others across two.
  assert.equal(verified.length, 26);
  assert.deepEqual(unverified, []);
  assert.deepEqual(
    verified.slice(0, 13).map(({ newBars }) => newBars.length),
    [1, ...Array<number>(12).fill(2)],
  );
});

test('a bar is not verified where Yahoo lacks its rows, though the stored new bars agree with the rest', async () => {
  const hole = [0, 5, 10, 15, 20, 25].map((minutes) => FOUR_AM + minutes * MINUTE);
  const chart = withoutPrices('^VIX 5m', hole);
  const newBars = await readNewBars('^VIX', '30m', chart);
  const beside = newBars.filter(({ time }) => Math.abs(time - FOUR_AM) === 15 * MINUTE);
  const old = readOldBars('^VIX', '30m').find(({ time }) => time === FOUR_AM)!;

  // Both new bars are there, made of the rows beside the hole, and neither has the low of 17.15.
  assert.equal(beside.length, 2);
  assert.ok(old.low < Math.min(...beside.map(({ low }) => low)));

  const { verified, unverified } = await verifyVix(chart);
  assert.deepEqual(timesOf(unverified), [FOUR_AM]);
  assert.equal(unverified[0]!.reason, 'is not covered: Yahoo lacks 6 of its 6 five-minute rows');
  assert.equal(verified.length, 25);
  assert.ok(!renderVerifiedList([{ verified }]).includes(`${FOUR_AM},${FOUR_AM},`));
});

test('a missing row matters if the old bar had a price from it', async () => {
  const old = readOldBars('^VIX', '30m').find(({ time }) => time === FOUR_AM)!;
  const rows = (readChartRows(charts['^VIX 5m']!) as Bar[]).filter(
    ({ time }) => time >= FOUR_AM && time < FOUR_AM + 30 * MINUTE,
  );
  const idle = rows.slice(1, -1).filter(({ high, low }) => high < old.high && low > old.low);
  assert.ok(idle.length > 0);

  const complete = await verifyVix(withoutPrices('^VIX 5m', [idle[0]!.time]));
  assert.deepEqual(complete.unverified, []);
  // Without its last row the range still fits, but the close is from somewhere else.
  const cut = await verifyVix(withoutPrices('^VIX 5m', [rows.at(-1)!.time]));
  assert.deepEqual(timesOf(cut.unverified), [FOUR_AM]);
});

test('an old bar stored before its time was over goes only if its range is in the new ones', async () => {
  const change = (prices: Partial<Bar>) => (bars: Bar[]) =>
    bars.map((bar) => (bar.time === FOUR_AM ? { ...bar, ...prices } : bar));
  const old = readOldBars('^VIX', '30m').find(({ time }) => time === FOUR_AM)!;

  const unfinished = await verifyVix(charts['^VIX 5m']!, change({ close: old.open }));
  assert.deepEqual(unfinished.unverified, []);
  const wide = await verifyVix(charts['^VIX 5m']!, change({ high: old.high + 1 }));
  assert.equal(wide.unverified[0]!.reason, 'has a price outside its new bars');
});

test('old bars wait for new ones, and for right ones', async () => {
  const later = FOUR_AM + 15 * MINUTE;
  const without = await verifyVix(charts['^VIX 5m']!, (bars) =>
    bars.filter(({ time }) => time !== later),
  );
  assert.deepEqual(timesOf(without.unverified), [FOUR_AM, FOUR_AM + 30 * MINUTE]);
  assert.match(without.unverified[0]!.reason, /^has no new bar at 2026-12-23 04:15 yet$/);

  const wrong = await verifyVix(charts['^VIX 5m']!, (bars) =>
    bars.map((bar) => (bar.time === later ? { ...bar, close: bar.close + 0.01 } : bar)),
  );
  assert.deepEqual(timesOf(wrong.unverified), [FOUR_AM, FOUR_AM + 30 * MINUTE]);
  assert.match(wrong.unverified[0]!.reason, /04:15, which Yahoo's 5m rows make otherwise$/);
});

test("the last bar of a yield's short day stays if it has later prices than the 5m rows", async () => {
  for (const [interval, verifiedCount, unverifiedCount] of [
    ['30m', 7, 1],
    ['15m', 15, 0],
  ] as const) {
    const chart = charts['^TNX 5m']!;
    const bars = [
      ...readOldBars('^TNX', interval),
      ...(await readNewBars('^TNX', interval, chart)),
    ];
    const { verified, unverified } = verify(bars, '^TNX', interval, chart);
    assert.equal(verified.length, verifiedCount, interval);
    assert.equal(unverified.length, unverifiedCount, interval);
    // Yahoo's 30m row of 14:00 ends at 5.034, its only 5m row there at 5.030.
    if (interval === '30m') {
      assert.equal(new Date(unverified[0]!.bar.time).toISOString(), '2026-12-24T19:00:00.000Z');
    }
  }
});

test('a closing quote at 16:15 goes if the bar of 16:00 holds it, and nothing older does', async () => {
  const close = FULL_DAY - 60 * DAY + (16 * 60 + 15 - 60) * MINUTE; // 16:15 in summer time
  const quote = { venue: 'x', symbol: '^VIX', interval: '30m', time: close, volume: 0 };
  const flat = { open: 15.18, high: 15.18, low: 15.18, close: 15.18 };
  const last = {
    ...quote,
    time: close - 15 * MINUTE,
    open: 15.2,
    high: 15.21,
    low: 15.16,
    close: 15.17,
  };
  const night = { ...quote, ...flat, time: close - (7 * 60 + 15) * MINUTE };
  const check = (bars: Bar[]): SeriesResult => verify(bars, '^VIX', '30m', charts['^VIX 5m']!);

  const result = check([{ ...quote, ...flat }, last, night]);
  assert.deepEqual(timesOf(result.verified), [close]);
  assert.equal(result.olderCount, 1);
  for (const bars of [
    [{ ...quote, ...flat }],
    [{ ...quote, ...flat, volume: 1 }, last],
    [{ ...quote, ...flat, low: 15.17 }, last],
    [{ ...quote, open: 15.3, high: 15.3, low: 15.3, close: 15.3 }, last],
    [{ ...quote, ...flat }, last, { ...last, time: close + 15 * MINUTE }],
  ]) {
    assert.deepEqual(check(bars).verified, []);
  }
});

test("Yahoo's empty rows and the quote it adds at the close are no rows", () => {
  const chart = (times: number[], prices: (number | null)[]): unknown => {
    const quote = { open: prices, high: prices, low: prices, close: prices };
    const meta = { regularMarketTime: 900, tradingPeriods: [[{ start: 0, end: 1200 }]] };
    return { chart: { result: [{ meta, timestamp: times, indicators: { quote: [quote] } }] } };
  };
  const timesIn = (times: number[], prices: (number | null)[]): number[] =>
    (readChartRows(chart(times, prices)) as Bar[]).map(({ time }) => time / 1000);

  assert.deepEqual(timesIn([300, 600, 900], [1, null, 3]), [300]);
  assert.deepEqual(timesIn([300, 600, 1200], [1, 2, 3]), [300, 600]);
  // A flat row at any other time is one.
  assert.deepEqual(timesIn([300, 600], [1, 2]), [300, 600]);
});

test('the list names each old bar with the new ones it was compared with', async () => {
  const { verified } = await verifyVix(charts['^VIX 5m']!);
  const series = { venue: 'indices', symbol: '^VIX', interval: '30m' };
  const lines = renderVerifiedList([{ ...series, verified }]).split('\n');
  const rows = lines.slice(
    lines.indexOf('copy verified_bars from stdin with (format csv);') + 1,
    -2,
  );

  assert.equal(lines.at(-2), '\\.');
  // 24 bars across two new ones, and the two of 03:00.
  assert.equal(rows.length, 24 * 3 + 2 * 2);
  const { bar, newBars } = verified.find((entry) => entry.bar.time === FOUR_AM)!;
  assert.deepEqual(
    rows.filter((row) => row.startsWith(`indices,^VIX,30m,${FOUR_AM},`)),
    [bar, ...newBars].map(
      ({ time, open, high, low, close }) =>
        `indices,^VIX,30m,${FOUR_AM},${time},${open},${high},${low},${close}`,
    ),
  );
});
