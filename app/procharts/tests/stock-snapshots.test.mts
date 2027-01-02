import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';

/**
 * `/api/stocks/snapshots?extended=1` — the watchlist's "Extended hours change %" column.
 *
 * Intraday metadata supplies the regular-session quote and official previous close;
 * daily candles provide optional dated evidence. The extra `includePrePost` request
 * is issued only for symbols in `pre`/`post`, and only when the caller asked.
 */

const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.REDIS_URL;
delete process.env.REDIS_URL;

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();
// A pre-market window that is open right now, and a regular one that is not.
// It stays open for an hour, because `freshSnapshots` moves the clock.
const PRE = { start: (now - 60_000) / 1000, end: (now + 3_600_000) / 1000 };
const REGULAR = { start: (now + 7_200_000) / 1000, end: (now + 14_400_000) / 1000 };

/** Symbols whose exchange is mid-pre-market; everything else reads as closed. */
const preMarketSymbols = new Set<string>();
const dailyFixtures = new Map<
  string,
  {
    timestamps: number[];
    closes: (number | null)[];
    price?: number;
    quoteTime?: number;
    timezone?: string;
    previousClose?: number | null | string;
    chartPreviousClose?: number;
    instrumentType?: string;
    omitCandles?: boolean;
    // The hourly chart's own bar times; by default it shares the daily rows' times.
    intradayTimestamps?: number[];
    // Yahoo's `events` block, served with both charts.
    events?: Record<string, Record<string, { date: number; amount?: number }>>;
    // Replaces the default day range; a side left undefined is absent from the payload.
    dayRange?: { high?: number; low?: number };
    // Replaces the default volume; `market` left undefined is absent from the payload.
    volume?: { market?: number; bars: (number | null)[] };
  }
>();
const requestedUrls: string[] = [];
const failedRequests = new Set<string>();
/** Spellings Yahoo does not know, answered as it answers `BRK.B`: HTTP 404 with `Not Found`. */
const unknownToYahoo = new Set<string>();
/** Answered as Yahoo answers a known symbol's pre-listing window: HTTP 400 with `Bad Request`. */
const badRequests = new Set<string>();
/** Requests that never answer within the fetch timeout. */
const timedOutRequests = new Set<string>();
/** Attempts left that fail as undici fails a transport error: `TypeError` with a coded cause. */
const transportFailures = new Map<string, { code: string; remaining: number }>();
/** Attempts left that never answer until the caller's signal aborts them. */
const stalledRequests = new Map<string, number>();
/** Per-symbol `meta` fields laid over the defaults; an `undefined` value omits the key. */
const metaOverrides = new Map<string, Record<string, number | string | undefined>>();
/** Per-symbol hourly bar volumes, ahead of a daily fixture's `volume.bars` and the default. */
const barVolumeOverrides = new Map<string, (number | null)[]>();
/** Yahoo's raw answers captured from production, keyed `SYMBOL:interval`. */
const capturedPayloads = new Map<string, unknown>(
  (['60m', '1d'] as const).map((interval) => [
    `MU:${interval}`,
    JSON.parse(
      readFileSync(
        new URL(`./fixtures/stock-snapshot-mu-2026-12-09-${interval}.json`, import.meta.url),
        'utf8',
      ),
    ),
  ]),
);

const chartPayload = (symbol: string, extended: boolean, interval: string | null) => {
  const fixture = extended ? undefined : dailyFixtures.get(symbol);
  const inPre = preMarketSymbols.has(symbol);
  const windows = inPre
    ? { pre: PRE, regular: REGULAR }
    : { pre: { start: (now - DAY_MS) / 1000, end: (now - DAY_MS + 60) / 1000 }, regular: REGULAR };
  // Extended data has one regular bar followed by a print inside the live pre window.
  const intradayTimestamps = interval === '60m' ? fixture?.intradayTimestamps : undefined;
  const timestamps = extended
    ? [(now - 7_200_000) / 1000, (now - 30_000) / 1000]
    : (intradayTimestamps ?? fixture?.timestamps ?? [(now - DAY_MS) / 1000, now / 1000]);
  const closes = extended
    ? [309.38, 312.15]
    : intradayTimestamps
      ? intradayTimestamps.map(() => fixture?.price ?? 309.38)
      : (fixture?.closes ?? [303.42, 309.38]);
  return {
    chart: {
      result: [
        {
          meta: {
            currency: 'USD',
            regularMarketPrice: fixture ? fixture.price : 309.38,
            regularMarketTime: fixture?.quoteTime,
            exchangeTimezoneName: fixture?.timezone,
            instrumentType: fixture?.instrumentType ?? 'EQUITY',
            regularMarketDayHigh: fixture?.dayRange ? fixture.dayRange.high : 310.42,
            regularMarketDayLow: fixture?.dayRange ? fixture.dayRange.low : 301.32,
            regularMarketVolume: fixture?.volume ? fixture.volume.market : 1_000,
            previousClose:
              interval === '60m' ? (fixture ? fixture.previousClose : 303.42) : undefined,
            chartPreviousClose: fixture ? fixture.chartPreviousClose : 303.42,
            currentTradingPeriod: windows,
            ...metaOverrides.get(symbol),
          },
          timestamp: fixture?.omitCandles ? undefined : timestamps,
          events: fixture?.events,
          indicators: fixture?.omitCandles
            ? undefined
            : {
                quote: [
                  {
                    open: closes,
                    high: closes,
                    low: closes,
                    close: closes,
                    volume: barVolumeOverrides.get(symbol) ?? fixture?.volume?.bars ?? [100, 100],
                  },
                ],
              },
        },
      ],
    },
  };
};

