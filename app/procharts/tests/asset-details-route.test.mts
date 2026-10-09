import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import type { AssetDetails } from '../lib/assetDetails.ts';

const NEXT_SERVER_STUB = `data:text/javascript,${encodeURIComponent(
  'export const NextResponse = { json: (body, init) => Response.json(body, init) };',
)}`;

/** Every key the route reads or writes through Redis, when a test turns REDIS_URL on. */
const redisStore = new Map<string, string>();
(globalThis as { assetDetailsRedisStore?: Map<string, string> }).assetDetailsRedisStore =
  redisStore;
const REDIS_STUB = `data:text/javascript,${encodeURIComponent(`
export const createClient = () => {
  const store = globalThis.assetDetailsRedisStore;
  return {
    isReady: false,
    on() { return this; },
    async connect() { this.isReady = true; return this; },
    destroy() {},
    async get(key) { return store.get(key) ?? null; },
    async set(key, value) { store.set(key, value); return 'OK'; },
  };
};`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,' };
    }
    if (specifier === 'next/server') {
      return { shortCircuit: true, url: NEXT_SERVER_STUB };
    }
    if (specifier === 'redis') {
      return { shortCircuit: true, url: REDIS_STUB };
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
const originalFinnhubApiKey = process.env.FINNHUB_API_KEY;
const originalRedisUrl = process.env.REDIS_URL;
const originalScannerUrl = process.env.SCANNER_URL;

process.env.FINNHUB_API_KEY = 'test-token';
// Read at module scope by lib/symbol-directory-service, so it must be set before the route imports.
process.env.SCANNER_URL = 'http://scanner.test';
delete process.env.REDIS_URL;

/** TradingView's `nav_total_return.*` as the scanner relays it, including cells to be rejected. */
const SOXX_NAV_TOTAL_RETURN = {
  '1M': 8.95,
  '3M': -3.03,
  YTD: 90.49,
  '1Y': 114.1,
  '3Y': 276.34,
  '5Y': 'n/a',
  '10Y': 300,
};

const FUND_CLASSIFICATION = { sector: 'Miscellaneous', industry: 'Investment Trusts/Mutual Funds' };
const ETF_TYPE = { instrumentType: 'fund', typespecs: ['etf'] };
const COMMON_STOCK_TYPE = { instrumentType: 'stock', typespecs: ['common'] };

/** What the scanner's `/symbols/classification` returns, keyed by symbol. */
const classificationBySymbol = new Map<
  string,
  {
    instrumentType?: unknown;
    typespecs?: unknown;
    sector: string | null;
    industry: string | null;
    navTotalReturn?: unknown;
  }
>([
  ['YHCCY', { ...COMMON_STOCK_TYPE, sector: 'Electronic Technology', industry: 'Semiconductors' }],
  ['YHPART', { ...COMMON_STOCK_TYPE, sector: 'Finance', industry: null }],
  ['YHBLANK', { ...COMMON_STOCK_TYPE, sector: null, industry: null }],
  // A stock row never carries NAV data in practice; it is here to prove the route ignores it.
  [
    'YHSTOCK',
    {
      ...COMMON_STOCK_TYPE,
      sector: 'Technology Services',
      industry: 'Packaged Software',
      navTotalReturn: { '1M': 1 },
    },
  ],
  ['YHETF', { ...ETF_TYPE, ...FUND_CLASSIFICATION, navTotalReturn: SOXX_NAV_TOTAL_RETURN }],
  [
    'YHETFNONAV',
    {
      ...ETF_TYPE,
      ...FUND_CLASSIFICATION,
      navTotalReturn: { '1M': null, '3M': null, YTD: null, '1Y': null, '3Y': null, '5Y': null },
    },
  ],
  [
    'YHNAVONLY',
    { ...ETF_TYPE, sector: null, industry: null, navTotalReturn: SOXX_NAV_TOTAL_RETURN },
  ],
  // Yahoo calls CHIP `EQUITY`; TradingView lists it as a fund with the `etf` typespec.
  ['YHCHIP', { ...ETF_TYPE, ...FUND_CLASSIFICATION, navTotalReturn: SOXX_NAV_TOTAL_RETURN }],
  // Yahoo calls MRWAS `MUTUALFUND`; TradingView lists it as a common stock.
  [
    'YHMRWAS',
    { ...COMMON_STOCK_TYPE, ...FUND_CLASSIFICATION, navTotalReturn: SOXX_NAV_TOTAL_RETURN },
  ],
  // A closed-end fund is a TradingView `fund` that still gets the stock block and no Total view.
  [
    'YHCEF',
    {
      instrumentType: 'fund',
      typespecs: ['closedend'],
      ...FUND_CLASSIFICATION,
      navTotalReturn: SOXX_NAV_TOTAL_RETURN,
    },
  ],
  // What a scanner deployed before `instrumentType` existed returns: no type, so Yahoo decides.
  ['YHOLDROW', { ...FUND_CLASSIFICATION, navTotalReturn: SOXX_NAV_TOTAL_RETURN }],
  [
    'YHMALFORMED',
    { instrumentType: '', typespecs: ['etf', '', 3, null], sector: '', industry: null },
  ],
  ['YHSPECSTEXT', { instrumentType: 'fund', typespecs: 'etf', ...FUND_CLASSIFICATION }],
  // A depositary receipt: TradingView types it `dr` and writes no typespecs at all.
  ['YHDR', { instrumentType: 'dr', typespecs: [], sector: 'Finance', industry: null }],
  ['YHCACHE', { ...COMMON_STOCK_TYPE, sector: null, industry: null }],
  // Migration 041 leaves the column NULL until the first v2 identity pass writes the row.
  [
    'YHUNWRITTEN',
    {
      instrumentType: 'fund',
      typespecs: null,
      ...FUND_CLASSIFICATION,
      navTotalReturn: SOXX_NAV_TOTAL_RETURN,
    },
  ],
]);

/**
 * Daily bars (exchange date, open, close) for the symbols that exercise the performance tiles.
 * Against the last close of 200: 1W anchors at 200, 1M at 160, 3M on the Friday before its Saturday
 * target at 100, 6M and YTD at 80, 1Y and the since-inception 3Y/5Y at 50.
 */
const PERFORMANCE_BARS: readonly [string, number, number][] = [
  ['2025-09-25', 50, 50],
  ['2026-01-02', 80, 80],
  ['2026-06-26', 100, 100],
  ['2026-08-26', 160, 160],
  ['2026-09-18', 200, 200],
  ['2026-09-25', 190, 200],
];

const instrumentTypeBySymbol = new Map<string, string>([
  ['YHSTOCK', 'EQUITY'],
  ['YHCACHE', 'EQUITY'],
  ['YHETF', 'ETF'],
  ['YHETFNONAV', 'ETF'],
  ['YHNAVONLY', 'MUTUALFUND'],
  ['YHCHIP', 'EQUITY'],
  ['YHMRWAS', 'MUTUALFUND'],
  ['YHCEF', 'EQUITY'],
  ['YHOLDROW', 'ETF'],
  // Not in the directory at all.
  ['YHMISSETF', 'ETF'],
  // The scanner answers 503 for this one.
  ['YHDOWNETF', 'ETF'],
  ['YHSPECSTEXT', 'ETF'],
  ['YHUNWRITTEN', 'ETF'],
  ['YHQUOTELATER', 'EQUITY'],
  ['YHQUOTESAME', 'EQUITY'],
  // The scanner answers 503 for this one too; its test turns Redis on.
  ['YHBLIPETF', 'ETF'],
  // The scanner answers 400 for this one.
  ['YHREJECTED', 'ETF'],
  // The scanner fetch rejects for these two: a refused connection and a timeout.
  ['YHREFUSEDETF', 'ETF'],
  ['YHTIMEOUTETF', 'ETF'],
]);

/**
 * Yahoo's `regularMarketPrice` / `regularMarketTime` (seconds) for the symbols that test the last
 * price path. Every other daily payload quotes 200, the last close, with no time, so the price never
 * moves the tiles there.
 */
const QUOTE_PRICE = 210;
const quoteBySymbol = new Map<string, { regularMarketPrice: number; regularMarketTime: number }>([
  // Mon 2026-09-28 15:00 in New York: a session after the last bar's Friday.
  [
    'YHQUOTELATER',
    {
      regularMarketPrice: QUOTE_PRICE,
      regularMarketTime: Date.parse('2026-09-28T19:00:00Z') / 1000,
    },
  ],
  // Fri 2026-09-25 16:00 in New York: the last bar's own session.
  [
    'YHQUOTESAME',
    {
      regularMarketPrice: QUOTE_PRICE,
      regularMarketTime: Date.parse('2026-09-25T20:00:00Z') / 1000,
    },
  ],
]);

/** Every Yahoo chart URL requested, so tests can check the range and that it is fetched once. */
const yahooRequests: URL[] = [];

const marketCurrencyBySymbol = new Map<string, string | null>([
  ['SKHY', 'USD'],
  ['YHCCY', 'GBp'],
  ['YHEMPTY', 'USD'],
  ['YHNOCUR', null],
  ['YHPART', 'USD'],
  ['YHBLANK', 'USD'],
  ['YHDOWN', 'USD'],
]);

/**
 * What Finnhub echoes as the profile ticker and metric symbol, when it is not the request itself.
 * Finnhub answers a class share's dash and dot forms identically and always echoes the dot form;
 * for some issuers it resolves either form to a sibling class (BRK-B -> BRK.A, measured 2026-09-27).
 */
const finnhubTickerBySymbol = new Map<string, string>([
  ['BF-B', 'BF.B'],
  ['BRK-B', 'BRK.A'],
]);

const profileCurrencyBySymbol = new Map<string, string>([
  ['SKHY', 'KRW'],
  ['YHCCY', 'GBp'],
  ['YHEMPTY', 'USD'],
  ['YHFAIL', 'KRW'],
  ['YHNOCUR', 'KRW'],
]);

const yahooDailyPayload = (
  instrumentType: string,
  quote: { regularMarketPrice: number; regularMarketTime?: number } = { regularMarketPrice: 200 },
) => ({
  chart: {
    error: null,
    result: [
      {
        indicators: {
          quote: [
            {
              close: PERFORMANCE_BARS.map(([, , close]) => close),
              high: PERFORMANCE_BARS.map(([, , close]) => close),
              low: PERFORMANCE_BARS.map(([, open]) => open),
              open: PERFORMANCE_BARS.map(([, open]) => open),
              volume: PERFORMANCE_BARS.map(() => 1_000),
            },
          ],
        },
        meta: {
          currency: 'USD',
          exchangeTimezoneName: 'America/New_York',
          instrumentType,
          ...quote,
        },
        timestamp: PERFORMANCE_BARS.map(([date]) => Date.parse(`${date}T13:30:00Z`) / 1000),
      },
    ],
  },
});

const yahooChartPayload = (currency: string | null) => ({
  chart: {
    error: null,
    result: [
      {
        indicators: {
          quote: [
            {
              close: [164.58],
              high: [166],
              low: [162],
              open: [163],
              volume: [123_456],
            },
          ],
        },
        meta: {
          ...(currency === null ? {} : { currency }),
          regularMarketPrice: 164.58,
        },
        timestamp: [1_725_000_000],
      },
    ],
  },
});

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (url.hostname === 'finnhub.io' && url.pathname.endsWith('/stock/profile2')) {
    const symbol = url.searchParams.get('symbol') ?? '';
    return Response.json({
      currency: profileCurrencyBySymbol.get(symbol) ?? 'USD',
      marketCapitalization: 120_000,
      name: 'Finnhub listing',
      shareOutstanding: 700,
      ticker: finnhubTickerBySymbol.get(symbol) ?? symbol,
    });
  }

  if (url.hostname === 'finnhub.io' && url.pathname.endsWith('/stock/metric')) {
    const symbol = url.searchParams.get('symbol') ?? '';
    return Response.json({
      symbol: finnhubTickerBySymbol.get(symbol) ?? symbol,
      metric: {
        beta: 1.2,
        dividendYieldIndicatedAnnual: 1.5,
        epsTTM: 8.4,
        peTTM: 19.6,
      },
    });
  }

  if (url.hostname === 'scanner.test' && url.pathname === '/symbols/classification') {
    const requested = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
    if (['YHDOWN', 'YHDOWNETF', 'YHBLIPETF'].some((symbol) => requested.includes(symbol))) {
      return Response.json({ error: 'The scanner is temporarily unavailable.' }, { status: 503 });
    }
    if (requested.includes('YHREJECTED')) {
      return Response.json({ error: 'symbols contains an invalid ticker.' }, { status: 400 });
    }
    return Response.json({
      results: requested
        .filter((symbol) => classificationBySymbol.has(symbol))
        .map((symbol) => ({ symbol, ...classificationBySymbol.get(symbol) })),
    });
  }

  if (url.pathname.includes('/v8/finance/chart/')) {
    yahooRequests.push(url);
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
    const instrumentType = instrumentTypeBySymbol.get(symbol);
    if (instrumentType) {
      return Response.json(yahooDailyPayload(instrumentType, quoteBySymbol.get(symbol)));
    }
    if (symbol === 'YHFAIL') {
      return Response.json({ error: 'provider unavailable' }, { status: 503 });
    }
    const currency = marketCurrencyBySymbol.has(symbol)
      ? (marketCurrencyBySymbol.get(symbol) ?? null)
      : 'USD';
    if (symbol === 'YHEMPTY') {
      return Response.json({
        chart: {
          error: null,
          result: [{ meta: { currency, regularMarketPrice: 164.58 } }],
        },
      });
    }
    return Response.json(yahooChartPayload(currency));
  }

  throw new Error(`Unexpected request: ${url}`);
}) as typeof globalThis.fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalFinnhubApiKey === undefined) delete process.env.FINNHUB_API_KEY;
  else process.env.FINNHUB_API_KEY = originalFinnhubApiKey;
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
  if (originalScannerUrl === undefined) delete process.env.SCANNER_URL;
  else process.env.SCANNER_URL = originalScannerUrl;
});

const { GET } = await import('../app/api/asset-details/route.ts');

const loadStockDetails = (symbol: string) =>
  GET(
    new Request(
      `https://app.example.test/api/asset-details?venue=stocks&symbol=${symbol}&base=${symbol}`,
    ),
  );

