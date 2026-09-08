import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';

const requestedUrls: string[] = [];
let lakeStatus = 503;
let lakeCandles: unknown[] = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
let pendingLakeResponse: Promise<Response> | null = null;
let lakeAdjustmentEpoch = '0';
let lakeAdjustmentPending = false;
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
        headers: {
          'x-market-data-refresh': 'fresh',
          'x-stock-adjustment-epoch': lakeAdjustmentEpoch,
        },
        status: 200,
      })
    : new Response(JSON.stringify({ error: 'unavailable' }), {
        status: lakeStatus,
        headers: {
          'x-stock-adjustment-epoch': lakeAdjustmentEpoch,
          ...(lakeAdjustmentPending ? { 'x-stock-adjustment-pending': 'true' } : {}),
        },
      });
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
  assert.equal(response.headers.get('x-candle-confirmed'), 'false');
  assert.ok(Number(response.headers.get('x-candle-age-ms')) >= 0);
  assert.equal(requestedUrls.length, 1, 'a shared background lake refresh still starts');

  releaseRefresh(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
  await refreshResponse;
  await new Promise((resolve) => setImmediate(resolve));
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
  assert.equal(degraded.headers.get('x-candle-confirmed'), 'false');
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
    assert.equal(response.headers.get('x-candle-confirmed'), 'false');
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
    assert.equal(laterOutage.headers.get('x-candle-confirmed'), 'false');
    assert.deepEqual(await laterOutage.json(), []);
  } finally {
    lakeStatus = 200;
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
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

test('empty degraded historical windows remain retryable without marking adjustment pending', async () => {
  const url =
    'https://app.example.test/api/stocks?symbol=HRETRY&interval=1d&limit=50&endTime=1787319000000';
  pendingLakeResponse = Promise.resolve(
    new Response(JSON.stringify([]), {
      headers: { 'x-market-data-refresh': 'degraded', 'x-stock-adjustment-epoch': '1' },
    }),
  );
  const unavailable = await GET(new Request(url));
  assert.equal(unavailable.status, 502);
  assert.equal(unavailable.headers.get('x-market-data-refresh'), 'degraded');
  assert.equal(unavailable.headers.get('x-candle-confirmed'), 'false');
  assert.equal(unavailable.headers.get('x-stock-adjustment-epoch'), '1');
  assert.equal(unavailable.headers.get('x-stock-adjustment-pending'), null);
  assert.equal((await unavailable.json()).error.code, 'UNAVAILABLE');

  pendingLakeResponse = Promise.resolve(
    new Response(JSON.stringify([]), {
      headers: { 'x-market-data-refresh': 'fresh', 'x-stock-adjustment-epoch': '1' },
    }),
  );
  const recovered = await GET(new Request(url));
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), []);
  assert.equal(recovered.headers.get('x-market-data-refresh'), 'not-requested');
});

test('nonempty degraded historical windows remain displayable at their established epoch', async () => {
  const candles = [[1_787_319_000_000, 50, 51, 49, 50, 100]];
  pendingLakeResponse = Promise.resolve(
    new Response(JSON.stringify(candles), {
      headers: { 'x-market-data-refresh': 'degraded', 'x-stock-adjustment-epoch': '1' },
    }),
  );
  const response = await GET(
    new Request(
      'https://app.example.test/api/stocks?symbol=HPARTIAL&interval=1d&limit=50&endTime=1787319000000',
    ),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), candles);
  assert.equal(response.headers.get('x-market-data-refresh'), 'degraded');
  assert.equal(response.headers.get('x-candle-confirmed'), 'false');
  assert.equal(response.headers.get('x-stock-adjustment-epoch'), '1');
  assert.equal(response.headers.get('x-stock-adjustment-pending'), null);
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

test('a split epoch replaces all cached history and forwards through current and historical reads', async () => {
  const { stockCandleSnapshotStore } = await import('../lib/stock-candle-snapshot-cache.ts');
  const symbol = 'EPOCH';
  const base = 'https://app.example.test/api/stocks?symbol=EPOCH&interval=1d&limit=3';
  const previous = [
    [100, 20, 24, 18, 22, 100],
    [200, 22, 26, 20, 24, 200],
  ];
  const adjusted = [[200, 11, 13, 10, 12, 400]];
  const oldIdentity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol,
    interval: '1d',
  });
  try {
    lakeStatus = 200;
    lakeCandles = previous;
    assert.equal((await GET(new Request(base))).headers.get('x-stock-adjustment-epoch'), '0');
    await new Promise((resolve) => setImmediate(resolve));
    lakeAdjustmentEpoch = '1';
    lakeCandles = adjusted;
    const refreshed = await GET(new Request(`${base}&confirm=true`));
    assert.equal(refreshed.headers.get('x-stock-adjustment-epoch'), '1');
    assert.deepEqual(await refreshed.json(), adjusted);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await stockCandleSnapshotStore.get(oldIdentity), null);
    const identity = createStockCandleSnapshotIdentity({ venue: 'stocks', symbol, interval: '1d' });
    assert.deepEqual((await stockCandleSnapshotStore.get(identity))?.candles, adjusted);
    const historical = await GET(new Request(`${base}&endTime=1000`));
    assert.equal(historical.headers.get('x-stock-adjustment-epoch'), '1');
    lakeStatus = 503;
    const fallback = await GET(new Request(`${base}&confirm=true`));
    assert.equal(fallback.headers.get('x-candle-confirmed'), 'false');
    assert.equal(fallback.headers.get('x-stock-adjustment-epoch'), '1');
    assert.deepEqual(await fallback.json(), adjusted, 'the old prefix cannot survive a new epoch');
  } finally {
    lakeStatus = 200;
    lakeAdjustmentEpoch = '0';
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});

