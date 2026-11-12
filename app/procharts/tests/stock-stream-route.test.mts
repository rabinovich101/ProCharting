import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import type { AdmissionRequest } from '../lib/distributed-admission.ts';

const originalFetch = globalThis.fetch;
const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'https://lake.example.test';

const uiTime = Date.parse('2026-08-21T13:30:00Z');
const uiPreviousTime = uiTime - 24 * 60 * 60 * 1000;
const uiPreviousMinuteTime = uiTime - 60_000;
let lakeCalls = 0;
const lakeVenues: string[] = [];
let lakeRefresh: 'fresh' | 'degraded' = 'fresh';
/** The lake's true tail verdict, beside the token it collapses onto for older app images. */
let lakeTailState: string | null = null;
let lakePayloadOverride: unknown[] | null = null;
/** Yahoo's empty-chart shape: a result with meta but no rows, which is what an empty window and an empty upstream both return. */
let yahooEmptyChart = false;
globalThis.fetch = (async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'lake.example.test') {
    lakeCalls += 1;
    lakeVenues.push(url.searchParams.get('venue') ?? '');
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
      {
        headers: {
          'x-market-data-refresh': lakeRefresh,
          ...(lakeTailState === null ? {} : { 'x-market-data-tail-state': lakeTailState }),
        },
        status: 200,
      },
    );
  }
  assert.equal(url.hostname, 'query2.finance.yahoo.com');
  if (yahooEmptyChart) {
    return new Response(
      JSON.stringify({
        chart: {
          result: [{ meta: { regularMarketPrice: 559 }, indicators: { quote: [{}] } }],
          error: null,
        },
      }),
      { status: 200 },
    );
  }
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
const { createDistributedAdmission, distributedAdmission } = await import(
  '../lib/distributed-admission.ts'
);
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

