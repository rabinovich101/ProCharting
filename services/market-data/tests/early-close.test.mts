import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { INTERVAL_MS, type Interval } from '../src/intervals.ts';
import type { Candle } from '../src/types.ts';
import {
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
  parseYahooCandles,
} from '../src/upstream/stocks.ts';
import { withoutDailyHistory } from './daily-history-stub.mts';

type Row = [time: number, open: number, high: number, low: number, close: number, volume: number];

interface YahooChart {
  chart: {
    result: [
      {
        meta: {
          instrumentType?: string;
          exchangeTimezoneName: string;
          regularMarketTime: number;
          currentTradingPeriod: { regular: { start: number; end: number } };
          tradingPeriods?: { start: number; end: number }[][];
        };
        timestamp: number[];
        indicators: { quote: [Record<'open' | 'high' | 'low' | 'close' | 'volume', number[]>] };
      },
    ];
  };
}

// Captured from query2.finance.yahoo.com/v8/finance/chart on 2026-12-23, and the index charts besides
// `^GSPC 5m` from query1 on 2026-12-24 (`^SOX` and `^MID` a day later). The evening and the morning chart are of
// 2026-12-24, read that day at 18:25Z and the next one at 02:56Z. Cut to the rows and sessions of the days in
// question.
const charts = JSON.parse(
  readFileSync(new URL('./fixtures/yahoo-early-close-2026-11-27.json', import.meta.url), 'utf8'),
) as Record<string, YahooChart>;

const chartOf = (name: string): YahooChart => structuredClone(charts[name]!);

/** The rows of a chart that carry prices, as Yahoo sent them. */
const rowsOf = (chart: YahooChart): Row[] => {
  const { timestamp, indicators } = chart.chart.result[0];
  const { open, high, low, close, volume } = indicators.quote[0];
  return timestamp.flatMap((time, index): Row[] =>
    open[index] === null
      ? []
      : [[time * 1000, open[index]!, high[index]!, low[index]!, close[index]!, volume[index]!]],
  );
};

const toRows = (candles: readonly Candle[]): Row[] =>
  candles.map(({ time, open, high, low, close, volume }) => [time, open, high, low, close, volume]);

/** 13:00 New York on the day after Thanksgiving. */
const OPEN = Date.parse('2026-11-27T14:30:00Z');
const CLOSE = Date.parse('2026-11-27T18:00:00Z');
const MINUTE = 60_000;

const YAHOO_INTERVALS: Partial<Record<Interval, string>> = {
  '1m': 'AAPL 1m',
  '5m': 'IBM 5m',
  '15m': 'AAOG 15m',
  '30m': 'IBM 30m',
};
const AGGREGATED_INTERVALS = ['1h', '4h', '8h', '12h'] as const;
const INTRADAY_INTERVALS = [
  ...(Object.keys(YAHOO_INTERVALS) as Interval[]),
  ...AGGREGATED_INTERVALS,
];

test("what Yahoo lists at a stock's early close is no regular bar, whatever its shape", () => {
  for (const [name, interval, isFlat, hasVolume] of [
    ['AAPL 1m', '1m', true, false],
    ['IBM 5m', '5m', true, true],
    ['AAOG 15m', '15m', false, false],
    ['IBM 30m', '30m', false, true],
    ['SPY 30m', '30m', false, false],
  ] as const) {
    const rows = rowsOf(chartOf(name));
    const [time, , high, low, , volume] = rows.at(-1)!;
    assert.equal(time, CLOSE, `${name}: the fixture ends at the close`);
    assert.deepEqual([high === low, volume > 0], [isFlat, hasVolume], `${name}: its shape`);

    const candles = parseYahooCandles(chartOf(name), 'UI', interval);

    assert.deepEqual(toRows(candles), rows.slice(0, -1), name);
  }
});

test('a window that starts at an early close is empty', () => {
  // What `repair-quarantined` asks for one of these bars. Yahoo names the day's session there too.
  const chart = chartOf('IBM 30m');
  const { timestamp, indicators } = chart.chart.result[0];
  timestamp.splice(0, timestamp.length - 1);
  for (const values of Object.values(indicators.quote[0])) values.splice(0, values.length - 1);
  assert.deepEqual(
    rowsOf(chart).map(([time]) => time),
    [CLOSE],
  );

  assert.deepEqual(parseYahooCandles(chart, 'IBM', '30m'), []);
});