test('Yahoo USD identity overrides mismatched Finnhub KRW metadata', async () => {
  const response = await loadStockDetails('SKHY');
  const body = (await response.json()) as {
    details: { currency: string; fields: Record<string, unknown> };
  };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'USD');
  assert.deepEqual(body.details.fields, {});
});

test('Yahoo market currency reaches the asset-details response unchanged', async () => {
  const response = await loadStockDetails('YHCCY');
  const body = (await response.json()) as {
    details: { currency: string; fields: Record<string, unknown> };
  };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'GBp');
  assert.equal(body.details.fields.peRatioTtm, 19.6);
});

test('valid Yahoo identity metadata does not require a recent candle', async () => {
  const response = await loadStockDetails('YHEMPTY');
  const body = (await response.json()) as {
    details: { currency: string; fields: Record<string, unknown> };
  };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'USD');
  assert.equal(body.details.fields.peRatioTtm, 19.6);
});

test('a Yahoo outage fails closed instead of returning Finnhub listing metadata', async () => {
  const response = await loadStockDetails('YHFAIL');

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: { code: 'UNAVAILABLE', message: 'Failed to load asset details.' },
  });
});

test('missing Yahoo currency fails closed instead of trusting Finnhub currency', async () => {
  const response = await loadStockDetails('YHNOCUR');

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: { code: 'UNAVAILABLE', message: 'Failed to load asset details.' },
  });
});

