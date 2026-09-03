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
const requestedUrls: string[] = [];

const chartPayload = (symbol: string, intraday: boolean) => {
  const inPre = preMarketSymbols.has(symbol);
  const windows = inPre
    ? { pre: PRE, regular: REGULAR }
    : { pre: { start: (now - DAY_MS) / 1000, end: (now - DAY_MS + 60) / 1000 }, regular: REGULAR };
  // Daily: two bars, so `getPreviousClose` has a prior close. Intraday: one regular bar
  // then one inside the live pre window, which is the print the route must surface.
  const timestamps = intraday
    ? [(now - 7_200_000) / 1000, (now - 30_000) / 1000]
    : [(now - DAY_MS) / 1000, now / 1000];
  const closes = intraday ? [309.38, 312.15] : [303.42, 309.38];
  return {
    chart: {
      result: [
        {
          meta: {
            currency: 'USD',
            regularMarketPrice: 309.38,
            regularMarketDayHigh: 310.42,
            regularMarketDayLow: 301.32,
            regularMarketVolume: 1_000,
            chartPreviousClose: 303.42,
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
  const body = (await response.json()) as { tickers: Record<string, number | string>[] };
  return body.tickers;
};

const intradayRequests = () =>
  requestedUrls.filter((url) => url.includes('includePrePost=true')).length;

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