test('an early close inside a window leaves the full days around it as Yahoo sent them', () => {
  const chart = chartOf('AAPL 60m around the short day');
  const rows = rowsOf(chart);
  assert.equal(rows.length, 18);

  const candles = parseYahooCandles(chart, 'AAPL', '1h');

  assert.deepEqual(
    toRows(candles),
    rows.filter(([time]) => time !== CLOSE),
  );
  const days = candles.map(({ time }) => new Date(time).toISOString().slice(0, 10));
  assert.deepEqual(
    ['2026-11-25', '2026-11-27', '2026-11-30'].map((day) => days.filter((it) => it === day).length),
    [7, 3, 7],
  );
});

test('the early close of a summer day is an hour earlier in UTC', () => {
  const chart = chartOf('AAPL 60m summer');
  assert.equal(rowsOf(chart).at(-1)![0], Date.parse('2025-07-03T17:00:00Z'));

  const candles = parseYahooCandles(chart, 'AAPL', '1h');

  assert.equal(candles.at(-1)!.time, Date.parse('2025-07-03T15:30:00Z'));
  assert.equal(candles.length, 3);
});

test('a row later in the evening of an early close goes too, and the next day stays', () => {
  const chart = chartOf('AAPL 60m around the short day');
  const { timestamp } = chart.chart.result[0];
  timestamp[timestamp.indexOf(CLOSE / 1000)] = Date.parse('2026-11-28T00:30:00Z') / 1000;

  const candles = parseYahooCandles(chart, 'AAPL', '1h');

  assert.equal(candles.length, 17);
  assert.ok(
    candles.every(({ time }) => time < CLOSE || time >= Date.parse('2026-11-30T14:30:00Z')),
  );
});

test('futures trade on after the stock close, and an index keeps the bar of its last prices', () => {
  // Yahoo declares the stock session for them as well.
  for (const name of ['GC=F 5m', '^GSPC 5m']) {
    const chart = chartOf(name);
    const { start, end } = chart.chart.result[0].meta.tradingPeriods![0]![0]!;
    assert.deepEqual([start * 1000, end * 1000], [OPEN, CLOSE], name);
    assert.deepEqual(toRows(parseYahooCandles(chart, name, '5m')), rowsOf(chart), name);
  }
});

test("an index's last hourly bar of a short day is keyed 12:30, as TradingView has it", () => {
  // SP:SPX and DJ:DJI on 1h, 2026-11-27 17:30Z, read on 2026-12-24. The other two are Yahoo's prices.
  for (const [name, expected] of [
    ['^GSPC 60m around the short day', [7284.39, 7304.1, 7269.55, 7297.49]],
    ['^DJI 60m', [50766.41, 50816.22, 50647.21, 50774.94]],
    ['^SOX 60m', [9066.54, 9212.1, 9015.96, 9186.71]],
    ['^MID 60m', [3616.33, 3625.95, 3605.62, 3624.31]],
  ] as const) {
    const chart = chartOf(name);
    const rows = rowsOf(chart);
    const closeRow = rows.findIndex(([time]) => time === CLOSE);
    assert.ok(closeRow > 0, name);

    const candles = toRows(parseYahooCandles(chart, name, '1h'));

    const [time, ...prices] = candles[closeRow]!;
    assert.equal(time, CLOSE - 30 * MINUTE, name);
    assert.deepEqual(
      prices.slice(0, 4).map((price) => Math.round(price * 100) / 100),
      expected,
      name,
    );
    // Its prices and volume, and every other row, are as Yahoo sent them.
    rows[closeRow]![0] = CLOSE - 30 * MINUTE;
    assert.deepEqual(candles, rows, name);
  }
});

test("an index's last hour is one bar on the evening of a short day and the next morning", () => {
  const half = Date.parse('2026-12-24T17:30:00Z');
  const evening = rowsOf(chartOf('^GSPC 60m on the evening of a short day'));
  const morning = rowsOf(chartOf('^GSPC 60m on the next morning'));
  // Yahoo's two forms: a row before the close and one after it, later only the second, with both in it.
  assert.deepEqual(
    [evening, morning].map((rows) => rows.slice(3).map(([time]) => time)),
    [[half, half + 30 * MINUTE], [half + 30 * MINUTE]],
  );

  const eveningBars = toRows(
    parseYahooCandles(chartOf('^GSPC 60m on the evening of a short day'), '^GSPC', '1h'),
  );
  const morningBars = toRows(
    parseYahooCandles(chartOf('^GSPC 60m on the next morning'), '^GSPC', '1h'),
  );

  const [time, open, high, low, close, volume] = eveningBars[3]!;
  assert.equal(time, half);
  // SP:SPX on 1h, 2026-12-24 17:30Z, read at 18:20Z.
  assert.deepEqual(
    [open, high, low, close].map((price) => Math.round(price * 100) / 100),
    [7434.63, 7434.63, 7420.74, 7430.93],
  );
  assert.equal(volume, evening[3]![5] + evening[4]![5]);
  assert.deepEqual(eveningBars.slice(0, 3), evening.slice(0, 3));
  assert.equal(eveningBars.length, 4);
  // The next read replaces the bar and leaves none behind: same times, same prices.
  assert.deepEqual(
    morningBars.map((row) => row.slice(0, 5)),
    eveningBars.map((row) => row.slice(0, 5)),
  );
});