test('a Yahoo dash-class symbol returns the fundamentals Finnhub echoes in dot form', async () => {
  const seen: URL[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new URL(input instanceof Request ? input.url : String(input)));
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;

  try {
    const response = await loadStockDetails('BF-B');
    const body = (await response.json()) as {
      details: { currency: string; fields: Record<string, unknown>; symbol: string };
    };

    assert.equal(response.status, 200);
    assert.equal(body.details.symbol, 'BF-B');
    assert.equal(body.details.currency, 'USD');
    assert.equal(body.details.fields.peRatioTtm, 19.6);
    assert.equal(body.details.fields.marketCap, 120_000_000_000);
    // Yahoo only knows the dash form, and Finnhub takes it as readily as the dot form.
    assert.deepEqual(
      seen
        .filter((url) => url.hostname === 'finnhub.io')
        .map((url) => url.searchParams.get('symbol')),
      ['BF-B', 'BF-B'],
    );
    assert.ok(seen.some((url) => url.pathname.endsWith('/v8/finance/chart/BF-B')));
  } finally {
    globalThis.fetch = inner;
  }
});

test('a dash-class symbol Finnhub resolves to a sibling class keeps no fundamentals', async () => {
  // Accepting the dash must not let Class A figures render on the Class B chart.
  const response = await loadStockDetails('BRK-B');
  const body = (await response.json()) as {
    details: { currency: string; fields: Record<string, unknown> };
  };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'USD');
  assert.deepEqual(body.details.fields, {});
});

