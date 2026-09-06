const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const quotePaths = new Set(['/api/stocks/snapshots', '/api/binance/ticker24']);
const enhanceMiddleware = config.server.enhanceMiddleware;

// React Native Web needs a same-origin preview; devices call the public backend directly.
config.server.enhanceMiddleware = (middleware, server) => {
  const next = enhanceMiddleware ? enhanceMiddleware(middleware, server) : middleware;
  return async (request, response, nextMiddleware) => {
    const incoming = new URL(request.url, 'http://localhost');
    if (!quotePaths.has(incoming.pathname)) return next(request, response, nextMiddleware);
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' });
      response.end();
      return;
    }
    try {
      const upstream = new URL(
        incoming.pathname + incoming.search,
        process.env.EXPO_PUBLIC_API_URL || 'https://procharts.thefiscalwire.com',
      );
      const result = await fetch(upstream, { signal: AbortSignal.timeout(15_000) });
      const body = await result.text();
      response.writeHead(result.status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'Market data is temporarily unavailable.' }));
    }
  };
};

module.exports = config;