globalThis.fetch = (async (input, init) => {
  const url = new URL(String(input));
  requestedUrls.push(url.toString());
  const symbol = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  const interval = url.searchParams.get('interval');
  const transport = transportFailures.get(`${symbol}:${interval}`);
  if (transport && transport.remaining > 0) {
    transport.remaining -= 1;
    const cause = Object.assign(new Error('connect failed'), { code: transport.code });
    throw new TypeError('fetch failed', { cause });
  }
  const stalls = stalledRequests.get(`${symbol}:${interval}`) ?? 0;
  if (stalls > 0) {
    stalledRequests.set(`${symbol}:${interval}`, stalls - 1);
    const signal = init?.signal;
    return new Promise<Response>((_, reject) => {
      // `AbortSignal.timeout` does not keep the process alive; an open socket would.
      const socket = setTimeout(() => reject(new Error('stall outlived the test')), 60_000);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(socket);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  }
  if (failedRequests.has(`${symbol}:${interval}`)) {
    return new Response('Provider unavailable', { status: 503 });
  }
  if (timedOutRequests.has(`${symbol}:${interval}`)) {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  }
  if (unknownToYahoo.has(symbol)) {
    const error = { code: 'Not Found', description: 'No data found, symbol may be delisted' };
    return new Response(JSON.stringify({ chart: { result: null, error } }), { status: 404 });
  }
  if (badRequests.has(symbol)) {
    const error = { code: 'Bad Request', description: "Data doesn't exist for startDate" };
    return new Response(JSON.stringify({ chart: { result: null, error } }), { status: 400 });
  }
  const captured = capturedPayloads.get(`${symbol}:${interval}`);
  if (captured) return new Response(JSON.stringify(captured), { status: 200 });
  const extended = url.searchParams.get('includePrePost') === 'true';
  return new Response(JSON.stringify(chartPayload(symbol, extended, interval)), { status: 200 });
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
});

const { GET } = await import('../app/api/stocks/snapshots/route.ts');
const { flushSnapshotFailureSummary } = await import('../app/api/stocks/snapshot-failures.ts');
const { redisJsonCache } = await import('../lib/redis-cache.ts');

const snapshots = async (query: string) => {
  requestedUrls.length = 0;
  const response = await GET(new Request(`https://app.example.test/api/stocks/snapshots?${query}`));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { tickers: Record<string, number | string | null>[] };
  return body.tickers;
};

/** For fixtures that reuse a symbol: moves the clock past the 15s answer of the one before. */
const realNow = Date.now;
let clockOffset = 0;
const freshSnapshots = (query: string) => {
  clockOffset += 16_000;
  Date.now = () => realNow() + clockOffset;
  return snapshots(query);
};

const extendedRequests = () =>
  requestedUrls.filter((url) => url.includes('includePrePost=true')).length;

const dailyTimes = ['2026-09-18T13:30:00Z', '2026-09-21T13:30:00Z', '2026-09-22T13:30:00Z'];
const quoteTime = Date.parse('2026-09-23T14:53:48Z') / 1000;

for (const [symbol, closes] of [
  ['ALAB', [303.25, 340.739990234375, null]],
  ['COMPLETE', [303.25, 340.739990234375, 363.46]],
  ['LAGGING', [303.25, 340.739990234375]],
] as const) {
  test(`${symbol}: a valid prior daily row dates the official close despite a missing current bar`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: dailyTimes.slice(0, closes.length).map((time) => Date.parse(time) / 1000),
      closes: [...closes],
      price: 363.46,
      previousClose: 340.74,
      chartPreviousClose: 303.25,
      quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
      timezone: 'America/New_York',
    });
    const [ticker] = await snapshots(`symbols=${symbol}`);
    assert.equal(ticker!.lastPrice, 363.46);
    assert.equal((ticker!.priceChange as number).toFixed(2), '22.72');
    assert.equal((ticker!.priceChangePercent as number).toFixed(2), '6.67');
    assert.equal(ticker!.previousClose, 340.74);
    assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T13:30:00Z'));
    assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T20:00:01Z'));
    assert.equal(ticker!.exchangeTimezoneName, 'America/New_York');
    assert.equal(ticker!.instrumentType, 'EQUITY');
    assert.deepEqual(requestedUrls.map((url) => new URL(url).searchParams.get('interval')).sort(), [
      '1d',
      '60m',
    ]);
  });
}

test('all six production symbols use the official previous close when the prior daily row is null', async (context) => {
  // Captured at 2026-09-23 14:53 UTC; see docs/verification/watchlist-percentage-audit.md.
  const samples = [
    {
      symbol: 'ALAB',
      price: 356.56,
      olderClose: 340.739990234375,
      previousClose: 363.46,
      percent: '-1.898421',
    },
    {
      symbol: 'MCD',
      price: 239.54,
      olderClose: 247.8800048828125,
      previousClose: 250.35,
      percent: '-4.317955',
    },
    {
      symbol: 'AAPL',
      price: 338.24,
      olderClose: 338.9800109863281,
      previousClose: 339.75,
      percent: '-0.444444',
    },
    {
      symbol: 'NVDA',
      price: 226.55,
      olderClose: 227.3800048828125,
      previousClose: 228.87,
      percent: '-1.013676',
    },
    {
      symbol: 'MSFT',
      price: 499.575,
      olderClose: 501.6099853515625,
      previousClose: 498,
      percent: '0.316265',
    },
    {
      symbol: 'SPY',
      price: 770.29,
      olderClose: 773.5,
      previousClose: 773.38,
      percent: '-0.399545',
    },
  ];
  context.after(() => samples.forEach(({ symbol }) => dailyFixtures.delete(symbol)));
  for (const sample of samples) {
    dailyFixtures.set(sample.symbol, {
      timestamps: ['2026-09-21T13:30:00Z', '2026-09-22T13:30:00Z', '2026-09-23T13:30:00Z'].map(
        (time) => Date.parse(time) / 1000,
      ),
      closes: [sample.olderClose, null, sample.price],
      price: sample.price,
      previousClose: sample.previousClose,
      chartPreviousClose: sample.olderClose,
      quoteTime,
      timezone: 'America/New_York',
      instrumentType: sample.symbol === 'SPY' ? 'ETF' : 'EQUITY',
    });
  }
  const tickers = await freshSnapshots(`symbols=${samples.map(({ symbol }) => symbol).join(',')}`);
  assert.equal(tickers.length, samples.length);
  for (const sample of samples) {
    const ticker = tickers.find((entry) => entry.symbol === sample.symbol)!;
    assert.equal(ticker.lastPrice, sample.price);
    assert.equal(ticker.previousClose, sample.previousClose);
    assert.equal((ticker.priceChangePercent as number).toFixed(6), sample.percent);
    assert.equal(ticker.previousCloseTime, null);
    assert.equal(ticker.quoteTime, quoteTime * 1000);
  }
  assert.ok((tickers.find((ticker) => ticker.symbol === 'ALAB')!.priceChange as number) < 0);
  assert.ok((tickers.find((ticker) => ticker.symbol === 'MSFT')!.priceChange as number) > 0);
  assert.equal(requestedUrls.length, samples.length * 2);
});

