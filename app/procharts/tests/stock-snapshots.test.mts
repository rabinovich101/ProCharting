import assert from 'node:assert/strict';
import { after, test } from 'node:test';

/**
 * `/api/stocks/snapshots?extended=1` — the watchlist's "Extended hours change %" column.
 *
 * The contract that matters here is cost: the daily snapshot already knows which
 * session an exchange is in, so the extra intraday `includePrePost` request is issued
 * only for the symbols actually in `pre`/`post`, and only when the caller asked.
 */

const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.REDIS_URL;
delete process.env.REDIS_URL;

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();
// A pre-market window that is open right now, and a regular one that is not.
const PRE = { start: (now - 60_000) / 1000, end: (now + 60_000) / 1000 };
const REGULAR = { start: (now + 120_000) / 1000, end: (now + 3_600_000) / 1000 };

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
    chartPreviousClose?: number;
    instrumentType?: string;
  }
>();
const requestedUrls: string[] = [];

const chartPayload = (symbol: string, intraday: boolean) => {
  const fixture = intraday ? undefined : dailyFixtures.get(symbol);
  const inPre = preMarketSymbols.has(symbol);
  const windows = inPre
    ? { pre: PRE, regular: REGULAR }
    : { pre: { start: (now - DAY_MS) / 1000, end: (now - DAY_MS + 60) / 1000 }, regular: REGULAR };
  // Daily: two bars, so `getPreviousClose` has a prior close. Intraday: one regular bar
  // then one inside the live pre window, which is the print the route must surface.
  const timestamps = intraday
    ? [(now - 7_200_000) / 1000, (now - 30_000) / 1000]
    : (fixture?.timestamps ?? [(now - DAY_MS) / 1000, now / 1000]);
  const closes = intraday ? [309.38, 312.15] : (fixture?.closes ?? [303.42, 309.38]);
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
            regularMarketDayHigh: 310.42,
            regularMarketDayLow: 301.32,
            regularMarketVolume: 1_000,
            chartPreviousClose: fixture ? fixture.chartPreviousClose : 303.42,
            currentTradingPeriod: windows,
          },
          timestamp: timestamps,
          indicators: {
            quote: [
              {
                open: closes,
                high: closes,
                low: closes,
                close: closes,
                volume: [100, 100],
              },
            ],
          },
        },
      ],
    },
  };
};

globalThis.fetch = (async (input) => {
  const url = new URL(String(input));
  requestedUrls.push(url.toString());
  const symbol = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  const intraday = url.searchParams.get('includePrePost') === 'true';
  return new Response(JSON.stringify(chartPayload(symbol, intraday)), { status: 200 });
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
});

const { GET } = await import('../app/api/stocks/snapshots/route.ts');

const snapshots = async (query: string) => {
  requestedUrls.length = 0;
  const response = await GET(new Request(`https://app.example.test/api/stocks/snapshots?${query}`));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { tickers: Record<string, number | string | null>[] };
  return body.tickers;
};

const intradayRequests = () =>
  requestedUrls.filter((url) => url.includes('includePrePost=true')).length;

const dailyTimes = ['2026-09-18T13:30:00Z', '2026-09-21T13:30:00Z', '2026-09-22T13:30:00Z'];
for (const [symbol, closes] of [
  ['ALAB', [303.25, 340.739990234375, null]],
  ['COMPLETE', [303.25, 340.739990234375, 363.46]],
  ['LAGGING', [303.25, 340.739990234375]],
] as const) {
  test(`${symbol}: daily change uses the session before the quote, even if the latest bar is absent`, async () => {
    dailyFixtures.set(symbol, {
      timestamps: dailyTimes.slice(0, closes.length).map((time) => Date.parse(time) / 1000),
      closes: [...closes],
      price: 363.46,
      quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
      timezone: 'America/New_York',
    });
    const [ticker] = await snapshots(`symbols=${symbol}`);
    assert.equal(ticker!.lastPrice, 363.46);
    assert.equal((ticker!.priceChange as number).toFixed(2), '22.72');
    assert.equal((ticker!.priceChangePercent as number).toFixed(2), '6.67');
    assert.equal(ticker!.previousClose, 340.739990234375);
    assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T13:30:00Z'));
    assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T20:00:01Z'));
    assert.equal(ticker!.exchangeTimezoneName, 'America/New_York');
    assert.equal(ticker!.instrumentType, 'EQUITY');
    assert.equal(requestedUrls.length, 1);
  });
}

