import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';

const uiTime = Date.parse('2026-08-21T13:30:00Z');
const uiPreviousTime = uiTime - 24 * 60 * 60 * 1000;
const uiPreviousMinuteTime = uiTime - 60_000;
let lakeCalls = 0;
let lakeRefresh: 'fresh' | 'degraded' = 'fresh';
let lakePayloadOverride: unknown[] | null = null;
globalThis.fetch = (async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'lake.example.test') {
    lakeCalls += 1;
    assert.equal(url.searchParams.get('symbol'), 'UI');
    const interval = url.searchParams.get('interval');
    assert.ok(interval === '1d' || interval === '1m');
    assert.equal(url.searchParams.get('limit'), interval === '1m' ? '32' : '10');
    assert.equal(url.searchParams.get('refreshTail'), 'true');
    return new Response(
      JSON.stringify(
        lakePayloadOverride ??
          (interval === '1m'
            ? [
                [uiPreviousMinuteTime, 555, 560, 550, 558, 2_000],
                [uiTime, 558, 562, 557, 559, 3_000],
              ]
            : [
                [uiPreviousTime, 550, 570, 545, 565, 200_000],
                [uiTime, 597, 597, 515, 559, 448_400],
              ]),
      ),
      { headers: { 'x-market-data-refresh': lakeRefresh }, status: 200 },
    );
  }
  assert.equal(url.hostname, 'query2.finance.yahoo.com');
  return new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: { regularMarketPrice: 559 },
            timestamp: [uiTime / 1000],
            indicators: {
              quote: [
                {
                  open: [597],
                  high: [597],
                  low: [515],
                  close: [559],
                  volume: [448_400],
                },
              ],
            },
          },
        ],
        error: null,
      },
    }),
    { status: 200 },
  );
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
  else process.env.MARKET_DATA_URL = originalMarketDataUrl;
});

const { GET } = await import('../app/api/stocks/stream/route.ts');
const { createStockCandleSnapshotIdentity, stockCandleSnapshotStore } = await import(
  '../lib/stock-candle-snapshot-cache.ts'
);

