import assert from 'node:assert/strict';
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
const originalFinnhubApiKey = process.env.FINNHUB_API_KEY;
const originalRedisUrl = process.env.REDIS_URL;
const originalScannerUrl = process.env.SCANNER_URL;

process.env.FINNHUB_API_KEY = 'test-token';
// Read at module scope by lib/symbol-directory-service, so it must be set before the route imports.
process.env.SCANNER_URL = 'http://scanner.test';
delete process.env.REDIS_URL;

/** What the scanner's `/symbols/classification` returns, keyed by symbol. */
const classificationBySymbol = new Map<string, { sector: string | null; industry: string | null }>([
  ['YHCCY', { sector: 'Electronic Technology', industry: 'Semiconductors' }],
  ['YHPART', { sector: 'Finance', industry: null }],
  ['YHBLANK', { sector: null, industry: null }],
]);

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
    if (requested.includes('YHDOWN')) {
      return Response.json({ error: 'The scanner is temporarily unavailable.' }, { status: 503 });
    }
    return Response.json({
      results: requested
        .filter((symbol) => classificationBySymbol.has(symbol))
        .map((symbol) => ({ symbol, ...classificationBySymbol.get(symbol) })),
    });
  }

  if (url.pathname.includes('/v8/finance/chart/')) {
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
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
      seen.some((href) => href.includes('/symbols/classification')),
      false,
    );
  } finally {
    globalThis.fetch = inner;
  }
});

test('venues without a details provider are rejected before any upstream request', async () => {
  // Forex, commodities and bonds are Yahoo-served but have no fundamentals, so the route has no
  // provider for them and the chart must not ask (see hasAssetDetails). The symbols are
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