test('a same-price older row cannot date the official close across a null previous-session row', async () => {
  dailyFixtures.set('SAMEPRICE', {
    timestamps: ['2026-09-21T13:30:00Z', '2026-09-22T13:30:00Z', '2026-09-23T13:30:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [100, null, 102],
    price: 102,
    previousClose: 100,
    quoteTime,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=SAMEPRICE');
  assert.equal(ticker!.priceChangePercent, 2);
  assert.equal(ticker!.previousCloseTime, null);
});

test('daily change uses the exchange date when its midnight is on the prior UTC day', async () => {
  dailyFixtures.set('TOKYO', {
    timestamps: ['2026-09-21T15:00:00Z', '2026-09-22T15:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [100, 120],
    price: 120,
    previousClose: 100,
    quoteTime: Date.parse('2026-09-23T01:00:00Z') / 1000,
    timezone: 'Asia/Tokyo',
  });
  const [ticker] = await snapshots('symbols=TOKYO');
  assert.equal(ticker!.priceChange, 20);
  assert.equal(ticker!.priceChangePercent, 20);
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T15:00:00Z'));
  assert.equal(ticker!.quoteTime, Date.parse('2026-09-23T01:00:00Z'));
  assert.equal(ticker!.exchangeTimezoneName, 'Asia/Tokyo');
});

test('pre-market ignores a newer daily row when the regular quote is still from yesterday', async () => {
  preMarketSymbols.add('PREVIOUS');
  dailyFixtures.set('PREVIOUS', {
    timestamps: [...dailyTimes, '2026-09-23T13:30:00Z'].map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46, 357.69],
    price: 363.46,
    previousClose: 340.74,
    quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=PREVIOUS');
  assert.equal(ticker!.session, 'pre');
  assert.equal((ticker!.priceChangePercent as number).toFixed(2), '6.67');
  assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T20:00:01Z'));
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T13:30:00Z'));
});

test('a weekend preserves the Friday quote and Thursday baseline', async () => {
  dailyFixtures.set('WEEKEND', {
    timestamps: ['2026-09-17T13:30:00Z', '2026-09-18T13:30:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [100, 103],
    price: 103,
    previousClose: 100,
    quoteTime: Date.parse('2026-09-18T20:00:00Z') / 1000,
    timezone: 'America/New_York',
  });
  const originalNow = Date.now;
  Date.now = () => Date.parse('2026-09-20T16:00:00Z');
  try {
    const [ticker] = await snapshots('symbols=WEEKEND');
    assert.equal(ticker!.priceChangePercent, 3);
    assert.equal(ticker!.quoteTime, Date.parse('2026-09-18T20:00:00Z'));
    assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-17T13:30:00Z'));
  } finally {
    Date.now = originalNow;
  }
});

for (const [symbol, currentClose] of [
  ['ES=F', 7835],
  ['GC=F', null],
] as const) {
  test(`${symbol}: an overnight future uses its daily trading date even before midnight`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: ['2026-09-21T04:00:00Z', '2026-09-22T04:00:00Z', '2026-09-23T04:00:00Z'].map(
        (time) => Date.parse(time) / 1000,
      ),
      closes: [7833.5, 7831.75, currentClose],
      price: 7835,
      previousClose: 7831.75,
      quoteTime: Date.parse('2026-09-23T00:00:00Z') / 1000,
      timezone: 'America/New_York',
      instrumentType: 'FUTURE',
    });
    const [ticker] = await snapshots(`symbols=${symbol}`);
    assert.equal(ticker!.priceChange, 3.25);
    assert.equal((ticker!.priceChangePercent as number).toFixed(2), '0.04');
    assert.equal(ticker!.previousClose, 7831.75);
    assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-22T04:00:00Z'));
    assert.equal(ticker!.quoteTime, Date.parse('2026-09-23T00:00:00Z'));
    assert.equal(ticker!.instrumentType, 'FUTURE');
  });
}

test('a missing futures quote is rejected instead of substituting an older daily candle', async () => {
  dailyFixtures.set('CL=F', {
    timestamps: ['2026-09-21T04:00:00Z', '2026-09-22T04:00:00Z', '2026-09-23T04:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [7833.5, 7831.75, null],
    previousClose: 7831.75,
    quoteTime: Date.parse('2026-09-23T00:00:00Z') / 1000,
    timezone: 'America/New_York',
    instrumentType: 'FUTURE',
  });
  const response = await GET(
    new Request('https://app.example.test/api/stocks/snapshots?symbols=CL=F'),
  );
  assert.equal(response.status, 404);
  assert.deepEqual((await response.json()).unavailable, [
    { symbol: 'CL=F', reason: 'no_quote_baseline' },
  ]);
});

test('a quote without a provider timestamp carries no inferred quote or baseline time', async () => {
  dailyFixtures.set('UNDATED', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46],
    price: 363.46,
    previousClose: 340.74,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=UNDATED');
  assert.equal(ticker!.lastPrice, 363.46);
  assert.equal(ticker!.quoteTime, null);
  assert.equal(ticker!.previousCloseTime, null);
});

for (const [symbol, previousClose] of [
  ['MISSING', undefined],
  ['NULLBASE', null],
  ['ZEROBASE', 0],
  ['NEGATIVEBASE', -1],
  ['INVALIDBASE', 'invalid'],
] as const) {
  test(`${symbol}: unusable official metadata cannot fall back to candle or range closes`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
      closes: [303.25, 340.739990234375, 363.46],
      price: 363.46,
      previousClose,
      chartPreviousClose: 340.74,
      quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
      timezone: 'America/New_York',
    });
    const response = await GET(
      new Request(`https://app.example.test/api/stocks/snapshots?symbols=${symbol}`),
    );
    assert.equal(response.status, 404);
    assert.deepEqual((await response.json()).unavailable, [
      { symbol, reason: 'no_quote_baseline' },
    ]);
  });
}

test('a last-price fallback cannot fabricate a zero-percent daily move', async () => {
  dailyFixtures.set('FALLBACK', {
    timestamps: [Date.parse('2026-09-22T13:30:00Z') / 1000],
    closes: [363.46],
  });
  const response = await GET(
    new Request('https://app.example.test/api/stocks/snapshots?symbols=FALLBACK'),
  );
  assert.equal(response.status, 404);
  assert.deepEqual((await response.json()).unavailable, [
    { symbol: 'FALLBACK', reason: 'no_quote_baseline' },
  ]);
});

for (const [symbol, omitCandles] of [
  ['EMPTY', false],
  ['^N225', true],
] as const) {
  test(`${symbol}: empty chart data preserves an available metadata quote`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: [],
      closes: [],
      omitCandles,
      price: 65018.95,
      previousClose: 64136.2,
      quoteTime: Date.parse('2026-09-18T06:45:03Z') / 1000,
      timezone: 'Asia/Tokyo',
      instrumentType: 'INDEX',
    });
    const [ticker] = await snapshots(`symbols=${encodeURIComponent(symbol)}`);
    assert.equal(ticker!.lastPrice, 65018.95);
    assert.equal(ticker!.previousClose, 64136.2);
    assert.equal((ticker!.priceChangePercent as number).toFixed(6), '1.376368');
    assert.equal(ticker!.previousCloseTime, null);
    assert.equal(ticker!.quoteTime, Date.parse('2026-09-18T06:45:03Z'));
  });
}

