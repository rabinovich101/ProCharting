import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';

const requestedUrls: string[] = [];
let lakeStatus = 503;
let lakeCandles: unknown[] = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
let pendingLakeResponse: Promise<Response> | null = null;
globalThis.fetch = (async (input) => {
  const url = String(input);
  requestedUrls.push(url);
  assert.equal(
    new URL(url).hostname,
    'lake.example.test',
    'configured routes cannot bypass the lake',
  );
  if (pendingLakeResponse) {
    const response = pendingLakeResponse;
    pendingLakeResponse = null;
    return response;
  }
  return lakeStatus === 200
    ? new Response(JSON.stringify(lakeCandles), {
        headers: { 'x-market-data-refresh': 'fresh' },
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
const { redisJsonCache } = await import('../lib/redis-cache.ts');
const {
  STOCK_CANDLE_SNAPSHOT_RETENTION_MS,
  createStockCandleSnapshotIdentity,
  createStockCandleSnapshotStore,
  parseCanonicalStockCandleTuples,
  sliceStockCandleSnapshot,
  stockCandleSnapshotKey,
  stockCandleSnapshotStore,
} = await import('../lib/stock-candle-snapshot-cache.ts');

test('configured lake outage fails closed without direct-provider OHLCV', async () => {
  requestedUrls.length = 0;
  lakeStatus = 503;
  const response = await GET(
    new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=100'),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: { code: 'UNAVAILABLE', message: 'Stock market data is temporarily unavailable.' },
  });
  assert.equal(response.headers.get('x-candle-cache'), 'miss');
  assert.equal(response.headers.get('x-candle-confirmed'), 'false');
  assert.equal(requestedUrls.length, 1);
  const lakeUrl = new URL(requestedUrls[0]!);
  assert.equal(lakeUrl.searchParams.get('refreshTail'), 'true');
});

test('configured lake response is served unchanged', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const response = await GET(
    new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=100'),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_787_319_000_000, 597, 597, 515, 559, 448_400]]);
  assert.equal(response.headers.get('x-candle-cache'), 'fresh');
  assert.equal(response.headers.get('x-candle-confirmed'), 'true');
  assert.equal(requestedUrls.length, 1);
});

test('fresh candles answer while Redis reads are pending and keep the refresh shared', async () => {
  await new Promise((resolve) => setImmediate(resolve));
  requestedUrls.length = 0;
  lakeStatus = 200;
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const cacheRead = mock.method(redisJsonCache, 'get', async () => {
    await readGate;
    return null;
  });
  const url = 'https://app.example.test/api/stocks?symbol=SLOWREAD&interval=1d&limit=100';
  let settled = false;
  const request = GET(new Request(url)).then((response) => {
    settled = true;
    return response;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(cacheRead.mock.callCount() > 0);
    assert.equal(settled, true, 'validated lake candles must not wait for Redis reads');
    const response = await request;
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await response.json(), lakeCandles);
    const concurrent = await GET(new Request(`${url}&confirm=true`));
    assert.equal(concurrent.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await concurrent.json(), lakeCandles);
    assert.equal(requestedUrls.length, 1, 'pending persistence must retain refresh coalescing');
  } finally {
    releaseRead();
    await request;
    await new Promise((resolve) => setImmediate(resolve));
    cacheRead.mock.restore();
  }
});

test('fresh candles answer while the serialized Redis write is pending', async () => {
  await new Promise((resolve) => setImmediate(resolve));
  requestedUrls.length = 0;
  lakeStatus = 200;
  let releaseWrite!: () => void;
  const writeGate = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const cacheWrite = mock.method(redisJsonCache, 'set', async () => {
    await writeGate;
  });
  const url = 'https://app.example.test/api/stocks?symbol=SLOWWRITE&interval=1d&limit=100';
  let settled = false;
  const request = GET(new Request(url)).then((response) => {
    settled = true;
    return response;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cacheWrite.mock.callCount(), 1);
    assert.equal(settled, true, 'validated lake candles must not wait for Redis persistence');
    const response = await request;
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await response.json(), lakeCandles);
    const concurrent = await GET(new Request(`${url}&confirm=true`));
    assert.deepEqual(await concurrent.json(), lakeCandles);
    assert.equal(requestedUrls.length, 1, 'pending persistence must retain refresh coalescing');
  } finally {
    releaseWrite();
    await request;
    await new Promise((resolve) => setImmediate(resolve));
    cacheWrite.mock.restore();
  }
});

test('a malformed fresh lake payload cannot bypass canonical validation', async () => {
  lakeStatus = 200;
  const validCandles = lakeCandles;
  const url = 'https://app.example.test/api/stocks?symbol=MALFORMED&interval=1d&limit=100';
  try {
    const seeded = await GET(new Request(url));
    assert.equal(seeded.headers.get('x-candle-confirmed'), 'true');
    await new Promise((resolve) => setImmediate(resolve));
    lakeCandles = [[1_787_319_000_000, 597, 500, 515, 559, 448_400]];
    const fallback = await GET(new Request(`${url}&confirm=true`));
    assert.equal(fallback.headers.get('x-candle-confirmed'), 'false');
    assert.equal(fallback.headers.get('x-candle-cache'), 'stale');
    assert.deepEqual(await fallback.json(), validCandles);
    const cold = await GET(
      new Request('https://app.example.test/api/stocks?symbol=MALFORMEDCOLD&interval=1d&limit=100'),
    );
    assert.equal(cold.status, 502);
    assert.equal(cold.headers.get('x-candle-confirmed'), 'false');
  } finally {
    lakeCandles = validCandles;
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('a confirmed refresh does not resurrect a row removed by the canonical lake', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const first = [1_787_146_200_000, 550, 570, 545, 565, 200_000];
  const removed = [1_787_232_600_000, 565, 580, 560, 575, 210_000];
  const latest = [1_787_319_000_000, 597, 597, 515, 559, 448_400];
  lakeCandles = [first, removed, latest];
  const url = 'https://app.example.test/api/stocks?symbol=DELETE&interval=1d&limit=3';
  try {
    const seeded = await GET(new Request(url));
    assert.deepEqual(await seeded.json(), [first, removed, latest]);
    await new Promise((resolve) => setImmediate(resolve));

    lakeCandles = [first, latest];
    const confirmed = await GET(new Request(`${url}&confirm=true`));
    assert.equal(confirmed.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await confirmed.json(), [first, latest]);
  } finally {
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});

test('current bootstrap paints a canonical snapshot without waiting for revalidation', async () => {
  requestedUrls.length = 0;
  let releaseRefresh!: (response: Response) => void;
  const refreshResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  pendingLakeResponse = refreshResponse;

  const response = await Promise.race([
    GET(new Request('https://app.example.test/api/stocks?symbol=UI&interval=1d&limit=100')),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('cached stock bootstrap waited for lake refresh')), 100);
    }),
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [[1_787_319_000_000, 597, 597, 515, 559, 448_400]]);
  assert.equal(response.headers.get('x-candle-cache'), 'stale');
  // Served from the envelope rather than this request's lake read -- but the lake confirmed
  // these rows moments ago, and that is what the response reports.
  assert.equal(response.headers.get('x-candle-confirmed'), 'true');
  assert.equal(response.headers.get('x-market-data-refresh'), 'fresh');
  assert.ok(Number(response.headers.get('x-candle-age-ms')) >= 0);
  assert.ok(
    Number(response.headers.get('x-candle-confirmed-age-ms')) <= 30_000,
    'the reported confirmation must sit inside the window that let this window answer',
  );
  assert.equal(requestedUrls.length, 1, 'a shared background lake refresh still starts');

  releaseRefresh(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
  await refreshResponse;
  await new Promise((resolve) => setImmediate(resolve));
});

test('a relay poll renews the confirmation the response reports', async () => {
  // Production's ordinary state, not an edge case. The SSE relay writes the lake's canonical
  // tail back through `mergeTail({ confirmed: true })` every `STOCK_STREAM_POLL_MS`, so a
  // charted symbol's snapshot is never 30 seconds old and this route never waits for its own
  // refresh. Measured against production on 2026-09-17 (STRL, five reads over four minutes):
  // every one answered `confirmed=false` while its body carried today's advancing bar.
  requestedUrls.length = 0;
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=RELAY&interval=1d&limit=100';
  const seeded = await GET(new Request(url));
  assert.equal(seeded.headers.get('x-candle-confirmed'), 'true');
  await new Promise((resolve) => setImmediate(resolve));

  let releaseRefresh!: (response: Response) => void;
  pendingLakeResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  try {
    // One relay poll, revising the bar the bootstrap stored.
    const revised = [1_787_319_000_000, 597, 601, 515, 560.4, 449_100];
    const merged = await stockCandleSnapshotStore.mergeTail(
      createStockCandleSnapshotIdentity({ venue: 'stocks', symbol: 'RELAY', interval: '1d' }),
      [revised],
      { confirmed: true, coverageLimit: 100 },
    );
    assert.ok(merged);
    assert.equal(merged.confirmedAt, merged.storedAt, 'a confirmed relay merge renews confirmedAt');

    requestedUrls.length = 0;
    const response = await GET(new Request(url));
    assert.equal(response.status, 200);
    // The relay's row, not the bootstrap's: what the response reports confirmed is exactly
    // what the relay last wrote.
    assert.deepEqual(await response.json(), [revised]);
    assert.equal(response.headers.get('x-candle-cache'), 'stale');
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    assert.equal(response.headers.get('x-market-data-refresh'), 'fresh');
    assert.ok(
      Number(response.headers.get('x-candle-confirmed-age-ms')) <= 30_000,
      'the reported confirmation must sit inside the window that let this window answer',
    );
    assert.equal(requestedUrls.length, 1, 'the shared background refresh still starts');
  } finally {
    releaseRefresh(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('confirm=true waits for lake confirmation and degrades to the prior snapshot', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=CONF&interval=1d&limit=100';
  await GET(new Request(baseUrl));
  await new Promise((resolve) => setImmediate(resolve));

  requestedUrls.length = 0;
  let releaseRefresh!: (response: Response) => void;
  pendingLakeResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  let settled = false;
  const confirmationRequest = GET(new Request(`${baseUrl}&confirm=true`)).then((response) => {
    settled = true;
    return response;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'confirmation opt-in must not return the cached snapshot early');
  assert.equal(requestedUrls.length, 1);

  releaseRefresh(
    new Response(JSON.stringify(lakeCandles), {
      headers: { 'x-market-data-refresh': 'fresh' },
      status: 200,
    }),
  );
  const confirmed = await confirmationRequest;
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.headers.get('x-candle-cache'), 'fresh');
  assert.equal(confirmed.headers.get('x-candle-confirmed'), 'true');

  await new Promise((resolve) => setImmediate(resolve));
  lakeStatus = 503;
  const degraded = await GET(new Request(`${baseUrl}&confirm=true`));
  assert.equal(degraded.status, 200);
  assert.equal(degraded.headers.get('x-candle-cache'), 'stale');
  // This snapshot was confirmed seconds earlier, and a request that asked the lake and was
  // refused holds newer evidence than that confirmation. Asking outranks remembering.
  assert.equal(
    degraded.headers.get('x-candle-confirmed'),
    'false',
    'a refused confirmation cannot be answered from a recent one',
  );
  assert.equal(degraded.headers.get('x-market-data-refresh'), 'degraded');
  lakeStatus = 200;
});

test('simultaneous cache misses share one canonical lake refresh', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=MSFT&interval=1d&limit=200';
  const [first, second] = await Promise.all([GET(new Request(url)), GET(new Request(url))]);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.headers.get('x-candle-confirmed'), 'true');
  assert.equal(second.headers.get('x-candle-confirmed'), 'true');
  assert.equal(requestedUrls.length, 1);
});

test('an undersized snapshot awaits full coverage and is only an outage fallback', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  await GET(new Request('https://app.example.test/api/stocks?symbol=COV&interval=1d&limit=1'));

  requestedUrls.length = 0;
  let releaseRefresh!: (response: Response) => void;
  pendingLakeResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  let settled = false;
  const fullCoverageRequest = GET(
    new Request('https://app.example.test/api/stocks?symbol=COV&interval=1d&limit=1000'),
  ).then((response) => {
    settled = true;
    return response;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'a one-bar snapshot cannot complete a 1,000-bar bootstrap');
  assert.equal(new URL(requestedUrls[0]!).searchParams.get('limit'), '1000');

  releaseRefresh(
    new Response(JSON.stringify(lakeCandles), {
      headers: { 'x-market-data-refresh': 'fresh' },
      status: 200,
    }),
  );
  const fullCoverage = await fullCoverageRequest;
  assert.equal(fullCoverage.status, 200);
  assert.equal(fullCoverage.headers.get('x-candle-cache'), 'fresh');
  assert.equal(fullCoverage.headers.get('x-candle-confirmed'), 'true');

  await GET(new Request('https://app.example.test/api/stocks?symbol=COVFAIL&interval=1d&limit=1'));
  await new Promise((resolve) => setImmediate(resolve));
  requestedUrls.length = 0;
  lakeStatus = 503;
  const fallback = await GET(
    new Request('https://app.example.test/api/stocks?symbol=COVFAIL&interval=1d&limit=1000'),
  );
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get('x-candle-cache'), 'stale');
  assert.equal(fallback.headers.get('x-candle-confirmed'), 'false');
  assert.equal(new URL(requestedUrls[0]!).searchParams.get('limit'), '1000');
  lakeStatus = 200;
});

test('partial=true paints an undersized snapshot while its lake refresh continues', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=PARTIAL&interval=1d';
  const seeded = await GET(new Request(`${baseUrl}&limit=1`));
  assert.equal(seeded.status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  requestedUrls.length = 0;

  let releaseRefresh!: (response: Response) => void;
  const refreshResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  pendingLakeResponse = refreshResponse;

  const partialRequest = GET(new Request(`${baseUrl}&limit=1000&partial=true`));
  let response: Response | null = null;
  try {
    response = await Promise.race([
      partialRequest,
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), 100);
      }),
    ]);

    assert.ok(response, 'partial stock bootstrap returns before the lake refresh');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [[1_787_319_000_000, 597, 597, 515, 559, 448_400]]);
    assert.equal(response.headers.get('x-candle-cache'), 'stale');
    assert.equal(
      response.headers.get('x-candle-confirmed'),
      'false',
      'one confirmed bar does not confirm a thousand-bar series',
    );
    assert.equal(requestedUrls.length, 1, 'partial paint still starts the shared lake refresh');
    assert.equal(new URL(requestedUrls[0]!).searchParams.get('partial'), 'true');
  } finally {
    releaseRefresh(
      new Response(JSON.stringify(lakeCandles), {
        headers: { 'x-market-data-refresh': 'fresh' },
        status: 200,
      }),
    );
    await refreshResponse;
    await partialRequest;
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('confirm=true ignores partial mode and waits for authoritative coverage', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=PARTIALCONF&interval=1d';
  const seeded = await GET(new Request(`${baseUrl}&limit=1`));
  assert.equal(seeded.status, 200);
  requestedUrls.length = 0;

  let releaseRefresh!: (response: Response) => void;
  const refreshResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  pendingLakeResponse = refreshResponse;

  let settled = false;
  const confirmationRequest = GET(
    new Request(`${baseUrl}&limit=1000&partial=true&confirm=true`),
  ).then((response) => {
    settled = true;
    return response;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'confirmation cannot return an undersized partial snapshot');
  assert.equal(requestedUrls.length, 1);
  assert.equal(new URL(requestedUrls[0]!).searchParams.has('partial'), false);

  releaseRefresh(
    new Response(JSON.stringify(lakeCandles), {
      headers: { 'x-market-data-refresh': 'fresh' },
      status: 200,
    }),
  );
  const response = await confirmationRequest;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-candle-confirmed'), 'true');
  await refreshResponse;
});

test('a delayed partial read cannot overwrite a newer confirmed snapshot', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=PARTIALRACE&interval=1d';
  const older = [1_787_319_000_000, 597, 597, 515, 559, 448_400];
  const newer = [1_787_319_000_000, 597, 610, 515, 608, 512_000];
  try {
    lakeCandles = [older];
    await GET(new Request(`${baseUrl}&limit=1`));
    await new Promise((resolve) => setImmediate(resolve));

    let releasePartial!: (response: Response) => void;
    const partialLakeResponse = new Promise<Response>((resolve) => {
      releasePartial = resolve;
    });
    pendingLakeResponse = partialLakeResponse;
    const partialPaint = await GET(new Request(`${baseUrl}&limit=1000&partial=true`));
    assert.deepEqual(await partialPaint.json(), [older]);

    lakeCandles = [newer];
    const confirmed = await GET(new Request(`${baseUrl}&limit=1000&confirm=true`));
    assert.deepEqual(await confirmed.json(), [newer]);
    assert.equal(confirmed.headers.get('x-candle-confirmed'), 'true');

    lakeStatus = 503;
    releasePartial(
      new Response(JSON.stringify([older]), {
        headers: { 'x-market-data-refresh': 'degraded' },
        status: 200,
      }),
    );
    await partialLakeResponse;
    await new Promise((resolve) => setImmediate(resolve));

    const afterFailedRefresh = await GET(new Request(`${baseUrl}&limit=1000`));
    assert.deepEqual(await afterFailedRefresh.json(), [newer]);
  } finally {
    lakeStatus = 200;
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});

test('an empty fresh response tombstones an older fallback without changing the array contract', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  try {
    const seeded = await GET(
      new Request('https://app.example.test/api/stocks?symbol=EMPTY&interval=1d&limit=200'),
    );
    assert.equal(seeded.status, 200);
    assert.equal(seeded.headers.get('x-candle-confirmed'), 'true');

    await new Promise((resolve) => setImmediate(resolve));
    lakeCandles = [];
    const response = await GET(
      new Request(
        'https://app.example.test/api/stocks?symbol=EMPTY&interval=1d&limit=200&confirm=true',
      ),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    await new Promise((resolve) => setImmediate(resolve));

    lakeStatus = 503;
    const laterOutage = await GET(
      new Request('https://app.example.test/api/stocks?symbol=EMPTY&interval=1d&limit=200'),
    );
    assert.equal(laterOutage.status, 200);
    // The tombstone is the subject here, and it survives: an empty array, not the row the
    // bootstrap stored. It reports confirmed because the lake emptied this series moments
    // ago and this read answered from the L1 hit before the outage could be observed --
    // `COVFAIL` above covers the outage that the request does see.
    assert.equal(laterOutage.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await laterOutage.json(), []);
  } finally {
    lakeStatus = 200;
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});

test('a refresh that fails before the cache answers overrides the standing confirmation', async () => {
  // The other order of the opening race. When this request has already watched the lake
  // fail, that is newer than any confirmation the snapshot carries, however recent.
  requestedUrls.length = 0;
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=RACE&interval=1d&limit=100';
  await GET(new Request(url));
  await new Promise((resolve) => setImmediate(resolve));
  const seeded = await stockCandleSnapshotStore.get(
    createStockCandleSnapshotIdentity({ venue: 'stocks', symbol: 'RACE', interval: '1d' }),
  );
  assert.ok(seeded);
  assert.ok(seeded.confirmedAt !== null);

  lakeStatus = 503;
  // A slow Redis read behind a lake that refuses immediately: the refresh resolves first.
  const snapshotRead = mock.method(stockCandleSnapshotStore, 'get', async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { ...seeded, storedAt: Date.now(), confirmedAt: Date.now() };
  });
  try {
    const response = await GET(new Request(url));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), seeded.candles);
    assert.equal(response.headers.get('x-candle-cache'), 'stale');
    assert.equal(
      response.headers.get('x-candle-confirmed'),
      'false',
      'an observed lake failure outranks a confirmation made in the same millisecond',
    );
    assert.equal(response.headers.get('x-market-data-refresh'), 'degraded');
  } finally {
    snapshotRead.mock.restore();
    lakeStatus = 200;
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('stock limits are clamped before the lake request', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;

  await GET(new Request('https://app.example.test/api/stocks?symbol=LIM1&interval=1d&limit=-10'));
  await GET(
    new Request('https://app.example.test/api/stocks?symbol=LIM2&interval=1d&limit=9000.9'),
  );

  assert.equal(new URL(requestedUrls[0]!).searchParams.get('limit'), '1');
  assert.equal(new URL(requestedUrls[1]!).searchParams.get('limit'), '5000');
});

test('historical pagination neither reads nor writes the current snapshot fallback', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const url =
    'https://app.example.test/api/stocks?symbol=HIST&interval=1d&limit=50&endTime=1787319000000&confirm=true';
  const successful = await GET(new Request(url));
  assert.equal(successful.status, 200);
  assert.equal(successful.headers.get('x-candle-cache'), 'miss');
  assert.equal(successful.headers.get('x-candle-confirmed'), 'false');
  assert.equal(new URL(requestedUrls[0]!).searchParams.has('refreshTail'), false);

  requestedUrls.length = 0;
  lakeStatus = 503;
  const unavailable = await GET(new Request(url));
  assert.equal(unavailable.status, 502);
  assert.equal(requestedUrls.length, 1);
});

