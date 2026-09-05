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
const createRouteModuleUrl = new URL('../app/api/backtester/runs/route.ts', import.meta.url);
const runRouteModuleUrl = new URL('../app/api/backtester/runs/[id]/route.ts', import.meta.url);
const resultsRouteModuleUrl = new URL(
  '../app/api/backtester/runs/[id]/results/route.ts',
  import.meta.url,
);
const cancelRouteModuleUrl = new URL(
  '../app/api/backtester/runs/[id]/cancel/route.ts',
  import.meta.url,
);
const backtesterServiceModuleUrl = new URL('../lib/backtester-service.ts', import.meta.url);
const backtesterAuthModuleUrl = new URL('../lib/backtester-auth.ts', import.meta.url);
const distributedAdmissionModuleUrl = new URL('../lib/distributed-admission.ts', import.meta.url);
const trustedClientAddressModuleUrl = new URL('../lib/trusted-client-address.ts', import.meta.url);

// The routes are loaded with a `?test=` cache key so each case gets a fresh
// module (module-scoped rate-limit state), and the alias has to carry that key
// through or the route and the test would hold different instances.
const ALIASED_MODULES = new Map([
  ['@/lib/api-error', new URL('../lib/api-error.ts', import.meta.url)],
  ['@/lib/backtester-service', backtesterServiceModuleUrl],
  ['@/lib/backtester-auth', backtesterAuthModuleUrl],
  ['@/lib/distributed-admission', distributedAdmissionModuleUrl],
  ['@/lib/trusted-client-address', trustedClientAddressModuleUrl],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const aliased = ALIASED_MODULES.get(specifier);
    if (aliased) {
      const cacheKey = context.parentURL ? new URL(context.parentURL).search : '';
      return {
        shortCircuit: true,
        url: `${aliased.href}${cacheKey}`,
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

const loadCreateRoute = async (cacheKey: string) => {
  const route = await import(`${createRouteModuleUrl.href}?test=${encodeURIComponent(cacheKey)}`);
  return route.POST as (request: Request) => Promise<Response>;
};

type RunScopedRoute = (
  request: Request,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;

const loadRunScopedRoute = async (
  moduleUrl: URL,
  method: 'GET' | 'POST',
  cacheKey: string,
): Promise<RunScopedRoute> => {
  const route = await import(`${moduleUrl.href}?test=${encodeURIComponent(cacheKey)}`);
  return route[method] as RunScopedRoute;
};

const loadRunRoute = (cacheKey: string) => loadRunScopedRoute(runRouteModuleUrl, 'GET', cacheKey);
const loadResultsRoute = (cacheKey: string) =>
  loadRunScopedRoute(resultsRouteModuleUrl, 'GET', cacheKey);
const loadCancelRoute = (cacheKey: string) =>
  loadRunScopedRoute(cancelRouteModuleUrl, 'POST', cacheKey);

const VERIFIED_SESSION_HEADERS = { authorization: 'Bearer valid-session' };

/**
 * The run-scoped routes verify a Supabase bearer token before proxying, so a
 * case that expects a proxied response has to look signed in. Only the GoTrue
 * call is stubbed — everything else falls through to the real fetch, because
 * several of these cases run a genuine upstream on 127.0.0.1.
 */
const withVerifiedSession = async <T,>(run: () => Promise<T>): Promise<T> => {
  const originalFetch = globalThis.fetch;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('http://supabase.test/auth/v1/user')) {
      return Response.json({
        id: '00000000-0000-4000-8000-0000000000e2',
        aud: 'authenticated',
        role: 'authenticated',
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
  }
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

test('an unconfigured backtester proxy cancels an unread POST body', async () => {
  let bodyCancelled = false;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  delete process.env.MARKET_DATA_URL;

  try {
    const { proxyBacktesterService } = await import(
      `${backtesterServiceModuleUrl.href}?test=unconfigured-body-cancellation`
    );
    const response = await proxyBacktesterService({
      method: 'POST',
      path: '/backtests',
      request: new Request('http://app.test/api/backtester/runs', {
        body: new ReadableStream<Uint8Array>({
          cancel() {
            bodyCancelled = true;
          },
        }),
        duplex: 'half',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      } as RequestInit & { duplex: 'half' }),
    });

    assert.equal(response.status, 503);
    assert.equal(bodyCancelled, true);
  } finally {
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});

test('backtester proxy reports connection failures with the API error contract', async () => {
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };

  try {
    const { proxyBacktesterService } = await import(
      `${backtesterServiceModuleUrl.href}?test=connection-failure`
    );
    const response = await proxyBacktesterService({
      path: '/backtests',
      request: new Request('http://app.test/api/backtester/runs'),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: { code: 'UNAVAILABLE', message: 'The advanced backtesting service is unavailable.' },
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});

test('backtester proxy aborts a slow incoming body at the shared request deadline', async () => {
  let bodyCancelled = false;
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalTimeout = process.env.MARKET_DATA_TIMEOUT_MS;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.MARKET_DATA_TIMEOUT_MS = '25';
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return Response.json({ error: 'Unexpected upstream request.' }, { status: 500 });
  };

  try {
    const { proxyBacktesterService } = await import(
      `${backtesterServiceModuleUrl.href}?test=slow-incoming-body-timeout`
    );
    const request = new Request('http://app.test/api/backtester/runs', {
      body: new ReadableStream<Uint8Array>({
        cancel() {
          bodyCancelled = true;
        },
      }),
      duplex: 'half',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    } as RequestInit & { duplex: 'half' });
    const response = await Promise.race([
      proxyBacktesterService({ method: 'POST', path: '/backtests', request }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('Slow request body escaped the proxy deadline.')), 500);
      }),
    ]);

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: { code: 'UNAVAILABLE', message: 'The advanced backtesting service timed out.' },
    });
    assert.equal(bodyCancelled, true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalTimeout === undefined) delete process.env.MARKET_DATA_TIMEOUT_MS;
    else process.env.MARKET_DATA_TIMEOUT_MS = originalTimeout;
  }
});

test('backtester proxy rejects an oversized stream without awaiting client cancellation', async () => {
  let fetchCalls = 0;
  let cancelCalled = false;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return Response.json({ error: 'Unexpected upstream request.' }, { status: 500 });
  };

  try {
    const { proxyBacktesterService } = await import(
      `${backtesterServiceModuleUrl.href}?test=oversized-cancellation`
    );
    const request = new Request('http://app.test/api/backtester/runs', {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(128 * 1024 + 1));
        },
        cancel() {
          cancelCalled = true;
          return new Promise<void>(() => {});
        },
      }),
      duplex: 'half',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    } as RequestInit & { duplex: 'half' });
    const response = await Promise.race([
      proxyBacktesterService({ method: 'POST', path: '/backtests', request }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('Oversized body waited for client cancellation.')), 500);
      }),
    ]);

    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), {
      error: {
        code: 'INVALID_INPUT',
        message: 'Backtest requests are limited to 131,072 bytes.',
      },
    });
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(cancelCalled, true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});

