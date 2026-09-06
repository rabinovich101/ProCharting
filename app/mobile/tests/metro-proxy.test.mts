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
