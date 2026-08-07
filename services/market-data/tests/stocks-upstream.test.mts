import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  aggregateCandles,
  clampYahooStart,
  fetchStockCandles,
  fetchStockCandlesWithProvider,
  parseAlpacaPage,
  parseYahooCandles,
  supportsAlpacaIntradayHistory,
  YAHOO_MAX_LOOKBACK_MS,
  YAHOO_MAX_REQUEST_SPAN_MS,
} from '../src/upstream/stocks.ts';

const DAY = 24 * 60 * 60 * 1000;

const yahooPayload = (timestamps: number[], closes: number[]) => ({
  chart: {
    result: [
      {
        timestamp: timestamps,
        indicators: {
          quote: [
            {
              open: closes,
              high: closes.map((close) => close + 1),
              low: closes.map((close) => close - 1),
              close: closes,
              volume: closes.map(() => 1000),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

test('parseYahooCandles converts seconds to sorted millisecond candles', () => {
  const candles = parseYahooCandles(
    yahooPayload([1_700_000_200, 1_700_000_000, 1_700_000_100], [3, 1, 2]),
    'AAPL',
  );
  assert.equal(candles.length, 3);
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [1_700_000_000_000, 1_700_000_100_000, 1_700_000_200_000],
  );
  assert.deepEqual(
    candles.map((candle) => candle.close),
    [1, 2, 3],
  );
  assert.equal(candles[0]!.high, 2);
  assert.equal(candles[0]!.low, 0);
  assert.equal(candles[0]!.volume, 1000);
});

test('parseYahooCandles drops bars with null prices', () => {
  const payload = yahooPayload([1_700_000_000, 1_700_000_100], [10, 20]);
  (payload.chart.result[0]!.indicators.quote[0]!.open as (number | null)[])[1] = null;
  const candles = parseYahooCandles(payload, 'AAPL');
  assert.equal(candles.length, 1);
  assert.equal(candles[0]!.close, 10);
});

test('parseYahooCandles treats valid no-data responses as exhausted', () => {
  assert.deepEqual(
    parseYahooCandles(
      { chart: { result: null, error: { description: "Data doesn't exist for this range" } } },
      'AAPL',
    ),
    [],
  );
  assert.deepEqual(
    parseYahooCandles(
      { chart: { result: [{ timestamp: null, indicators: { quote: [{}] } }], error: null } },
      'AAPL',
    ),
    [],
  );
  assert.deepEqual(parseYahooCandles(yahooPayload([], []), 'AAPL'), []);
});

test('parseYahooCandles still rejects malformed and transient-error payloads', () => {
  assert.throws(() =>
    parseYahooCandles({ chart: { result: [], error: { description: 'rate limited' } } }, 'AAPL'),
  );
  assert.throws(() => parseYahooCandles({}, 'AAPL'));
  const allInvalid = yahooPayload([1_700_000_000], [10]);
  (allInvalid.chart.result[0]!.indicators.quote[0]!.open as (number | null)[])[0] = null;
  assert.throws(
    () => parseYahooCandles(allInvalid, 'AAPL'),
    /nonempty chart with no valid candles/,
  );
});

test('parseAlpacaPage distinguishes canonical empty, partial, and malformed pages', () => {
  assert.deepEqual(parseAlpacaPage({ bars: null }, 'AAPL'), {
    candles: [],
    nextPageToken: null,
  });
  assert.deepEqual(parseAlpacaPage({ bars: [] }, 'AAPL'), {
    candles: [],
    nextPageToken: null,
  });

  const validBar = {
    t: '2026-08-07T14:30:00.000Z',
    o: 100,
    h: 102,
    l: 99,
    c: 101,
    v: 500,
  };
  const partial = parseAlpacaPage({ bars: [{ broken: true }, validBar] }, 'AAPL');
  assert.equal(partial.candles.length, 1);
  assert.equal(partial.candles[0]!.close, 101);
  assert.throws(
    () => parseAlpacaPage({ bars: [{ broken: true }] }, 'AAPL'),
    /nonempty chart with no valid candles/,
  );
  assert.throws(
    () => parseAlpacaPage({ bars: [], next_page_token: 'more' }, 'AAPL'),
    /paginated chart data with no bars/,
  );
  assert.throws(
    () => parseAlpacaPage({ bars: [], next_page_token: 42 }, 'AAPL'),
    /invalid pagination data/,
  );
});

test('aggregateCandles folds 60m bars into 4h buckets', () => {
  const hour = 60 * 60 * 1000;
  const base = Math.floor(1_700_000_000_000 / (4 * hour)) * (4 * hour);
  const bars = [0, 1, 2, 3, 4].map((index) => ({
    time: base + index * hour,
    open: 100 + index,
    high: 110 + index,
    low: 90 - index,
    close: 105 + index,
    volume: 10,
  }));

  const aggregated = aggregateCandles(bars, 4 * hour);
  assert.equal(aggregated.length, 2);
  assert.deepEqual(aggregated[0], {
    time: base,
    open: 100,
    high: 113,
    low: 87,
    close: 108,
    volume: 40,
  });
  assert.deepEqual(aggregated[1], { ...bars[4] });
});

test('clampYahooStart clamps inside the per-interval lookback cap', () => {
  const now = 1_800_000_000_000;
  const safety = 6 * 60 * 60 * 1000;
  assert.equal(clampYahooStart('1m', 0, now, now), now - YAHOO_MAX_REQUEST_SPAN_MS['1m']!);
  assert.equal(clampYahooStart('5m', 0, now, now), now - 60 * DAY + safety);
  assert.equal(clampYahooStart('1h', 0, now, now), now - 730 * DAY + safety);
  // Daily and up are uncapped: the requested start passes through.
  assert.equal(clampYahooStart('1d', 0, now, now), 0);
  assert.equal(clampYahooStart('1d', 1_000_000_000_000, now, now), 1_000_000_000_000);
});

test('clampYahooStart pages through retained 1m history before marking it exhausted', () => {
  const now = 1_800_000_000_000;
  const retainedWindowEnd = now - 21 * DAY;
  assert.equal(
    clampYahooStart('1m', 0, retainedWindowEnd, now),
    retainedWindowEnd - YAHOO_MAX_REQUEST_SPAN_MS['1m']!,
  );

  const expiredWindowEnd = now - 31 * DAY;
  const start = clampYahooStart('1m', 0, expiredWindowEnd, now);
  assert.ok(
    start >= expiredWindowEnd,
    'retention clamp passes the window end so callers return []',
  );
});

test('fetchStockCandles preserves an Alpaca failure when Yahoo cannot cover the range', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  globalThis.fetch = (async () => {
    throw new Error('Alpaca temporarily unavailable');
  }) as typeof fetch;

  try {
    const now = Date.now();
    await assert.rejects(
      fetchStockCandles('AAPL', '15m', now - 365 * DAY, now - 61 * DAY, 10_000, 100),
      /Alpaca temporarily unavailable/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('fetchStockCandlesWithProvider reports retention-clamped Yahoo fallback coverage', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const now = Date.UTC(2026, 7, 7, 12);
  Date.now = () => now;
  const start = now - 35 * DAY;
  const end = now - 28 * DAY - 18 * 60 * 60 * 1000;
  const candleTime = end - 60 * 60 * 1000;
  globalThis.fetch = (async (input) => {
    if (String(input).includes('data.alpaca.markets')) {
      return new Response(JSON.stringify({ message: 'temporary Alpaca rejection' }), {
        status: 403,
      });
    }
    return new Response(JSON.stringify(yahooPayload([Math.floor(candleTime / 1000)], [100])), {
      status: 200,
    });
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 10_000, 100);
    assert.equal(result.provider, 'yahoo');
    assert.equal(result.coverageEnd, end);
    assert.equal(result.coverageStart, now - YAHOO_MAX_LOOKBACK_MS['1m']! + 6 * 60 * 60 * 1000);
    assert.equal(result.candles.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Alpaca coverage distinguishes capped pages from exhausted pages', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const start = Date.UTC(2026, 7, 7, 14, 30);
  const end = start + 10 * 60 * 1000;
  const bars = [0, 1].map((index) => ({
    t: new Date(start + (index + 1) * 60 * 1000).toISOString(),
    o: 100 + index,
    h: 102 + index,
    l: 99 + index,
    c: 101 + index,
    v: 500,
  }));
  let nextPageToken: string | null = 'more';
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ bars, next_page_token: nextPageToken }), {
      status: 200,
    })) as typeof fetch;

  try {
    const capped = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 2, 100);
    assert.equal(capped.provider, 'alpaca');
    assert.equal(capped.coverageStart, start + 60 * 1000);
    assert.equal(capped.coverageEnd, end);

    nextPageToken = null;
    const exhausted = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 2, 100);
    assert.equal(exhausted.provider, 'alpaca');
    assert.equal(exhausted.coverageStart, start);
    assert.equal(exhausted.coverageEnd, end);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Alpaca coverage excludes bars discarded after multi-page overshoot', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const start = Date.UTC(2026, 7, 7, 14, 30);
  const end = start + 5 * 60 * 1000;
  const bar = (minute: number) => ({
    t: new Date(start + minute * 60 * 1000).toISOString(),
    o: 100 + minute,
    h: 102 + minute,
    l: 99 + minute,
    c: 101 + minute,
    v: 500,
  });
  const pages = [
    { bars: [bar(4), bar(3)], next_page_token: 'older' },
    { bars: [bar(2), bar(1)], next_page_token: null },
  ];
  let calls = 0;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(pages[calls++]!), { status: 200 })) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 3, 100);
    assert.equal(calls, 2);
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      [start + 2 * 60 * 1000, start + 3 * 60 * 1000, start + 4 * 60 * 1000],
    );
    assert.equal(result.coverageStart, start + 2 * 60 * 1000);
    assert.equal(result.coverageEnd, end);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('fetchStockCandles retries when a Yahoo response body disconnects', async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  const start = 1_700_000_000_000;
  const end = start + DAY;
  globalThis.fetch = (async () => {
    attempts += 1;
    if (attempts === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new Error('socket closed while reading');
        },
      } as Response;
    }
    return new Response(JSON.stringify(yahooPayload([start / 1000], [100])), { status: 200 });
  }) as typeof fetch;

  try {
    const candles = await fetchStockCandles('^GSPC', '1d', start, end, 10_000, 100);
    assert.equal(candles.length, 1);
    assert.equal(attempts, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('caller abort stops the active provider without retrying or falling back', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const requestedHosts: string[] = [];

  globalThis.fetch = ((input, init) => {
    requestedHosts.push(new URL(String(input)).hostname);
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      if (!signal) {
        reject(new Error('Expected an upstream abort signal.'));
        return;
      }
      const rejectAbort = () => reject(signal.reason);
      if (signal.aborted) rejectAbort();
      else signal.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const now = Date.now();
    const pending = fetchStockCandlesWithProvider(
      'AAPL',
      '1m',
      now - DAY,
      now,
      1_000,
      10_000,
      controller.signal,
    );
    controller.abort();

    await assert.rejects(
      pending,
      (error) => error instanceof Error && error.name === 'AbortError',
    );
    assert.deepEqual(
      requestedHosts,
      ['data.alpaca.markets'],
      'caller abort must not retry Alpaca or fall back to Yahoo',
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('supportsAlpacaIntradayHistory only matches US intraday symbols', () => {
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1m'), true);
  assert.equal(supportsAlpacaIntradayHistory('BRK.B', '15m'), true);
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1d'), false);
  assert.equal(supportsAlpacaIntradayHistory('^GSPC', '1m'), false);
  assert.equal(supportsAlpacaIntradayHistory('000001.SS', '1m'), false);
});
