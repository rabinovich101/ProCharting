import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { TestContext } from 'node:test';

type Middleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) => void | Promise<void>;

const require = createRequire(import.meta.url);
const config = require('../metro.config.cjs') as {
  server: {
    enhanceMiddleware: (middleware: Middleware, server: Server) => Middleware;
  };
};

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function createProxy(t: TestContext, upstreamHandler: RequestListener) {
  const originalUrl = process.env.EXPO_PUBLIC_API_URL;
  const upstreamRequests: string[] = [];
  const fallbackRequests: string[] = [];
  const middlewareErrors: unknown[] = [];
  const upstream = createServer((request, response) => {
    upstreamRequests.push(request.url ?? '');
    upstreamHandler(request, response);
  });
  t.after(() => close(upstream));
  process.env.EXPO_PUBLIC_API_URL = await listen(upstream);
  t.after(() => {
    if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = originalUrl;
  });

  const fallback: Middleware = (request, response) => {
    fallbackRequests.push(request.url ?? '');
    response.writeHead(404, { 'Content-Type': 'text/plain' });
    response.end('Metro fallthrough');
  };
  const proxy = createServer();
  const middleware = config.server.enhanceMiddleware(fallback, proxy);
  proxy.on('request', (request, response) => {
    Promise.resolve(
      middleware(request, response, () => fallback(request, response, () => {})),
    ).catch((error: unknown) => {
      middlewareErrors.push(error);
      response.destroy();
    });
  });
  t.after(() => close(proxy));
  const url = await listen(proxy);
  return { url, upstreamRequests, fallbackRequests, middlewareErrors };
}