test('SSE closes at its lifetime cap and admits the reconnect', async (context) => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  context.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: uiTime });
  const limiter = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => Date.now(),
  });
  let released = 0;
  context.mock.method(distributedAdmission, 'acquire', async (options: AdmissionRequest) => {
    const admission = await limiter.acquire(options);
    if (admission.status !== 'acquired') return admission;
    return {
      ...admission,
      release: async () => {
        released += 1;
        await admission.release();
      },
    };
  });
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const makeRequest = () =>
    new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d', {
      headers: { 'x-real-ip': '192.0.2.41' },
    });
  try {
    let closed = 0;
    const responses = await Promise.all(Array.from({ length: 6 }, () => GET(makeRequest())));
    const finished = responses.map(async (response) => {
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      readers.push(reader);
      while (true) {
        if ((await reader.read()).done) break;
      }
      closed += 1;
    });
    const rejected = await GET(makeRequest());
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('retry-after'), '60');
    assert.equal(rejected.headers.get('x-ratelimit-reset'), String(uiTime / 1000 + 60));
    assert.deepEqual(await rejected.json(), {
      error: { code: 'RATE_LIMITED', message: 'Rate limit reached. Wait a moment and try again.' },
    });

    context.mock.timers.tick(14 * 60_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, 6, 'all live connections must close at the 14-minute lifetime cap');
    await Promise.all(finished);
    assert.equal(released, 6);

    const reconnect = await GET(makeRequest());
    assert.equal(reconnect.status, 200);
    await reconnect.body!.cancel();
    assert.equal(released, 7, 'cancelling the reconnect releases its own admission exactly once');
    context.mock.timers.tick(15 * 60_000);
    assert.equal(released, 7, 'cancelled streams leave no lifetime callback behind');
  } finally {
    await Promise.all(readers.map((reader) => reader.cancel()));
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('SSE renews its lease on every heartbeat, so a live stream keeps its slot', async (context) => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  context.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: uiTime });
  const limiter = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => Date.now(),
  });
  context.mock.method(distributedAdmission, 'acquire', (options: AdmissionRequest) =>
    limiter.acquire(options),
  );
  const makeRequest = () =>
    new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d', {
      headers: { 'x-real-ip': '192.0.2.44' },
    });
  const responses: Response[] = [];
  try {
    responses.push(...(await Promise.all(Array.from({ length: 6 }, () => GET(makeRequest())))));
    for (const response of responses) assert.equal(response.status, 200);

    // One heartbeat at a time, probing just before each next one: a single long tick would fire
    // every interval at its end time and hide a wrong cadence or a TTL shorter than the gap.
    // Six heartbeats span two minutes, two lease lifetimes, so only renewal keeps the slots.
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(20_000);
    await settle();
    for (let heartbeat = 1; heartbeat <= 6; heartbeat += 1) {
      context.mock.timers.tick(19_000);
      await settle();
      const probe = await GET(makeRequest());
      if (probe.status === 200) await probe.body?.cancel();
      assert.equal(
        probe.status,
        429,
        `a live stream's lease lapsed ${19 + heartbeat * 20} s after it opened`,
      );
      context.mock.timers.tick(1_000);
      await settle();
    }
  } finally {
    await Promise.all(responses.map((response) => response.body?.cancel()));
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('SSE leases held by a process that stopped renewing free within one lease lifetime', async (context) => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  context.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: uiTime });
  const limiter = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => Date.now(),
  });
  // The first six streams stand for the old slot a deploy removes: their leases stay in the
  // shared store, but nothing renews or releases them any more.
  let acquired = 0;
  context.mock.method(distributedAdmission, 'acquire', async (options: AdmissionRequest) => {
    const admission = await limiter.acquire(options);
    if (admission.status !== 'acquired' || ++acquired > 6) return admission;
    return { ...admission, release: async () => {}, renew: async () => {} };
  });
  const makeRequest = () =>
    new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d', {
      headers: { 'x-real-ip': '192.0.2.45' },
    });
  const responses: Response[] = [];
  try {
    responses.push(...(await Promise.all(Array.from({ length: 6 }, () => GET(makeRequest())))));
    responses.push(await GET(makeRequest()));
    assert.equal(responses.at(-1)!.status, 429);

    context.mock.timers.tick(59_000);
    await new Promise((resolve) => setImmediate(resolve));
    responses.push(await GET(makeRequest()));
    assert.equal(responses.at(-1)!.status, 429, 'an abandoned lease still holds within its minute');

    context.mock.timers.tick(1_000 + 1);
    await new Promise((resolve) => setImmediate(resolve));
    const reconnect = await GET(makeRequest());
    responses.push(reconnect);
    assert.equal(reconnect.status, 200, 'an abandoned lease must free its slot within a minute');
  } finally {
    await Promise.all(responses.map((response) => response.body?.cancel()));
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('SSE releases admission when its request aborts before the stream starts', async (context) => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  let released = 0;
  context.mock.method(distributedAdmission, 'acquire', async () => ({
    status: 'acquired' as const,
    release: async () => {
      released += 1;
    },
    renew: async () => {},
  }));
  const controller = new AbortController();
  controller.abort();
  const callsBefore = lakeCalls;
  let response: Response | undefined;
  try {
    response = await GET(
      new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d', {
        headers: { 'x-real-ip': '192.0.2.42' },
        signal: controller.signal,
      }),
    );
    assert.equal(released, 1);
    assert.equal(lakeCalls, callsBefore, 'an aborted subscriber must not start polling');
    assert.equal(await response.text(), '');
  } finally {
    if (!response?.body?.locked) await response?.body?.cancel();
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('SSE exposes a structured retryable error when distributed admission is unavailable', async (context) => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  context.mock.method(distributedAdmission, 'acquire', async () => ({ status: 'unavailable' }));
  const callsBefore = lakeCalls;
  try {
    const response = await GET(
      new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d', {
        headers: { 'x-real-ip': '192.0.2.43' },
      }),
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('retry-after'), '60');
    assert.deepEqual(await response.json(), {
      error: { code: 'UNAVAILABLE', message: 'Request protection is temporarily unavailable.' },
    });
    assert.equal(lakeCalls, callsBefore);
  } finally {
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('a relay poll that obtained no bars merges its rows without re-dating the confirmation', async () => {
  // The relay merges a tail every `STOCK_STREAM_POLL_MS` and writes the same durable
  // confirmation the single-shot route does, so leaving this site alone would undo that
  // decision on the very next tick.
  const identity = createStockCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'UI',
    interval: '1d',
  });
  const seeded = await stockCandleSnapshotStore.storeSnapshot(
    identity,
    [
      [uiPreviousTime, 548, 568, 543, 563, 190_000],
      [uiTime, 590, 595, 510, 557, 440_000],
    ],
    { confirmed: true, coverageLimit: 1_000 },
  );
  assert.ok(seeded);
  assert.ok(seeded.confirmedAt !== null);
  // The store stamps from the real clock, so leave a gap the assertion can see.
  await new Promise((resolve) => setTimeout(resolve, 5));

  lakeTailState = 'fresh-unverified';
  try {
    const body = await readUntilBar(
      await GET(new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d')),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const merged = await stockCandleSnapshotStore.get(identity);
    assert.ok(merged);

    // The merge itself happened, so the unchanged stamp below is the store being told
    // `confirmed: false` rather than the write being skipped.
    assert.deepEqual(merged.candles.at(-1), [uiTime, 597, 597, 515, 559, 448_400]);
    assert.equal(
      merged.confirmedAt,
      seeded.confirmedAt,
      'a tail the relay never saw cannot re-date the confirmation on every poll',
    );
    // The feed itself stays live. Reporting `degraded` here would be the cascade
    // docs/findings-delisted-symbols-confirmed-fresh.md forbids, by a side door.
    assert.match(body, /"state":"live"/);
    // ...but the verdict rides beside it, so the legend's stale chip can read the one
    // shape `state` collapses away.
    assert.match(body, /"type":"status"[^\n]*"tailState":"fresh-unverified"/);
  } finally {
    lakeTailState = null;
  }
});

test('a deferred relay poll is live with its verdict beside it, never a stale report', async () => {
  // A read that lost the tail-refresh claim is the routine case for a charted symbol, and
  // it is what the replica that always loses the claim reports on every tick. The lake
  // scores it `deferred`; the relay must carry that token verbatim and nothing else,
  // because the chip lights only on `fresh-unverified`.
  lakeTailState = 'deferred';
  try {
    const body = await readUntilBar(
      await GET(new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d')),
    );
    assert.match(body, /"state":"live"/);
    assert.match(body, /"type":"status"[^\n]*"tailState":"deferred"/);
    assert.doesNotMatch(body, /fresh-unverified/);
  } finally {
    lakeTailState = null;
  }
});

test('a fresh relay poll reports its verdict too, and an older lake reports none', async () => {
  lakeTailState = 'fresh';
  try {
    const body = await readUntilBar(
      await GET(new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d')),
    );
    assert.match(body, /"type":"status"[^\n]*"tailState":"fresh"/);
  } finally {
    lakeTailState = null;
  }
  // No header at all -- a lake image that predates the verdict -- travels as null, which
  // the client reads as "nothing to say", never as unverified.
  const body = await readUntilBar(
    await GET(new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d')),
  );
  assert.match(body, /"type":"status"[^\n]*"tailState":null/);
});

test('an empty session chart still reports a session', async () => {
  // Yahoo answers an empty window with a result that carries `meta` and no rows -- every
  // symbol every weekend, and a live symbol whose upstream has gone empty. Rejecting that
  // shape left the relay's `session` event unsent, so the legend fell back to a green
  // "Market open" glyph beside whatever price it held.
  yahooEmptyChart = true;
  try {
    const response = await GET(
      new Request('https://app.example.test/api/stocks/stream?series=UI%7C1d'),
    );
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let body = '';
    try {
      for (let index = 0; index < 12 && !body.includes('"type":"session"'); index += 1) {
        const chunk = await reader.read();
        if (chunk.done) break;
        body += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    assert.match(body, /"type":"session"[^\n]*"symbol":"UI"/);
  } finally {
    yahooEmptyChart = false;
  }
});

test('an extended series reads its own lake venue and every event names its session', async () => {
  lakeVenues.length = 0;
  const body = await readUntilBar(
    await GET(
      new Request('https://app.example.test/api/stocks/stream?series=UI%7C1m%7Cextended&symbols=UI'),
    ),
  );
  assert.deepEqual(lakeVenues, ['stocks_extended']);
  const messages = body
    .split('\n\n')
    .filter((event) => event.startsWith('data: '))
    .map((event) => JSON.parse(event.slice('data: '.length)));
  assert.deepEqual(messages.find((message) => message.type === 'subscribed')?.series, [
    { symbol: 'UI', timeframe: '1m', tradingHours: 'extended' },
  ]);
  for (const type of ['bars', 'status']) {
    const message = messages.find((candidate) => candidate.type === type);
    assert.equal(message?.tradingHours, 'extended', type);
    assert.equal(message?.timeframe, '1m', type);
  }
});
