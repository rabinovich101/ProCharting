import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import type { Db } from '../src/db.ts';
import { getLakeCandles } from '../src/gapfill.ts';
import { INTERVAL_MS, type Interval } from '../src/intervals.ts';
import { createServer } from '../src/server.ts';
import {
  EXTENDED_HOURS_VENUE,
  tradingHoursForVenue,
  venueSupportsInterval,
  type Candle,
} from '../src/types.ts';
import {
  bindYahooExtendedHoursCandles,
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
} from '../src/upstream/stocks.ts';
import { withoutDailyHistory } from './daily-history-stub.mts';

const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ALPACA_ENV = [
  'ALPACA_API_KEY',
  'ALPACA_API_KEY_ID',
  'ALPACA_SECRET_KEY',
  'ALPACA_API_SECRET_KEY',
] as const;

interface TradingDay {
  label: string;
  date: string;
  /** 04:00 New York, the extended session open. */
  preOpen: number;
  regularOpen: number;
  regularClose: number;
  calendarClose: string;
}

const DAYS: TradingDay[] = [
  {
    label: 'summer (EDT)',
    date: '2026-08-21',
    preOpen: Date.parse('2026-08-21T08:00:00Z'),
    regularOpen: Date.parse('2026-08-21T13:30:00Z'),
    regularClose: Date.parse('2026-08-21T20:00:00Z'),
    calendarClose: '16:00',
  },
  {
    label: 'winter (EST)',
    date: '2026-11-10',
    preOpen: Date.parse('2026-11-10T09:00:00Z'),
    regularOpen: Date.parse('2026-11-10T14:30:00Z'),
    regularClose: Date.parse('2026-11-10T21:00:00Z'),
    calendarClose: '16:00',
  },
  {
    // The day after Thanksgiving: the regular session closes at 13:00 and the late session at
    // 17:00 (TradingView's extended session reads 0400-1700).
    label: 'early close',
    date: '2026-11-27',
    preOpen: Date.parse('2026-11-27T09:00:00Z'),
    regularOpen: Date.parse('2026-11-27T14:30:00Z'),
    regularClose: Date.parse('2026-11-27T18:00:00Z'),
    calendarClose: '13:00',
  },
];

/** Four hours after the regular close: 20:00 New York, or 17:00 on an early-close day. */
const postClose = (day: TradingDay): number => day.regularClose + 4 * HOUR;

/**
 * Half-hour source bars from two overnight hours before 04:00 to two after the post-market
 * close. The overnight bars are what SIP may carry once US trading runs 23/5; neither provider's
 * extended series may keep them.
 */
const halfHourBars = (day: TradingDay): Candle[] =>
  Array.from({ length: (postClose(day) - day.preOpen + 4 * HOUR) / HALF_HOUR }, (_, index) => {
    const open = 100 + index;
    return {
      time: day.preOpen - 2 * HOUR + index * HALF_HOUR,
      open,
      high: open + 3,
      low: open - 2,
      close: open + 1,
      volume: 10 + index,
    };
  });

/** TradingView's grid: buckets counted from 04:00, cut at the session close. */
const expectedExtendedCandles = (day: TradingDay, interval: Interval, bars: Candle[]): Candle[] => {
  const intervalMs = INTERVAL_MS[interval];
  const buckets = new Map<number, Candle>();
  for (const bar of bars) {
    if (bar.time < day.preOpen || bar.time >= postClose(day)) continue;
    const time = day.preOpen + Math.floor((bar.time - day.preOpen) / intervalMs) * intervalMs;
    const bucket = buckets.get(time);
    if (!bucket) {
      buckets.set(time, { ...bar, time });
      continue;
    }
    bucket.high = Math.max(bucket.high, bar.high);
    bucket.low = Math.min(bucket.low, bar.low);
    bucket.close = bar.close;
    bucket.volume += bar.volume;
  }
  return [...buckets.values()].sort((left, right) => left.time - right.time);
};

const toEpochSeconds = (time: number) => time / 1000;