test('historical pagination accepts early-1970 timestamps and rejects unsafe bounds', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=HIST&interval=1d&endTime=';
  const response = await GET(new Request(`${url}138599999`));
  assert.equal(response.status, 200);
  assert.equal(new URL(requestedUrls[0]!).searchParams.get('endTime'), '138599999');
  for (const invalid of ['0', '-1', '1.5', '9007199254740992', 'Infinity']) {
    assert.equal((await GET(new Request(`${url}${invalid}`))).status, 400);
  }
});

test('snapshot store validates identity and preserves history across small SSE tails', async () => {
  const values = new Map<string, unknown>();
  const reads = new Map<string, number>();
  const ttls: number[] = [];
  let now = Date.UTC(2026, 7, 28, 12);
  const cache = {
    get: async <Value,>(key: string): Promise<Value | null> => {
      reads.set(key, (reads.get(key) ?? 0) + 1);
      return (values.get(key) as Value | undefined) ?? null;
    },
    set: async (key: string, value: unknown, ttlMs: number) => {
      values.set(key, structuredClone(value));
      ttls.push(ttlMs);
    },
  };
  const store = createStockCandleSnapshotStore({
    cache,
    maxCandles: 5,
    maxEntries: 2,
    now: () => now,
  });
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: ' ui ',
    interval: '1d',
  });
  const otherPolicyKey = stockCandleSnapshotKey({ ...identity, interval: '1h' });
  assert.equal(identity.symbol, 'UI');
  assert.notEqual(stockCandleSnapshotKey(identity), otherPolicyKey);
  assert.match(stockCandleSnapshotKey(identity), /regular:split-adjusted$/);

  const base = [
    [100, 10, 12, 9, 11, 100],
    [200, 11, 13, 10, 12, 200],
    [300, 12, 14, 11, 13, 300],
  ];
  const initial = await store.storeSnapshot(identity, base, {
    confirmed: true,
    coverageLimit: 5,
  });
  assert.ok(initial);
  assert.equal(ttls[0], STOCK_CANDLE_SNAPSHOT_RETENTION_MS);
  const confirmedAt = initial.confirmedAt;

  now += 1_000;
  const merged = await store.mergeTail(
    identity,
    [
      [300, 12, 15, 11, 14, 350],
      [400, 14, 16, 13, 15, 400],
    ],
    { confirmed: false, coverageLimit: 2 },
  );
  assert.ok(merged);
  assert.equal(merged.confirmedAt, confirmedAt, 'a degraded tail cannot claim freshness');
  assert.deepEqual(merged.candles, [
    [100, 10, 12, 9, 11, 100],
    [200, 11, 13, 10, 12, 200],
    [300, 12, 15, 11, 14, 350],
    [400, 14, 16, 13, 15, 400],
  ]);
  assert.deepEqual(sliceStockCandleSnapshot(merged, 2), [
    [300, 12, 15, 11, 14, 350],
    [400, 14, 16, 13, 15, 400],
  ]);

  const tailOnlyIdentity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'TAIL',
    interval: '1d',
  });
  assert.equal(
    await store.mergeTail(tailOnlyIdentity, [[400, 14, 16, 13, 15, 400]], {
      confirmed: true,
      coverageLimit: 1,
    }),
    null,
  );
  assert.equal(values.has(stockCandleSnapshotKey(tailOnlyIdentity)), false);
  assert.equal(parseCanonicalStockCandleTuples([...base].reverse()), null);
  assert.equal(
    await store.storeSnapshot(identity, [[500, 10, 9, 8, 10, 1]], {
      confirmed: true,
      coverageLimit: 5,
    }),
    null,
  );

  now += 1_000;
  const authoritative = await store.storeSnapshot(
    identity,
    [
      [100, 10, 12, 9, 11, 100],
      [400, 14, 16, 13, 15, 400],
    ],
    { confirmed: true, coverageLimit: 5 },
  );
  assert.ok(authoritative);
  assert.deepEqual(
    authoritative.candles,
    [
      [100, 10, 12, 9, 11, 100],
      [400, 14, 16, 13, 15, 400],
    ],
    'a confirmed full refresh removes cached rows absent from the canonical suffix',
  );

  now += 1_000;
  const partialHistory = await store.storeSnapshot(
    identity,
    [
      [300, 12, 15, 11, 14, 350],
      [500, 15, 17, 14, 16, 500],
    ],
    { confirmed: true, coverageLimit: 5 },
  );
  assert.ok(partialHistory);
  assert.deepEqual(
    partialHistory.candles,
    [
      [100, 10, 12, 9, 11, 100],
      [300, 12, 15, 11, 14, 350],
      [500, 15, 17, 14, 16, 500],
    ],
    'a short latest-N response preserves canonical rows older than its proven suffix boundary',
  );

  now += 1_000;
  const emptyLatestWindow = await store.storeSnapshot(identity, [], {
    confirmed: true,
    coverageLimit: 5,
  });
  assert.ok(emptyLatestWindow);
  assert.deepEqual(emptyLatestWindow.candles, [], 'a fresh empty database read is a tombstone');

  now += 1_000;
  const restored = await store.storeSnapshot(identity, partialHistory.candles, {
    confirmed: true,
    coverageLimit: 5,
  });
  assert.ok(restored);
  now += 1_000;
  const degradedEmpty = await store.storeSnapshot(identity, [], {
    confirmed: false,
    coverageLimit: 5,
  });
  assert.ok(degradedEmpty);
  assert.deepEqual(
    degradedEmpty.candles,
    restored.candles,
    'an unconfirmed empty refresh cannot erase the outage fallback',
  );
  assert.equal(degradedEmpty.confirmedAt, restored.confirmedAt);

  const expiredStore = createStockCandleSnapshotStore({
    cache,
    maxCandles: 5,
    now: () => now + STOCK_CANDLE_SNAPSHOT_RETENTION_MS + 1,
  });
  assert.equal(await expiredStore.get(identity), null);

  const lruStore = createStockCandleSnapshotStore({ cache, maxEntries: 2, now: () => now });
  const identities = ['AAA', 'BBB', 'CCC'].map((symbol) =>
    createStockCandleSnapshotIdentity({ venue: 'stocks', symbol, interval: '1d' }),
  );
  await lruStore.storeSnapshot(identities[0]!, base, { confirmed: true, coverageLimit: 3 });
  await lruStore.storeSnapshot(identities[1]!, base, { confirmed: true, coverageLimit: 3 });
  await lruStore.get(identities[0]!);
  await lruStore.storeSnapshot(identities[2]!, base, { confirmed: true, coverageLimit: 3 });
  const evictedKey = stockCandleSnapshotKey(identities[1]!);
  const readsBefore = reads.get(evictedKey) ?? 0;
  await lruStore.get(identities[1]!);
  assert.equal(reads.get(evictedKey), readsBefore + 1, 'least-recently-used L1 entry is evicted');
});

