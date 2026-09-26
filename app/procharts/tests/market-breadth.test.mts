import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const NEXT_SERVER_STUB = `data:text/javascript,${encodeURIComponent(
  'export const NextResponse = { json: (body, init) => Response.json(body, init) };',
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,' };
    }
    if (specifier === 'next/server') {
      return { shortCircuit: true, url: NEXT_SERVER_STUB };
    }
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

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
const originalRedisUrl = process.env.REDIS_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';
delete process.env.REDIS_URL;

interface RecordedRequest {
  url: string;
  body: Record<string, unknown>;
}

const requests: RecordedRequest[] = [];
let constituentRows: unknown[] = [];
let lakeResponse: () => Response = () => new Response('{}', { status: 503 });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  requests.push({ url, body });
  if (url === 'https://scanner.tradingview.com/america/scan') {
    return Response.json({ totalCount: constituentRows.length, data: constituentRows });
  }
  assert.equal(url, 'https://lake.example.test/breadth');
  return lakeResponse();
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
  else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  if (originalRedisUrl !== undefined) process.env.REDIS_URL = originalRedisUrl;
});

const { MARKET_BREADTH_SYMBOLS, findMarketBreadthSymbol, isMarketBreadthChartSymbol } =
  await import('../lib/market-breadth.ts');
const {
  VENUE_KLINES_ENDPOINT,
  getSymbolExchangeTimeZone,
  getSymbolVenue,
  isDerivedVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} = await import('../features/chart/lib/symbol-venue.ts');
const { isCandleResponseConfirmed } = await import(
  '../features/chart/lib/candle-response-authority.ts'
);
const { parseLakeBreadthPayload } = await import('../lib/market-data.ts');
const { GET } = await import('../app/api/breadth/route.ts');

const row = (symbol: string) => ({ s: `NYSE:${symbol}`, d: [symbol, symbol, 1e10, 'NYSE'] });

test('the catalog spells every breadth family and average the way TradingView does', () => {
  assert.equal(MARKET_BREADTH_SYMBOLS.length, 54);
  assert.equal(new Set(MARKET_BREADTH_SYMBOLS.map(({ ticker }) => ticker)).size, 54);
  assert.deepEqual(findMarketBreadthSymbol('S5FI'), {
    ticker: 'S5FI',
    universeId: 'sp500',
    period: 50,
    name: 'S&P 500 Stocks Above 50-Day Average',
    indexName: 'S&P 500',
  });
  // TradingView keeps Barchart's abbreviated Dow labels.
  assert.deepEqual(
    ['NDFI', 'S1TH', 'DIFD', 'DTTW', 'DUOH', 'DCOF'].map((ticker) => {
      const breadth = findMarketBreadthSymbol(ticker);
      return [breadth?.universeId, breadth?.period, breadth?.name];
    }),
    [
      ['nasdaq100', 50, 'Nasdaq 100 Stocks Above 50-Day Average'],
      ['sp100', 200, 'S&P 100 Stocks Above 200-Day Average'],
      ['djia', 5, 'Dow Indu Stocks Above 5-Day Average'],
      ['djta', 20, 'Dow Tran Stocks Above 20-Day Average'],
      ['djua', 100, 'Dow Util Stocks Above 100-Day Average'],
      ['djca', 150, 'Dow Comp Stocks Above 150-Day Average'],
    ],
  );
  assert.equal(findMarketBreadthSymbol('DIFI')?.indexName, 'Dow Jones Industrial Average');

  // A breadth ticker that is also a listed stock must be reached through its INDEX: symbol
  // (see resolveWatchlistImportSymbols). A new family that adds a collision should fail here.
  const listedStocks = new Set(
    readFileSync(
      new URL('../../../services/market-data/symbols/us-stocks.txt', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter((line) => line && !line.startsWith('#')),
  );
  assert.deepEqual(
    MARKET_BREADTH_SYMBOLS.filter(({ ticker }) => listedStocks.has(ticker)).map(
      ({ ticker }) => ticker,
    ),
    ['DCTH'],
  );
  assert.equal(findMarketBreadthSymbol('s4fi')?.universeId, 'sp400');
  assert.equal(findMarketBreadthSymbol('S6FI')?.name, 'S&P 600 Stocks Above 50-Day Average');
  assert.deepEqual(
    ['S5FD', 'S5TW', 'S5FI', 'S5OH', 'S5OF', 'S5TH'].map(
      (ticker) => findMarketBreadthSymbol(ticker)?.period,
    ),
    [5, 20, 50, 100, 150, 200],
  );
  assert.equal(findMarketBreadthSymbol('MMFI'), undefined);
  assert.equal(findMarketBreadthSymbol('R2FI'), undefined);
  assert.equal(isMarketBreadthChartSymbol('INDEX:S6TH'), true);
  assert.equal(isMarketBreadthChartSymbol('S6TH'), false);
  assert.equal(isMarketBreadthChartSymbol('INDEX:^MID'), false);
});

test('breadth symbols route to their own venue, apart from the Yahoo indices', () => {
  assert.equal(getSymbolVenue('INDEX:S5FI'), 'breadth');
  assert.equal(getSymbolVenue('INDEX:^MID'), 'indices');
  assert.equal(getSymbolVenue('INDEX:000001.SS'), 'indices');
  assert.equal(stripExchangePrefix('INDEX:S4FI'), 'S4FI');
  assert.equal(VENUE_KLINES_ENDPOINT.breadth, '/api/breadth');
  assert.equal(getSymbolExchangeTimeZone('INDEX:S5FI'), 'America/New_York');
  assert.equal(isYahooFinanceVenue('breadth'), false);
  assert.equal(isDerivedVenue('breadth'), true);
  assert.equal(isDerivedVenue('indices'), false);
  // No transport can contradict the response, so it counts as confirmed like crypto.
  assert.equal(isCandleResponseConfirmed('breadth', null), true);
});

test('the lake payload parser accepts 0% and 100% and rejects anything else', () => {
  assert.deepEqual(
    parseLakeBreadthPayload({ candles: [[1, 0, 100, 0, 100, 0]], requested: 3, counted: 3 }),
    { candles: [[1, 0, 100, 0, 100, 0]], requested: 3, counted: 3 },
  );
  assert.deepEqual(parseLakeBreadthPayload({ candles: [], requested: 3, counted: null }), {
    candles: [],
    requested: 3,
    counted: null,
  });
  for (const payload of [
    { candles: [[1, 0, 100.5, 0, 50, 0]], requested: 3, counted: 3 },
    { candles: [[1, 40, 50, 45, 50, 0]], requested: 3, counted: 3 },
    { candles: [[1, 40, 50, 30, 45, 12]], requested: 3, counted: 3 },
    {
      candles: [
        [2, 40, 50, 30, 45, 0],
        [1, 40, 50, 30, 45, 0],
      ],
      requested: 3,
      counted: 3,
    },
    { candles: [[1, 40, 50, 30, 45, 0]], requested: 3, counted: null },
    { candles: [[1, 40, 50, 30, 45, 0]], requested: 3, counted: 4 },
    { candles: [], requested: 0, counted: null },
  ]) {
    assert.equal(parseLakeBreadthPayload(payload), null, JSON.stringify(payload));
  }
});

test('the route rejects unknown symbols and intraday timeframes without any upstream call', async () => {
  requests.length = 0;
  const unknown = await GET(new Request('https://app.test/api/breadth?symbol=AAPL&interval=1d'));
  assert.equal(unknown.status, 400);

  const intraday = await GET(new Request('https://app.test/api/breadth?symbol=S5FI&interval=1h'));
  assert.equal(intraday.status, 400);
  assert.deepEqual(await intraday.json(), {
    error: {
      code: 'INVALID_INPUT',
      message: 'S5FI is built from daily closes and charts on 1D, 1W and 1M only.',
    },
  });
  assert.equal(requests.length, 0);
});

test('the route sends TradingView constituents in lake form and serves the candles', async () => {
  requests.length = 0;
  constituentRows = [row('BRK.B'), row('AAPL'), row('AAPL')];
  lakeResponse = () =>
    Response.json({ candles: [[1_767_623_400_000, 50, 100, 0, 50, 0]], requested: 2, counted: 2 });

  const response = await GET(
    new Request(
      'https://app.test/api/breadth?symbol=S4FI&interval=1w&limit=5000&endTime=1790000000000',
    ),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_767_623_400_000, 50, 100, 0, 50, 0]]);
  assert.equal(response.headers.get('x-breadth-constituents'), '2');
  assert.equal(response.headers.get('x-breadth-counted'), '2');

  const [screen, lake] = requests;
  assert.deepEqual(screen?.body.symbols, { symbolset: ['SYML:SP;MID'] });
  assert.deepEqual(lake?.body, {
    symbols: ['BRK-B', 'AAPL'],
    period: 50,
    interval: '1w',
    limit: 1_000,
    endTime: 1_790_000_000_000,
  });
});

test('the route answers 503 when constituents or the lake are unavailable', async () => {
  constituentRows = [];
  const noConstituents = await GET(
    new Request('https://app.test/api/breadth?symbol=S6FI&interval=1d'),
  );
  assert.equal(noConstituents.status, 503);
  assert.deepEqual(await noConstituents.json(), {
    error: { code: 'UNAVAILABLE', message: 'S6FI constituents are unavailable right now.' },
  });

  requests.length = 0;
  constituentRows = [row('MSFT')];
  lakeResponse = () => new Response('{}', { status: 502 });
  const lakeDown = await GET(new Request('https://app.test/api/breadth?symbol=S5TH&interval=1d'));
  assert.equal(lakeDown.status, 503);
  assert.deepEqual(requests[0]?.body.symbols, { symbolset: ['SYML:SP;SPX'] });
  assert.equal(requests[1]?.body.period, 200);
});

test('each new family screens its own TradingView constituent list', async () => {
  lakeResponse = () => Response.json({ candles: [], requested: 1, counted: null });
  constituentRows = [row('XOM')];
  const expected: Array<[string, string, number]> = [
    ['NDFI', 'SYML:NASDAQ;NDX', 50],
    ['S1TW', 'SYML:SP;OEX', 20],
    ['DITH', 'SYML:DJ;DJI', 200],
    ['DTOH', 'SYML:DJ;DJT', 100],
    ['DUFD', 'SYML:DJ;DJU', 5],
    ['DCOF', 'SYML:DJ;DJA', 150],
  ];
  for (const [ticker, symbolset, period] of expected) {
    requests.length = 0;
    const response = await GET(new Request(`https://app.test/api/breadth?symbol=${ticker}`));
    assert.equal(response.status, 200, ticker);
    assert.deepEqual(await response.json(), [], ticker);
    assert.deepEqual(requests[0]?.body.symbols, { symbolset: [symbolset] }, ticker);
    assert.equal(requests[1]?.body.period, period, ticker);
  }
});