test("an index's last hour of a summer short day is an hour earlier in UTC", () => {
  const candles = parseYahooCandles(chartOf('^GSPC 60m summer'), '^GSPC', '1h');

  assert.deepEqual(
    candles.map(({ time }) => new Date(time).toISOString().slice(0, 16)),
    ['2025-07-03T13:30', '2025-07-03T14:30', '2025-07-03T15:30', '2025-07-03T16:30'],
  );
});

test('a chart that starts after 12:30 lists the row alone, and no bar of it is stored', async () => {
  const chart = chartOf('^GSPC 60m from 12:45');
  assert.deepEqual(chart.chart.result[0].timestamp, [CLOSE / 1000]);

  const candles = parseYahooCandles(chart, '^GSPC', '1h');

  assert.deepEqual(
    candles.map(({ time }) => time),
    [CLOSE - 30 * MINUTE],
  );
  // On the evening of the day that row lacks the prices from 12:30, and the bar starts before the window.
  const restore = stubProviders(CLOSE + 20 * MINUTE, false, '^GSPC 60m from 12:45');
  try {
    const { candles: stored } = await fetchStockCandlesForPersistence(
      '^GSPC',
      '1h',
      CLOSE - 15 * MINUTE,
      CLOSE + 20 * MINUTE,
      500,
      1_000,
    );
    assert.deepEqual(stored, []);
  } finally {
    restore();
  }
});

test("up to 30m an index's 13:00 bar is one of its own", () => {
  const chart = chartOf('^GSPC 30m');
  const rows = rowsOf(chart);
  assert.equal(rows.at(-1)![0], CLOSE);

  assert.deepEqual(toRows(parseYahooCandles(chart, '^GSPC', '30m')), rows);
});

test('the dollar index keeps its hourly 13:00 bar', () => {
  const dollarIndex = chartOf('DX-Y.NYB 60m');
  assert.equal(rowsOf(dollarIndex).at(-1)![0], CLOSE);
  assert.deepEqual(toRows(parseYahooCandles(dollarIndex, 'DX-Y.NYB', '1h')), rowsOf(dollarIndex));

  // Yahoo declares the stock session for it that day. A chart from 12:45 on has the 13:00 row alone.
  const { timestamp: times, indicators: dollar } = dollarIndex.chart.result[0];
  times.splice(0, times.length - 1);
  for (const values of Object.values(dollar.quote[0])) values.splice(0, values.length - 1);
  assert.deepEqual(
    parseYahooCandles(dollarIndex, 'DX-Y.NYB', '1h').map(({ time }) => time),
    [CLOSE],
  );
});

test('4h to 12h bars of an index are the same whichever time the last hour has', async () => {
  const restore = stubProviders(
    Date.parse('2026-12-02T18:00:00Z'),
    false,
    '^GSPC 60m around the short day',
  );
  try {
    for (const [interval, key] of [
      ['4h', '2026-11-27T16:00:00Z'],
      ['8h', '2026-11-27T16:00:00Z'],
      ['12h', '2026-11-27T12:00:00Z'],
    ] as const) {
      const { candles } = await fetchStockCandlesWithProvider(
        '^GSPC',
        interval,
        Date.parse('2026-11-27T05:00:00Z'),
        Date.parse('2026-11-28T04:59:59Z'),
        500,
        1_000,
      );
      const last = candles.at(-1)!;
      const rows = rowsOf(chartOf('^GSPC 60m around the short day')).filter(
        ([time]) => time >= Date.parse(key) && time <= CLOSE,
      );
      assert.deepEqual(
        toRows([last])[0],
        [
          Date.parse(key),
          rows[0]![1],
          Math.max(...rows.map((row) => row[2])),
          Math.min(...rows.map((row) => row[3])),
          rows.at(-1)![4],
          rows.reduce((sum, row) => sum + row[5], 0),
        ],
        interval,
      );
    }
  } finally {
    restore();
  }
});

