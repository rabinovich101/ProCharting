import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import type { AssetDetails } from '../lib/assetDetails.ts';

/**
 * `/api/asset-details` on a deployment without `SCANNER_URL`.
 *
 * Its own file because lib/symbol-directory-service reads `SCANNER_URL` once at module scope, and
 * `asset-details-route.test.mts` needs it set. `node --test` runs each file in its own process.
 */

const NEXT_SERVER_STUB = `data:text/javascript,${encodeURIComponent(
  'export const NextResponse = { json: (body, init) => Response.json(body, init) };',
)}`;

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
process.env.REDIS_URL = 'redis://redis.test:6379';
delete process.env.SCANNER_URL;

/** Every request the route sends, so the test can prove it never tried a scanner. */
const requested: URL[] = [];

/** Exchange date, open, close; the last close is 200 and 1M anchors on the 160 open. */
const BARS: readonly [string, number, number][] = [
  ['2025-09-25', 50, 50],
  ['2026-01-02', 80, 80],
  ['2026-06-26', 100, 100],
  ['2026-08-26', 160, 160],
  ['2026-09-18', 200, 200],
  ['2026-09-25', 190, 200],
];

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requested.push(url);

  if (url.hostname === 'finnhub.io' && url.pathname.endsWith('/stock/profile2')) {
    return Response.json({
      currency: 'USD',
      name: 'Finnhub listing',
      ticker: url.searchParams.get('symbol'),
    });
  }
  if (url.hostname === 'finnhub.io' && url.pathname.endsWith('/stock/metric')) {
    return Response.json({ symbol: url.searchParams.get('symbol'), metric: { peTTM: 19.6 } });
  }
  if (url.pathname.includes('/v8/finance/chart/')) {
    return Response.json({
      chart: {
        error: null,
        result: [
          {
            indicators: {
              quote: [
                {
                  close: BARS.map(([, , close]) => close),
                  high: BARS.map(([, , close]) => close),
                  low: BARS.map(([, open]) => open),
                  open: BARS.map(([, open]) => open),
                  volume: BARS.map(() => 1_000),
                },
              ],
            },
            meta: {
              currency: 'USD',
              exchangeTimezoneName: 'America/New_York',
              instrumentType: 'ETF',
              regularMarketPrice: 200,
            },
            timestamp: BARS.map(([date]) => Date.parse(`${date}T13:30:00Z`) / 1000),
          },
        ],
      },
    });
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

test('without SCANNER_URL the details are Yahoo-typed and cached for the full TTL', async () => {
  // No scanner is a steady state, not a blip: the answer cannot change within the TTL, so it goes
  // to Redis like any other.
  const response = await GET(
    new Request('https://app.example.test/api/asset-details?venue=stocks&symbol=YHETF&base=YHETF'),
  );
  const body = (await response.json()) as { details: AssetDetails };

  assert.equal(response.status, 200);
  assert.deepEqual(body.details.performance, {
    kind: 'returns',
    price: { '1M': 25, '3M': 100, YTD: 150, '1Y': 300, '3Y': 300, '5Y': 300 },
    total: null,
  });
  assert.equal('classification' in body.details, false);
  // No directory row, so no TradingView type: the Metrics menu offers Financials and the
  // financials route decides.
  assert.equal('instrument' in body.details, false);
  assert.equal(response.headers.get('Cache-Control'), 's-maxage=900, stale-while-revalidate=900');
  assert.equal(redisStore.has('procharting:v1:asset-details:v6:stocks:YHETF:YHETF'), true);
  // Finnhub's two calls and the one Yahoo read; nothing went looking for a scanner.
  assert.equal(requested.length, 3);
  assert.equal(
    requested.every(
      (url) => url.hostname === 'finnhub.io' || url.pathname.includes('/v8/finance/chart/'),
    ),
    true,
  );
});