test('a symbol starting with a separator is still rejected', async () => {
  for (const symbol of ['-B', '.B']) {
    const response = await loadStockDetails(symbol);

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: { code: 'INVALID_INPUT', message: 'Invalid asset details request.' },
    });
  }
});

/** Built the way the chart builds it, so CJK arrives percent-encoded. */
const loadDetails = (venue: string, symbol: string, base: string) =>
  GET(
    new Request(
      `https://app.example.test/api/asset-details?${new URLSearchParams({ base, symbol, venue })}`,
    ),
  );

test('a Binance CJK spot pair asks CoinGecko for its CJK symbol', async () => {
  // CoinGecko lists 币安人生 under that symbol (id `bianrensheng`, the only coin with it, measured
  // 2026-09-27); `.toLowerCase()` leaves it unchanged.
  const requestedSymbols: (string | null)[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'api.coingecko.com') {
      requestedSymbols.push(url.searchParams.get('symbols'));
      return Response.json(
        url.searchParams.get('symbols') === '币安人生'
          ? [
              {
                circulating_supply: 1_000_000_000,
                current_price: 0.493158,
                id: 'bianrensheng',
                market_cap: 493_154_476,
                symbol: '币安人生',
                total_volume: 2_170_389,
              },
            ]
          : [],
      );
    }
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;

  try {
    const response = await loadDetails('binance-spot', '币安人生USDT', '币安人生');
    const body = (await response.json()) as {
      details: { base: string; fields: Record<string, unknown>; symbol: string };
    };

    assert.equal(response.status, 200);
    assert.deepEqual(requestedSymbols, ['币安人生']);
    assert.equal(body.details.symbol, '币安人生USDT');
    assert.equal(body.details.base, '币安人生');
    assert.equal(body.details.fields.marketCap, 493_154_476);
    assert.equal(body.details.fields.circulatingSupply, 1_000_000_000);
  } finally {
    globalThis.fetch = inner;
  }
});

test('a Binance CJK perpetual round-trips to fapi and finds its own contract', async () => {
  const fapiRequests: URL[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'fapi.binance.com') return inner(input as never, init as never);

    fapiRequests.push(url);
    if (url.pathname === '/fapi/v1/exchangeInfo') {
      return Response.json({
        symbols: [
          // Listed first, so a lookup that ignored the symbol would pick this tick size.
          {
            contractType: 'PERPETUAL',
            filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }],
            marginAsset: 'USDT',
            symbol: 'BTCUSDT',
          },
          {
            contractType: 'PERPETUAL',
            filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.0000100' }],
            marginAsset: 'USDT',
            symbol: '牛来USDT',
          },
        ],
      });
    }
    // fapi answers an unknown symbol with -1121, so only the upper-cased form gets data.
    if (url.searchParams.get('symbol') !== '牛来USDT') {
      return Response.json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 });
    }
    if (url.pathname === '/fapi/v1/ticker/24hr') {
      return Response.json({
        highPrice: '0.1139570',
        lastPrice: '0.1058300',
        lowPrice: '0.1022120',
        priceChange: '0.0011500',
        priceChangePercent: '1.099',
        quoteVolume: '50022394.73987',
        symbol: '牛来USDT',
        volume: '472664000',
      });
    }
    if (url.pathname === '/fapi/v1/premiumIndex') {
      return Response.json({
        lastFundingRate: '0.00005398',
        markPrice: '0.10581000',
        nextFundingTime: 1_790_553_600_000,
        symbol: '牛来USDT',
      });
    }
    if (url.pathname === '/fapi/v1/openInterest') {
      return Response.json({ openInterest: '318086449', symbol: '牛来USDT' });
    }
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof globalThis.fetch;

  try {
    // Lower-case ASCII suffix: `.toUpperCase()` folds it and leaves the CJK part as it is.
    const response = await loadDetails('binance-futures', '牛来usdt', '牛来');
    const body = (await response.json()) as {
      details: {
        fields: Record<string, unknown>;
        quote?: { last: number };
        symbol: string;
      };
    };

    assert.equal(response.status, 200);
    assert.equal(body.details.symbol, '牛来USDT');
    assert.equal(body.details.fields.tickSize, 0.00001);
    assert.equal(body.details.fields.settlementAsset, 'USDT');
    assert.equal(body.details.fields.openInterest, 318_086_449 * 0.10581);
    assert.equal(body.details.quote?.last, 0.10583);
    const symbolRequests = fapiRequests.filter((url) => url.pathname !== '/fapi/v1/exchangeInfo');
    assert.equal(symbolRequests.length, 3);
    for (const url of symbolRequests) {
      assert.equal(url.search, '?symbol=%E7%89%9B%E6%9D%A5USDT');
    }
  } finally {
    globalThis.fetch = inner;
  }
});

