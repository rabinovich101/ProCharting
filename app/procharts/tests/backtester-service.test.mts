import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const tradesRouteModuleUrl = new URL(
  '../app/api/backtester/runs/[id]/trades/route.ts',
  import.meta.url,
);
const exportRouteModuleUrl = new URL(
  '../app/api/backtester/runs/[id]/export/[format]/route.ts',
  import.meta.url,
);
const backtesterServiceModuleUrl = new URL('../lib/backtester-service.ts', import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/backtester-service') {
      const cacheKey = context.parentURL ? new URL(context.parentURL).search : '';
      return {
        shortCircuit: true,
        url: `${backtesterServiceModuleUrl.href}${cacheKey}`,
      };
    }
    return nextResolve(specifier, context);
  },
});

const loadTradesRoute = async (cacheKey: string) => {
  const route = await import(`${tradesRouteModuleUrl.href}?test=${encodeURIComponent(cacheKey)}`);
  return route.GET as (
    request: Request,
    context: { params: Promise<{ id: string }> },
  ) => Promise<Response>;
};

const loadExportRoute = async (cacheKey: string) => {
  const route = await import(`${exportRouteModuleUrl.href}?test=${encodeURIComponent(cacheKey)}`);
  return route.GET as (
    request: Request,
    context: { params: Promise<{ format: string; id: string }> },
  ) => Promise<Response>;
};

test('shared run id validation preserves the strict route contract', async () => {
  const { isBacktesterRunId } = await import(
    `${backtesterServiceModuleUrl.href}?test=run-id-contract`
  );

  for (const runId of [
    '123e4567-e89b-12d3-8456-426614174000',
    '123e4567-e89b-42d3-a456-426614174000',
    '123E4567-E89B-52D3-B456-426614174000',
  ]) {
    assert.equal(isBacktesterRunId(runId), true, runId);
  }

  for (const runId of [
    '',
    'not-a-run',
    '123e4567-e89b-02d3-8456-426614174000',
    '123e4567-e89b-62d3-8456-426614174000',
    '123e4567-e89b-42d3-7456-426614174000',
    '123e4567-e89b-42d3-a456-426614174000 ',
  ]) {
    assert.equal(isBacktesterRunId(runId), false, runId);
  }
});