// Captured from Yahoo on 2026-09-27: the CBOE Treasury yields publish `0` for both
// sides of the day range while the quote itself is live.
for (const [symbol, price, previousClose] of [
  ['^TNX', 5.184, 5.1619997],
  ['^TYX', 5.504, 5.461],
  ['^FVX', 5.007, 5.025],
  ['^IRX', 4.07, 4.068],
] as const) {
  test(`${symbol}: a zero day range is reported as none, not as 0.000`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: ['2026-09-24T05:00:00Z', '2026-09-25T05:00:00Z'].map(
        (time) => Date.parse(time) / 1000,
      ),
      closes: [previousClose, price],
      price,
      previousClose,
      quoteTime: 1790362795,
      timezone: 'America/Chicago',
      instrumentType: 'INDEX',
      dayRange: { high: 0, low: 0 },
    });
    const [ticker] = await snapshots(`symbols=${encodeURIComponent(symbol)}`);
    assert.equal(ticker!.highPrice, null);
    assert.equal(ticker!.lowPrice, null);
    assert.equal(ticker!.lastPrice, price);
    assert.equal(ticker!.priceChange, price - previousClose);
  });
}

test('an absent day range is reported as none, not as a zero-width range at the last price', async () => {
  dailyFixtures.set('NORANGE', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46],
    price: 363.46,
    previousClose: 340.74,
    quoteTime,
    timezone: 'America/New_York',
    dayRange: {},
  });
  const [ticker] = await snapshots('symbols=NORANGE');
  assert.equal(ticker!.highPrice, null);
  assert.equal(ticker!.lowPrice, null);
  assert.equal(ticker!.lastPrice, 363.46);
});

test('a real day range passes through, including a negative low', async () => {
  // CL=F on 2020-04-20: the front month settled below zero.
  dailyFixtures.set('NEGATIVELOW', {
    timestamps: ['2020-04-17T04:00:00Z', '2020-04-20T04:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [18.27, -37.63],
    price: -37.63,
    previousClose: 18.27,
    quoteTime: Date.parse('2020-04-20T18:30:00Z') / 1000,
    timezone: 'America/New_York',
    instrumentType: 'FUTURE',
    dayRange: { high: 17.85, low: -40.32 },
  });
  const [ticker] = await snapshots('symbols=NEGATIVELOW');
  assert.equal(ticker!.highPrice, 17.85);
  assert.equal(ticker!.lowPrice, -40.32);
});

// Captured from Yahoo on 2026-09-27 (1h bars, 5-day window): these symbols send
// `regularMarketVolume: 0` and a 0 on every hourly bar. ^VIX is an INDEX like ^GSPC,
// which does publish volume, so only the bars tell the two apart.
for (const [symbol, instrumentType, price, previousClose] of [
  ['^TNX', 'INDEX', 5.184, 5.1619997],
  ['^VIX', 'INDEX', 14.87, 15.67],
  ['EURUSD=X', 'CURRENCY', 1.1401, 1.138],
] as const) {
  test(`${symbol}: a zero volume on zero-volume bars is reported as none, not as 0`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: ['2026-09-24T05:00:00Z', '2026-09-25T05:00:00Z'].map(
        (time) => Date.parse(time) / 1000,
      ),
      closes: [previousClose, price],
      price,
      previousClose,
      quoteTime: 1790362795,
      timezone: 'America/New_York',
      instrumentType,
      volume: { market: 0, bars: [0, null] },
    });
    const [ticker] = await freshSnapshots(`symbols=${encodeURIComponent(symbol)}`);
    assert.equal(ticker!.volume, null);
    assert.equal(ticker!.quoteVolume, null);
    assert.equal(ticker!.lastPrice, price);
  });
}

test('an absent volume is reported as none, not as 0', async () => {
  // DX-Y.NYB omits `regularMarketVolume` altogether.
  dailyFixtures.set('DX-Y.NYB', {
    timestamps: ['2026-09-24T04:00:00Z', '2026-09-25T04:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [101.1, 101.2],
    price: 101.2,
    previousClose: 101.1,
    quoteTime: 1790362795,
    timezone: 'America/New_York',
    instrumentType: 'INDEX',
    volume: { bars: [0, 0] },
  });
  const [ticker] = await snapshots('symbols=DX-Y.NYB');
  assert.equal(ticker!.volume, null);
  assert.equal(ticker!.quoteVolume, null);
});

test('a zero volume is kept when earlier bars traded: an untraded session, not a placeholder', async () => {
  dailyFixtures.set('UNTRADED', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46],
    price: 363.46,
    previousClose: 340.74,
    quoteTime,
    timezone: 'America/New_York',
    volume: { market: 0, bars: [1_200, 800, 0] },
  });
  const [ticker] = await snapshots('symbols=UNTRADED');
  assert.equal(ticker!.volume, 0);
  assert.equal(ticker!.quoteVolume, 0);
});