test('a row stays where the chart does not declare an early New York close for it', () => {
  type Meta = YahooChart['chart']['result'][0]['meta'];
  const nextDay = { start: OPEN / 1000 + 3 * 86_400, end: OPEN / 1000 + 3 * 86_400 + 23_400 };
  const cases: [label: string, change: (meta: Meta) => void][] = [
    ['no sessions', (meta) => delete meta.tradingPeriods],
    ['another day only', (meta) => (meta.tradingPeriods = [[nextDay]])],
    ['a full day', (meta) => (meta.tradingPeriods![0]![0]!.end = OPEN / 1000 + 23_400)],
    ['no instrument type', (meta) => delete meta.instrumentType],
    ['another exchange', (meta) => (meta.exchangeTimezoneName = 'America/Toronto')],
  ];
  for (const [label, change] of cases) {
    const chart = chartOf('IBM 30m');
    change(chart.chart.result[0].meta);
    assert.deepEqual(toRows(parseYahooCandles(chart, 'IBM', '30m')), rowsOf(chart), label);
  }
});

test('a full day keeps what Yahoo lists at its close', () => {
  const chart = chartOf('IBM 30m');
  const { meta, timestamp } = chart.chart.result[0];
  const shift = 3 * 3_600;
  timestamp.forEach((time, index) => (timestamp[index] = time + shift));
  meta.tradingPeriods![0]![0]!.end += shift;
  assert.equal(rowsOf(chart).at(-1)![0], Date.parse('2026-11-27T21:00:00Z'));

  assert.deepEqual(toRows(parseYahooCandles(chart, 'IBM', '30m')), rowsOf(chart));
});

test('a week or month read after an early close keeps its running day', () => {
  // Yahoo keys that day at its quote clock and lists the running session only.
  const chart = chartOf('IBM 30m');
  const result = chart.chart.result[0];
  result.meta.currentTradingPeriod.regular = result.meta.tradingPeriods![0]![0]!;
  delete result.meta.tradingPeriods;
  result.meta.regularMarketTime = CLOSE / 1000 + 2;
  result.timestamp = [
    Date.parse('2026-11-16T05:00:00Z') / 1000,
    Date.parse('2026-11-23T05:00:00Z') / 1000,
    CLOSE / 1000 + 2,
  ];
  for (const interval of ['1w', '1M'] as const) {
    assert.deepEqual(toRows(parseYahooCandles(chart, 'IBM', interval)), rowsOf(chart), interval);
  }
});

test("the running session's early close counts when the chart lists no other sessions", () => {
  const chart = chartOf('IBM 30m');
  const { meta } = chart.chart.result[0];
  meta.currentTradingPeriod.regular = meta.tradingPeriods![0]![0]!;
  delete meta.tradingPeriods;

  assert.deepEqual(
    toRows(parseYahooCandles(chart, 'IBM', '30m')),
    rowsOf(chart).filter(([time]) => time < CLOSE),
  );
});

/** Answers Yahoo from the fixtures and Alpaca from half-hour and shorter bars of the short day. */
const stubProviders = (
  now: number,
  hasAlpaca: boolean,
  hourlyChart = 'AAPL 60m around the short day',
): (() => void) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKeys = [process.env.ALPACA_API_KEY, process.env.ALPACA_SECRET_KEY];
  delete process.env.ALPACA_API_KEY;
  delete process.env.ALPACA_SECRET_KEY;
  if (hasAlpaca) {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  }
  Date.now = () => now;
  globalThis.fetch = withoutDailyHistory((async (input) => {
    const { hostname, searchParams } = new URL(String(input));
    if (hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-11-27', open: '09:30', close: '13:00' }]));
    }
    if (hostname === 'data.alpaca.markets') {
      const minutes = Number.parseInt(searchParams.get('timeframe')!, 10);
      // Two bars past the close: SIP's post-market, which the calendar keeps out.
      const count = (CLOSE - OPEN) / (minutes * MINUTE) + 2;
      const bars = Array.from({ length: count }, (_, index) => ({
        t: new Date(OPEN + index * minutes * MINUTE).toISOString(),
        o: 10,
        h: 12,
        l: 9,
        c: 11,
        v: 100,
      }));
      return new Response(JSON.stringify({ bars, next_page_token: null }));
    }
    const interval = searchParams.get('interval') as Interval | '60m';
    const chart = chartOf(interval === '60m' ? hourlyChart : YAHOO_INTERVALS[interval]!);
    const { meta } = chart.chart.result[0];
    meta.regularMarketTime = CLOSE / 1000 + 1;
    meta.currentTradingPeriod.regular = { start: OPEN / 1000, end: CLOSE / 1000 };
    return new Response(JSON.stringify(chart));
  }) as typeof fetch);
  return () => {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [index, name] of ['ALPACA_API_KEY', 'ALPACA_SECRET_KEY'].entries()) {
      if (originalKeys[index] === undefined) delete process.env[name];
      else process.env[name] = originalKeys[index];
    }
  };
};

