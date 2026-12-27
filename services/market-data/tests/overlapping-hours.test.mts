import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { INTERVAL_MS, type Interval } from '../src/intervals.ts';
import type { Candle } from '../src/types.ts';
import {
  clampStockHistoryStart,
  fetchStockCandlesForPersistence,
  type StockCandleFetchResult,
} from '../src/upstream/stocks.ts';

type Prices = [open: number, high: number, low: number, close: number];
type Row = [time: number, ...Prices];

interface YahooChart {
  chart: {
    result: [
      {
        timestamp: number[];
        indicators: { quote: [Record<'open' | 'high' | 'low' | 'close', (number | null)[]>] };
      },
    ];
  };
}

// Captured from query2.finance.yahoo.com/v8/finance/chart on 2026-12-26: a full day and a short one, a
// window that ends on the day before the last quote, and a morning before the clock change of 2026-11-01.
const charts = JSON.parse(
  readFileSync(
    new URL('./fixtures/yahoo-overlapping-hours-2026-12-24.json', import.meta.url),
    'utf8',
  ),
) as Record<string, YahooChart>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Saturday after the short day of 2026-12-24. */
const NOW = Date.parse('2026-12-26T12:00:00Z');
const FULL_DAY = Date.parse('2026-12-23T05:00:00Z');
const SHORT_DAY = Date.parse('2026-12-24T05:00:00Z');
const HOURLY_INTERVALS = ['1h', '4h', '8h', '12h'] as const;
/** Yahoo keeps its 5m rows 60 days, and the lake stays six hours inside that. */
const REACH = 60 * DAY - 6 * HOUR;

/** The rows of a chart that carry prices, as Yahoo sent them. */
const rowsOf = (name: string): Row[] => {
  const { timestamp, indicators } = charts[name]!.chart.result[0];
  const { open, high, low, close } = indicators.quote[0];
  return timestamp.flatMap((time, index): Row[] =>
    open[index] === null
      ? []
      : [[time * 1000, open[index]!, high[index]!, low[index]!, close[index]!]],
  );
};

/** One bar of the rows from `start` up to `end`. */
const fold = (rows: readonly Row[], start: number, end: number): Prices => {
  const held = rows.filter(([time]) => time >= start && time < end);
  return [
    held[0]![1],
    Math.max(...held.map((row) => row[2])),
    Math.min(...held.map((row) => row[3])),
    held.at(-1)![4],
  ];
};

const pricesOf = ({ open, high, low, close }: Candle): Prices => [open, high, low, close];

const newYorkClock = (time: number): string =>
  new Date(time).toLocaleTimeString('en-GB', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
  });