test('a real volume passes through with its quote volume', async () => {
  // ^GSPC is an INDEX that publishes volume.
  dailyFixtures.set('^GSPC', {
    timestamps: ['2026-09-24T13:30:00Z', '2026-09-25T13:30:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [7700.5, 7720.25],
    price: 7720.25,
    previousClose: 7700.5,
    quoteTime: 1790362795,
    timezone: 'America/New_York',
    instrumentType: 'INDEX',
    volume: { market: 2_644_756_000, bars: [310_000_000, 290_000_000] },
  });
  const [ticker] = await snapshots(`symbols=${encodeURIComponent('^GSPC')}`);
  assert.equal(ticker!.volume, 2_644_756_000);
  assert.equal(ticker!.quoteVolume, 7720.25 * 2_644_756_000);
});

test('an optional daily-chart failure preserves the authoritative quote', async () => {
  failedRequests.add('NODAILY:1d');
  const [ticker] = await snapshots('symbols=NODAILY');
  assert.equal(ticker!.lastPrice, 309.38);
  assert.equal(ticker!.previousClose, 303.42);
  assert.equal((ticker!.priceChangePercent as number).toFixed(2), '1.96');
  assert.equal(ticker!.previousCloseTime, null);
});

test('an intraday quote failure omits that symbol instead of falling back to daily data', async () => {
  failedRequests.add('NOQUOTE:60m');
  const tickers = await snapshots('symbols=NOQUOTE,AVAILABLE');
  assert.deepEqual(
    tickers.map((ticker) => ticker.symbol),
    ['AVAILABLE'],
  );
});

const sessionTimes = (times: readonly string[]) => times.map((time) => Date.parse(time) / 1000);

for (const [symbol, events] of [
  ['HONDIV', { dividends: { ex: { date: Date.parse('2026-09-23T13:30:00Z') / 1000, amount: 0.7 } } }],
  ['SPLIT', { splits: { split: { date: Date.parse('2026-09-23T13:30:00Z') / 1000 } } }],
] as const) {
  test(`${symbol}: on a dividend or split date Yahoo's adjusted close stays the baseline, undated`, async () => {
    // HON on 2026-11-13: official previous close 222.75 = 223.45 close less the 0.70 dividend.
    dailyFixtures.set(symbol, {
      timestamps: sessionTimes(['2026-09-22T13:30:00Z', '2026-09-23T13:30:00Z']),
      closes: [223.45, 224.97],
      price: 224.97,
      previousClose: 222.75,
      quoteTime,
      timezone: 'America/New_York',
      events,
    });
    const [ticker] = await snapshots(`symbols=${symbol}`);
    assert.equal(ticker!.previousClose, 222.75);
    assert.equal((ticker!.priceChange as number).toFixed(2), '2.22');
    assert.equal(ticker!.previousCloseTime, null);
  });
}

test('a differing close of the immediately preceding session replaces the metadata close', async () => {
  dailyFixtures.set('PRINT', {
    timestamps: sessionTimes(['2026-09-22T13:30:00Z', '2026-09-23T13:30:00Z']),
    closes: [200, 202],
    price: 202,
    previousClose: 199.9046,
    quoteTime,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=PRINT');
  assert.equal(ticker!.previousClose, 200);
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-22T13:30:00Z'));
  assert.equal(ticker!.priceChange, 2);
  assert.equal(ticker!.priceChangePercent, 1);
});

for (const instrumentType of ['CURRENCY', 'INDEX', 'CRYPTOCURRENCY', 'FUTURE']) {
  test(`a ${instrumentType} daily close never replaces the metadata close`, async () => {
    // EURUSD=X on 2026-12-09: daily row 1.08714 against meta.previousClose 1.0867.
    const symbol = `NOSWAP${instrumentType.slice(0, 3)}`;
    dailyFixtures.set(symbol, {
      timestamps: sessionTimes(['2026-09-22T13:30:00Z', '2026-09-23T13:30:00Z']),
      closes: [200, 202],
      price: 202,
      previousClose: 199.9046,
      quoteTime,
      timezone: 'America/New_York',
      instrumentType,
    });
    const [ticker] = await snapshots(`symbols=${symbol}`);
    assert.equal(ticker!.previousClose, 199.9046);
    assert.equal(ticker!.previousCloseTime, null);
  });
}

test('a daily row that is not the immediately preceding session never replaces the metadata close', async () => {
  // Yahoo's daily answer lacks 2026-09-22 although the hourly chart traded it.
  dailyFixtures.set('GAPPED', {
    timestamps: sessionTimes(['2026-09-21T13:30:00Z', '2026-09-23T13:30:00Z']),
    intradayTimestamps: sessionTimes(['2026-09-22T19:30:00Z', '2026-09-23T14:30:00Z']),
    closes: [200, 101],
    price: 101,
    previousClose: 100,
    quoteTime,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=GAPPED');
  assert.equal(ticker!.previousClose, 100);
  assert.equal(ticker!.priceChangePercent, 1);
  assert.equal(ticker!.previousCloseTime, null);
});

test('MU 2026-12-09: the official 12-08 close replaces a sub-cent metadata print', async () => {
  // Captured from Yahoo at 16:10 UTC: meta.previousClose 665.0546, daily row 665.15. Alpaca's SIP
  // close for 2026-12-08 is 665.15 too.
  const [ticker] = await snapshots('symbols=MU');
  assert.equal((ticker!.previousClose as number).toFixed(2), '665.15');
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-12-08T14:30:00Z'));
  assert.equal(ticker!.quoteTime, 1796832651 * 1000);
  assert.equal(((ticker!.priceChange as number) + 665.15).toFixed(2), '738.90');
});

test('extended=1 attaches the pre-market move measured off the regular close', async () => {
  preMarketSymbols.add('AAPL');
  const [ticker] = await snapshots('symbols=AAPL&extended=1');

  assert.equal(ticker!.lastPrice, 309.38);
  assert.equal(ticker!.session, 'pre');
  // TradingView's base: the extended move is measured against the last regular close
  // (312.15 - 309.38 = +2.77, +0.90%). Only the percent reaches the watchlist column.
  assert.equal((ticker!.extendedChangePercent as number).toFixed(2), '0.90');
  assert.equal(ticker!.extendedPrice, undefined);
  assert.equal(extendedRequests(), 1);
});

test('a symbol outside pre/post costs no extended-hours request even with extended=1', async () => {
  preMarketSymbols.delete('MSFT');
  const [ticker] = await snapshots('symbols=MSFT&extended=1');

  assert.equal(ticker!.session, 'closed');
  assert.equal(ticker!.extendedChangePercent, undefined);
  assert.equal(extendedRequests(), 0);
});

test('without the flag a pre-market symbol carries the session but no extended print', async () => {
  preMarketSymbols.add('TSLA');
  const [ticker] = await snapshots('symbols=TSLA');

  assert.equal(ticker!.session, 'pre');
  assert.equal(ticker!.extendedChangePercent, undefined);
  assert.equal(extendedRequests(), 0);
});

test('the cache key separates the two response shapes', async () => {
  preMarketSymbols.add('NVDA');
  const extended = await snapshots('symbols=NVDA&extended=1');
  assert.equal((extended[0]!.extendedChangePercent as number).toFixed(2), '0.90');

  // Same symbols, same 15s window: a plain request must not be served the extended
  // entry, and an extended request must not be served a plain one.
  const plain = await snapshots('symbols=NVDA');
  assert.equal(plain[0]!.extendedChangePercent, undefined);

  const extendedAgain = await snapshots('symbols=NVDA&extended=1');
  assert.equal((extendedAgain[0]!.extendedChangePercent as number).toFixed(2), '0.90');
});

/**
 * Yahoo's placeholders, as captured live on 2026-09-27 (markets closed): the Treasury yields
 * send 0 for the day range and volume, spot FX and most indices send a 0 volume, and
 * DX-Y.NYB omits the volume key. Real zeros and negatives must survive: ^IRX has printed 0
 * and CL=F closed at -37.63 on 2020-04-20.
 */
const rangeAndVolumeCases: {
  name: string;
  symbol: string;
  meta: Record<string, number | string | undefined>;
  // Hourly bar volumes; the volumeless symbols have 0 on every bar, as Yahoo sends them.
  bars?: (number | null)[];
  expected: { highPrice: number | null; lowPrice: number | null; volume: number | null };
}[] = [
  {
    name: 'a yield with placeholder zeros reports no range and no volume',
    symbol: '^TNX',
    bars: [0, 0],
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 5.184,
      regularMarketDayHigh: 0,
      regularMarketDayLow: 0,
      regularMarketVolume: 0,
    },
    expected: { highPrice: null, lowPrice: null, volume: null },
  },
  {
    name: 'a real zero print keeps its zero range',
    symbol: '^IRX',
    bars: [0, 0],
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 0,
      regularMarketDayHigh: 0,
      regularMarketDayLow: 0,
      regularMarketVolume: 0,
    },
    expected: { highPrice: 0, lowPrice: 0, volume: null },
  },
  {
    name: 'a zero low under a positive last is possible and kept',
    symbol: '^FVX',
    bars: [0, 0],
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 4.07,
      regularMarketDayHigh: 4.088,
      regularMarketDayLow: 0,
      regularMarketVolume: 0,
    },
    expected: { highPrice: 4.088, lowPrice: 0, volume: null },
  },
  {
    name: 'a negative futures print keeps its range and volume',
    symbol: 'CL=F',
    meta: {
      instrumentType: 'FUTURE',
      regularMarketPrice: -37.63,
      regularMarketDayHigh: 17.85,
      regularMarketDayLow: -40.32,
      regularMarketVolume: 247_947,
    },
    expected: { highPrice: 17.85, lowPrice: -40.32, volume: 247_947 },
  },
  {
    name: 'a currency pair keeps a range that touches last but has no volume',
    symbol: 'EURUSD=X',
    bars: [0, 0],
    meta: {
      instrumentType: 'CURRENCY',
      regularMarketPrice: 1.1401,
      regularMarketDayHigh: 1.1401,
      regularMarketDayLow: 1.14,
      regularMarketVolume: 0,
    },
    expected: { highPrice: 1.1401, lowPrice: 1.14, volume: null },
  },
  {
    name: 'an index that publishes an aggregate volume keeps it',
    symbol: '^GSPC',
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 7743.41,
      regularMarketDayHigh: 7752.07,
      regularMarketDayLow: 7693.08,
      regularMarketVolume: 2_644_756_000,
    },
    expected: { highPrice: 7752.07, lowPrice: 7693.08, volume: 2_644_756_000 },
  },
  {
    name: 'a Treasury future tagged ALTSYMBOL keeps its volume',
    symbol: 'ZN=F',
    meta: {
      instrumentType: 'ALTSYMBOL',
      regularMarketPrice: 104.96875,
      regularMarketDayHigh: 105.046875,
      regularMarketDayLow: 104.53125,
      regularMarketVolume: 2_831_420,
    },
    expected: { highPrice: 105.046875, lowPrice: 104.53125, volume: 2_831_420 },
  },
  {
    name: 'an equity with no prints for the whole lookback keeps its zero volume',
    symbol: 'THIN',
    bars: [0, 0],
    meta: {
      instrumentType: 'EQUITY',
      regularMarketPrice: 12.5,
      regularMarketDayHigh: 12.5,
      regularMarketDayLow: 12.5,
      regularMarketVolume: 0,
    },
    expected: { highPrice: 12.5, lowPrice: 12.5, volume: 0 },
  },
  {
    name: 'an index whose earlier bars traded keeps a zero volume at the open',
    symbol: '^DJI',
    bars: [390_000_000, 0],
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 51828.62,
      regularMarketDayHigh: 51828.62,
      regularMarketDayLow: 51828.62,
      regularMarketVolume: 0,
    },
    expected: { highPrice: 51828.62, lowPrice: 51828.62, volume: 0 },
  },
  {
    name: 'a low above last voids the whole range, not just the low',
    symbol: 'SKEW',
    meta: {
      instrumentType: 'EQUITY',
      regularMarketPrice: 309.38,
      regularMarketDayHigh: 312.1,
      regularMarketDayLow: 309.5,
      regularMarketVolume: 1_000,
    },
    expected: { highPrice: null, lowPrice: null, volume: 1_000 },
  },
  {
    name: 'absent range and volume keys are unavailable, not last price and zero',
    symbol: 'DX-Y.NYB',
    bars: [0, 0],
    meta: {
      instrumentType: 'INDEX',
      regularMarketPrice: 101.035,
      regularMarketDayHigh: undefined,
      regularMarketDayLow: undefined,
      regularMarketVolume: undefined,
    },
    expected: { highPrice: null, lowPrice: null, volume: null },
  },
];