test('unlisted and lookalike paths fall through without contacting the upstream', async (t) => {
  const fixture = await createProxy(t, (_request, response) => response.end('Unexpected upstream'));
  const paths = ['/api/stocks/session', '/api/stocks/snapshots/extra'];
  for (const path of paths) {
    const result = await fetch(fixture.url + path);
    assert.equal(result.status, 404);
    assert.equal(await result.text(), 'Metro fallthrough');
  }
  assert.deepEqual(fixture.fallbackRequests, paths);
  assert.deepEqual(fixture.upstreamRequests, []);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('non-GET quote requests return 405 without reaching the upstream', async (t) => {
  const fixture = await createProxy(t, (_request, response) => response.end('Unexpected upstream'));
  const result = await fetch(`${fixture.url}/api/stocks/snapshots?symbols=AAPL`, {
    method: 'POST',
  });
  assert.equal(result.status, 405);
  assert.equal(result.headers.get('allow'), 'GET');
  assert.equal(await result.text(), '');
  assert.deepEqual(fixture.upstreamRequests, []);
  assert.deepEqual(fixture.fallbackRequests, []);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('both quote paths forward GET queries and return the upstream JSON body', async (t) => {
  const payload = { tickers: [{ symbol: 'AAPL', lastPrice: 100 }] };
  const fixture = await createProxy(t, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  const paths = [
    '/api/stocks/snapshots?symbols=%5EGSPC%2CAAPL&extended=1',
    '/api/binance/ticker24?symbols=BTCUSDT%2CETHUSDT',
  ];
  for (const path of paths) {
    const result = await fetch(fixture.url + path);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'application/json');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await result.json(), payload);
  }
  assert.deepEqual(fixture.upstreamRequests, paths);
  assert.deepEqual(fixture.fallbackRequests, []);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('an upstream body interrupted after headers returns a complete 502 response', async (t) => {
  const fixture = await createProxy(t, (_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': '1000',
    });
    response.flushHeaders();
    response.write('{"tickers":[');
    setTimeout(() => response.destroy(), 20);
  });
  const result = await fetch(`${fixture.url}/api/stocks/snapshots?symbols=AAPL`);
  assert.equal(result.status, 502);
  assert.equal(result.headers.get('content-type'), 'application/json');
  assert.deepEqual(await result.json(), { error: 'Market data is temporarily unavailable.' });
  assert.deepEqual(fixture.upstreamRequests, ['/api/stocks/snapshots?symbols=AAPL']);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('public config is proxied without caching and auth forwards only required headers and exact JSON', async (t) => {
  let receivedHeaders: IncomingMessage['headers'] = {};
  let receivedBody = '';
  const fixture = await createProxy(t, (request, response) => {
    receivedHeaders = request.headers;
    request.on('data', (chunk: Buffer) => {
      receivedBody += chunk.toString();
    });
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  const configResponse = await fetch(`${fixture.url}/api/auth/config`);
  assert.equal(configResponse.headers.get('cache-control'), 'no-store');
  const body = JSON.stringify({ email: 'native-test@example.com', password: 'test-only' });
  const response = await fetch(`${fixture.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer sb_publishable_test',
      apikey: 'sb_publishable_test',
      Cookie: 'must-not-forward=test',
      'x-unrelated-header': 'must-not-forward',
    },
    body,
  });
  assert.equal(response.status, 200);
  assert.equal(receivedBody, body);
  assert.equal(receivedHeaders.authorization, 'Bearer sb_publishable_test');
  assert.equal(receivedHeaders.apikey, 'sb_publishable_test');
  assert.equal(receivedHeaders.cookie, undefined);
  assert.equal(receivedHeaders['x-unrelated-header'], undefined);
  assert.deepEqual(fixture.upstreamRequests, [
    '/api/auth/config',
    '/auth/v1/token?grant_type=password',
  ]);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('auth proxy rejects extra paths, unsupported methods and oversized credential bodies', async (t) => {
  const fixture = await createProxy(t, (_request, response) => response.end('Unexpected upstream'));
  const unknown = await fetch(`${fixture.url}/auth/v1/admin/users`);
  assert.equal(unknown.status, 404);
  const wrongMethod = await fetch(`${fixture.url}/auth/v1/token`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  const oversized = await fetch(`${fixture.url}/auth/v1/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'x'.repeat(16_385),
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(fixture.upstreamRequests, []);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('auth credentials are not followed through an upstream redirect', async (t) => {
  const fixture = await createProxy(t, (_request, response) => {
    response.writeHead(307, { Location: '/credential-redirect' });
    response.end();
  });
  const response = await fetch(`${fixture.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"password":"test-only"}',
  });
  assert.equal(response.status, 502);
  assert.deepEqual(fixture.upstreamRequests, ['/auth/v1/token?grant_type=password']);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('watchlist preview forwards only authenticated reads and preserves account query', async (t) => {
  let headers: IncomingMessage['headers'] = {};
  const fixture = await createProxy(t, (request, response) => {
    headers = request.headers;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('[]');
  });
  const path = '/rest/v1/user_watchlists?select=lists%2Cactive_id&user_id=eq.owner';
  const result = await fetch(fixture.url + path, {
    headers: {
      Authorization: 'Bearer test-user',
      apikey: 'test-public',
      Accept: 'application/json',
      Cookie: 'private=no',
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(headers.authorization, 'Bearer test-user');
  assert.equal(headers.apikey, 'test-public');
  assert.equal(headers.cookie, undefined);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await fetch(fixture.url + path, { method })).status, 405);
  }
  assert.equal((await fetch(fixture.url + '/rest/v1/other')).status, 404);
  assert.deepEqual(fixture.upstreamRequests, [path]);
});

test('financials forwards only the Bearer, Accept and ETag, and passes the poll headers back', async (t) => {
  const received: IncomingMessage['headers'][] = [];
  const fixture = await createProxy(t, (request, response) => {
    received.push(request.headers);
    if (request.headers['if-none-match'] === '"tag-1"') {
      response.writeHead(304, { ETag: '"tag-1"', 'x-financials-stale': '1' });
      response.end();
    } else if (received.length === 1) {
      response.writeHead(202, { 'Content-Type': 'application/json', 'Retry-After': '5' });
      response.end('{"status":"pending","retryAfterMs":4200}');
    } else {
      response.writeHead(200, { 'Content-Type': 'application/json', ETag: '"tag-1"' });
      response.end('{"status":"ready"}');
    }
  });
  const path = '/api/financials?symbol=STOCK%3AAAPL';
  const send = (etag?: string) =>
    fetch(fixture.url + path, {
      headers: {
        Authorization: 'Bearer test-user',
        Accept: 'application/json',
        ...(etag ? { 'If-None-Match': etag } : {}),
        Cookie: 'private=no',
        apikey: 'must-not-forward',
        'x-unrelated-header': 'must-not-forward',
      },
    });

  const pending = await send();
  assert.equal(pending.status, 202);
  assert.equal(pending.headers.get('retry-after'), '5');
  assert.equal(pending.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await pending.json(), { status: 'pending', retryAfterMs: 4200 });

  const ready = await send();
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('etag'), '"tag-1"');
  assert.equal(ready.headers.get('x-financials-stale'), null);

  const unchanged = await send('"tag-1"');
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get('etag'), '"tag-1"');
  assert.equal(unchanged.headers.get('x-financials-stale'), '1');
  assert.equal(await unchanged.text(), '');

  for (const headers of received) {
    assert.equal(headers.authorization, 'Bearer test-user');
    assert.equal(headers.accept, 'application/json');
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.apikey, undefined);
    assert.equal(headers['x-unrelated-header'], undefined);
  }
  assert.equal(received[2]?.['if-none-match'], '"tag-1"');
  assert.deepEqual(fixture.upstreamRequests, [path, path, path]);
  assert.deepEqual(fixture.middlewareErrors, []);
});

test('financials is GET only and reports its own outage', async (t) => {
  const refused = await createProxy(t, (_request, response) => response.end('Unexpected upstream'));
  const post = await fetch(`${refused.url}/api/financials?symbol=STOCK%3AAAPL`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.deepEqual(refused.upstreamRequests, []);

  const failing = await createProxy(t, (_request, response) => response.destroy());
  const outage = await fetch(`${failing.url}/api/financials?symbol=STOCK%3AAAPL`);
  assert.equal(outage.status, 502);
  assert.deepEqual(await outage.json(), { error: 'Financials are temporarily unavailable.' });
});

test('asset details and quotes are public reads that never forward the Bearer', async (t) => {
  const received: IncomingMessage['headers'][] = [];
  const fixture = await createProxy(t, (request, response) => {
    received.push(request.headers);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{"details":{"instrument":{"type":"fund","typespecs":["etf"]}}}');
  });
  const paths = [
    '/api/asset-details?venue=stocks&symbol=SPY',
    '/api/stocks/snapshots?symbols=AAPL',
  ];
  for (const path of paths) {
    const result = await fetch(fixture.url + path, {
      headers: { Authorization: 'Bearer test-user', 'If-None-Match': '"tag"' },
    });
    assert.equal(result.status, 200);
  }
  for (const headers of received) {
    assert.equal(headers.authorization, undefined);
    assert.equal(headers['if-none-match'], undefined);
  }
  assert.deepEqual(fixture.upstreamRequests, paths);
  assert.deepEqual(fixture.middlewareErrors, []);
});
