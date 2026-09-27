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
const scanPayload = (rows: unknown[], totalCount = rows.length) =>
  Response.json({ totalCount, data: rows });
const answerEveryScan = () => scanPayload(constituentRows);
let scannerResponse: (body: Record<string, unknown>) => Response = answerEveryScan;
let lakeResponse: () => Response = () => new Response('{}', { status: 503 });
const holdingsNotFound = () => new Response('Not found', { status: 404 });
let holdingsResponse: (url: string) => Response = holdingsNotFound;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  requests.push({ url, body });
  if (url === 'https://scanner.tradingview.com/america/scan') return scannerResponse(body);
  if (url.startsWith('https://www.ishares.com/') || url.startsWith('https://www.blackrock.com/')) {
    return holdingsResponse(url);
  }
  assert.match(url, /^https:\/\/lake\.example\.test\/breadth\?universe=[a-z0-9-]+$/);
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
const { screenUniverse } = await import('../lib/backtesterScreen.ts');
const { GET } = await import('../app/api/breadth/route.ts');

const row = (symbol: string) => ({ s: `NYSE:${symbol}`, d: [symbol, symbol, 1e10, 'NYSE'] });
const symbolsetOf = (body: Record<string, unknown>) =>
  (body.symbols as { symbolset: string[] } | undefined)?.symbolset[0];
const scanRequests = () =>
  requests.filter(({ url }) => url === 'https://scanner.tradingview.com/america/scan');
const lakeRequests = () => requests.filter(({ url }) => url.startsWith('https://lake.'));

test('the catalog spells every breadth family and average the way TradingView does', () => {
  assert.equal(MARKET_BREADTH_SYMBOLS.length, 78);
  assert.equal(new Set(MARKET_BREADTH_SYMBOLS.map(({ ticker }) => ticker)).size, 78);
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
  // MM names no index, as TradingView's INDEX:MMTH does.
  assert.deepEqual(
    ['R1FI', 'R2TW', 'R3OH', 'MMTH', 'MMFD'].map((ticker) => {
      const breadth = findMarketBreadthSymbol(ticker);
      return [breadth?.universeId, breadth?.period, breadth?.name, breadth?.indexName];
    }),
    [
      ['russell1000', 50, 'Russell 1000 Stocks Above 50-Day Average', 'Russell 1000'],
      ['russell2000', 20, 'Russell 2000 Stocks Above 20-Day Average', 'Russell 2000'],
      ['russell3000', 100, 'Russell 3000 Stocks Above 100-Day Average', 'Russell 3000'],
      ['us-stocks', 200, 'Percent of Stocks Above 200-Day Average', 'All US stocks'],
      ['us-stocks', 5, 'Percent of Stocks Above 5-Day Average', 'All US stocks'],
    ],
  );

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
  assert.equal(findMarketBreadthSymbol('R4FI'), undefined);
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
      'https://app.test/api/breadth?symbol=NDFI&interval=1w&limit=5000&endTime=1790000000000',
    ),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_767_623_400_000, 50, 100, 0, 50, 0]]);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-breadth-constituents'), '2');
  assert.equal(response.headers.get('x-breadth-counted'), '2');

  const [screen, lake] = requests;
  assert.deepEqual(screen?.body.symbols, { symbolset: ['SYML:NASDAQ;NDX'] });
  assert.deepEqual(screen?.body.range, [0, 8_000]);
  assert.equal(lake?.url, 'https://lake.example.test/breadth?universe=nasdaq100');
  assert.deepEqual(lake?.body, {
    symbols: ['BRK-B', 'AAPL'],
    period: 50,
    interval: '1w',
    limit: 1_000,
    endTime: 1_790_000_000_000,
  });
});

test('the route answers 503 when constituents or the lake are unavailable', async () => {
  requests.length = 0;
  constituentRows = [];
  lakeResponse = () => new Response('{}', { status: 503 });
  const noConstituents = await GET(
    new Request('https://app.test/api/breadth?symbol=S6FI&interval=1d'),
  );
  assert.equal(noConstituents.status, 503);
  assert.deepEqual(await noConstituents.json(), {
    error: { code: 'UNAVAILABLE', message: 'S6FI constituents are unavailable right now.' },
  });
  // The lake was still asked, for the list it stored.
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=sp600');
  assert.equal('symbols' in (lakeRequests()[0]?.body ?? {}), false);

  requests.length = 0;
  constituentRows = [row('MSFT')];
  lakeResponse = () => new Response('{}', { status: 502 });
  const lakeDown = await GET(new Request('https://app.test/api/breadth?symbol=S5TH&interval=1d'));
  assert.equal(lakeDown.status, 503);
  assert.deepEqual(await lakeDown.json(), {
    error: { code: 'UNAVAILABLE', message: 'Market breadth data is temporarily unavailable.' },
  });
  assert.deepEqual(requests[0]?.body.symbols, { symbolset: ['SYML:SP;SPX'] });
  assert.equal(requests[1]?.body.period, 200);
});