for (const { name, symbol, meta, bars, expected } of rangeAndVolumeCases) {
  test(`${symbol}: ${name}`, async () => {
    metaOverrides.set(symbol, meta);
    if (bars) barVolumeOverrides.set(symbol, bars);
    const [ticker] = await freshSnapshots(`symbols=${encodeURIComponent(symbol)}`);

    assert.equal(ticker!.lastPrice, meta.regularMarketPrice);
    assert.equal(ticker!.highPrice, expected.highPrice);
    assert.equal(ticker!.lowPrice, expected.lowPrice);
    assert.equal(ticker!.volume, expected.volume);
    // `lastPrice * null` is 0 in JavaScript, so the dollar volume is checked on its own.
    assert.equal(
      ticker!.quoteVolume,
      expected.volume === null ? null : (meta.regularMarketPrice as number) * expected.volume,
    );
  });
}

const requestedSymbols = () =>
  requestedUrls.map((url) => decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''));

test('a dot class share is quoted from the spelling Yahoo answers, under its own key', async () => {
  unknownToYahoo.add('BRK.B');
  const [ticker] = await freshSnapshots('symbols=BRK.B');
  assert.equal(ticker!.symbol, 'BRK.B');
  assert.equal(ticker!.lastPrice, 309.38);
  assert.deepEqual(requestedSymbols().sort(), ['BRK-B', 'BRK-B', 'BRK.B', 'BRK.B']);

  // The resolved spelling is remembered, so the next poll asks Yahoo once per interval.
  const tickers = await freshSnapshots('symbols=BRK.B,AAPL');
  assert.deepEqual(
    tickers.map((entry) => entry.symbol),
    ['BRK.B', 'AAPL'],
  );
  assert.deepEqual(requestedSymbols().sort(), ['AAPL', 'AAPL', 'BRK-B', 'BRK-B']);
});

test('a dot unit is quoted from the -UN spelling', async () => {
  unknownToYahoo.add('AAC.U');
  unknownToYahoo.add('AAC-U');
  const [ticker] = await snapshots('symbols=AAC.U');
  assert.equal(ticker!.symbol, 'AAC.U');
  assert.deepEqual(requestedSymbols().sort(), ['AAC-UN', 'AAC-UN', 'AAC.U', 'AAC.U']);
});

test('an exchange suffix Yahoo serves as given is asked for once', async () => {
  const tickers = await snapshots('symbols=LI.V,F5SIE.DE');
  assert.deepEqual(
    tickers.map((entry) => entry.symbol),
    ['LI.V', 'F5SIE.DE'],
  );
  assert.deepEqual(requestedSymbols().sort(), ['F5SIE.DE', 'F5SIE.DE', 'LI.V', 'LI.V']);
});

test('a dot key is respelled only after a symbol-level Not Found', async () => {
  badRequests.add('MOG.A');
  failedRequests.add('MOG.B:60m');
  const tickers = await snapshots('symbols=MOG.A,MOG.B,AAPL');
  assert.deepEqual(
    tickers.map((entry) => entry.symbol),
    ['AAPL'],
  );
  assert.deepEqual(
    requestedSymbols().filter((symbol) => symbol.startsWith('MOG')),
    ['MOG.A', 'MOG.A', 'MOG.B', 'MOG.B'],
  );
});

test('an unknown dot key asks both spellings and is left out', async () => {
  unknownToYahoo.add('ZZQQX.B');
  unknownToYahoo.add('ZZQQX-B');
  const tickers = await snapshots('symbols=ZZQQX.B,AAPL');
  assert.deepEqual(
    tickers.map((entry) => entry.symbol),
    ['AAPL'],
  );
  assert.deepEqual(
    requestedSymbols()
      .filter((symbol) => symbol.startsWith('ZZQQX'))
      .sort(),
    ['ZZQQX-B', 'ZZQQX-B', 'ZZQQX.B', 'ZZQQX.B'],
  );
});

