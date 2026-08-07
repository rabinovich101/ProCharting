import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';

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