/** Reads a series through the lake's fetch, with a captured chart as Yahoo's answer. */
const readSeries = async (
  symbol: string,
  interval: Interval,
  chart: string,
  { start = FULL_DAY, end = SHORT_DAY + DAY, now = NOW } = {},
): Promise<StockCandleFetchResult & { requests: URL[] }> => {
  const { fetch: originalFetch } = globalThis;
  const { now: originalNow } = Date;
  const requests: URL[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify(charts[chart]));
  }) as typeof fetch;
  try {
    const result = await fetchStockCandlesForPersistence(symbol, interval, start, end, 500, 1_000);
    return { ...result, requests };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

test("^VIX's hours start at 03:15 and 09:30 and hold their own prices only", async () => {
  const { candles, requests } = await readSeries('^VIX', '1h', '^VIX 5m');

  // The keys TradingView has for TVC:VIX on both days. The night session ends at 09:30, a full day at
  // 16:15 and the short one at 13:15, so its last hour starts at 12:30.
  const night = ['03:15', '04:15', '05:15', '06:15', '07:15', '08:15', '09:15'];
  const clocksOf = (day: number): string[] =>
    candles
      .filter(({ time }) => time >= day && time < day + DAY)
      .map(({ time }) => newYorkClock(time));
  assert.deepEqual(clocksOf(FULL_DAY), [
    ...night,
    ...['09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30'],
  ]);
  assert.deepEqual(clocksOf(SHORT_DAY), [...night, '09:30', '10:30', '11:30', '12:30']);

  // Yahoo's 15m chart is the witness: every hour is its rows up to the next hour.
  const witness = rowsOf('^VIX 15m');
  candles.forEach((candle, index) => {
    const end = Math.min(candle.time + HOUR, candles[index + 1]?.time ?? Infinity);
    assert.deepEqual(pricesOf(candle), fold(witness, candle.time, end), newYorkClock(candle.time));
  });

  // Its 60m row of 10:00 is another bar: the prices from 09:30 to 11:00.
  const ten = FULL_DAY + 10 * HOUR;
  const row = rowsOf('^VIX 60m').find(([time]) => time === ten)!;
  assert.deepEqual(row.slice(1), fold(witness, ten - 30 * MINUTE, ten + HOUR));
  assert.deepEqual(
    requests.map((url) => url.searchParams.get('interval')),
    ['5m'],
  );
});

test('4h to 12h bars of ^VIX hold no price from before their own start', async () => {
  const witness = rowsOf('^VIX 15m');
  for (const interval of ['4h', '8h', '12h'] as const) {
    const width = INTERVAL_MS[interval];
    // From midnight UTC, where the first bar of each interval starts.
    const start = FULL_DAY - 5 * HOUR;
    const { candles, requests } = await readSeries('^VIX', interval, '^VIX 5m', { start });

    // The keys stay the UTC ones of every other series.
    const keys = [...new Set(witness.map(([time]) => Math.floor(time / width) * width))];
    assert.deepEqual(
      candles.map(({ time }) => time),
      keys,
      interval,
    );
    for (const candle of candles) {
      assert.deepEqual(
        pricesOf(candle),
        fold(witness, candle.time, candle.time + width),
        `${interval} ${newYorkClock(candle.time)}`,
      );
    }
    assert.equal(requests[0]!.searchParams.get('interval'), '5m');
  }
});

test("a yield's hours count from 08:20, also on a day Yahoo starts at 10:30", async () => {
  const { candles } = await readSeries('^TNX', '1h', '^TNX 5m');

  assert.deepEqual(
    candles.map(({ time }) => newYorkClock(time)),
    [
      ...['08:20', '09:20', '10:20', '11:20', '12:20', '13:20', '14:20'],
      ...['10:20', '11:20', '12:20', '13:20'],
    ],
  );
  // On the full day two of Yahoo's 30m rows, keyed :20 and :50, are an hour.
  const halfHours = rowsOf('^TNX 30m');
  for (const candle of candles.filter(({ time }) => time < SHORT_DAY)) {
    const label = newYorkClock(candle.time);
    assert.deepEqual(pricesOf(candle), fold(halfHours, candle.time, candle.time + HOUR), label);
  }
  // Its 60m row of 09:20 has the prices from 08:30 on.
  const { time: second } = candles[1]!;
  const row = rowsOf('^TNX 60m').find(([time]) => time === second)!;
  assert.deepEqual(row.slice(1), fold(rowsOf('^TNX 5m'), second - 50 * MINUTE, second + HOUR));
});

test("in summer the hours keep New York's clock", async () => {
  const { candles } = await readSeries('^VIX', '1h', '^VIX 5m in summer', {
    start: Date.parse('2026-10-30T12:15:00Z'),
    end: Date.parse('2026-10-30T15:29:59Z'),
  });

  assert.deepEqual(
    candles.map(({ time }) => new Date(time).toISOString().slice(11, 16)),
    ['12:15', '13:15', '13:30', '14:30'],
  );
});

test("the quote Yahoo ends a closed window with is not in that day's last hour", async () => {
  const chart = '^VIX 5m of a closed window';
  // 14.82, the last price of the day after, keyed at this day's close.
  const [quoteTime, ...quote] = rowsOf(chart).at(-1)!;
  assert.equal(newYorkClock(quoteTime), '16:15');
  assert.equal(new Set(quote).size, 1);

  for (const interval of HOURLY_INTERVALS) {
    const { candles } = await readSeries('^VIX', interval, chart, { end: SHORT_DAY - 1 });
    assert.deepEqual(pricesOf(candles.at(-1)!), fold(rowsOf(chart), FULL_DAY, quoteTime), interval);
  }
});

test('past the 60 days Yahoo keeps 5m rows there is no hour, and none is made of its 60m rows', async () => {
  for (const interval of HOURLY_INTERVALS) {
    const { candles, coverageStart, coverageEnd, requests } = await readSeries(
      '^VIX',
      interval,
      '^VIX 60m',
      { now: SHORT_DAY + 90 * DAY },
    );
    assert.deepEqual(candles, [], interval);
    assert.equal(coverageStart, coverageEnd, interval);
    assert.equal(requests.length, 0, interval);
  }
});

test('where the 60 days start inside an hour, that hour is left out', async () => {
  // 10:07 New York: the hour of 09:30 has lost its first rows.
  const edge = FULL_DAY + 10 * HOUR + 7 * MINUTE;
  const { candles, coverageStart } = await readSeries('^VIX', '1h', '^VIX 5m', {
    now: edge + REACH,
    end: SHORT_DAY - 1,
  });

  assert.equal(coverageStart, edge);
  assert.equal(newYorkClock(candles[0]!.time), '10:30');
});

test('every index with overlapping hours is read from 5m rows, and only those', async () => {
  const morning = { end: FULL_DAY + 12 * HOUR };
  const daySession = ['09:30', '10:30'];
  const yieldSession = ['08:20', '09:20', '10:20', '11:20'];
  for (const [symbols, chart, clocks] of [
    [['^VIX1D', '^VIX9D', '^VIX3M', '^VIX6M', '^VVIX', '^VXN', '^VXD'], '^VVIX 5m', daySession],
    [['^OVX', '^GVZ', '^OMXC25'], '^VVIX 5m', daySession],
    [['^TNX', '^TYX', '^FVX', '^IRX'], '^TNX 5m', yieldSession],
  ] as const) {
    for (const symbol of symbols) {
      const { candles, requests } = await readSeries(symbol, '1h', chart, morning);
      assert.equal(requests[0]!.searchParams.get('interval'), '5m', symbol);
      assert.deepEqual(
        candles.map(({ time }) => newYorkClock(time)),
        clocks,
        symbol,
      );
    }
  }
  // ^OEX is computed by Cboe too, and its 60m rows are right.
  for (const symbol of ['^GSPC', '^OEX', 'DX-Y.NYB', 'ZN=F', 'EURUSD=X']) {
    for (const interval of HOURLY_INTERVALS) {
      const { requests } = await readSeries(symbol, interval, '^VIX 60m', morning);
      assert.equal(requests[0]!.searchParams.get('interval'), '60m', `${symbol} ${interval}`);
    }
  }
  // Below an hour nothing changes.
  const { requests } = await readSeries('^VIX', '30m', '^VIX 15m', morning);
  assert.equal(requests[0]!.searchParams.get('interval'), '30m');
});

test('backfills and audits take these hours to reach back as far as the 5m rows do', () => {
  for (const interval of HOURLY_INTERVALS) {
    assert.equal(clampStockHistoryStart('^VIX', interval, 1, NOW), NOW - REACH, interval);
    assert.equal(
      clampStockHistoryStart('^GSPC', interval, 1, NOW),
      NOW - 730 * DAY + 6 * HOUR,
      interval,
    );
  }
  assert.equal(clampStockHistoryStart('^VIX', '1d', 1, NOW), 1);
});
