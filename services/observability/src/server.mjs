import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { collectSnapshot, parseFilters } from './snapshot.mjs';

export function createObservabilityServer({ token, snapshot = collectSnapshot }) {
  if (typeof token !== 'string' || token.length < 32)
    throw new Error('OBSERVABILITY_TOKEN must contain at least 32 characters');
  let collecting = false;
  const expectedToken = Buffer.from(token);
  const json = (response, status, body) => {
    let serialized = JSON.stringify(body);
    while (Buffer.byteLength(serialized) > 1_500_000 && body.logs?.entries?.length) {
      body.logs.entries.splice(Math.floor(body.logs.entries.length * 0.9));
      body.logs.truncated = true;
      serialized = JSON.stringify(body);
    }
    response.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(serialized);
  };
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' });
      if (request.url === '/health') return json(response, 200, { status: 'ok' });
      const providedToken = Buffer.from(
        String(request.headers['x-procharts-observability-token'] ?? ''),
      );
      if (
        providedToken.length !== expectedToken.length ||
        !timingSafeEqual(providedToken, expectedToken)
      )
        return json(response, 401, { error: 'Unauthorized' });
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/snapshot') return json(response, 404, { error: 'Not found' });
      let filters;
      try {
        filters = parseFilters(url.searchParams);
      } catch {
        return json(response, 400, { error: 'Invalid log filters' });
      }
      if (collecting)
        return json(response, 429, { error: 'A snapshot is already being collected' });
      collecting = true;
      try {
        json(response, 200, await snapshot(filters));
      } finally {
        collecting = false;
      }
    })().catch(() => json(response, 503, { error: 'Log collector unavailable' }));
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 30;
  server.maxConnections = 16;
  return server;
}