test('an unavailable cache never becomes a stock response latency gate', async () => {
  const never = new Promise<never>(() => {});
  const store = createStockCandleSnapshotStore({
    cache: {
      get: async <Value,>(): Promise<Value | null> => never,
      set: async (): Promise<void> => never,
    },
    cacheDeadlineMs: 5,
  });
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'STALL',
    interval: '1d',
  });
  const startedAt = Date.now();

  assert.equal(await store.get(identity), null);
  const snapshot = await store.storeSnapshot(identity, [[100, 10, 12, 9, 11, 100]], {
    confirmed: true,
    coverageLimit: 1,
  });

  assert.ok(snapshot);
  assert.ok(Date.now() - startedAt < 500, 'optional L2 timeouts remain tightly bounded');
});

test('a snapshot older than the immediate bound waits briefly and prefers the refresh', async () => {
  // A chart opened just after an opening bell was answered from a window stored before it:
  // production served MRNA a 96-minute-old snapshot ending on the previous session, which
  // is how a daily pane came to have no current-day candle at all.
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=AGED&interval=1d&limit=100';
  await GET(new Request(baseUrl));
  await new Promise((resolve) => setImmediate(resolve));

  const storedAt = Date.now();
  mock.timers.enable({ apis: ['Date'], now: storedAt });
  try {
    mock.timers.setTime(storedAt + 60_000);
    requestedUrls.length = 0;
    let releaseRefresh!: (response: Response) => void;
    pendingLakeResponse = new Promise<Response>((resolve) => {
      releaseRefresh = resolve;
    });

    let settled = false;
    const request = GET(new Request(baseUrl)).then((response) => {
      settled = true;
      return response;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, 'a window this old must not answer for the forming interval');

    const refreshed = [[1_787_405_400_000, 601, 604, 598, 603, 512_000]];
    releaseRefresh(
      new Response(JSON.stringify(refreshed), {
        headers: { 'x-market-data-refresh': 'fresh' },
        status: 200,
      }),
    );
    const response = await request;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), refreshed);
    assert.equal(response.headers.get('x-candle-cache'), 'fresh');
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
  } finally {
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('an aged snapshot still paints when the refresh misses its grace window', async () => {
  requestedUrls.length = 0;
  lakeStatus = 200;
  const baseUrl = 'https://app.example.test/api/stocks?symbol=SLOW&interval=1d&limit=100';
  await GET(new Request(baseUrl));
  await new Promise((resolve) => setImmediate(resolve));

  const storedAt = Date.now();
  mock.timers.enable({ apis: ['Date'], now: storedAt });
  try {
    mock.timers.setTime(storedAt + 4 * 60 * 60 * 1000);
    requestedUrls.length = 0;
    let releaseRefresh!: (response: Response) => void;
    pendingLakeResponse = new Promise<Response>((resolve) => {
      releaseRefresh = resolve;
    });

    // Waiting on the refresh is a courtesy, never a latency gate: an opening-bell herd can
    // hold the lake past the grace window and the chart must still paint.
    const response = await GET(new Request(baseUrl));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-candle-cache'), 'stale');
    assert.equal(response.headers.get('x-candle-confirmed'), 'false');
    assert.equal(requestedUrls.length, 1, 'the background refresh is still kept alive');

    releaseRefresh(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
  } finally {
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('a cold partial bootstrap waits for repair instead of completing with two stale bars', async () => {
  const stale = [
    [Date.parse('2026-09-08T13:30:00Z'), 490, 500, 480, 490.79, 100],
    [Date.parse('2026-09-08T14:30:00Z'), 490, 500, 480, 490.79, 100],
  ];
  const latestTime = Date.parse('2026-09-11T20:00:00Z');
  const repaired = Array.from({ length: 300 }, (_, index) => [
    latestTime - (299 - index) * 3_600_000,
    490,
    500,
    480,
    495.63,
    100,
  ]);
  let releaseRepair!: (response: Response) => void;
  const repair = new Promise<Response>((resolve) => {
    releaseRepair = resolve;
  });
  const requests: URL[] = [];
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(url);
    return url.searchParams.get('partial') === 'true'
      ? new Response(JSON.stringify(stale), { headers: { 'x-market-data-refresh': 'degraded' } })
      : repair;
  });
  let settled = false;
  const request = GET(
    new Request(
      'https://app.example.test/api/stocks?symbol=COLDPARTIAL&interval=1h&limit=300&partial=true',
    ),
  ).then((response) => {
    settled = true;
    return response;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 2, 'partial read and full repair must share the existing path');
    assert.equal(settled, false, 'two stale rows cannot finish an uncached 300-bar opening load');
    releaseRepair(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    const response = await request;
    assert.deepEqual(await response.json(), repaired);
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    assert.equal(response.headers.get('x-candle-last-time-ms'), String(latestTime));
    assert.equal(response.headers.get('x-candle-bar-count'), '300');
    assert.ok(Number(response.headers.get('x-candle-confirmed-at-ms')) > 0);
    assert.ok(Number(response.headers.get('x-candle-confirmed-age-ms')) >= 0);
  } finally {
    releaseRepair(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    await request;
    await new Promise((resolve) => setImmediate(resolve));
    fetchMock.mock.restore();
  }
});

test('a recently stored degraded snapshot still waits for its old confirmation to refresh', async () => {
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'DEGRADEDAGE',
    interval: '1w',
  });
  const initial = [[Date.parse('2026-09-07T04:00:00Z'), 310, 340, 300, 316.27, 100]];
  const repaired = [[Date.parse('2026-09-07T04:00:00Z'), 310, 340, 300, 332.27, 200]];
  const seeded = await stockCandleSnapshotStore.storeSnapshot(identity, initial, {
    confirmed: true,
    coverageLimit: 300,
  });
  assert.ok(seeded);
  mock.timers.enable({ apis: ['Date'], now: seeded.storedAt + 60_000 });
  const snapshotRead = mock.method(stockCandleSnapshotStore, 'get', async () => ({
    ...seeded,
    storedAt: Date.now(),
    confirmedAt: seeded.confirmedAt,
  }));
  let releaseRefresh!: (response: Response) => void;
  pendingLakeResponse = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  let request: Promise<Response> | undefined;
  try {
    let settled = false;
    request = GET(
      new Request('https://app.example.test/api/stocks?symbol=DEGRADEDAGE&interval=1w&limit=300'),
    ).then((response) => {
      settled = true;
      return response;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, 'degraded writes must not reset confirmation freshness');
    releaseRefresh(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    assert.deepEqual(await (await request).json(), repaired);
  } finally {
    releaseRefresh(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    await request;
    snapshotRead.mock.restore();
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('an aged partial snapshot waits for full refresh rather than its degraded cache-only read', async () => {
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'AGEDPARTIAL',
    interval: '1M',
  });
  const old = [[Date.parse('2026-09-01T04:00:00Z'), 310, 340, 300, 309.9, 100]];
  const fresh = [[Date.parse('2026-09-01T04:00:00Z'), 310, 340, 300, 332.27, 200]];
  const seeded = await stockCandleSnapshotStore.storeSnapshot(identity, old, {
    confirmed: true,
    coverageLimit: 300,
  });
  assert.ok(seeded);
  mock.timers.enable({ apis: ['Date'], now: seeded.storedAt + 60_000 });
  let releaseRefresh!: (response: Response) => void;
  const full = new Promise<Response>((resolve) => {
    releaseRefresh = resolve;
  });
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) =>
    new URL(String(input)).searchParams.get('partial') === 'true'
      ? new Response(JSON.stringify(old), { headers: { 'x-market-data-refresh': 'degraded' } })
      : full,
  );
  let settled = false;
  const request = GET(
    new Request(
      'https://app.example.test/api/stocks?symbol=AGEDPARTIAL&interval=1M&limit=300&partial=true',
    ),
  ).then((response) => {
    settled = true;
    return response;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      settled,
      false,
      'the quick partial read is not the refresh the stale grace awaits',
    );
    releaseRefresh(
      new Response(JSON.stringify(fresh), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    assert.deepEqual(await (await request).json(), fresh);
  } finally {
    releaseRefresh(
      new Response(JSON.stringify(fresh), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    await request;
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
    fetchMock.mock.restore();
  }
});

test('a delayed degraded read cannot replace a snapshot confirmed after that read began', async () => {
  let now = 1_000;
  const values = new Map<string, unknown>();
  const store = createStockCandleSnapshotStore({
    now: () => now,
    cache: {
      get: async <Value,>(key: string) => (values.get(key) as Value | undefined) ?? null,
      set: async (key: string, value: unknown) => {
        values.set(key, value);
      },
    },
  });
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'LATERCONFIRMED',
    interval: '1M',
  });
  const old = [[Date.parse('2026-09-01T04:00:00Z'), 310, 340, 300, 309.9, 100]];
  const fresh = [[Date.parse('2026-09-01T04:00:00Z'), 310, 340, 300, 332.27, 200]];
  now = 2_000;
  const confirmed = await store.storeSnapshot(identity, fresh, {
    confirmed: true,
    coverageLimit: 300,
  });
  now = 3_000;
  const result = await store.storeSnapshot(identity, old, {
    confirmed: false,
    coverageLimit: 1,
    observedAt: 1_000,
  });
  assert.deepEqual(
    result,
    confirmed,
    'older degraded work cannot change prices or reset cache age',
  );
});

test('a cold full-size partial bootstrap waits for the repair instead of painting yesterday', async () => {
  // The production shape behind a chart opening on the previous close: no Redis window,
  // and a cache-only lake read with the full requested depth whose newest row is the
  // previous session. Depth alone used to let it answer, so the pane painted yesterday's
  // close and jumped when the stream delivered today's bar.
  const yesterday = Date.parse('2026-09-28T13:30:00Z');
  const today = Date.parse('2026-09-29T13:30:00Z');
  const daily = (latest: number, close: number) =>
    Array.from({ length: 300 }, (_, index) => [
      latest - (299 - index) * 86_400_000,
      14,
      15,
      13,
      index === 299 ? close : 14,
      100,
    ]);
  const stored = daily(yesterday, 14.14);
  const repaired = daily(today, 13.74);
  let releaseRepair!: (response: Response) => void;
  const repair = new Promise<Response>((resolve) => {
    releaseRepair = resolve;
  });
  const requests: URL[] = [];
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(url);
    return url.searchParams.get('partial') === 'true'
      ? new Response(JSON.stringify(stored), { headers: { 'x-market-data-refresh': 'degraded' } })
      : repair;
  });
  let settled = false;
  const request = GET(
    new Request(
      'https://app.example.test/api/stocks?symbol=COLDDAILY&interval=1d&limit=300&partial=true',
    ),
  ).then((response) => {
    settled = true;
    return response;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 2, 'the full repair starts right after the cache-only read');
    assert.equal(settled, false, "a full-depth window ending yesterday is not today's chart");
    releaseRepair(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    const response = await request;
    assert.deepEqual(await response.json(), repaired);
    assert.equal(response.headers.get('x-candle-confirmed'), 'true');
    assert.equal(response.headers.get('x-candle-last-time-ms'), String(today));
  } finally {
    releaseRepair(
      new Response(JSON.stringify(repaired), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    await request;
    await new Promise((resolve) => setImmediate(resolve));
    fetchMock.mock.restore();
  }
});

test('a cold full-size partial bootstrap still paints when its repair misses the grace', async () => {
  const yesterday = Date.parse('2026-09-28T13:30:00Z');
  const stored = Array.from({ length: 300 }, (_, index) => [
    yesterday - (299 - index) * 86_400_000,
    14,
    15,
    13,
    14.14,
    100,
  ]);
  let releaseRepair!: (response: Response) => void;
  const repair = new Promise<Response>((resolve) => {
    releaseRepair = resolve;
  });
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) =>
    new URL(String(input)).searchParams.get('partial') === 'true'
      ? new Response(JSON.stringify(stored), { headers: { 'x-market-data-refresh': 'degraded' } })
      : repair,
  );
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const request = GET(
      new Request(
        'https://app.example.test/api/stocks?symbol=COLDSLOW&interval=1d&limit=300&partial=true',
      ),
    );
    for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    // A lake held past the grace (an opening-bell herd, a slow provider) must not hold the
    // chart blank: the stored rows remain the answer, visibly unconfirmed.
    mock.timers.tick(1_500);
    const response = await request;
    assert.deepEqual(await response.json(), stored);
    assert.equal(response.headers.get('x-candle-confirmed'), 'false');
    assert.equal(response.headers.get('x-market-data-refresh'), 'degraded');
  } finally {
    mock.timers.reset();
    releaseRepair(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
    await new Promise((resolve) => setImmediate(resolve));
    fetchMock.mock.restore();
  }
});

test('failed cold repair retains its degraded preview without inventing a zero cache age', async () => {
  const latestTime = Date.parse('2026-09-08T14:30:00Z');
  const stale = [[latestTime, 490, 500, 480, 490.79, 100]];
  let requests = 0;
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    requests += 1;
    return new URL(String(input)).searchParams.get('partial') === 'true'
      ? new Response(JSON.stringify(stale), { headers: { 'x-market-data-refresh': 'degraded' } })
      : new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 });
  });
  try {
    const response = await GET(
      new Request(
        'https://app.example.test/api/stocks?symbol=PARTIALFAIL&interval=1h&limit=300&partial=true',
      ),
    );
    assert.equal(requests, 2, 'one failed full repair is enough; no retry loop');
    assert.deepEqual(await response.json(), stale);
    assert.equal(response.headers.get('x-candle-confirmed'), 'false');
    assert.equal(response.headers.get('x-candle-last-time-ms'), String(latestTime));
    assert.equal(response.headers.get('x-candle-bar-count'), '1');
    assert.equal(response.headers.get('x-candle-age-ms'), null);
    assert.equal(response.headers.get('x-candle-confirmed-at-ms'), null);
    assert.equal(response.headers.get('x-candle-confirmed-age-ms'), null);
  } finally {
    await new Promise((resolve) => setImmediate(resolve));
    fetchMock.mock.restore();
  }
});

test('the lake tail verdict reaches the response without being interpreted', async () => {
  // `x-market-data-refresh` is a closed three-token vocabulary the lake collapses its newer
  // verdicts onto, so a tail refresh that obtained no bars is reported as `fresh` there and is
  // indistinguishable from a real one. This is the only place that distinction survives.
  lakeStatus = 200;
  pendingLakeResponse = Promise.resolve(
    new Response(JSON.stringify(lakeCandles), {
      headers: {
        'x-market-data-refresh': 'fresh',
        'x-market-data-tail-state': 'fresh-unverified',
      },
      status: 200,
    }),
  );

  const unverified = await GET(
    new Request('https://app.test/api/stocks?symbol=FONR&interval=1d&limit=1'),
  );
  assert.equal(unverified.status, 200);
  assert.equal(unverified.headers.get('x-market-data-tail-state'), 'fresh-unverified');
  // The collapsed token, and the authority it carries, are deliberately unchanged: a delisted
  // symbol's stored series is complete, so it stays confirmed.
  assert.equal(unverified.headers.get('x-market-data-refresh'), 'fresh');
  assert.equal(unverified.headers.get('x-candle-confirmed'), 'true');
});

test('an older lake that sends no tail verdict simply omits the header', async () => {
  lakeStatus = 200;
  const response = await GET(
    new Request('https://app.test/api/stocks?symbol=MSFT&interval=1d&limit=1'),
  );
  assert.equal(response.status, 200);
  // Absent, not guessed at: the header is echoed or it is not there. No default is invented,
  // because a missing verdict is exactly the mixed-version case and inventing one would give
  // the collapse something to disagree with.
  assert.equal(response.headers.get('x-market-data-tail-state'), null);
});

// The half of the #455 defect that survived #460: the lake stopped claiming a freshness it
// never observed, but `x-market-data-refresh` collapses `fresh-unverified` onto `fresh`, so
// every such request still minted a durable `confirmedAt` -- written to Redis for seven days
// and re-stamped by the SSE relay on every poll -- from a refresh that returned no rows.

/** Answers the next lake call with the collapsed token plus an explicit tail verdict. */
const answerNextLakeCallWith = (tailState: string) => {
  pendingLakeResponse = Promise.resolve(
    new Response(JSON.stringify(lakeCandles), {
      headers: { 'x-market-data-refresh': 'fresh', 'x-market-data-tail-state': tailState },
      status: 200,
    }),
  );
};

test('a tail refresh that obtained no bars keeps the confirmation it did not make', async () => {
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=TAILSTAMP&interval=1d&limit=100';

  // Seed on the real clock: the snapshot is written after the response through
  // `continueAfterResponse` and the store does not see `mock.timers`, so a pinned clock here
  // would stamp `confirmedAt` from the wall clock anyway and leave the timelines apart.
  const seeded = await GET(new Request(url));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seeded.headers.get('x-candle-confirmed'), 'true');
  // Read the seed from the STORE, not from its response header. The route stamps the header
  // when it answers and the store stamps its own row during the write that follows, so the
  // two are separate `Date.now()` calls that differ by a millisecond often enough to flake.
  // The follow-up reports the stored value, so that is what it has to be compared against.
  const seededSnapshot = await stockCandleSnapshotStore.get(
    createStockCandleSnapshotIdentity({ venue: 'stocks', symbol: 'TAILSTAMP', interval: '1d' }),
  );
  assert.ok(seededSnapshot?.confirmedAt != null, 'the seeding refresh must confirm the series');
  const confirmedAt = seededSnapshot.confirmedAt;

  // Past the 30s immediacy gate, so the follow-up re-reads the lake rather than being
  // answered from the snapshot outright.
  const elapsedMs = 10 * 60_000;
  mock.timers.enable({ apis: ['Date'], now: confirmedAt });
  try {
    mock.timers.setTime(confirmedAt + elapsedMs);
    answerNextLakeCallWith('fresh-unverified');
    const unverified = await GET(new Request(url));
    await new Promise((resolve) => setImmediate(resolve));

    // Unchanged, and deliberately so: withholding the flag or the rows is the cascade
    // docs/findings-delisted-symbols-confirmed-fresh.md forbids, and for a series that has
    // simply ended `confirmed: true` is the right answer.
    assert.equal(unverified.headers.get('x-candle-confirmed'), 'true');
    assert.equal((await unverified.json()).length, lakeCandles.length);
    // What changes: the stamp still says when the tail was last actually seen, rather than
    // when a request last failed to see it.
    assert.equal(unverified.headers.get('x-candle-confirmed-at-ms'), String(confirmedAt));
    assert.equal(unverified.headers.get('x-candle-confirmed-age-ms'), String(elapsedMs));
  } finally {
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('a proven tail still re-dates the confirmation', async () => {
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=TAILFRESH&interval=1d&limit=100';
  const seeded = await GET(new Request(url));
  await new Promise((resolve) => setImmediate(resolve));
  const confirmedAt = Number(seeded.headers.get('x-candle-confirmed-at-ms'));

  const elapsedMs = 10 * 60_000;
  mock.timers.enable({ apis: ['Date'], now: confirmedAt });
  try {
    mock.timers.setTime(confirmedAt + elapsedMs);
    answerNextLakeCallWith('fresh');
    const proven = await GET(new Request(url));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(proven.headers.get('x-candle-confirmed'), 'true');
    assert.equal(proven.headers.get('x-candle-confirmed-at-ms'), String(confirmedAt + elapsedMs));
    assert.equal(proven.headers.get('x-candle-confirmed-age-ms'), '0');
  } finally {
    mock.timers.reset();
    await new Promise((resolve) => setImmediate(resolve));
  }
});

test('a deferred tail is reported as itself, not as an unverified one', async () => {
  // The verdict above is only worth echoing because it now means one thing. `deferred` is the
  // read that did no upstream work at all, because a concurrent one held the tail-refresh
  // claim -- routine for a charted symbol, since the claim bucket and the SSE relay's poll
  // share a ten-second period. While it shared `fresh-unverified`'s token, an operator reading
  // that header would have counted ordinary contention as a dark upstream.
  lakeStatus = 200;
  answerNextLakeCallWith('deferred');

  const deferred = await GET(
    new Request('https://app.test/api/stocks?symbol=DEFER&interval=1d&limit=1'),
  );
  assert.equal(deferred.status, 200);
  assert.equal(deferred.headers.get('x-market-data-tail-state'), 'deferred');
  // Echoed uninterpreted, like every other verdict: the app gains no new authority from it.
  assert.equal(deferred.headers.get('x-market-data-refresh'), 'fresh');
  assert.equal(deferred.headers.get('x-candle-confirmed'), 'true');
});

test('a deferred tail does not re-date the confirmation either', async () => {
  // The regression this split could have caused. `lakeTailRefreshWasProven` excluded
  // `fresh-unverified` by name; `deferred` arrived afterwards and a bare `!==` test would have
  // counted it as proof. It is the verdict a charted symbol's read reports whenever it races
  // the relay, so the stamp would have been re-dated on nearly every one of them -- reopening
  // the defect the gate exists to close, in its most common case.
  lakeStatus = 200;
  const url = 'https://app.example.test/api/stocks?symbol=DEFERSTAMP&interval=1d&limit=100';

  await GET(new Request(url));
  await new Promise((resolve) => setImmediate(resolve));
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'DEFERSTAMP',
    interval: '1d',
  });
  const seeded = await stockCandleSnapshotStore.get(identity);
  assert.ok(seeded?.confirmedAt);

  answerNextLakeCallWith('deferred');
  const response = await GET(new Request(url));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(response.status, 200);

  const after = await stockCandleSnapshotStore.get(identity);
  assert.equal(
    after?.confirmedAt,
    seeded.confirmedAt,
    'a read that never called upstream cannot re-date the confirmation',
  );
  // And it keeps the last real one rather than discarding it.
  assert.equal(response.headers.get('x-candle-confirmed'), 'true');
});

test('an extended-hours read uses its own lake venue and snapshot and echoes its session', async () => {
  lakeStatus = 200;
  lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  requestedUrls.length = 0;
  const extended = await GET(
    new Request('https://app.example.test/api/stocks?symbol=ETHX&interval=1h&limit=100&session=extended'),
  );
  assert.equal(extended.status, 200);
  assert.equal(extended.headers.get('x-candle-session'), 'extended');
  assert.equal(new URL(requestedUrls[0]!).searchParams.get('venue'), 'stocks_extended');

  // The regular series of the same symbol and interval never answers from the extended snapshot.
  lakeStatus = 503;
  const regular = await GET(
    new Request('https://app.example.test/api/stocks?symbol=ETHX&interval=1h&limit=100'),
  );
  assert.equal(regular.status, 502);
  assert.equal(regular.headers.get('x-candle-session'), 'regular');

  // Daily bars, an index and a foreign listing have no extended hours: they read and echo regular.
  lakeStatus = 200;
  for (const query of [
    'symbol=ETHX&interval=1d',
    'symbol=%5EGSPC&interval=1h',
    'symbol=VOD.L&interval=1h',
  ]) {
    requestedUrls.length = 0;
    const response = await GET(
      new Request(`https://app.example.test/api/stocks?${query}&limit=100&session=extended`),
    );
    assert.equal(response.status, 200, query);
    assert.equal(response.headers.get('x-candle-session'), 'regular', query);
    assert.notEqual(new URL(requestedUrls[0]!).searchParams.get('venue'), 'stocks_extended', query);
  }

  const invalid = await GET(
    new Request('https://app.example.test/api/stocks?symbol=ETHX&interval=1h&session=overnight'),
  );
  assert.equal(invalid.status, 400);
});

test('a lake that predates extended hours fails the read closed and stores nothing', async () => {
  // An older lake refuses the venue outright.
  lakeStatus = 400;
  const response = await GET(
    new Request('https://app.example.test/api/stocks?symbol=ETHY&interval=5m&limit=100&session=extended'),
  );
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('x-candle-session'), 'extended');
  assert.equal(
    await stockCandleSnapshotStore.get(
      createStockCandleSnapshotIdentity({
        venue: 'stocks_extended',
        symbol: 'ETHY',
        interval: '5m',
        session: 'extended',
      }),
    ),
    null,
  );
});
