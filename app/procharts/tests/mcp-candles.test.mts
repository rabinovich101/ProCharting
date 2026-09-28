import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { shortCircuit: true, url: 'data:text/javascript,' };
    if (specifier.startsWith('@/')) {
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    }
    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'http://market-data.test';
const { fetchMcpCandles, MCP_MAX_BARS, MCP_MAX_CRYPTO_BARS, MCP_MAX_STANDARD_CRYPTO_BARS } =
  await import('../lib/mcp/candles.ts');
const { callMcpTool } = await import('../lib/mcp/tools.ts');

after(() => {
  if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
  else process.env.MARKET_DATA_URL = originalMarketDataUrl;
});

const withFetch = async <T,>(
  handler: (url: URL) => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<T> => {
  const previous = globalThis.fetch;
  globalThis.fetch = (input) => handler(new URL(String(input)));
  try {
    return await run();
  } finally {
    globalThis.fetch = previous;
  }
};

const candleTuple = (time: number) => [time, 100, 102, 99, 101, 1_000];

test('persisted stocks can use the lake full 5,000-bar latest tail', async () => {
  const firstTime = Date.UTC(2025, 0, 2, 14, 30);
  const rows = Array.from({ length: MCP_MAX_BARS }, (_, index) =>
    candleTuple(firstTime + index * 30 * 60_000),
  );
  let requestedUrl: URL | null = null;

  const candles = await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json(rows);
    },
    () => fetchMcpCandles('yahoo', ' aapl ', '30m', Number.MAX_SAFE_INTEGER),
  );

  assert.equal(candles.length, MCP_MAX_BARS);
  assert.equal(candles[0]!.time, firstTime);
  assert.equal(requestedUrl!.pathname, '/candles');
  assert.equal(requestedUrl!.searchParams.get('symbol'), 'AAPL');
  assert.equal(requestedUrl!.searchParams.get('limit'), String(MCP_MAX_BARS));
  assert.equal(requestedUrl!.searchParams.get('startTime'), null);
  assert.equal(requestedUrl!.searchParams.get('refreshTail'), 'true');
});

test('backtest_proscript executes the full persisted 5,000-bar stock tail', async () => {
  const firstTime = Date.UTC(2020, 0, 2, 14, 30);
  const rows = Array.from({ length: MCP_MAX_BARS }, (_, index) =>
    candleTuple(firstTime + index * 30 * 60_000),
  );
  let requestedUrl: URL | null = null;

  const result = (await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json(rows);
    },
    () =>
      callMcpTool('backtest_proscript', {
        bars: Number.MAX_SAFE_INTEGER,
        market: 'yahoo',
        source:
          'strategy "Maximum persisted tail"\nenter long when close > open\nexit long when close < open',
        symbol: 'AAPL',
        timeframe: '30m',
      }),
  )) as { testedBars: number; range: { start: string; end: string } };

  assert.equal(result.testedBars, MCP_MAX_BARS);
  assert.equal(result.range.start, new Date(firstTime).toISOString());
  assert.equal(
    result.range.end,
    new Date(firstTime + (MCP_MAX_BARS - 1) * 30 * 60_000).toISOString(),
  );
  assert.equal(requestedUrl!.searchParams.get('limit'), String(MCP_MAX_BARS));
});

test('a pinned stock window is bounded by bar budget, not Yahoo retention', async () => {
  const endTime = Date.UTC(2026, 7, 1);
  const requestedStart = Date.UTC(2000, 0, 1);
  const expectedStart = endTime - MCP_MAX_BARS * 30 * 60_000 * 6;
  let requestedUrl: URL | null = null;

  await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json([]);
    },
    () =>
      fetchMcpCandles('yahoo', 'AAPL', '30m', MCP_MAX_BARS, {
        startTime: requestedStart,
        endTime,
      }),
  );

  assert.equal(requestedUrl!.searchParams.get('startTime'), String(expectedStart));
  assert.equal(requestedUrl!.searchParams.get('endTime'), String(endTime));
  assert.ok(endTime - expectedStart > 60 * 24 * 60 * 60_000);
  assert.equal(requestedUrl!.searchParams.get('refreshTail'), null);
});

test('the wider stock limit does not increase crypto upstream requests', async () => {
  let requestedUrl: URL | null = null;
  const candles = await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json([[Date.UTC(2026, 7, 1), '100', '102', '99', '101', '1000']]);
    },
    () => fetchMcpCandles('binance_futures', 'BTCUSDT', '30m', MCP_MAX_BARS),
  );

  assert.equal(candles.length, 1);
  assert.equal(requestedUrl!.hostname, 'fapi.binance.com');
  assert.equal(requestedUrl!.searchParams.get('limit'), String(MCP_MAX_CRYPTO_BARS));
});