test('backtest creation requires a verified bearer session and rejects declared oversized bodies first', async () => {
  let fetchCalls = 0;
  let anonymousBodyCancelled = false;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return Response.json({ error: 'Unexpected request.' }, { status: 500 });
  };

  try {
    const POST = await loadCreateRoute('create-auth-required');
    const anonymous = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: new ReadableStream<Uint8Array>({
          cancel() {
            anonymousBodyCancelled = true;
          },
        }),
        duplex: 'half',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      } as RequestInit & { duplex: 'half' }),
    );
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), {
      error: { code: 'UNAUTHENTICATED', message: 'Log in to create a backtest run.' },
    });
    assert.equal(anonymousBodyCancelled, true);

    const oversized = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: '{}',
        headers: {
          authorization: 'Bearer ignored-before-auth',
          'content-length': String(128 * 1024 + 1),
          'content-type': 'application/json',
        },
        method: 'POST',
      }),
    );
    assert.equal(oversized.status, 413);
    const oversizedPayload = await oversized.json();
    assert.equal(oversizedPayload.error.code, 'INVALID_INPUT');
    assert.match(oversizedPayload.error.message, /131,072 bytes/);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});

test('untrusted forwarded IP headers cannot bypass pre-authentication throttling', async () => {
  let authCalls = 0;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const originalTrustedHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  globalThis.fetch = async (input) => {
    if (String(input).startsWith('http://supabase.test/auth/v1/user')) {
      authCalls += 1;
      return Response.json({ message: 'Invalid token.' }, { status: 401 });
    }
    return Response.json({ error: 'Unexpected upstream request.' }, { status: 500 });
  };

  try {
    const POST = await loadCreateRoute('untrusted-forwarded-addresses');
    for (let index = 0; index < 20; index += 1) {
      const response = await POST(
        new Request('http://app.test/api/backtester/runs', {
          body: '{}',
          headers: {
            authorization: `Bearer bogus-${index}`,
            'content-type': 'application/json',
            'x-forwarded-for': `198.51.100.${index + 1}`,
          },
          method: 'POST',
        }),
      );
      assert.equal(response.status, 401);
    }
    const limited = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: '{}',
        headers: {
          authorization: 'Bearer bogus-overflow',
          'cf-connecting-ip': '203.0.113.90',
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.91',
          'x-real-ip': '203.0.113.92',
        },
        method: 'POST',
      }),
    );
    assert.equal(limited.status, 429);
    assert.equal(authCalls, 20);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
    if (originalTrustedHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalTrustedHeader;
  }
});