const readUntilBar = async (response: Response) => {
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let body = '';
  try {
    for (
      let index = 0;
      index < 10 && !body.includes('"type":"status"') && !body.includes('"type":"error"');
      index += 1
    ) {
      const chunk = await reader.read();
      if (chunk.done) break;
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body;
  } finally {
    await reader.cancel();
  }
};

test('SSE emits persisted canonical per-timeframe rows and coalesces simultaneous viewers', async () => {
  const url = 'https://app.example.test/api/stocks/stream?series=UI%7C1d&symbols=UI';
  const [first, second] = await Promise.all([
    readUntilBar(await GET(new Request(url))),
    readUntilBar(await GET(new Request(url))),
  ]);

  for (const body of [first, second]) {
    assert.match(body, /"type":"subscribed"/);
    assert.match(body, /"type":"bars"/);
    assert.match(body, /"symbol":"UI"/);
    assert.match(body, /"timeframe":"1d"/);
    assert.match(body, /"volume":448400/);
    assert.match(body, /"revision":"1787319000000:597:597:515:559:448400"/);
    assert.match(body, /"type":"status"/);
    assert.match(body, /"state":"live"/);

    const messages = body
      .split('\n\n')
      .filter((event) => event.startsWith('data: '))
      .map((event) => JSON.parse(event.slice('data: '.length)));
    const barBatches = messages.filter((message) => message.type === 'bars');
    assert.equal(barBatches.length, 1);
    assert.equal(barBatches[0]!.candles.length, 2);
    assert.equal(
      messages.some((message) => message.type === 'bar'),
      false,
    );
  }
  assert.equal(lakeCalls, 1);

  // Only an in-flight request is shared. A settled OHLCV array is never kept in
  // a versionless L1/Redis cache where it could overwrite a newer DB revision.
  await readUntilBar(await GET(new Request(url)));
  assert.equal(lakeCalls, 2);
});

test('symbols-only subscriptions also emit the previous relay bar shape', async () => {
  const callsBefore = lakeCalls;
  const body = await readUntilBar(
    await GET(new Request('https://app.example.test/api/stocks/stream?symbols=UI')),
  );
  const messages = body
    .split('\n\n')
    .filter((event) => event.startsWith('data: '))
    .map((event) => JSON.parse(event.slice('data: '.length)));

  const subscribed = messages.find((message) => message.type === 'subscribed');
  assert.deepEqual(subscribed.symbols, ['UI']);
  assert.deepEqual(subscribed.series, [{ symbol: 'UI', timeframe: '1m' }]);
  assert.equal(messages.filter((message) => message.type === 'bars').length, 1);
  assert.deepEqual(
    messages.filter((message) => message.type === 'bar'),
    [
      {
        type: 'bar',
        symbol: 'UI',
        time: uiTime,
        open: 558,
        high: 562,
        low: 557,
        close: 559,
        volume: 3_000,
      },
    ],
  );
  assert.equal(lakeCalls, callsBefore + 1);
});

test('SSE serves persisted rows but does not claim live freshness after a degraded refresh', async () => {
  const snapshotIdentity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'UI',
    interval: '1d',
  });
  const seededSnapshot = await stockCandleSnapshotStore.storeSnapshot(
    snapshotIdentity,
    [
      [uiPreviousTime - 24 * 60 * 60 * 1_000, 540, 555, 535, 550, 100_000],
      [uiPreviousTime, 548, 568, 543, 563, 190_000],
      [uiTime, 590, 595, 510, 557, 440_000],
    ],
    { confirmed: true, coverageLimit: 1_000 },
  );
  assert.ok(seededSnapshot);
  lakeRefresh = 'degraded';
  try {
    const body = await readUntilBar(
      await GET(
        new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d&symbols=UI'),
      ),
    );
    assert.match(body, /"type":"bars"/);
    assert.match(body, /"type":"status"/);
    assert.match(body, /"state":"degraded"/);
    assert.doesNotMatch(body, /"state":"live"/);
    await new Promise((resolve) => setImmediate(resolve));
    const mergedSnapshot = await stockCandleSnapshotStore.get(snapshotIdentity);
    assert.ok(mergedSnapshot);
    assert.equal(
      mergedSnapshot.confirmedAt,
      seededSnapshot.confirmedAt,
      'a degraded SSE response cannot advance cached confirmation',
    );
    assert.deepEqual(mergedSnapshot.candles, [
      [uiPreviousTime - 24 * 60 * 60 * 1_000, 540, 555, 535, 550, 100_000],
      [uiPreviousTime, 550, 570, 545, 565, 200_000],
      [uiTime, 597, 597, 515, 559, 448_400],
    ]);
  } finally {
    lakeRefresh = 'fresh';
  }
});

test('a first fresh empty SSE tail clears the persisted and client fallback exactly once', async () => {
  const snapshotIdentity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'UI',
    interval: '1d',
  });
  const seededSnapshot = await stockCandleSnapshotStore.storeSnapshot(
    snapshotIdentity,
    [[uiPreviousTime, 550, 570, 545, 565, 200_000]],
    { confirmed: true, coverageLimit: 1_000 },
  );
  assert.ok(seededSnapshot);
  lakePayloadOverride = [];
  try {
    const body = await readUntilBar(
      await GET(
        new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d&symbols=UI'),
      ),
    );
    const messages = body
      .split('\n\n')
      .filter((event) => event.startsWith('data: '))
      .map((event) => JSON.parse(event.slice('data: '.length)));
    assert.deepEqual(
      messages.filter((message) => message.type === 'bars'),
      [
        {
          type: 'bars',
          symbol: 'UI',
          timeframe: '1d',
          replaceFrom: 1,
          candles: [],
        },
      ],
    );
    assert.ok(messages.some((message) => message.type === 'status' && message.state === 'live'));
    assert.deepEqual((await stockCandleSnapshotStore.get(snapshotIdentity))?.candles, []);
  } finally {
    lakePayloadOverride = null;
  }
});

test('SSE rejects a malformed fresh lake tail instead of claiming live authority', async () => {
  lakePayloadOverride = [
    [uiTime, 597, 597, 515, 559, 448_400],
    [uiPreviousTime, 550, 570, 545, 565, 200_000],
  ];
  try {
    const body = await readUntilBar(
      await GET(
        new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d&symbols=UI'),
      ),
    );
    assert.match(body, /"type":"error"/);
    assert.doesNotMatch(body, /"type":"bars"/);
    assert.doesNotMatch(body, /"state":"live"/);
  } finally {
    lakePayloadOverride = null;
  }
});
