import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';

const requestedUrls: string[] = [];
let lakeStatus = 503;
globalThis.fetch = (async (input) => {
  const url = String(input);
  requestedUrls.push(url);
  assert.equal(
    new URL(url).hostname,
    'lake.example.test',
    'configured routes cannot bypass the lake',
  );
  return lakeStatus === 200
    ? new Response(JSON.stringify([[1_787_319_000_000, 597, 597, 515, 559, 448_400]]), {
        status: 200,
      })
    : new Response(JSON.stringify({ error: 'unavailable' }), { status: lakeStatus });
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
  else process.env.MARKET_DATA_URL = originalMarketDataUrl;
});

const { GET } = await import('../app/api/stocks/route.ts');

test('configured lake outage fails closed without direct-provider OHLCV', async () => {
  requestedUrls.length = 0;
  lakeStatus = 503;
  const response = await GET(
    new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=100'),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: 'Stock market data is temporarily unavailable.',
  });
  assert.equal(requestedUrls.length, 1);
  const lakeUrl = new URL(requestedUrls[0]!);
  assert.equal(lakeUrl.searchParams.get('refreshTail'), 'true');
});

test('configured lake response is served unchanged after persistence', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const response = await GET(
    new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=100'),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_787_319_000_000, 597, 597, 515, 559, 448_400]]);
  assert.equal(requestedUrls.length, 1);
});

test('stock limits are clamped before the lake request', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;

  await GET(new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=-10'));
  await GET(new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=9000.9'));

  assert.equal(new URL(requestedUrls[0]!).searchParams.get('limit'), '1');
  assert.equal(new URL(requestedUrls[1]!).searchParams.get('limit'), '5000');
});