test('repair-pending lake responses suppress cached candles for current and historical requests', async () => {
  const base = 'https://app.example.test/api/stocks?symbol=PENDING&interval=1d&limit=1';
  try {
    lakeStatus = 200;
    assert.equal((await GET(new Request(base))).status, 200);
    await new Promise((resolve) => setImmediate(resolve));
    lakeStatus = 503;
    lakeAdjustmentPending = true;
    for (const suffix of ['&confirm=true', '', '&endTime=1787319000000']) {
      const response = await GET(new Request(`${base}${suffix}`));
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('x-stock-adjustment-pending'), 'true');
      assert.equal(response.headers.get('x-candle-confirmed'), 'false');
      assert.equal(response.headers.get('x-stock-adjustment-epoch'), '0');
      await new Promise((resolve) => setImmediate(resolve));
    }
    lakeAdjustmentPending = false;
    const offlineDuringRepair = await GET(new Request(base));
    assert.equal(offlineDuringRepair.status, 503);
    assert.equal(offlineDuringRepair.headers.get('x-stock-adjustment-pending'), 'true');
    await new Promise((resolve) => setImmediate(resolve));
    lakeStatus = 200;
    const repaired = await GET(new Request(`${base}&confirm=true`));
    assert.equal(repaired.status, 200);
    assert.equal(repaired.headers.get('x-stock-adjustment-epoch'), '0');
    assert.equal(repaired.headers.get('x-candle-confirmed'), 'true');
  } finally {
    lakeStatus = 200;
    lakeAdjustmentPending = false;
    lakeAdjustmentEpoch = '0';
  }
});

test('a historical epoch advance blocks older in-flight current responses and Redis history', async () => {
  const { stockCandleSnapshotStore } = await import('../lib/stock-candle-snapshot-cache.ts');
  const base = 'https://app.example.test/api/stocks?symbol=EPOCHRACE&interval=1d&limit=3';
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'EPOCHRACE',
    interval: '1d',
  });
  const otherInterval = { ...identity, interval: '1h' };
  const values = new Map<string, unknown>();
  const redisStore = createStockCandleSnapshotStore({
    cache: {
      get: async <Value,>(key: string) => (values.get(key) as Value | undefined) ?? null,
      set: async (key, value) => {
        values.set(key, structuredClone(value));
      },
    },
  });
  const oldRows = [[100, 20, 24, 18, 22, 100]];
  await redisStore.storeSnapshot(identity, oldRows, { confirmed: true, coverageLimit: 3 });
  await redisStore.storeSnapshot(otherInterval, oldRows, { confirmed: true, coverageLimit: 3 });
  let release!: (response: Response) => void;
  pendingLakeResponse = new Promise((resolve) => {
    release = resolve;
  });
  const oldRequest = GET(new Request(`${base}&confirm=true`));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    lakeStatus = 200;
    lakeAdjustmentEpoch = '1';
    lakeCandles = [[100, 10, 12, 9, 11, 200]];
    const historical = await GET(new Request(`${base}&endTime=1000`));
    assert.equal(historical.headers.get('x-stock-adjustment-epoch'), '1');
    release(
      new Response(JSON.stringify(oldRows), {
        headers: { 'x-market-data-refresh': 'fresh', 'x-stock-adjustment-epoch': '0' },
      }),
    );
    const outdated = await oldRequest;
    assert.equal(outdated.status, 503);
    assert.equal(outdated.headers.get('x-candle-confirmed'), 'false');
    assert.equal(await stockCandleSnapshotStore.get(identity), null);
    assert.equal(await redisStore.get(identity), null);
    assert.equal(
      await redisStore.get(otherInterval),
      null,
      'epoch invalidation covers every timeframe',
    );
    const coldStore = createStockCandleSnapshotStore({
      cache: {
        get: async <Value,>(key: string) => (values.get(key) as Value | undefined) ?? null,
        set: async () => {},
      },
    });
    assert.equal(await coldStore.get(identity), null, 'Redis cannot resurrect the prior epoch');
  } finally {
    release(
      new Response(JSON.stringify(oldRows), { headers: { 'x-market-data-refresh': 'fresh' } }),
    );
    await oldRequest;
    lakeAdjustmentEpoch = '0';
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});