test('no interval is stored at or after an early close, before or after SIP settles it', async () => {
  for (const { minutesAfterClose, isSettled } of [
    { minutesAfterClose: 2, isSettled: false },
    { minutesAfterClose: 60, isSettled: true },
  ]) {
    const now = CLOSE + minutesAfterClose * MINUTE;
    const restore = stubProviders(now, true);
    try {
      for (const interval of INTRADAY_INTERVALS) {
        const label = `${interval}, ${minutesAfterClose} minutes after the close`;
        const { candles, degraded } = await fetchStockCandlesForPersistence(
          'AAPL',
          interval,
          OPEN - 12 * INTERVAL_MS['1h'],
          now,
          500,
          1_000,
        );
        assert.equal(degraded, false, label);
        assert.ok(candles.length > 0, label);
        assert.ok(
          candles.every(({ time }) => time < CLOSE),
          label,
        );
        if (!isSettled) continue;
        assert.ok(
          candles.every(({ sourceProvider }) => sourceProvider === 'alpaca_sip'),
          label,
        );
        // The last half hour, which Yahoo's hourly chart has no row for.
        if (interval === '1h') assert.equal(candles.at(-1)!.time, CLOSE - 30 * MINUTE);
      }
    } finally {
      restore();
    }
  }
});

test('4h to 12h bars built from Yahoo hourly rows hold no price from after an early close', async () => {
  const [first, second, third] = rowsOf(chartOf('AAPL 60m around the short day')).filter(
    ([time]) => time >= OPEN && time < CLOSE,
  );
  const fold = (time: string, rows: readonly Row[]): Row => [
    Date.parse(time),
    rows[0]![1],
    Math.max(...rows.map((row) => row[2])),
    Math.min(...rows.map((row) => row[3])),
    rows.at(-1)![4],
    rows.reduce((sum, row) => sum + row[5], 0),
  ];
  const expected = {
    '4h': [fold('2026-11-27T12:00:00Z', [first!, second!]), fold('2026-11-27T16:00:00Z', [third!])],
    '8h': [fold('2026-11-27T08:00:00Z', [first!, second!]), fold('2026-11-27T16:00:00Z', [third!])],
    '12h': [fold('2026-11-27T12:00:00Z', [first!, second!, third!])],
  };
  const restore = stubProviders(Date.parse('2026-12-02T18:00:00Z'), false);
  try {
    for (const interval of ['4h', '8h', '12h'] as const) {
      const { candles } = await fetchStockCandlesWithProvider(
        'AAPL',
        interval,
        Date.parse('2026-11-27T05:00:00Z'),
        Date.parse('2026-11-28T04:59:59Z'),
        500,
        1_000,
      );
      assert.deepEqual(toRows(candles), expected[interval], interval);
    }
  } finally {
    restore();
  }
});

test('a fund without a trade on a short day gets no 1h to 12h bar out of the row at the close', async () => {
  // AADR on 2025-12-24. The row was stored as whole `4h`, `8h` and `12h` bars, keyed 11:00 and 07:00.
  const name = 'AADR 60m without a trade';
  assert.deepEqual(
    rowsOf(chartOf(name)).map(([time]) => time),
    [Date.parse('2025-12-24T18:00:00Z')],
  );
  const restore = stubProviders(Date.parse('2026-12-02T18:00:00Z'), false, name);
  try {
    for (const interval of AGGREGATED_INTERVALS) {
      const { candles } = await fetchStockCandlesWithProvider(
        'AADR',
        interval,
        Date.parse('2025-12-24T05:00:00Z'),
        Date.parse('2025-12-25T04:59:59Z'),
        500,
        1_000,
      );
      assert.deepEqual(candles, [], interval);
    }
  } finally {
    restore();
  }
});