test('letters that are not caseless, emoji, spaces and over-long symbols are still rejected', async () => {
  const rejected = [
    // A lower-case letter with no upper case: `.toUpperCase()` could not fold it.
    ['ĸUSDT', 'ĸ'],
    ['ÉUSDT', 'É'],
    ['🚀USDT', '🚀'],
    ['币安 人生USDT', '币安 人生'],
    ['币安/人生USDT', '币安/人生'],
    // 31 code points: the cap counts characters, not UTF-16 units or bytes.
    ['币'.repeat(31), '币'],
  ];
  for (const [symbol, base] of rejected) {
    const response = await loadDetails('binance-spot', symbol, base);

    assert.equal(response.status, 400, symbol);
  }
});

test('a Binance COIN-M perpetual reaches dapi and is valued in USD, settled in BTC', async () => {
  // Shapes as dapi.binance.com returned them on 2026-09-28: ticker/24hr and premiumIndex answer
  // `?symbol=` with a one-element array, openInterest with an object.
  const dapiRequests: URL[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'dapi.binance.com') return inner(input as never, init as never);

    dapiRequests.push(url);
    if (url.pathname === '/dapi/v1/exchangeInfo') {
      return Response.json({
        symbols: [
          {
            baseAsset: 'BTC',
            contractSize: 100,
            contractType: 'PERPETUAL',
            deliveryDate: 4_133_404_800_000,
            filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }],
            marginAsset: 'BTC',
            quoteAsset: 'USD',
            symbol: 'BTCUSD_PERP',
          },
        ],
      });
    }
    if (url.searchParams.get('symbol') !== 'BTCUSD_PERP') {
      return Response.json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 });
    }
    if (url.pathname === '/dapi/v1/ticker/24hr') {
      return Response.json([
        {
          baseVolume: '7777.9',
          highPrice: '85106.4',
          lastPrice: '83258.7',
          lowPrice: '83150.0',
          priceChange: '-1116.7',
          priceChangePercent: '-1.323',
          symbol: 'BTCUSD_PERP',
          volume: '6563241',
        },
      ]);
    }
    if (url.pathname === '/dapi/v1/premiumIndex') {
      return Response.json([
        {
          lastFundingRate: '-0.00000387',
          markPrice: '83260.41731791',
          nextFundingTime: 1_790_582_400_000,
          symbol: 'BTCUSD_PERP',
        },
      ]);
    }
    if (url.pathname === '/dapi/v1/openInterest') {
      return Response.json({ openInterest: '12181440', symbol: 'BTCUSD_PERP' });
    }
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof globalThis.fetch;

  try {
    const response = await loadDetails('binance-coinm', 'BTCUSD_PERP', 'BTC');
    const body = (await response.json()) as {
      details: {
        currency: string;
        fields: Record<string, unknown>;
        priceCurrency?: string;
        quote?: { last: number };
        symbol: string;
      };
    };

    assert.equal(response.status, 200);
    assert.equal(body.details.symbol, 'BTCUSD_PERP');
    assert.equal(body.details.currency, 'USD');
    assert.equal(body.details.priceCurrency, 'USD');
    assert.equal(body.details.fields.contractSize, '100 USD');
    assert.equal(body.details.fields.settlementAsset, 'BTC');
    assert.equal(body.details.fields.fundingRate, -0.00000387 * 100);
    assert.equal(body.details.fields.nextFundingTime, 1_790_582_400_000);
    // Open interest is contracts times the 100 USD contract size, volume is BTC times the mark
    // price that only the unwrapped premiumIndex array supplies.
    assert.equal(body.details.fields.openInterest, 12_181_440 * 100);
    assert.equal(body.details.fields.volume24h, 7777.9 * 83_260.41731791);
    assert.equal(body.details.quote?.last, 83_258.7);
    const symbolRequests = dapiRequests.filter((url) => url.pathname !== '/dapi/v1/exchangeInfo');
    assert.deepEqual(symbolRequests.map((url) => url.pathname).sort(), [
      '/dapi/v1/openInterest',
      '/dapi/v1/premiumIndex',
      '/dapi/v1/ticker/24hr',
    ]);
    for (const url of symbolRequests) {
      assert.equal(url.search, '?symbol=BTCUSD_PERP');
    }
  } finally {
    globalThis.fetch = inner;
  }
});

test('a symbol starting with an underscore is still rejected', async () => {
  for (const symbol of ['_PERP', '_B']) {
    const response = await loadDetails('binance-coinm', symbol, 'BTC');

    assert.equal(response.status, 400, symbol);
    assert.deepEqual(await response.json(), {
      error: { code: 'INVALID_INPUT', message: 'Invalid asset details request.' },
    });
  }
});

test('sector and industry ride the details response, outside the key-stats map', async () => {
  const response = await loadStockDetails('YHCCY');
  const body = (await response.json()) as {
    details: {
      classification?: { sector: string | null; industry: string | null };
      fields: Record<string, unknown>;
    };
  };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.classification, {
    sector: 'Electronic Technology',
    industry: 'Semiconductors',
  });
  // `fields` renders as the key-stats table; classification belongs on the identity line, so it
  // must not leak into that map.
  assert.equal('sector' in body.details.fields, false);
  assert.equal('industry' in body.details.fields, false);
});