test('without a screen the route charts the list the lake stored for the universe', async () => {
  requests.length = 0;
  scannerResponse = () => new Response('{}', { status: 502 });
  lakeResponse = () =>
    Response.json({ candles: [[1_767_623_400_000, 20, 60, 10, 40, 0]], requested: 5, counted: 4 });

  const response = await GET(new Request('https://app.test/api/breadth?symbol=S6FD&interval=1d'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_767_623_400_000, 20, 60, 10, 40, 0]]);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-breadth-constituents'), '5');
  assert.equal(response.headers.get('x-breadth-counted'), '4');
  const [lake] = lakeRequests();
  assert.equal(lake?.url, 'https://lake.example.test/breadth?universe=sp600');
  assert.equal('symbols' in (lake?.body ?? {}), false);
  assert.equal(lake?.body.period, 5);
  scannerResponse = answerEveryScan;
});

test('each new family screens its own TradingView constituent list', async () => {
  lakeResponse = () => Response.json({ candles: [], requested: 1, counted: null });
  constituentRows = [row('XOM')];
  const expected: Array<[string, string, number]> = [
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

test('a breadth screen fails on a list TradingView cut short or left empty', async () => {
  // Russell 3000 is two lists; an empty Russell 2000 half must not chart the Russell 1000 alone.
  requests.length = 0;
  scannerResponse = (body) =>
    scanPayload(symbolsetOf(body) === 'SYML:TVC;RUI' ? [row('AAPL'), row('MSFT')] : []);
  lakeResponse = () => new Response('{}', { status: 503 });
  const emptyHalf = await GET(new Request('https://app.test/api/breadth?symbol=R3FI'));
  assert.equal(emptyHalf.status, 503);
  assert.deepEqual(await emptyHalf.json(), {
    error: { code: 'UNAVAILABLE', message: 'R3FI constituents are unavailable right now.' },
  });
  assert.deepEqual(
    scanRequests().map(({ body }) => symbolsetOf(body)),
    ['SYML:TVC;RUI', 'SYML:TVC;RUT'],
  );
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=russell3000');
  assert.equal('symbols' in (lakeRequests()[0]?.body ?? {}), false);

  // More matches than rows returned means the list is incomplete.
  requests.length = 0;
  scannerResponse = () => scanPayload([row('AAPL'), row('MSFT')], 5_000);
  lakeResponse = () => Response.json({ candles: [], requested: 4_800, counted: null });
  const cutShort = await GET(new Request('https://app.test/api/breadth?symbol=MMFI'));
  assert.equal(cutShort.status, 200);
  assert.equal(cutShort.headers.get('x-breadth-constituents'), '4800');
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=us-stocks');
  assert.equal('symbols' in (lakeRequests()[0]?.body ?? {}), false);
  scannerResponse = answerEveryScan;
});

test('the Russell and all-stocks families screen their own lists', async () => {
  const scanRows: Record<string, unknown[]> = {
    'SYML:TVC;RUI': [row('AAPL'), row('BRK.B')],
    'SYML:TVC;RUT': [row('SMCI'), row('BRK.B')],
  };
  scannerResponse = (body) => scanPayload(scanRows[symbolsetOf(body) ?? 'america'] ?? []);
  lakeResponse = () => Response.json({ candles: [], requested: 1, counted: null });

  const expected: Array<[string, string[], string, string[]]> = [
    ['R1FI', ['SYML:TVC;RUI'], 'russell1000', ['AAPL', 'BRK-B']],
    ['R2FI', ['SYML:TVC;RUT'], 'russell2000', ['SMCI', 'BRK-B']],
    // The union of both lists, each name once.
    ['R3FI', ['SYML:TVC;RUI', 'SYML:TVC;RUT'], 'russell3000', ['AAPL', 'BRK-B', 'SMCI']],
  ];
  for (const [ticker, symbolsets, universe, symbols] of expected) {
    requests.length = 0;
    const response = await GET(new Request(`https://app.test/api/breadth?symbol=${ticker}`));
    assert.equal(response.status, 200, ticker);
    assert.deepEqual(
      scanRequests().map(({ body }) => [body.symbols, body.filter, body.range]),
      symbolsets.map((symbolset) => [{ symbolset: [symbolset] }, [], [0, 8_000]]),
      ticker,
    );
    assert.equal(lakeRequests()[0]?.url, `https://lake.example.test/breadth?universe=${universe}`);
    assert.deepEqual(lakeRequests()[0]?.body.symbols, symbols, ticker);
  }

  requests.length = 0;
  scanRows.america = [row('AAPL'), row('KO')];
  const allStocks = await GET(new Request('https://app.test/api/breadth?symbol=MMTH'));
  assert.equal(allStocks.status, 200);
  const [screen, ...otherScreens] = scanRequests();
  assert.equal(otherScreens.length, 0);
  assert.deepEqual(screen?.body, {
    markets: ['america'],
    filter: [
      { left: 'type', operation: 'equal', right: 'stock' },
      { left: 'typespecs', operation: 'has', right: ['common'] },
      { left: 'exchange', operation: 'in_range', right: ['NYSE', 'NASDAQ', 'AMEX'] },
      { left: 'is_primary', operation: 'equal', right: true },
      { left: 'close', operation: 'greater', right: 2 },
    ],
    options: { lang: 'en' },
    columns: ['name', 'description', 'market_cap_basic', 'exchange'],
    sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
    range: [0, 8_000],
  });
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=us-stocks');
  assert.deepEqual(lakeRequests()[0]?.body.symbols, ['AAPL', 'KO']);
  scannerResponse = answerEveryScan;
});

test('the backtester keeps its own lists, body and 4,000-row page', async () => {
  requests.length = 0;
  // A page TradingView cut short is served as before: the backtester runs on what it gets.
  scannerResponse = () => scanPayload([row('AAPL')], 2_600);
  const russell3000 = await screenUniverse({ index: 'russell3000', cap: null });
  assert.deepEqual(
    russell3000.map(({ symbol }) => symbol),
    ['AAPL'],
  );
  const nasdaq = await screenUniverse({ index: 'nasdaq', cap: { operator: 'gt', value: 1e9 } });
  assert.equal(nasdaq.length, 1);
  assert.deepEqual(
    scanRequests().map(({ body }) => body),
    [
      {
        symbols: { symbolset: ['SYML:TVC;RUA'] },
        filter: [],
        options: { lang: 'en' },
        columns: ['name', 'description', 'market_cap_basic', 'exchange'],
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 4_000],
      },
      {
        markets: ['america'],
        filter: [
          { left: 'type', operation: 'equal', right: 'stock' },
          { left: 'exchange', operation: 'equal', right: 'NASDAQ' },
          { left: 'market_cap_basic', operation: 'greater', right: 1e9 },
        ],
        options: { lang: 'en' },
        columns: ['name', 'description', 'market_cap_basic', 'exchange'],
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 4_000],
      },
    ],
  );
  scannerResponse = answerEveryScan;
});

const ISHARES_FILE_URL = (id: number, slug: string) =>
  `https://www.ishares.com/us/products/${id}/${slug}/latest-holdings.csv`;
const BLACKROCK_DOCUMENT_URL = (id: number) =>
  'https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document' +
  '?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US' +
  `&userType=individual&component=holdings&portfolioId=${id}`;
const quoted = (fields: string[]) => fields.map((field) => `"${field}"`).join(',');
/** An iShares holdings file: eight key/value lines, a blank line, the header, then rows. */
const holdingsFile = (fund: string, header: string, rows: string[]) =>
  [
    fund,
    'Fund Holdings as of,"Sep 24, 2026"',
    'Inception Date,"May 22, 2000"',
    'Shares Outstanding,"123,400,000.00"',
    'Stock,"-"',
    'Bond,"-"',
    'Cash,"-"',
    'Other,"-"',
    '',
    header,
    ...rows,
    '',
    '',
  ].join('\n');
const CORE_HEADER =
  'Ticker,Name,Type,Sector,Asset Class,Market Value,Notional Value,Quantity,Price,Location,' +
  'Exchange,Currency,FX Rate,Market Currency,Accrual Date,Market Weight,Notional Weight';
const coreRow = (ticker: string, type: string, assetClass: string, name = ticker) =>
  quoted([
    ticker,
    name,
    type,
    'Industrials',
    assetClass,
    '1,631,124,894.32',
    '1,631,124,894.32',
    '12,345.00',
    '132.12',
    'United States',
    'New York Stock Exchange Inc.',
    'USD',
    '1.00',
    'USD',
    '-',
    '0.25',
    '0.25',
  ]);
// OEF's file has no Type column and puts Weight (%) before Notional Value.
const OEF_HEADER =
  'Ticker,Name,Sector,Asset Class,Market Value,Weight (%),Notional Value,Quantity,Price,' +
  'Location,Exchange,Currency,FX Rate,Market Currency,Accrual Date';
const oefRow = (ticker: string, assetClass: string) =>
  quoted([
    ticker,
    ticker,
    'Information Technology',
    assetClass,
    '1,000.00',
    '1.00',
    '1,000.00',
    '1.00',
    '1.00',
    'United States',
    'NASDAQ',
    'USD',
    '1.00',
    'USD',
    '-',
  ]);
const tickers = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(3, '0')}`);
const holdingsRequests = () =>
  requests.filter(({ url }) => /^https:\/\/www\.(ishares|blackrock)\.com\//.test(url));

test('the S&P 400 family reads the equity holdings of the iShares ETF that replicates it', async () => {
  requests.length = 0;
  const members = tickers('M', 358);
  holdingsResponse = () =>
    new Response(
      holdingsFile('iShares Core S&P Mid-Cap ETF', CORE_HEADER, [
        // A class share is spelled with a space, and a quoted name may hold a comma.
        coreRow('MOG A', 'EQUITY', 'Equity', 'MOOG INC, CLASS A'),
        ...members.map((ticker) => coreRow(ticker, 'EQUITY', 'Equity')),
        // A name held only through a swap is still a member; a swap on a held name is a repeat.
        coreRow('FG', 'SWAP', 'Equity'),
        coreRow('M000', 'SWAP', 'Equity'),
        coreRow('-', 'WARRANT', 'Equity'),
        coreRow('OMWT', 'WARRANT', 'Equity'),
        coreRow('FAZ6', 'INDEX', 'Futures'),
        coreRow('XTSLA', 'STIF', 'Money Market'),
        coreRow('USD', 'CASH', 'Cash'),
        coreRow('UBFUT', 'COLLATERAL', 'Cash Collateral and Margins'),
      ]),
      { headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );
  lakeResponse = () => Response.json({ candles: [], requested: 360, counted: null });

  const response = await GET(new Request('https://app.test/api/breadth?symbol=S4FI&interval=1d'));
  assert.equal(response.status, 200);
  assert.equal(scanRequests().length, 0);
  assert.deepEqual(
    holdingsRequests().map(({ url }) => url),
    [ISHARES_FILE_URL(239763, 'ishares-core-sp-midcap-etf')],
  );
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=sp400');
  assert.deepEqual(lakeRequests()[0]?.body.symbols, ['MOG-A', ...members, 'FG']);
  holdingsResponse = holdingsNotFound;
});

test('an HTML page answered as the holdings file falls through to the BlackRock document', async () => {
  requests.length = 0;
  const members = tickers('H', 89);
  holdingsResponse = (url) =>
    url.startsWith('https://www.ishares.com/')
      ? new Response('<!DOCTYPE html><html><body>iShares S&P 100 ETF</body></html>', {
          headers: { 'content-type': 'text/csv;charset=UTF-8' },
        })
      : new Response(
          holdingsFile('iShares S&P 100 ETF', OEF_HEADER, [
            oefRow('BRK B', 'Equity'),
            ...members.map((ticker) => oefRow(ticker, 'Equity')),
            oefRow('ESZ6', 'Futures'),
            oefRow('USD', 'Cash'),
          ]),
          { headers: { 'content-type': 'text/csv' } },
        );
  lakeResponse = () => Response.json({ candles: [], requested: 90, counted: null });

  const response = await GET(new Request('https://app.test/api/breadth?symbol=S1TW&interval=1d'));
  assert.equal(response.status, 200);
  assert.deepEqual(
    holdingsRequests().map(({ url }) => url),
    [ISHARES_FILE_URL(239723, 'ishares-sp-100-etf'), BLACKROCK_DOCUMENT_URL(239723)],
  );
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=sp100');
  assert.deepEqual(lakeRequests()[0]?.body.symbols, ['BRK-B', ...members]);
  assert.equal(lakeRequests()[0]?.body.period, 20);
  holdingsResponse = holdingsNotFound;
});

test('a holdings file with fewer members than the index floor is not a constituent list', async () => {
  requests.length = 0;
  // 539 names: one short of the S&P 600 floor, from both sources.
  holdingsResponse = () =>
    new Response(
      holdingsFile(
        'iShares Core S&P Small-Cap ETF',
        CORE_HEADER,
        tickers('S', 539).map((ticker) => coreRow(ticker, 'EQUITY', 'Equity')),
      ),
    );
  lakeResponse = () => new Response('{}', { status: 503 });

  const response = await GET(new Request('https://app.test/api/breadth?symbol=S6TH&interval=1d'));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: 'UNAVAILABLE', message: 'S6TH constituents are unavailable right now.' },
  });
  assert.deepEqual(
    holdingsRequests().map(({ url }) => url),
    [ISHARES_FILE_URL(239774, 'ishares-core-sp-smallcap-etf'), BLACKROCK_DOCUMENT_URL(239774)],
  );
  // The lake is still asked, for the list it stored.
  assert.equal(lakeRequests()[0]?.url, 'https://lake.example.test/breadth?universe=sp600');
  assert.equal('symbols' in (lakeRequests()[0]?.body ?? {}), false);
  holdingsResponse = holdingsNotFound;
});