const snapshotResponse = (symbols: string) =>
  GET(new Request(`https://app.example.test/api/stocks/snapshots?symbols=${symbols}`));

test('a symbol Yahoo does not know answers 404 naming the reason, not an outage', async () => {
  unknownToYahoo.add('GONE');
  const response = await snapshotResponse('GONE');
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error.code, 'NOT_FOUND');
  assert.deepEqual(body.unavailable, [{ symbol: 'GONE', reason: 'not_found' }]);
});

test('a provider failure stays a 502, also beside a symbol that has no quote', async () => {
  failedRequests.add('DOWN:60m');
  unknownToYahoo.add('GONE2');
  assert.equal((await snapshotResponse('DOWN')).status, 502);
  assert.equal((await snapshotResponse('DOWN,GONE2')).status, 502);
});

test('Ext% is measured from the Last beside it, not from the close in the shared session chart', async () => {
  preMarketSymbols.add('MOVED');
  dailyFixtures.set('MOVED', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [290, 295, 306],
    price: 306,
    previousClose: 295,
  });
  // The session chart still closes at 309.38 and prints 312.15 before the open.
  const [ticker] = await snapshots('symbols=MOVED&extended=1');
  assert.equal(ticker!.lastPrice, 306);
  assert.equal((ticker!.extendedChangePercent as number).toFixed(4), '2.0098');
});

test('an answer from the shared cache is kept for the rest of its 15s, not for another 15', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const shared = new Map<string, { expiresAt: number; value: unknown }>();
  context.mock.method(redisJsonCache, 'get', async (key: string) => {
    const entry = shared.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.value : null;
  });
  // Redis starts its 15s when the answer is stored, here 2s after Yahoo was asked.
  context.mock.method(redisJsonCache, 'set', async (key: string, value: unknown, ttl: number) => {
    shared.set(key, { expiresAt: Date.now() + 2_000 + ttl, value });
  });
  const [first] = await snapshots('symbols=SHARED');
  context.mock.timers.tick(15_500);
  const [fromRedis] = await snapshots('symbols=SHARED');
  assert.equal(requestedUrls.length, 0);
  assert.equal(fromRedis!.asOf, first!.asOf);
  context.mock.timers.tick(5_000);
  const [second] = await snapshots('symbols=SHARED');
  assert.ok((second!.asOf as number) > (first!.asOf as number));
});

test('an extended answer carries the time of its print', async () => {
  preMarketSymbols.add('DATED');
  const [ticker] = await snapshots('symbols=DATED&extended=1');
  // The fixture's last print is 30s old.
  assert.equal(ticker!.extendedTime, now - 30_000);
  const [plain] = await snapshots('symbols=DATED');
  assert.equal(plain!.extendedTime, undefined);
});

test('the extended print is dated by its own question, not by the request or its answer', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // The chart relay asked first, and the snapshot shares its session chart.
  const { loadSessionChartShared } = await import('../app/api/stocks/session-chart.ts');
  preMarketSymbols.add('RELAYED');
  const askedAt = Date.now();
  const relayed = loadSessionChartShared('RELAYED', askedAt);
  context.mock.timers.tick(4_000);
  await relayed;
  const [shared] = await snapshots('symbols=RELAYED&extended=1');
  assert.equal(shared!.asOf, askedAt + 4_000);
  assert.equal(shared!.extendedAsOf, askedAt);

  // Slow regular charts: the session chart is asked for after them.
  preMarketSymbols.add('QUEUED');
  const startedAt = Date.now();
  const request = snapshots('symbols=QUEUED&extended=1');
  context.mock.timers.tick(6_000);
  const [queued] = await request;
  assert.equal(queued!.asOf, startedAt);
  assert.equal(queued!.extendedAsOf, startedAt + 6_000);
});

test('a symbol missing from an answer is asked for again when its own 15s are over', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  failedRequests.add('GAP:60m');
  assert.equal((await snapshotResponse('GAP')).status, 502);
  failedRequests.delete('GAP:60m');
  context.mock.timers.tick(14_000);
  assert.deepEqual((await snapshots('symbols=GAP,GAPLESS')).map(({ symbol }) => symbol), ['GAPLESS']);
  context.mock.timers.tick(1_000);
  assert.deepEqual(
    (await snapshots('symbols=GAP,GAPLESS')).map(({ symbol }) => symbol),
    ['GAP', 'GAPLESS'],
  );
  assert.deepEqual(new Set(requestedSymbols()), new Set(['GAP']));
});

test('an answer from the shared cache that lacks a symbol is not kept', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const askedAt = Date.now();
  await snapshots('symbols=WHOLE');
  const [whole] = await snapshots('symbols=WHOLE');
  // Another process answered this list while it could not load LACKED.
  context.mock.method(redisJsonCache, 'get', async (key: string) =>
    key.endsWith(':LACKED,WHOLE') && Date.now() < askedAt + 1_000 ? [whole] : null,
  );
  const readSymbols = async () =>
    (await snapshots('symbols=LACKED,WHOLE')).map(({ symbol }) => symbol);
  assert.deepEqual(await readSymbols(), ['WHOLE']);
  context.mock.timers.tick(1_000);
  assert.deepEqual(await readSymbols(), ['LACKED', 'WHOLE']);
});

test('lists that share a symbol, and the selected symbol, share one Yahoo load of it', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  preMarketSymbols.add('SHAREA');
  await snapshots('symbols=SHAREA,SHAREB&extended=1');
  assert.equal(requestedUrls.length, 5);
  for (const query of ['symbols=SHAREB,SHAREA&extended=1', 'symbols=SHAREB', 'symbols=SHAREA']) {
    context.mock.timers.tick(4_000);
    await snapshots(query);
    assert.equal(requestedUrls.length, 0, query);
  }
  await snapshots('symbols=SHAREB,SHAREC');
  assert.deepEqual(
    requestedSymbols().filter((symbol) => symbol !== 'SHAREC'),
    [],
    'an edited list asks for its new symbol only',
  );

  // The shared answer keeps its age: 12s old here, it is asked for again 3s later.
  const [shared] = await snapshots('symbols=SHAREB,SHARED2');
  assert.equal(Date.now() - (shared!.asOf as number), 12_000);
  context.mock.timers.tick(3_000);
  const [renewed] = await snapshots('symbols=SHAREB,SHARED2');
  assert.equal(renewed!.asOf, Date.now());
});