test('backtest authentication is bounded per IP and globally before Supabase admission', async () => {
  let authCalls = 0;
  const authResolvers: Array<(response: Response) => void> = [];
  const authWaiters: Array<{ target: number; resolve: () => void }> = [];
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const originalTrustedHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-forwarded-for';

  const waitForAuthCalls = (target: number): Promise<void> => {
    if (authCalls >= target) return Promise.resolve();
    return new Promise((resolve) => authWaiters.push({ resolve, target }));
  };
  const rejectPendingAuthentication = () => {
    for (const resolve of authResolvers.splice(0)) {
      resolve(Response.json({ message: 'Invalid token.' }, { status: 401 }));
    }
  };
  globalThis.fetch = async (input) => {
    if (String(input).startsWith('http://supabase.test/auth/v1/user')) {
      authCalls += 1;
      for (let index = authWaiters.length - 1; index >= 0; index -= 1) {
        const waiter = authWaiters[index];
        if (waiter && authCalls >= waiter.target) {
          authWaiters.splice(index, 1);
          waiter.resolve();
        }
      }
      return new Promise<Response>((resolve) => authResolvers.push(resolve));
    }
    return Response.json({ error: 'Unexpected upstream request.' }, { status: 500 });
  };

  const createRequest = (ip: string, token: string) =>
    new Request('http://app.test/api/backtester/runs', {
      body: '{}',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-forwarded-for': ip,
      },
      method: 'POST',
    });

  try {
    const POST = await loadCreateRoute('pre-auth-limits');
    const sameIpPending = [
      POST(createRequest('203.0.113.80', 'bogus-1')),
      POST(createRequest('203.0.113.80', 'bogus-2')),
    ];
    await waitForAuthCalls(2);
    const sameIpLimited = await POST(createRequest('203.0.113.80', 'bogus-3'));
    assert.equal(sameIpLimited.status, 429);
    assert.equal(sameIpLimited.headers.get('retry-after'), '60');
    assert.equal(authCalls, 2);
    rejectPendingAuthentication();
    assert.deepEqual(
      await Promise.all(sameIpPending.map(async (response) => (await response).status)),
      [401, 401],
    );

    const globalPending = Array.from({ length: 8 }, (_value, index) =>
      POST(createRequest(`198.51.100.${index + 1}`, `distributed-${index}`)),
    );
    await waitForAuthCalls(10);
    const globalLimited = await POST(createRequest('198.51.100.99', 'distributed-overflow'));
    assert.equal(globalLimited.status, 429);
    assert.equal(authCalls, 10);
    rejectPendingAuthentication();
    assert.deepEqual(
      await Promise.all(globalPending.map(async (response) => (await response).status)),
      Array(8).fill(401),
    );

    for (let index = 0; index < 20; index += 1) {
      const pending = POST(createRequest('192.0.2.50', `serial-${index}`));
      await waitForAuthCalls(11 + index);
      rejectPendingAuthentication();
      assert.equal((await pending).status, 401);
    }
    const attemptLimited = await POST(createRequest('192.0.2.50', 'serial-overflow'));
    assert.equal(attemptLimited.status, 429);
    assert.equal(authCalls, 30);
  } finally {
    rejectPendingAuthentication();
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
    if (originalTrustedHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalTrustedHeader;
  }
});