test('daily change uses the exchange date when its midnight is on the prior UTC day', async () => {
  dailyFixtures.set('TOKYO', {
    timestamps: ['2026-09-21T15:00:00Z', '2026-09-22T15:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [100, 120],
    price: 120,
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
    quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=PREVIOUS');
  assert.equal(ticker!.session, 'pre');
  assert.equal((ticker!.priceChangePercent as number).toFixed(2), '6.67');
  assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T20:00:01Z'));
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T13:30:00Z'));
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

test('a missing futures quote compares the fallback candle price against its own previous session', async () => {
  dailyFixtures.set('CL=F', {
    timestamps: ['2026-09-21T04:00:00Z', '2026-09-22T04:00:00Z', '2026-09-23T04:00:00Z'].map(
      (time) => Date.parse(time) / 1000,
    ),
    closes: [7833.5, 7831.75, null],
    quoteTime: Date.parse('2026-09-23T00:00:00Z') / 1000,
    timezone: 'America/New_York',
    instrumentType: 'FUTURE',
  });
  const [ticker] = await snapshots('symbols=CL=F');
  assert.equal(ticker!.lastPrice, 7831.75);
  assert.equal(ticker!.priceChange, -1.75);
  assert.equal(ticker!.previousClose, 7833.5);
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T04:00:00Z'));
  assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T04:00:00Z'));
});

test('a quote without a provider timestamp carries no inferred quote time', async () => {
  dailyFixtures.set('UNDATED', {
    timestamps: dailyTimes.map((time) => Date.parse(time) / 1000),
    closes: [303.25, 340.739990234375, 363.46],
    price: 363.46,
    timezone: 'America/New_York',
  });
  const [ticker] = await snapshots('symbols=UNDATED');
  assert.equal(ticker!.lastPrice, 363.46);
  assert.equal(ticker!.quoteTime, null);
  assert.equal(ticker!.previousCloseTime, Date.parse('2026-09-21T13:30:00Z'));
});

test('a range-close fallback preserves the price but has no baseline timestamp', async () => {
  dailyFixtures.set('RANGE', {
    timestamps: [Date.parse('2026-09-22T13:30:00Z') / 1000],
    closes: [363.46],
    price: 363.46,
    quoteTime: Date.parse('2026-09-22T20:00:01Z') / 1000,
    timezone: 'America/New_York',
    chartPreviousClose: 340.74,
  });
  const [ticker] = await snapshots('symbols=RANGE');
  assert.equal(ticker!.previousClose, 340.74);
  assert.equal(ticker!.previousCloseTime, null);
  assert.equal((ticker!.priceChangePercent as number).toFixed(2), '6.67');
});

test('a last-price baseline fallback has no timestamp and dates only the displayed candle price', async () => {
  dailyFixtures.set('FALLBACK', {
    timestamps: [Date.parse('2026-09-22T13:30:00Z') / 1000],
    closes: [363.46],
  });
  const [ticker] = await snapshots('symbols=FALLBACK');
  assert.equal(ticker!.lastPrice, 363.46);
  assert.equal(ticker!.previousClose, 363.46);
  assert.equal(ticker!.previousCloseTime, null);
  assert.equal(ticker!.quoteTime, Date.parse('2026-09-22T13:30:00Z'));
  assert.equal(ticker!.exchangeTimezoneName, null);
  assert.equal(ticker!.priceChangePercent, 0);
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
  assert.equal(intradayRequests(), 1);
});

test('a symbol outside pre/post costs no intraday request even with extended=1', async () => {
  preMarketSymbols.delete('MSFT');
  const [ticker] = await snapshots('symbols=MSFT&extended=1');

  assert.equal(ticker!.session, 'closed');
  assert.equal(ticker!.extendedChangePercent, undefined);
  assert.equal(intradayRequests(), 0);
});

test('without the flag a pre-market symbol carries the session but no extended print', async () => {
  preMarketSymbols.add('TSLA');
  const [ticker] = await snapshots('symbols=TSLA');

  assert.equal(ticker!.session, 'pre');
  assert.equal(ticker!.extendedChangePercent, undefined);
  assert.equal(intradayRequests(), 0);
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