test('a half-classified symbol keeps the half it has', async () => {
  const response = await loadStockDetails('YHPART');
  const body = (await response.json()) as {
    details: { classification?: { sector: string | null; industry: string | null } };
  };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.classification, { sector: 'Finance', industry: null });
});

test('a row with neither field is absent rather than a pair of nulls', async () => {
  // The panel treats "no classification" and "unknown symbol" identically, so an empty row must not
  // arrive looking like a successful lookup.
  const response = await loadStockDetails('YHBLANK');
  const body = (await response.json()) as { details: { classification?: unknown } };

  assert.equal(response.status, 200);
  assert.equal('classification' in body.details, false);
});

test('a scanner outage still returns details, just without a classification', async () => {
  // The whole point of fetching this beside the provider call rather than inside it: a failure here
  // degrades one line to its fallback, it does not fail the request.
  const response = await loadStockDetails('YHDOWN');
  const body = (await response.json()) as {
    details: { classification?: unknown; currency: string };
  };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'USD');
  assert.equal('classification' in body.details, false);
});

test('crypto never asks the scanner for a sector', async () => {
  // A crypto pair has no classification to look up; asking would be a wasted round trip on a route
  // that also serves the 60s crypto poll.
  const seen: string[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = input instanceof Request ? input.url : String(input);
    seen.push(href);
    if (href.includes('api.coingecko.com')) {
      return Response.json([
        { current_price: 64_000, market_cap: 1, symbol: 'btc', total_volume: 2 },
      ]);
    }
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;

  try {
    const response = await GET(
      new Request(
        'https://app.example.test/api/asset-details?venue=binance-spot&symbol=BTCUSDT&base=BTC',
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(
      'instrument' in ((await response.json()) as { details: AssetDetails }).details,
      false,
    );
    assert.equal(
      seen.some((href) => href.includes('/symbols/classification')),
      false,
    );
    // Performance tiles are a stocks-venue block; crypto keeps its single provider call.
    assert.equal(
      seen.some((href) => href.includes('/v8/finance/chart/')),
      false,
    );
  } finally {
    globalThis.fetch = inner;
  }
});

test('a stock gets Performance tiles from the one Yahoo read that also supplies its currency', async () => {
  const before = yahooRequests.length;
  const response = await loadStockDetails('YHSTOCK');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'performance',
    price: { '1W': 0, '1M': 25, '3M': 100, '6M': 150, YTD: 150, '1Y': 300 },
    // Only funds have a Total view, whatever the directory row carries.
    total: null,
  });
  assert.deepEqual(body.details.classification, {
    sector: 'Technology Services',
    industry: 'Packaged Software',
  });

  const requests = yahooRequests.slice(before);
  assert.equal(requests.length, 1);
  const rangeDays =
    (Number(requests[0].searchParams.get('period2')) -
      Number(requests[0].searchParams.get('period1'))) /
    86_400;
  // 5Y reaches 1826 days before the last session, which itself trails today by a weekend or more.
  assert.ok(rangeDays >= 1826 + 7, `the daily range is only ${rangeDays} days`);
});

test('an ETF gets Returns tiles plus the NAV total return from the directory row', async () => {
  const response = await loadStockDetails('YHETF');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    // The bars start a year back, so 3Y and 5Y are since-inception.
    price: { '1M': 25, '3M': 100, YTD: 150, '1Y': 300, '3Y': 300, '5Y': 300 },
    // The non-numeric 5Y cell becomes a dash; the 10Y cell is not a Returns period at all.
    total: { '1M': 8.95, '3M': -3.03, YTD: 90.49, '1Y': 114.1, '3Y': 276.34, '5Y': null },
  });
});

test('an ETF whose NAV cells are all empty has no Total view', async () => {
  const response = await loadStockDetails('YHETFNONAV');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.equal(body.details.performance?.kind, 'returns');
  assert.equal(body.details.performance?.total, null);
  assert.deepEqual(body.details.classification, {
    sector: 'Miscellaneous',
    industry: 'Investment Trusts/Mutual Funds',
  });
});

test('a directory row with NAV data but no sector still supplies the Total view', async () => {
  // The scanner returns every directory row, sector or not; classification must still be absent
  // when only the type and the NAV are there.
  const response = await loadStockDetails('YHNAVONLY');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.equal('classification' in body.details, false);
  assert.equal(body.details.performance?.kind, 'returns');
  assert.equal(body.details.performance?.total?.YTD, 90.49);
});

const PRICE_RETURNS = { '1M': 25, '3M': 100, YTD: 150, '1Y': 300, '3Y': 300, '5Y': 300 };
const PRICE_PERFORMANCE = { '1W': 0, '1M': 25, '3M': 100, '6M': 150, YTD: 150, '1Y': 300 };
const SOXX_TOTAL = { '1M': 8.95, '3M': -3.03, YTD: 90.49, '1Y': 114.1, '3Y': 276.34, '5Y': null };

test("TradingView's fund/etf wins over Yahoo's EQUITY: an ETF gets Returns", async () => {
  const response = await loadStockDetails('YHCHIP');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: PRICE_RETURNS,
    total: SOXX_TOTAL,
  });
});

test("TradingView's stock/common wins over Yahoo's MUTUALFUND: no Returns, no Total", async () => {
  const response = await loadStockDetails('YHMRWAS');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'performance',
    price: PRICE_PERFORMANCE,
    total: null,
  });
});

test('a closed-end fund gets the stock block although it is a TradingView fund', async () => {
  // Its row carries NAV data, so a null `total` also shows the Total view follows the kind rather
  // than `type === 'fund'`.
  const response = await loadStockDetails('YHCEF');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'performance',
    price: PRICE_PERFORMANCE,
    total: null,
  });
});

