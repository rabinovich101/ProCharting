import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

/**
 * The route imports `next/server` and a `server-only` marked module, neither of which plain node
 * resolves. `NextResponse.json` is a `Response.json` with Next's cookie helpers bolted on, and
 * these assertions only read status and body, so the standard static stands in exactly.
 */
const NEXT_SERVER_STUB = `data:text/javascript,${encodeURIComponent(
  'export const NextResponse = { json: (body, init) => Response.json(body, init) };',
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { shortCircuit: true, url: 'data:text/javascript,' };
    if (specifier === 'next/server') return { shortCircuit: true, url: NEXT_SERVER_STUB };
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
const originalScannerUrl = process.env.SCANNER_URL;
const originalRedisUrl = process.env.REDIS_URL;
process.env.SCANNER_URL = 'https://scanner.example.test';
// Redis is optional everywhere; the in-process cache is what these assertions are about.
delete process.env.REDIS_URL;

const requestedUrls: string[] = [];
let directoryStatus = 200;
let directoryRows: unknown[] = [];
let yahooStatus = 200;
let yahooQuotes: unknown[] = [];

globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  requestedUrls.push(url);

  if (url.includes('/symbols?')) {
    return new Response(
      JSON.stringify(
        directoryStatus === 200 ? { results: directoryRows, asOf: null } : { error: 'down' },
      ),
      { status: directoryStatus },
    );
  }
  return new Response(
    JSON.stringify(yahooStatus === 200 ? { quotes: yahooQuotes } : { error: 'down' }),
    { status: yahooStatus },
  );
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalScannerUrl === undefined) delete process.env.SCANNER_URL;
  else process.env.SCANNER_URL = originalScannerUrl;
  if (originalRedisUrl !== undefined) process.env.REDIS_URL = originalRedisUrl;
});

const { GET } = await import('../app/api/symbols/search/route.ts');

const search = (query: string) =>
  GET(new Request(`https://app.example.test/api/symbols/search?q=${encodeURIComponent(query)}`));

const equity = (symbol: string, name: string) => ({
  symbol,
  shortname: name,
  quoteType: 'EQUITY',
  exchDisp: 'NASDAQ',
});

const directoryRow = (symbol: string, name: string, marketCap: number) => ({
  symbol,
  name,
  exchange: 'NASDAQ',
  instrumentType: 'stock',
  iconUrl: null,
  marketCap,
  tier: 10,
});

test('an empty query never reaches a provider', async () => {
  const before = requestedUrls.length;
  const response = await search('   ');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [], source: 'empty' });
  assert.equal(requestedUrls.length, before);
});

test('a full directory answer skips the long-tail provider entirely', async () => {
  directoryRows = Array.from({ length: 8 }, (_unused, index) =>
    directoryRow(`AA${index}`, `Aa Corp ${index}`, 1_000_000 * (8 - index)),
  );
  requestedUrls.length = 0;

  const body = (await (await search('aa')).json()) as {
    results: { symbol: string; marketCap?: number }[];
    source: string;
  };

  assert.equal(body.source, 'directory');
  assert.equal(body.results.length, 8);
  assert.equal(body.results[0]?.marketCap, 8_000_000, 'the ranking weight reaches the client');
  assert.ok(
    requestedUrls.every((url) => url.includes('/symbols?')),
    'a directory that answered must not also cost a provider call',
  );
});

test('a thin directory answer is topped up, without duplicating a row', async () => {
  directoryRows = [directoryRow('AAPL', 'Apple Inc.', 3.5e12)];
  yahooQuotes = [
    equity('AAPL', 'Apple Inc.'),
    { symbol: '^GSPC', shortname: 'S&P 500', quoteType: 'INDEX', exchDisp: 'SNP' },
  ];

  const body = (await (await search('apple')).json()) as {
    results: { symbol: string; kind: string }[];
    source: string;
  };

  assert.equal(body.source, 'directory+yahoo');
  assert.deepEqual(
    body.results.map((row) => row.symbol),
    ['AAPL', '^GSPC'],
  );
  assert.equal(body.results[0]?.kind, 'stock', 'the directory row wins the duplicate');
  assert.equal(body.results[1]?.kind, 'index', 'and the provider still supplies what it does not carry');
});

test('a directory outage degrades to the provider rather than failing', async () => {
  directoryStatus = 503;
  yahooQuotes = [equity('TSLA', 'Tesla, Inc.')];

  const body = (await (await search('tesla')).json()) as {
    results: { symbol: string }[];
    source: string;
  };

  // `yahoo` tells the caller the long-tail hop is already done, so it does not repeat it.
  assert.equal(body.source, 'yahoo');
  assert.deepEqual(
    body.results.map((row) => row.symbol),
    ['TSLA'],
  );
});

test('an empty match set is an answer, not an outage', async () => {
  // A 502 here would be indistinguishable from a real failure, and would send the dialog off to
  // repeat a lookup for a ticker that simply does not exist.
  directoryStatus = 200;
  directoryRows = [];
  yahooQuotes = [];

  const response = await search('ZZQQXX');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [], source: 'directory+yahoo' });
});

test('a query no source can answer is a failure', async () => {
  directoryStatus = 503;
  yahooStatus = 503;

  const response = await search('OUTAGE');
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: { code: 'UNAVAILABLE', message: 'Failed to search symbols.' },
  });

  directoryStatus = 200;
  yahooStatus = 200;
});

test('a repeated query is served from cache rather than the provider', async () => {
  directoryRows = [directoryRow('MSFT', 'Microsoft Corporation', 3e12)];
  await search('microsoft');

  const before = requestedUrls.length;
  const cached = (await (await search('MiCrOsOfT')).json()) as { results: { symbol: string }[] };

  assert.equal(requestedUrls.length, before, 'the cache key is case insensitive');
  assert.deepEqual(
    cached.results.map((row) => row.symbol),
    ['MSFT'],
  );
});

test('concurrent identical queries share one lookup', async () => {
  directoryRows = [directoryRow('NVDA', 'NVIDIA Corporation', 4e12)];
  requestedUrls.length = 0;

  const [first, second, third] = await Promise.all([
    search('nvidia'),
    search('nvidia'),
    search('nvidia'),
  ]);

  assert.equal(
    requestedUrls.filter((url) => url.includes('/symbols?')).length,
    1,
    'three callers, one directory call',
  );
  for (const response of [first, second, third]) {
    const body = (await response.json()) as { results: { symbol: string }[] };
    assert.deepEqual(
      body.results.map((row) => row.symbol),
      ['NVDA'],
    );
  }
});