test('an observed repair also rejects an old same-epoch response and malformed new-epoch payloads', async () => {
  const {
    getStockAdjustmentState,
    markStockAdjustmentPending,
    observeStockAdjustmentEpoch,
    parseStockAdjustmentEpoch,
    StockAdjustmentPendingError,
  } = await import('../lib/stock-adjustment-state.ts');
  const beforeRepair = getStockAdjustmentState('stocks', 'BARRIER');
  markStockAdjustmentPending('stocks', 'BARRIER', 0);
  assert.throws(
    () => observeStockAdjustmentEpoch('stocks', 'BARRIER', 0, beforeRepair),
    StockAdjustmentPendingError,
  );
  const afterPending = getStockAdjustmentState('stocks', 'BARRIER');
  const accepted = observeStockAdjustmentEpoch('stocks', 'BARRIER', 0, afterPending);
  assert.equal(accepted.pending, false, 'a new request can recover without a split epoch change');
  assert.doesNotThrow(() => observeStockAdjustmentEpoch('stocks', 'BARRIER', 0, accepted));
  markStockAdjustmentPending('stocks', 'BARRIER', 0, beforeRepair);
  assert.equal(getStockAdjustmentState('stocks', 'BARRIER').pending, false);
  assert.throws(
    () => observeStockAdjustmentEpoch('stocks', 'BARRIER', 0, beforeRepair),
    StockAdjustmentPendingError,
  );
  for (const invalid of [null, '', '1.5', '-1', '9007199254740992', '1e3']) {
    assert.equal(parseStockAdjustmentEpoch(invalid), 0);
  }
  assert.equal(parseStockAdjustmentEpoch('123'), 123);

  const base = 'https://app.example.test/api/stocks?symbol=EPOCHBAD&interval=1d&limit=1';
  lakeStatus = 200;
  await GET(new Request(base));
  await new Promise((resolve) => setImmediate(resolve));
  pendingLakeResponse = Promise.resolve(
    new Response('{', {
      headers: { 'x-stock-adjustment-epoch': '1', 'x-market-data-refresh': 'fresh' },
    }),
  );
  const malformed = await GET(new Request(`${base}&confirm=true`));
  assert.equal(
    malformed.status,
    503,
    'new-epoch metadata invalidates the old fallback even if JSON fails',
  );
  assert.equal(malformed.headers.get('x-candle-confirmed'), 'false');
});

test('a post-pending request recovers at the same epoch without sharing an older in-flight reply', async () => {
  const base = 'https://app.example.test/api/stocks?symbol=METADATARETRY&interval=1d&limit=3&confirm=true';
  const rows = [[100, 10, 12, 9, 11, 100]];
  let release!: (response: Response) => void;
  pendingLakeResponse = new Promise((resolve) => { release = resolve; });
  const oldRequest = GET(new Request(base));
  let releasePending!: (response: Response) => void;
  pendingLakeResponse = new Promise((resolve) => { releasePending = resolve; });
  const oldPendingRequest = GET(new Request(base.replace('limit=3', 'limit=4')));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    lakeStatus = 503;
    lakeAdjustmentPending = true;
    const pending = await GET(new Request(`${base}&endTime=1000`));
    assert.equal(pending.status, 503);
    assert.equal(pending.headers.get('x-stock-adjustment-pending'), 'true');

    lakeStatus = 200;
    lakeAdjustmentPending = false;
    lakeCandles = rows;
    const recovered = await GET(new Request(base));
    assert.equal(recovered.status, 200);
    assert.equal(recovered.headers.get('x-stock-adjustment-epoch'), '0');
    assert.equal(recovered.headers.get('x-candle-confirmed'), 'true');
    assert.deepEqual(await recovered.json(), rows);

    release(new Response(JSON.stringify([[100, 20, 24, 18, 22, 50]]), {
      headers: { 'x-stock-adjustment-epoch': '0', 'x-market-data-refresh': 'fresh' },
    }));
    const obsolete = await oldRequest;
    assert.equal(obsolete.status, 503);
    assert.equal(obsolete.headers.get('x-candle-confirmed'), 'false');
    assert.equal(obsolete.headers.get('x-stock-adjustment-pending'), null);
    releasePending(new Response(JSON.stringify({ error: 'old metadata outage' }), {
      status: 503,
      headers: { 'x-stock-adjustment-epoch': '0', 'x-stock-adjustment-pending': 'true' },
    }));
    const obsoletePending = await oldPendingRequest;
    assert.equal(obsoletePending.status, 503);
    assert.equal(obsoletePending.headers.get('x-stock-adjustment-pending'), null);
    const { getStockAdjustmentState } = await import('../lib/stock-adjustment-state.ts');
    assert.equal(getStockAdjustmentState('stocks', 'METADATARETRY').pending, false);
  } finally {
    release(new Response(JSON.stringify(rows), { headers: { 'x-market-data-refresh': 'fresh' } }));
    releasePending(new Response(JSON.stringify(rows), { headers: { 'x-market-data-refresh': 'fresh' } }));
    await oldRequest;
    await oldPendingRequest;
    lakeStatus = 200;
    lakeAdjustmentPending = false;
    lakeCandles = [[1_787_319_000_000, 597, 597, 515, 559, 448_400]];
  }
});