test('Yahoo picks the block when the directory has no row for the symbol', async () => {
  const response = await loadStockDetails('YHMISSETF');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: PRICE_RETURNS,
    total: null,
  });
  assert.equal('classification' in body.details, false);
});

test('Yahoo picks the block when the directory lookup fails', async () => {
  const response = await loadStockDetails('YHDOWNETF');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: PRICE_RETURNS,
    total: null,
  });
  assert.equal('classification' in body.details, false);
});

test('Yahoo picks the block for a row from a scanner that predates the type fields', async () => {
  // Deploy skew: the app can reach a scanner still on the old contract, whose rows have no type.
  const response = await loadStockDetails('YHOLDROW');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: PRICE_RETURNS,
    total: SOXX_TOTAL,
  });
});

test('a fund row whose typespecs were never written lets Yahoo pick the block', async () => {
  // Read as `[]`, the unwritten column would have made this ETF a non-ETF under TradingView's rule.
  const response = await loadStockDetails('YHUNWRITTEN');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: PRICE_RETURNS,
    total: SOXX_TOTAL,
  });
});

test('a fund row with non-array typespecs reads as untyped instead of throwing', async () => {
  const response = await loadStockDetails('YHSPECSTEXT');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  // Untyped, so Yahoo's `ETF` decides rather than TradingView's rule over an empty list.
  assert.equal(body.details.performance?.kind, 'returns');
  // The row survived parsing; a throw there would have dropped the classification with it.
  assert.deepEqual(body.details.classification, FUND_CLASSIFICATION);
});

test('the directory client drops blank types and non-string or blank typespecs', async () => {
  const { fetchSymbolClassification } = await import('../lib/symbol-directory-service.ts');
  const rows = await fetchSymbolClassification(['YHMALFORMED', 'YHSPECSTEXT']);

  assert.deepEqual(rows, [
    {
      symbol: 'YHMALFORMED',
      instrumentType: null,
      typespecs: ['etf'],
      sector: null,
      industry: null,
      navTotalReturn: null,
    },
    {
      symbol: 'YHSPECSTEXT',
      instrumentType: 'fund',
      typespecs: null,
      ...FUND_CLASSIFICATION,
      navTotalReturn: null,
    },
  ]);
});

test("the directory row's TradingView type and typespecs ride the details as `instrument`", async () => {
  // The Metrics menu reads them: Financials for a stock or a depositary receipt, Profile for an
  // ETF or a mutual fund.
  const expected = new Map<string, AssetDetails['instrument']>([
    ['YHSTOCK', { type: 'stock', typespecs: ['common'] }],
    ['YHETF', { type: 'fund', typespecs: ['etf'] }],
    ['YHCEF', { type: 'fund', typespecs: ['closedend'] }],
    // `[]` is the depositary receipt's real answer and must survive as `[]`.
    ['YHDR', { type: 'dr', typespecs: [] }],
  ]);
  for (const [symbol, instrument] of expected) {
    const response = await loadStockDetails(symbol);
    const body = (await response.json()) as { details: AssetDetails };

    assert.equal(response.status, 200, symbol);
    assert.deepEqual(body.details.instrument, instrument, symbol);
    // Like classification, it never leaks into the key-stats map.
    assert.equal('instrument' in body.details.fields, false, symbol);
  }
});

test('an untyped, missing or failed directory row leaves `instrument` out', async () => {
  // A row from a scanner that predates the type fields, a row whose typespecs were never written,
  // a symbol the directory does not list and a scanner outage all read as "unknown", which the
  // menu treats as a stock and the financials route settles.
  for (const symbol of ['YHOLDROW', 'YHUNWRITTEN', 'YHSPECSTEXT', 'YHMISSETF', 'YHDOWN']) {
    const response = await loadStockDetails(symbol);
    const body = (await response.json()) as { details: AssetDetails };

    assert.equal(response.status, 200, symbol);
    assert.equal('instrument' in body.details, false, symbol);
  }
});

test('no usable candles leave the block out instead of failing the details', async () => {
  const response = await loadStockDetails('YHEMPTY');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.equal(body.details.currency, 'USD');
  assert.equal('performance' in body.details, false);
});

test('a v5 cache entry, written before instrument existed, is not served', async () => {
  // Serving it would offer Financials for an ETF in the Metrics menu for a whole 15-minute TTL
  // after the deploy.
  const stale: AssetDetails = {
    assetType: 'stock',
    base: 'YHCACHE',
    currency: 'EUR',
    fields: {},
    symbol: 'YHCACHE',
    updatedAt: 0,
  };
  redisStore.set('procharting:v1:asset-details:v5:stocks:YHCACHE:YHCACHE', JSON.stringify(stale));
  process.env.REDIS_URL = 'redis://redis.test:6379';
  try {
    const response = await loadStockDetails('YHCACHE');
    const body = (await response.json()) as { details: AssetDetails };

    assert.equal(response.status, 200);
    assert.equal(body.details.currency, 'USD');
    assert.equal(body.details.performance?.kind, 'performance');
    assert.deepEqual(body.details.instrument, { type: 'stock', typespecs: ['common'] });
    assert.equal(redisStore.has('procharting:v1:asset-details:v6:stocks:YHCACHE:YHCACHE'), true);
  } finally {
    delete process.env.REDIS_URL;
  }
});

/** The route's percent for the quote against an anchor open, in the same float order. */
const quoteReturn = (anchorOpen: number) => (QUOTE_PRICE / anchorOpen - 1) * 100;