test('authentication outages are retryable and distinct from expired sessions', async () => {
  let bodyCancelled = false;
  let authCalls = 0;
  const originalConsoleError = console.error;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  console.error = () => {};
  globalThis.fetch = async (input) => {
    if (String(input).startsWith('http://supabase.test/auth/v1/user')) {
      authCalls += 1;
      throw new TypeError('Simulated authentication network outage.');
    }
    return Response.json({ error: 'Unexpected upstream request.' }, { status: 500 });
  };

  try {
    const POST = await loadCreateRoute('authentication-outage');
    const response = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: new ReadableStream<Uint8Array>({
          cancel() {
            bodyCancelled = true;
          },
        }),
        duplex: 'half',
        headers: {
          authorization: 'Bearer valid-looking-session',
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.12',
        },
        method: 'POST',
      } as RequestInit & { duplex: 'half' }),
    );

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: {
        code: 'UNAVAILABLE',
        message: 'Backtest authentication is temporarily unavailable.',
      },
    });
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('retry-after'), '30');
    assert.equal(authCalls, 1);
    assert.equal(bodyCancelled, true);
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
  }
});

test('verified backtest creation forwards only a bounded body to market-data', async () => {
  let authCalls = 0;
  let upstreamCalls = 0;
  let upstreamBody = '';
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://supabase.test/auth/v1/user')) {
      authCalls += 1;
      return Response.json({
        id: '00000000-0000-4000-8000-0000000000e2',
        aud: 'authenticated',
        role: 'authenticated',
      });
    }
    upstreamCalls += 1;
    upstreamBody = String(init?.body ?? '');
    assert.equal(new Headers(init?.headers).get('authorization'), null);
    return Response.json({ id: '11111111-1111-4111-8111-111111111111' }, { status: 202 });
  };

  try {
    const POST = await loadCreateRoute('verified-create');
    const payload = JSON.stringify({ strategyLanguage: 'python', strategySource: 'safe' });
    const response = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: payload,
        headers: {
          authorization: 'Bearer valid-session',
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.10',
        },
        method: 'POST',
      }),
    );
    assert.equal(response.status, 202);
    assert.equal(authCalls, 1);
    assert.equal(upstreamCalls, 1);
    assert.equal(upstreamBody, payload);

    const oversizedResponse = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: 'x'.repeat(128 * 1024 + 1),
        headers: {
          authorization: 'Bearer valid-session',
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.10',
        },
        method: 'POST',
      }),
    );
    assert.equal(oversizedResponse.status, 413);
    assert.equal(authCalls, 2);
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
  }
});

