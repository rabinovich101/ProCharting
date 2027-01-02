const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
const quotePaths = new Set([
  '/api/stocks/snapshots',
  '/api/binance/ticker24',
  // Chart history; the same upstream, one symbol and interval at a time.
  '/api/stocks',
  '/api/binance',
  // Symbol search: the website's directory lookup and the Binance spot catalog.
  '/api/symbols/search',
  '/api/binance/tickers',
  // A stock's TradingView type: Financials or Profile.
  '/api/asset-details',
]);
const publicGetPaths = new Set([...quotePaths, '/api/auth/config']);
// Signed-in reads: the Bearer and the revalidation tag go up; no cookie or other header does.
const accountReadHeaders = new Map([
  ['/api/financials', ['authorization', 'accept', 'if-none-match']],
]);
const authHeaders = [
  'authorization',
  'accept',
  'apikey',
  'content-type',
  'x-client-info',
  'x-supabase-api-version',
];
// The financials poll reads the server's wait, the body's tag and the stale-copy flag.
const passedResponseHeaders = ['retry-after', 'etag', 'x-financials-stale'];
const authMethods = new Map([
  ['/auth/v1/token', 'POST'],
  ['/auth/v1/signup', 'POST'],
  ['/auth/v1/recover', 'POST'],
  ['/auth/v1/logout', 'POST'],
  ['/auth/v1/user', 'GET'],
  ['/rest/v1/user_watchlists', 'GET'],
]);
config.watchFolders = [
  ...(config.watchFolders || []),
  path.resolve(__dirname, '../procharts/features/auth/lib'),
  path.resolve(__dirname, '../procharts/features/chart/lib'),
  path.resolve(__dirname, '../procharts/features/financials'),
  path.resolve(__dirname, '../procharts/lib'),
  path.resolve(__dirname, '../procharts/types'),
  path.resolve(__dirname, '../../packages/scanner-core/src/financials'),
];
const enhanceMiddleware = config.server.enhanceMiddleware;

function readAuthBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    const cleanup = () => {
      request.removeListener('data', data);
      request.removeListener('end', end);
      request.removeListener('error', error);
    };
    const data = (chunk) => {
      length += chunk.length;
      if (length > 16_384) {
        cleanup();
        request.resume();
        resolve(null);
      } else chunks.push(chunk);
    };
    const end = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const error = (cause) => {
      cleanup();
      reject(cause);
    };
    request.on('data', data);
    request.on('end', end);
    request.on('error', error);
  });
}

// React Native Web needs a same-origin preview; devices call the public backend directly.
config.server.enhanceMiddleware = (middleware, server) => {
  const next = enhanceMiddleware ? enhanceMiddleware(middleware, server) : middleware;
  return async (request, response, nextMiddleware) => {
    const incoming = new URL(request.url, 'http://localhost');
    const authMethod = authMethods.get(incoming.pathname);
    const accountHeaders = accountReadHeaders.get(incoming.pathname);
    if (!publicGetPaths.has(incoming.pathname) && !authMethod && !accountHeaders)
      return next(request, response, nextMiddleware);
    const allowedMethod = authMethod || 'GET';
    if (request.method !== allowedMethod) {
      response.writeHead(405, { Allow: allowedMethod });
      response.end();
      return;
    }
    try {
      const upstream = new URL(
        incoming.pathname + incoming.search,
        process.env.EXPO_PUBLIC_API_URL || 'https://tradingvoo.com',
      );
      const headers = {};
      let requestBody;
      for (const name of authMethod ? authHeaders : (accountHeaders ?? [])) {
        const value = request.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      if (authMethod) {
        if (authMethod === 'POST') {
          requestBody = await readAuthBody(request);
          if (requestBody === null) {
            response.writeHead(413, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            });
            response.end(JSON.stringify({ error: 'Authentication request is too large.' }));
            return;
          }
        }
      }
      const result = await fetch(upstream, {
        method: allowedMethod,
        headers,
        body: requestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      const body = await result.text();
      const responseHeaders = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      for (const name of passedResponseHeaders) {
        const value = result.headers.get(name);
        if (value !== null) responseHeaders[name] = value;
      }
      response.writeHead(result.status, responseHeaders);
      response.end(body);
    } catch {
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: quotePaths.has(incoming.pathname)
            ? 'Market data is temporarily unavailable.'
            : accountHeaders
              ? 'Financials are temporarily unavailable.'
              : 'Account access is temporarily unavailable.',
        }),
      );
    }
  };
};

module.exports = config;