test('Binance spot and Bybit use their actual 1,000-row response ceilings', async () => {
  let requestedUrl: URL | null = null;
  await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json([[Date.UTC(2026, 7, 1), '100', '102', '99', '101', '1000']]);
    },
    () => fetchMcpCandles('binance_spot', 'BTCUSDT', '30m', Number.MAX_SAFE_INTEGER),
  );
  assert.equal(requestedUrl!.searchParams.get('limit'), String(MCP_MAX_STANDARD_CRYPTO_BARS));

  await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json({
        retCode: 0,
        result: { list: [[Date.UTC(2026, 7, 1), '100', '102', '99', '101', '1000']] },
      });
    },
    () => fetchMcpCandles('bybit_linear', 'BTCUSDT', '30m', Number.MAX_SAFE_INTEGER),
  );
  assert.equal(requestedUrl!.searchParams.get('limit'), String(MCP_MAX_STANDARD_CRYPTO_BARS));
});

const binanceKline = () => [[Date.UTC(2026, 7, 1), '100', '102', '99', '101', '1000']];

test('Binance spot takes the listings shorter than 6 code points and CJK pairs', async () => {
  // exchangeInfo 2026-09-27: REU has 3 code points, BTCU 4, 币安人生U 5.
  const requested: URL[] = [];
  await withFetch(
    (url) => {
      requested.push(url);
      return Response.json(binanceKline());
    },
    async () => {
      for (const symbol of ['btcu', 'REU', '币安人生U']) {
        await fetchMcpCandles('binance_spot', symbol, '1d', 50);
      }
    },
  );

  assert.deepEqual(
    requested.map((url) => [url.hostname, url.searchParams.get('symbol')]),
    [
      ['api.binance.com', 'BTCU'],
      ['api.binance.com', 'REU'],
      ['api.binance.com', '币安人生U'],
    ],
  );
  assert.ok(requested[2]!.href.includes('symbol=%E5%B8%81%E5%AE%89%E4%BA%BA%E7%94%9FU&'));
});

test('Binance futures takes a CJK perpetual and the 17-character listings', async () => {
  const requested: URL[] = [];
  await withFetch(
    (url) => {
      requested.push(url);
      return Response.json(binanceKline());
    },
    async () => {
      for (const symbol of ['牛来USDT', 'LGELECTRONICSUSDT', 'BTCU']) {
        await fetchMcpCandles('binance_futures', symbol, '1d', 50);
      }
    },
  );

  assert.deepEqual(
    requested.map((url) => [url.hostname, url.searchParams.get('symbol')]),
    [
      ['fapi.binance.com', '牛来USDT'],
      ['fapi.binance.com', 'LGELECTRONICSUSDT'],
      ['fapi.binance.com', 'BTCU'],
    ],
  );
});

test('Binance markets still refuse symbols outside their rules', async () => {
  const refused = [
    ['binance_spot', 'BU'],
    ['binance_spot', 'LGELECTRONICSUSDT'],
    ['binance_spot', '🐂USDT'],
    ['binance_futures', '牛U'],
    ['binance_futures', 'A'.repeat(25)],
    ['binance_futures', 'яUSDT'],
  ] as const;
  let calls = 0;

  await withFetch(
    () => {
      calls += 1;
      return Response.json([]);
    },
    async () => {
      for (const [market, symbol] of refused) {
        await assert.rejects(
          fetchMcpCandles(market, symbol, '1d', 50),
          /Invalid Binance symbol/,
          `${market} ${symbol}`,
        );
      }
    },
  );
  assert.equal(calls, 0);
});

test('backtest_proscript reaches Binance spot for BTCU', async () => {
  const firstTime = Date.UTC(2026, 0, 1);
  const rows = Array.from({ length: 60 }, (_, index) => candleTuple(firstTime + index * 86_400_000));
  let requestedUrl: URL | null = null;

  const result = (await withFetch(
    (url) => {
      requestedUrl = url;
      return Response.json(rows);
    },
    () =>
      callMcpTool('backtest_proscript', {
        bars: 50,
        market: 'binance_spot',
        symbol: 'btcu',
        timeframe: '1d',
      }),
  )) as { symbol: string; testedBars: number };

  assert.equal(requestedUrl!.hostname, 'api.binance.com');
  assert.equal(requestedUrl!.searchParams.get('symbol'), 'BTCU');
  assert.equal(result.symbol, 'BTCU');
  assert.ok(result.testedBars > 0);
});