/** A Yahoo `includePrePost` chart: per-day sessions, then its flat zero-volume quote row. */
const yahooExtendedPayload = (
  day: TradingDay,
  bars: readonly Candle[],
  options: { exchangeTimezoneName?: string; quoteTime?: number } = {},
) => {
  const quoteTime = options.quoteTime ?? day.preOpen + 3 * HOUR + 40 * MINUTE + 7_000;
  const rows = [...bars, { time: quoteTime, open: 999, high: 999, low: 999, close: 999, volume: 0 }];
  const period = (start: number, end: number) => ({
    timezone: 'EST',
    start: toEpochSeconds(start),
    end: toEpochSeconds(end),
    gmtoffset: -18_000,
  });
  return {
    chart: {
      result: [
        {
          meta: {
            instrumentType: 'EQUITY',
            exchangeTimezoneName: options.exchangeTimezoneName ?? 'America/New_York',
            regularMarketTime: toEpochSeconds(day.regularClose - 24 * HOUR),
            currentTradingPeriod: {
              pre: period(day.preOpen, day.regularOpen),
              regular: period(day.regularOpen, day.regularClose),
              post: period(day.regularClose, postClose(day)),
            },
            tradingPeriods: {
              pre: [[period(day.preOpen, day.regularOpen)]],
              regular: [[period(day.regularOpen, day.regularClose)]],
              post: [[period(day.regularClose, postClose(day))]],
            },
          },
          timestamp: rows.map((row) => toEpochSeconds(row.time)),
          indicators: {
            quote: [
              {
                open: rows.map((row) => row.open),
                high: rows.map((row) => row.high),
                low: rows.map((row) => row.low),
                close: rows.map((row) => row.close),
                volume: rows.map((row) => row.volume),
              },
            ],
          },
        },
      ],
      error: null,
    },
  };
};

const alpacaBar = (bar: Candle) => ({
  t: new Date(bar.time).toISOString(),
  o: bar.open,
  h: bar.high,
  l: bar.low,
  c: bar.close,
  v: bar.volume,
});

interface ProviderStub {
  yahooUrls: URL[];
  alpacaUrls: URL[];
  restore: () => void;
}

/**
 * Answers Yahoo, Alpaca's calendar and Alpaca's bars from one day of half-hour bars. SIP pages
 * as Alpaca does (start/end, limit, sort, page_token); Yahoo answers from the source bar holding
 * `period1` up to `now`, as it was measured to.
 */