test('a failing symbol is asked for once per 15s, and so is a failing extended lookup', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  failedRequests.add('BROKEN:60m');
  requestedUrls.length = 0;
  const statuses = [];
  for (let request = 0; request < 3; request += 1) {
    statuses.push((await snapshotResponse('BROKEN')).status);
  }
  assert.deepEqual(statuses, [502, 502, 502]);
  assert.equal(requestedSymbols().length, 2);
  failedRequests.delete('BROKEN:60m');
  context.mock.timers.tick(15_000);
  assert.equal((await snapshotResponse('BROKEN')).status, 200);

  preMarketSymbols.add('NOPRINT');
  failedRequests.add('NOPRINT:1m');
  requestedUrls.length = 0;
  for (const query of ['NOPRINT', 'NOPRINT,NOPRINT2', 'NOPRINT2,NOPRINT']) {
    await GET(new Request(`https://app.example.test/api/stocks/snapshots?symbols=${query}&extended=1`));
  }
  assert.equal(extendedRequests(), 1);
});

test('batches of one list keep their own cached answers', async () => {
  const [first] = await snapshots('symbols=BATCHA');
  const [second] = await snapshots('symbols=BATCHB');
  assert.equal(typeof first!.asOf, 'number');
  assert.deepEqual(await snapshots('symbols=BATCHA'), [first]);
  assert.deepEqual(await snapshots('symbols=BATCHB'), [second]);
  assert.equal(requestedUrls.length, 0);
});

test('the answer says whether the deployment streams ticks, and by default it does not', async (context) => {
  context.after(() => {
    delete process.env.STOCK_TICKS_ENABLED;
  });
  const readFlag = async () => ((await (await snapshotResponse('BATCHA')).json()) as { ticks: unknown }).ticks;
  assert.equal(await readFlag(), false);
  process.env.STOCK_TICKS_ENABLED = '1';
  assert.equal(await readFlag(), true);
});

test('the last in-process answer still wins over a 404', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  assert.deepEqual(
    (await snapshots('symbols=FLIP')).map((entry) => entry.symbol),
    ['FLIP'],
  );
  unknownToYahoo.add('FLIP');
  context.mock.timers.tick(16_000);
  assert.deepEqual(
    (await snapshots('symbols=FLIP')).map((entry) => entry.symbol),
    ['FLIP'],
  );
});

test('an answer over a minute old is not passed off as current while the provider fails', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await snapshots('symbols=OUTAGE');
  await snapshots('symbols=LEFT');
  failedRequests.add('OUTAGE:60m');
  unknownToYahoo.add('LEFT');
  context.mock.timers.tick(60_000);
  assert.equal((await snapshots('symbols=OUTAGE'))[0]!.symbol, 'OUTAGE');
  context.mock.timers.tick(1);
  assert.equal((await snapshotResponse('OUTAGE')).status, 502);
  assert.equal((await snapshotResponse('LEFT')).status, 404);
});

test('failed symbols are summarized in one warn line per window', async () => {
  flushSnapshotFailureSummary();
  unknownToYahoo.add('GONE3');
  unknownToYahoo.add('GONE4');
  failedRequests.add('DOWN2:60m');
  timedOutRequests.add('SLOW:60m');
  dailyFixtures.set('NOBASE', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46],
    price: 363.46,
    previousClose: undefined,
    timezone: 'America/New_York',
  });
  assert.equal((await snapshotResponse('GONE3')).status, 404);
  assert.equal((await snapshotResponse('NOBASE')).status, 404);
  assert.equal((await snapshotResponse('DOWN2,SLOW')).status, 502);
  await snapshots('symbols=GONE4,AAPL');

  const written: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  let summary: Record<string, unknown> | null;
  try {
    summary = flushSnapshotFailureSummary();
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(summary?.responses, { 200: 1, 404: 2, 502: 1 });
  assert.deepEqual(summary?.failedSymbols, {
    not_found: 2,
    no_quote_baseline: 1,
    upstream_error: 2,
  });
  assert.deepEqual(summary?.samples, {
    not_found: ['GONE3', 'GONE4'],
    no_quote_baseline: ['NOBASE'],
    upstream_error: ['DOWN2', 'SLOW'],
  });
  assert.deepEqual(summary?.upstreamErrors, { http_503: 1, timeout: 1 });
  const lines = written.join('').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(
    lines.map((line) => [line.level, line.event]),
    [['warn', 'stock_snapshot_failures']],
  );
  assert.equal(flushSnapshotFailureSummary(), null);
});

const chartRequests = (symbol: string, interval: string) =>
  requestedUrls.filter((url) => url.includes(`/${symbol}?`) && url.includes(`interval=${interval}`))
    .length;

test('a transport failure is retried once and the quote survives', async () => {
  transportFailures.set('BLIP:60m', { code: 'UND_ERR_SOCKET', remaining: 1 });
  assert.deepEqual(
    (await snapshots('symbols=BLIP')).map((entry) => entry.symbol),
    ['BLIP'],
  );
  assert.equal(chartRequests('BLIP', '60m'), 2);
});

test('an HTTP failure is not retried', async () => {
  failedRequests.add('NORETRY:60m');
  requestedUrls.length = 0;
  assert.equal((await snapshotResponse('NORETRY')).status, 502);
  assert.equal(chartRequests('NORETRY', '60m'), 1);
});

test('a transport failure on both attempts is logged with its cause code', async () => {
  flushSnapshotFailureSummary();
  transportFailures.set('CUT:60m', { code: 'UND_ERR_CONNECT_TIMEOUT', remaining: 2 });
  transportFailures.set('CUT2:60m', { code: 'SOME_PROVIDER_TEXT', remaining: 2 });
  assert.equal((await snapshotResponse('CUT,CUT2')).status, 502);
  const write = process.stderr.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  let summary: Record<string, unknown> | null;
  try {
    summary = flushSnapshotFailureSummary();
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(summary?.upstreamErrors, { 'network:UND_ERR_CONNECT_TIMEOUT': 1, network: 1 });
});

test('a stalled Yahoo request cannot hold the batch past the audit budget', async () => {
  // Recovers on its second attempt.
  stalledRequests.set('STALLA:60m', 1);
  // Stalls on every attempt; its symbol is left out instead of delaying the others.
  stalledRequests.set('STALLB:60m', 2);
  // A stalled daily chart drops only the dated baseline, and is retried too.
  stalledRequests.set('STALLC:1d', 1);
  const startedAt = performance.now();
  const tickers = await snapshots('symbols=STALLA,STALLB,STALLC,FINE');
  const elapsedMs = performance.now() - startedAt;
  assert.deepEqual(
    tickers.map((entry) => entry.symbol),
    ['STALLA', 'STALLC', 'FINE'],
  );
  assert.equal(chartRequests('STALLA', '60m'), 2);
  assert.equal(chartRequests('STALLB', '60m'), 2);
  assert.equal(chartRequests('STALLC', '1d'), 2);
  // Two 4 s attempts, well inside data-quality's 12 s fetch timeout.
  assert.ok(elapsedMs < 9_500, `answered after ${Math.round(elapsedMs)} ms`);
});