test('backtester proxy preserves queue retry guidance', async () => {
  let requestedPath = '';
  const service = http.createServer((request, response) => {
    requestedPath = request.url ?? '';
    response.writeHead(429, {
      'cache-control': 'private, no-store',
      'content-type': 'application/json',
      'retry-after': '30',
    });
    response.end(JSON.stringify({ error: 'The selected-symbol backtest queue is full.' }));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');

  const address = service.address();
  assert.ok(address && typeof address === 'object');
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = `http://127.0.0.1:${address.port}`;

  try {
    const { proxyBacktesterService } = await import('../lib/backtester-service.ts');
    const response = await proxyBacktesterService({
      method: 'POST',
      path: '/backtests',
      request: new Request('http://app.test/api/backtester/runs', {
        body: '{}',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    });

    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(requestedPath, '/backtests');
  } finally {
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    await new Promise<void>((resolve, reject) => {
      service.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('trades route forwards a valid run id and query while preserving upstream metadata', async () => {
  const runId = '123e4567-e89b-42d3-a456-426614174000';
  let requestedMethod = '';
  let requestedPath = '';
  const service = http.createServer((request, response) => {
    requestedMethod = request.method ?? '';
    requestedPath = request.url ?? '';
    response.writeHead(206, {
      'cache-control': 'private, no-store',
      'content-type': 'application/json; charset=utf-8',
      etag: '"trades-v1"',
      'retry-after': '7',
    });
    response.end(JSON.stringify({ trades: [], total: 0 }));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');

  const address = service.address();
  assert.ok(address && typeof address === 'object');
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = `http://127.0.0.1:${address.port}`;

  try {
    const GET = await loadTradesRoute('valid-query');
    const response = await GET(
      new Request(
        `http://app.test/api/backtester/runs/${runId}/trades?offset=100&limit=25&query=A%26P`,
      ),
      { params: Promise.resolve({ id: runId }) },
    );

    assert.equal(response.status, 206);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('etag'), '"trades-v1"');
    assert.equal(response.headers.get('retry-after'), '7');
    assert.deepEqual(await response.json(), { trades: [], total: 0 });
    assert.equal(requestedMethod, 'GET');
    assert.equal(requestedPath, `/backtests/${runId}/trades?offset=100&limit=25&query=A%26P`);
  } finally {
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    await new Promise<void>((resolve, reject) => {
      service.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('trades route rejects an invalid run id before proxying', async () => {
  let proxyCalls = 0;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = 'http://upstream.test';
  globalThis.fetch = async () => {
    proxyCalls += 1;
    return Response.json({ error: 'Unexpected proxy call.' }, { status: 500 });
  };

  try {
    const GET = await loadTradesRoute('invalid-id');
    const response = await GET(
      new Request('http://app.test/api/backtester/runs/not-a-run/trades?limit=100'),
      { params: Promise.resolve({ id: 'not-a-run' }) },
    );

    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
    assert.deepEqual(await response.json(), { error: 'Invalid backtest run id.' });
    assert.equal(proxyCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});

test(
  'export route streams the body and preserves download headers',
  { timeout: 3_000 },
  async () => {
    const runId = '123e4567-e89b-42d3-a456-426614174000';
    let requestedPath = '';
    let releaseTail!: () => void;
    const tailReleased = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    const service = http.createServer((request, response) => {
      requestedPath = request.url ?? '';
      response.writeHead(200, {
        'cache-control': 'private, no-store',
        'content-disposition': `attachment; filename="procharting-backtest-${runId}.csv"`,
        'content-length': '12',
        'content-type': 'text/csv; charset=utf-8',
        'x-content-type-options': 'nosniff',
      });
      response.write('first-');
      void tailReleased.then(() => response.end('second'));
    });
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');

    const address = service.address();
    assert.ok(address && typeof address === 'object');
    const originalMarketDataUrl = process.env.MARKET_DATA_URL;
    process.env.MARKET_DATA_URL = `http://127.0.0.1:${address.port}`;

    try {
      const GET = await loadExportRoute('streaming-export');
      const response = await Promise.race([
        GET(new Request(`http://app.test/api/backtester/runs/${runId}/export/csv`), {
          params: Promise.resolve({ format: 'csv', id: runId }),
        }),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('Export proxy buffered the upstream body.')), 500);
        }),
      ]);

      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.equal(response.headers.get('content-length'), '12');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(
        response.headers.get('content-disposition'),
        `attachment; filename="procharting-backtest-${runId}.csv"`,
      );
      assert.equal(requestedPath, `/backtests/${runId}/export/csv`);

      releaseTail();
      assert.equal(await response.text(), 'first-second');
    } finally {
      releaseTail();
      if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
      else process.env.MARKET_DATA_URL = originalMarketDataUrl;
      await new Promise<void>((resolve, reject) => {
        service.close((error) => (error ? reject(error) : resolve()));
      });
    }
  },
);

test('export preflight applies a full-body timeout after upstream headers', async () => {
  const runId = '123e4567-e89b-42d3-a456-426614174000';
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalTimeout = process.env.MARKET_DATA_TIMEOUT_MS;
  let upstreamSignal: AbortSignal | undefined;
  process.env.MARKET_DATA_URL = 'http://upstream.test';
  process.env.MARKET_DATA_TIMEOUT_MS = '25';
  globalThis.fetch = async (_input, init) => {
    upstreamSignal = init?.signal ?? undefined;
    return new Response(
      new ReadableStream({
        start(controller) {
          upstreamSignal?.addEventListener(
            'abort',
            () => controller.error(upstreamSignal?.reason),
            { once: true },
          );
        },
      }),
      { headers: { 'content-type': 'application/json' }, status: 200 },
    );
  };

  try {
    const GET = await loadExportRoute('preflight-body-timeout');
    const response = await GET(
      new Request(`http://app.test/api/backtester/runs/${runId}/export/csv?preflight=1`),
      { params: Promise.resolve({ format: 'csv', id: runId }) },
    );

    assert.equal(response.status, 503);
    assert.equal(upstreamSignal?.aborted, true);
    assert.deepEqual(await response.json(), {
      error: 'The advanced backtesting service timed out.',
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalTimeout === undefined) delete process.env.MARKET_DATA_TIMEOUT_MS;
    else process.env.MARKET_DATA_TIMEOUT_MS = originalTimeout;
  }
});

test('export route rejects invalid ids and formats before proxying', async () => {
  const runId = '123e4567-e89b-42d3-a456-426614174000';
  let proxyCalls = 0;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = 'http://upstream.test';
  globalThis.fetch = async () => {
    proxyCalls += 1;
    return Response.json({ error: 'Unexpected proxy call.' }, { status: 500 });
  };

  try {
    const GET = await loadExportRoute('invalid-export');
    const invalidId = await GET(
      new Request('http://app.test/api/backtester/runs/not-a-run/export/csv'),
      { params: Promise.resolve({ format: 'csv', id: 'not-a-run' }) },
    );
    assert.equal(invalidId.status, 400);
    assert.deepEqual(await invalidId.json(), { error: 'Invalid backtest run id.' });

    const invalidFormat = await GET(
      new Request(`http://app.test/api/backtester/runs/${runId}/export/xlsx`),
      { params: Promise.resolve({ format: 'xlsx', id: runId }) },
    );
    assert.equal(invalidFormat.status, 400);
    assert.deepEqual(await invalidFormat.json(), {
      error: 'Report format must be csv or pdf.',
    });
    assert.equal(proxyCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});