test("Yahoo's last price from a later session is the numerator and moves L to its date", async () => {
  // Monday's row is still null-filled while it trades, so the bars end on Friday 09-25 at 200.
  const response = await loadStockDetails('YHQUOTELATER');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'performance',
    price: {
      // L is Mon 09-28: 1W's target is 09-21, which resolves back to the 09-18 bar.
      '1W': quoteReturn(200),
      '1M': quoteReturn(160),
      '3M': quoteReturn(100),
      '6M': quoteReturn(80),
      YTD: quoteReturn(80),
      // 2025-09-28 resolves back to the 2025-09-25 bar.
      '1Y': quoteReturn(50),
    },
    total: null,
  });
});

test("Yahoo's last price from the last bar's session replaces that bar's close", async () => {
  const response = await loadStockDetails('YHQUOTESAME');
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance?.price, {
    // L stays Fri 09-25, so 1W still anchors on the 09-18 bar, now against 210 rather than 200.
    '1W': quoteReturn(200),
    '1M': quoteReturn(160),
    '3M': quoteReturn(100),
    '6M': quoteReturn(80),
    YTD: quoteReturn(80),
    '1Y': quoteReturn(50),
  });
});

test('a scanner failure keeps its fallback answer for a minute in this process, never in Redis', async () => {
  // Built without the directory row, the answer uses Yahoo's type and has no sector. Cached for the
  // full TTL, a scanner blip would show a TradingView ETF that Yahoo calls EQUITY as a stock for 15
  // minutes on every app instance.
  const scannerRequests: string[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = input instanceof Request ? input.url : String(input);
    if (href.includes('/symbols/classification')) scannerRequests.push(href);
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;
  process.env.REDIS_URL = 'redis://redis.test:6379';
  try {
    const first = await loadStockDetails('YHBLIPETF');
    const body = (await first.json()) as { details: AssetDetails };

    assert.equal(first.status, 200);
    assert.equal(body.details.performance?.kind, 'returns');
    assert.equal(first.headers.get('Cache-Control'), 's-maxage=60, stale-while-revalidate=60');
    assert.equal(
      redisStore.has('procharting:v1:asset-details:v6:stocks:YHBLIPETF:YHBLIPETF'),
      false,
    );

    // Inside the minute the process answers from memory and does not ask the scanner again.
    const second = await loadStockDetails('YHBLIPETF');
    assert.equal(second.status, 200);
    assert.deepEqual(((await second.json()) as { details: AssetDetails }).details, body.details);
    assert.equal(scannerRequests.length, 1);
  } finally {
    delete process.env.REDIS_URL;
    globalThis.fetch = inner;
  }
});

test('a refused connection or a timeout reaching the scanner is cached like a 5xx', async () => {
  // Neither is a SymbolDirectoryError: fetch rejects with a TypeError when the connection is
  // refused and with an AbortError when the client's timeout fires.
  const rejectionBySymbol = new Map<string, Error>([
    ['YHREFUSEDETF', new TypeError('fetch failed')],
    ['YHTIMEOUTETF', new DOMException('This operation was aborted', 'AbortError')],
  ]);
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/symbols/classification') {
      const rejection = rejectionBySymbol.get(url.searchParams.get('symbols') ?? '');
      if (rejection) throw rejection;
    }
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;
  process.env.REDIS_URL = 'redis://redis.test:6379';
  try {
    for (const symbol of rejectionBySymbol.keys()) {
      const response = await loadStockDetails(symbol);
      const body = (await response.json()) as { details: AssetDetails };

      assert.equal(response.status, 200, symbol);
      // Built without the row, so Yahoo's ETF type picks the block.
      assert.equal(body.details.performance?.kind, 'returns', symbol);
      assert.equal(
        response.headers.get('Cache-Control'),
        's-maxage=60, stale-while-revalidate=60',
        symbol,
      );
      assert.equal(
        redisStore.has(`procharting:v1:asset-details:v6:stocks:${symbol}:${symbol}`),
        false,
        symbol,
      );
    }
  } finally {
    delete process.env.REDIS_URL;
    globalThis.fetch = inner;
  }
});

test('a scanner 4xx is its final answer for the ticker, so the details keep the full TTL', async () => {
  process.env.REDIS_URL = 'redis://redis.test:6379';
  try {
    const response = await loadStockDetails('YHREJECTED');

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 's-maxage=900, stale-while-revalidate=900');
    assert.equal(
      redisStore.has('procharting:v1:asset-details:v6:stocks:YHREJECTED:YHREJECTED'),
      true,
    );
  } finally {
    delete process.env.REDIS_URL;
  }
});

test('venues without a details provider are rejected before any upstream request', async () => {
  // Forex, commodities and bonds are Yahoo-served but have no fundamentals, so the route has no
  // provider for them and the chart must not ask (see ASSET_DETAILS_VENUES). The symbols are
  // pattern-valid on purpose: the venue alone has to be enough to refuse.
  const seen: string[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(input instanceof Request ? input.url : String(input));
    return inner(input as never, init as never);
  }) as typeof globalThis.fetch;

  try {
    for (const venue of ['indices', 'forex', 'commodities', 'bonds']) {
      const response = await GET(
        new Request(`https://app.example.test/api/asset-details?venue=${venue}&symbol=TNX&base=TNX`),
      );
      assert.equal(response.status, 400, venue);
    }
    assert.deepEqual(seen, []);
  } finally {
    globalThis.fetch = inner;
  }
});