const stubProviders = (
  day: TradingDay,
  options: { now: number; alpaca: boolean; yahooBars?: Candle[] },
): ProviderStub => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalEnv = new Map(ALPACA_ENV.map((key) => [key, process.env[key]] as const));
  for (const key of ALPACA_ENV) delete process.env[key];
  if (options.alpaca) {
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';
  }
  const bars = halfHourBars(day);
  const yahooUrls: URL[] = [];
  const alpacaUrls: URL[] = [];
  Date.now = () => options.now;
  globalThis.fetch = withoutDailyHistory((async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return originalFetch(input, init);
    if (url.hostname === 'api.alpaca.markets') {
      alpacaUrls.push(url);
      return new Response(
        JSON.stringify([
          // `session_open`/`session_close` arrive as HHMM; the session is derived from `close`.
          {
            date: day.date,
            open: '09:30',
            close: day.calendarClose,
            session_open: '0400',
            session_close: '2000',
            settlement_date: day.date,
          },
        ]),
        { status: 200 },
      );
    }
    if (url.hostname === 'data.alpaca.markets') {
      alpacaUrls.push(url);
      assert.equal(url.searchParams.get('timeframe'), '30Min');
      const start = Date.parse(url.searchParams.get('start') ?? '');
      const end = Date.parse(url.searchParams.get('end') ?? '');
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('page_token') ?? 0);
      const inRange = bars.filter((bar) => bar.time >= start && bar.time <= end);
      const ordered = url.searchParams.get('sort') === 'desc' ? [...inRange].reverse() : inRange;
      return new Response(
        JSON.stringify({
          bars: ordered.slice(offset, offset + limit).map(alpacaBar),
          next_page_token: offset + limit < ordered.length ? String(offset + limit) : null,
        }),
        { status: 200 },
      );
    }
    assert.equal(url.hostname, 'query2.finance.yahoo.com');
    yahooUrls.push(url);
    assert.equal(url.searchParams.get('includePrePost'), 'true');
    assert.equal(url.searchParams.get('interval'), '30m');
    const firstBar =
      Math.floor((Number(url.searchParams.get('period1')) * 1000) / HALF_HOUR) * HALF_HOUR;
    const yahooBars = (options.yahooBars ?? bars).filter(
      (bar) => bar.time >= firstBar && bar.time <= options.now,
    );
    return new Response(JSON.stringify(yahooExtendedPayload(day, yahooBars)), { status: 200 });
  }) as typeof fetch);
  return {
    yahooUrls,
    alpacaUrls,
    restore: () => {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
};

const withoutProvider = (candles: readonly (Candle & { sourceProvider?: string })[]) =>
  candles.map(({ time, open, high, low, close, volume }) => ({
    time,
    open,
    high,
    low,
    close,
    volume,
  }));

test('the extended venue holds intraday series only and reads extended hours', () => {
  assert.equal(EXTENDED_HOURS_VENUE, 'stocks_extended');
  assert.equal(tradingHoursForVenue('stocks_extended'), 'extended');
  assert.equal(tradingHoursForVenue('stocks'), 'regular');
  for (const interval of ['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h']) {
    assert.equal(venueSupportsInterval('stocks_extended', interval), true, interval);
  }
  for (const interval of ['1d', '1w', '1M']) {
    assert.equal(venueSupportsInterval('stocks_extended', interval), false, interval);
    assert.equal(venueSupportsInterval('stocks', interval), true, interval);
  }
});

test('Yahoo extended rows: the wall-clock quote row is dropped, a flat zero-volume 16:00 bar is kept', () => {
  const day = DAYS[1]!;
  const minuteBar = (time: number, price: number, volume = 0): Candle => ({
    time,
    open: price,
    high: price,
    low: price,
    close: price,
    volume,
  });
  const rows = [
    minuteBar(day.preOpen - MINUTE, 50),
    minuteBar(day.preOpen, 51),
    minuteBar(day.preOpen + 3 * HOUR + 39 * MINUTE, 52),
    // The quote row: during pre-market Yahoo stamps it at the wall clock, flat, volume 0.
    minuteBar(day.preOpen + 3 * HOUR + 40 * MINUTE + 7_000, 53),
    minuteBar(day.regularOpen, 54, 1_000),
    // The first post-market minute is keyed at the regular close, which is also
    // `regularMarketTime` after the bell; flat with volume 0 it is still a bar.
    minuteBar(day.regularClose, 55),
    minuteBar(postClose(day) - MINUTE, 56),
    minuteBar(postClose(day), 57),
  ];
  const bound = bindYahooExtendedHoursCandles(
    yahooExtendedPayload(day, [], { quoteTime: day.regularClose }),
    rows,
    MINUTE,
  );
  assert.deepEqual(
    bound.map(({ candle }) => candle.close),
    [51, 52, 54, 55, 56],
  );
  assert.ok(bound.every(({ openTime }) => openTime === day.preOpen));
  assert.ok(bound.every(({ closeTime }) => closeTime === postClose(day)));
});

test('Yahoo extended rows end at the early close plus four hours', () => {
  const day = DAYS[2]!;
  const rows = halfHourBars(day);
  const bound = bindYahooExtendedHoursCandles(yahooExtendedPayload(day, rows), rows, HALF_HOUR);
  assert.equal(bound[0]!.candle.time, day.preOpen);
  assert.equal(bound.at(-1)!.candle.time, postClose(day) - HALF_HOUR);
  assert.equal(postClose(day), Date.parse('2026-11-27T22:00:00Z'), '17:00 New York');
});

test('extended hours are refused for a listing outside New York', () => {
  const day = DAYS[0]!;
  const rows = halfHourBars(day);
  assert.throws(
    () =>
      bindYahooExtendedHoursCandles(
        yahooExtendedPayload(day, rows, { exchangeTimezoneName: 'Europe/London' }),
        rows,
        HALF_HOUR,
      ),
    /New York listings only/,
  );
});

for (const day of DAYS) {
  test(`SIP and Yahoo build TradingView's extended-hours grid, ${day.label}`, async () => {
    const bars = halfHourBars(day);
    const settledNow = postClose(day) + 48 * HOUR;
    for (const interval of ['30m', '1h', '4h', '8h', '12h'] as const) {
      const expected = expectedExtendedCandles(day, interval, bars);
      const expectedKeys: number[] = [];
      for (let time = day.preOpen; time < postClose(day); time += INTERVAL_MS[interval]) {
        expectedKeys.push(time);
      }
      assert.deepEqual(
        expected.map((candle) => candle.time),
        expectedKeys,
        `${interval}: the reference grid counts from 04:00 and stops at the session close`,
      );

      const sip = stubProviders(day, { now: settledNow, alpaca: true });
      let sipResult;
      try {
        sipResult = await fetchStockCandlesWithProvider(
          'UI',
          interval,
          day.preOpen - 2 * HOUR,
          postClose(day) + 2 * HOUR,
          1_000,
          1_000,
          undefined,
          {},
          'extended',
        );
        assert.equal(sip.yahooUrls.length, 0, 'a settled window is served by SIP alone');
      } finally {
        sip.restore();
      }
      assert.equal(sipResult.provider, 'alpaca');
      assert.ok(sipResult.candles.every((candle) => candle.sourceProvider === 'alpaca_sip'));
      assert.deepEqual(withoutProvider(sipResult.candles), expected, `${interval} from SIP`);

      const yahoo = stubProviders(day, { now: settledNow, alpaca: false });
      let yahooResult;
      try {
        yahooResult = await fetchStockCandlesWithProvider(
          'UI',
          interval,
          day.preOpen - 2 * HOUR,
          postClose(day) + 2 * HOUR,
          1_000,
          1_000,
          undefined,
          {},
          'extended',
        );
        assert.equal(yahoo.yahooUrls.length, 1);
      } finally {
        yahoo.restore();
      }
      assert.equal(yahooResult.provider, 'yahoo');
      assert.deepEqual(
        withoutProvider(yahooResult.candles),
        expected,
        `${interval} from Yahoo must land on SIP's keys, without the wall-clock quote row`,
      );
    }
  });
}

test('the live merge replaces forming Yahoo extended bars with settled SIP bars key for key', async () => {
  const day = DAYS[1]!;
  const bars = halfHourBars(day);
  // Yahoo serves every pre- and post-market bar with volume 0; SIP carries the real volume.
  const yahooBars = bars.map((bar) =>
    bar.time >= day.regularOpen && bar.time < day.regularClose ? bar : { ...bar, volume: 0 },
  );
  // 16 minutes after the 20:00 close: every bucket, the 16:00-20:00 12h one included, has settled.
  const now = postClose(day) + 16 * MINUTE;
  for (const interval of ['30m', '1h', '4h', '12h'] as const) {
    const stub = stubProviders(day, { now, alpaca: true, yahooBars });
    let result;
    try {
      result = await fetchStockCandlesForPersistence(
        'UI',
        interval,
        day.preOpen - 2 * HOUR,
        now,
        1_000,
        1_000,
        undefined,
        {},
        'extended',
      );
      assert.equal(stub.yahooUrls.length, 1, `${interval}: the live window asks Yahoo too`);
    } finally {
      stub.restore();
    }
    assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
    assert.deepEqual(
      withoutProvider(result.candles),
      expectedExtendedCandles(day, interval, bars),
      `${interval}: one row per key, each SIP's whole bar`,
    );
    assert.ok(result.candles.every((candle) => candle.sourceProvider === 'alpaca_sip'));
  }
});

test('a live extended window reads SIP over all of it: no settled key is stored from Yahoo', async () => {
  const day = DAYS[1]!;
  const bars = halfHourBars(day);
  const yahooBars = bars.map((bar) =>
    bar.time >= day.regularOpen && bar.time < day.regularClose ? bar : { ...bar, volume: 0 },
  );
  // 18:40 New York: the 18:30 bar is forming and the 18:00 one is still inside SIP's delay.
  const now = day.regularClose + 2 * HOUR + 40 * MINUTE;
  const settlementCutoff = now - 15 * MINUTE;
  // The chart's opening read, and the relay's tail read of 32 bars.
  for (const limit of [3, 32]) {
    const stub = stubProviders(day, { now, alpaca: true, yahooBars });
    let result;
    try {
      result = await fetchStockCandlesForPersistence(
        'UI',
        '30m',
        day.preOpen - 2 * HOUR,
        now,
        limit,
        1_000,
        undefined,
        {},
        'extended',
      );
    } finally {
      stub.restore();
    }
    const settled = result.candles.filter((candle) => candle.time + HALF_HOUR <= settlementCutoff);
    assert.equal(settled.length, 28, `limit ${limit}: 04:00 to 17:30, every settled bucket`);
    assert.ok(
      settled.every((candle) => candle.sourceProvider === 'alpaca_sip'),
      `limit ${limit}: SIP serves every settled key`,
    );
    assert.deepEqual(
      result.candles
        .filter((candle) => candle.time + HALF_HOUR > settlementCutoff)
        .map((candle) => candle.sourceProvider),
      ['yahoo', 'yahoo'],
      'only the bars SIP has not settled come from Yahoo',
    );
  }
});

test('a Yahoo extended window cut by its 60-day retention starts at the first whole bucket', async () => {
  const day = DAYS[1]!;
  const bars = halfHourBars(day);
  // Yahoo keeps 30m bars 60 days and the lake stays six hours inside that. This puts the edge at
  // 13:17 New York, inside the 13:00 bar and the 12:00-16:00 4h bucket.
  const retentionEdge = day.preOpen + 9 * HOUR + 17 * MINUTE;
  const now = retentionEdge + 60 * DAY - 6 * HOUR;
  for (const interval of ['30m', '1h', '4h', '8h', '12h'] as const) {
    const stub = stubProviders(day, { now, alpaca: false });
    let result;
    try {
      result = await fetchStockCandlesWithProvider(
        'UI',
        interval,
        day.preOpen - 2 * HOUR,
        postClose(day),
        1_000,
        1_000,
        undefined,
        {},
        'extended',
      );
    } finally {
      stub.restore();
    }
    assert.equal(result.coverageStart, retentionEdge);
    assert.deepEqual(
      withoutProvider(result.candles),
      expectedExtendedCandles(day, interval, bars).filter((candle) => candle.time >= retentionEdge),
      `${interval}: a bucket keyed before the edge would hold only its last source bars`,
    );
  }
});

test('the extended venue reaches Yahoo with includePrePost and persists under its own venue', async () => {
  const day = DAYS[1]!;
  const stub = stubProviders(day, { now: postClose(day) + 2 * HOUR, alpaca: false });
  const upserts: unknown[][] = [];
  const db = {
    query: async (text: string, values: unknown[] = []) => {
      if (text.includes('insert into public.market_candles')) {
        upserts.push(values);
        return { rowCount: 1, rows: [] };
      }
      if (text.includes('from public.market_candles')) return { rowCount: 0, rows: [] };
      if (text.includes('from public.market_fetch_windows')) return { rowCount: 0, rows: [] };
      if (text.includes('market_fetch_windows')) return { rowCount: 1, rows: [] };
      if (text.includes('market_ingestion_state')) return { rowCount: 1, rows: [] };
      throw new Error(`Unexpected query in the extended-venue gap-fill test: ${text}`);
    },
  } as unknown as Db;
  try {
    await getLakeCandles(db, {
      venue: 'stocks_extended',
      symbol: 'UI',
      interval: '1h',
      limit: 16,
      end: postClose(day),
    });
  } finally {
    stub.restore();
  }
  assert.equal(stub.yahooUrls.length, 1);
  assert.equal(stub.yahooUrls[0]!.searchParams.get('includePrePost'), 'true');
  assert.ok(upserts.length > 0);
  assert.ok(upserts.every((values) => values[0] === 'stocks_extended'));
});

test('the extended venue answers intraday series only, on every lake route', async () => {
  const db = {
    query: async (text: string) => {
      throw new Error(`An unsupported interval reached the database: ${text}`);
    },
  } as unknown as Db;
  const server = createServer(db, {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    for (const interval of ['1d', '1w', '1M']) {
      const read = await fetch(
        `${base}/candles?venue=stocks_extended&symbol=AAPL&interval=${interval}&limit=10`,
      );
      assert.equal(read.status, 400, `GET ${interval}`);
      assert.deepEqual(await read.json(), {
        error: `Venue "stocks_extended" has no ${interval} series.`,
      });
      const ingest = await fetch(`${base}/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ venue: 'stocks_extended', symbol: 'AAPL', interval, candles: [] }),
      });
      assert.equal(ingest.status, 400, `POST /ingest ${interval}`);
      const batch = await fetch(`${base}/candles/batch/v2`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venue: 'stocks_extended',
          symbols: ['AAPL'],
          interval,
          limit: 10,
          endTime: 1_800_000_000_000,
        }),
      });
      assert.equal(batch.status, 400, `POST /candles/batch/v2 ${interval}`);
    }
    // The batch cutoff follows the regular session, so no extended series is read in batches.
    for (const path of ['/candles/batch', '/candles/batch/v2']) {
      const batch = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venue: 'stocks_extended',
          symbols: ['AAPL'],
          interval: '1h',
          limit: 10,
          endTime: 1_800_000_000_000,
        }),
      });
      assert.equal(batch.status, 400, `POST ${path} 1h`);
      assert.deepEqual(await batch.json(), { error: 'Venue "stocks_extended" has no batch reads.' });
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