test('verified backtest creation is rate limited per account before compiler admission', async () => {
  let upstreamCalls = 0;
  const originalFetch = globalThis.fetch;
  const originalMarketDataUrl = process.env.MARKET_DATA_URL;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.MARKET_DATA_URL = 'http://market-data.test';
  process.env.SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
  globalThis.fetch = async (input) => {
    if (String(input).startsWith('http://supabase.test/auth/v1/user')) {
      return Response.json({
        id: '00000000-0000-4000-8000-0000000000e3',
        aud: 'authenticated',
        role: 'authenticated',
      });
    }
    upstreamCalls += 1;
    return Response.json({ id: `run-${upstreamCalls}` }, { status: 202 });
  };

  try {
    const POST = await loadCreateRoute('create-rate-limit');
    for (let index = 0; index < 8; index += 1) {
      const response = await POST(
        new Request('http://app.test/api/backtester/runs', {
          body: '{}',
          headers: {
            authorization: 'Bearer valid-session',
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.11',
          },
          method: 'POST',
        }),
      );
      assert.equal(response.status, 202);
    }
    const limited = await POST(
      new Request('http://app.test/api/backtester/runs', {
        body: '{}',
        headers: {
          authorization: 'Bearer valid-session',
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.11',
        },
        method: 'POST',
      }),
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.equal(upstreamCalls, 8);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalSupabaseKey;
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
    const response = await withVerifiedSession(() =>
      GET(
        new Request(
          `http://app.test/api/backtester/runs/${runId}/trades?offset=100&limit=25&query=A%26P`,
          { headers: VERIFIED_SESSION_HEADERS },
        ),
        { params: Promise.resolve({ id: runId }) },
      ),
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
    assert.deepEqual(await response.json(), {
      error: { code: 'INVALID_INPUT', message: 'Invalid backtest run id.' },
    });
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
    const response = await withVerifiedSession(() =>
      GET(
        new Request(`http://app.test/api/backtester/runs/${runId}/export/csv?preflight=1`, {
          headers: VERIFIED_SESSION_HEADERS,
        }),
        { params: Promise.resolve({ format: 'csv', id: runId }) },
      ),
    );

    assert.equal(response.status, 503);
    assert.equal(upstreamSignal?.aborted, true);
    assert.deepEqual(await response.json(), {
      error: { code: 'UNAVAILABLE', message: 'The advanced backtesting service timed out.' },
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
    if (originalTimeout === undefined) delete process.env.MARKET_DATA_TIMEOUT_MS;
    else process.env.MARKET_DATA_TIMEOUT_MS = originalTimeout;
  }
});

test('run-scoped routes refuse an anonymous caller before proxying', async () => {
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
    // A run id used to be the whole credential: anyone holding one could read
    // results or cancel the run. The id is still not an authorization check —
    // nothing records who owns a run — but it is no longer a public one.
    const cases: Array<[string, () => Promise<Response>]> = [
      [
        'run',
        async () =>
          (await loadRunRoute('anonymous-run'))(
            new Request(`http://app.test/api/backtester/runs/${runId}`),
            { params: Promise.resolve({ id: runId }) },
          ),
      ],
      [
        'results',
        async () =>
          (await loadResultsRoute('anonymous-results'))(
            new Request(`http://app.test/api/backtester/runs/${runId}/results`),
            { params: Promise.resolve({ id: runId }) },
          ),
      ],
      [
        'trades',
        async () =>
          (await loadTradesRoute('anonymous-trades'))(
            new Request(`http://app.test/api/backtester/runs/${runId}/trades`),
            { params: Promise.resolve({ id: runId }) },
          ),
      ],
      [
        'cancel',
        async () =>
          (await loadCancelRoute('anonymous-cancel'))(
            new Request(`http://app.test/api/backtester/runs/${runId}/cancel`, { method: 'POST' }),
            { params: Promise.resolve({ id: runId }) },
          ),
      ],
      [
        'export preflight',
        async () =>
          (await loadExportRoute('anonymous-export'))(
            new Request(`http://app.test/api/backtester/runs/${runId}/export/csv?preflight=1`),
            { params: Promise.resolve({ format: 'csv', id: runId }) },
          ),
      ],
    ];

    for (const [name, call] of cases) {
      const response = await call();
      assert.equal(response.status, 401, `${name} must refuse an anonymous caller`);
      assert.deepEqual(await response.json(), {
        error: { code: 'UNAUTHENTICATED', message: 'Log in to use the backtester.' },
      });
    }
    assert.equal(proxyCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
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
    assert.deepEqual(await invalidId.json(), {
      error: { code: 'INVALID_INPUT', message: 'Invalid backtest run id.' },
    });

    const invalidFormat = await GET(
      new Request(`http://app.test/api/backtester/runs/${runId}/export/xlsx`),
      { params: Promise.resolve({ format: 'xlsx', id: runId }) },
    );
    assert.equal(invalidFormat.status, 400);
    assert.deepEqual(await invalidFormat.json(), {
      error: { code: 'INVALID_INPUT', message: 'Report format must be csv or pdf.' },
    });
    assert.equal(proxyCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
    else process.env.MARKET_DATA_URL = originalMarketDataUrl;
  }
});
