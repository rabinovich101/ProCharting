import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

/**
 * Binance lists 11 instruments with CJK names (牛来USDT spot and perpetual, 币安人生USDT, 龙虾USDT,
 * 我踏马来了USDT...). api.binance.com and fapi accept them percent-encoded, and the spot socket
 * streams `牛来usdt@kline_1m` (measured 2026-09-27). These routes were the only thing refusing them.
 */

const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.REDIS_URL;
delete process.env.REDIS_URL;

const upstreamUrls: string[] = [];
let upstreamBody: (url: URL) => unknown = () => [];

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const raw = input instanceof Request ? input.url : String(input);
  upstreamUrls.push(raw);
  return Response.json(upstreamBody(new URL(raw)));
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
});

const { GET: getSpotKlines } = await import('../app/api/binance/route.ts');
const { GET: getFuturesKlines } = await import('../app/api/binance/futures/route.ts');
const { GET: getCryptoQuotes } = await import('../app/api/crypto/quotes/route.ts');
const { GET: getTicker24 } = await import('../app/api/binance/ticker24/route.ts');
const { resetUpstreamKlinesCache } = await import('../lib/crypto-klines-upstream.ts');

const NIU_LAI_ENCODED = '%E7%89%9B%E6%9D%A5USDT';
const KLINE = [1_790_467_200_000, '0.1057', '0.1143', '0.1017', '0.1062', '84356883', 1_790_553_599_999];

/** Built the way the chart builds it (`URLSearchParams`), so CJK arrives percent-encoded. */
const request = (path: string, params: Record<string, string>) =>
  new Request(`https://app.example.test${path}?${new URLSearchParams(params)}`);

const tickerEntry = (symbol: string) => ({
  symbol,
  lastPrice: '0.10623',
  priceChange: '0.0003',
  priceChangePercent: '0.283',
  highPrice: '0.11432',
  lowPrice: '0.10168',
  volume: '84356883',
  quoteVolume: '9069401.9',
});

beforeEach(() => {
  upstreamUrls.length = 0;
  upstreamBody = () => [];
  resetUpstreamKlinesCache();
});

test('spot klines pass a CJK pair to api.binance.com percent-encoded', async () => {
  upstreamBody = () => [KLINE];

  const response = await getSpotKlines(
    request('/api/binance', { symbol: '牛来USDT', interval: '1d', limit: '300' }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [KLINE]);
  assert.equal(upstreamUrls.length, 1);
  assert.ok(upstreamUrls[0]!.startsWith('https://api.binance.com/api/v3/klines?'));
  assert.ok(upstreamUrls[0]!.includes(`symbol=${NIU_LAI_ENCODED}&`), upstreamUrls[0]);
});

test('spot klines fold only the ASCII part of a CJK pair', async () => {
  upstreamBody = () => [KLINE];

  const response = await getSpotKlines(
    request('/api/binance', { symbol: '牛来usdt', interval: '1d' }),
  );

  assert.equal(response.status, 200);
  assert.equal(new URL(upstreamUrls[0]!).searchParams.get('symbol'), '牛来USDT');
});

test('spot klines keep their 6-16 length rule for CJK pairs', async () => {
  // 币安人生U is a real listing with 5 code points. The floor refuses it exactly as it refuses
  // the ASCII BTCU and TUSDT, so it is a length gap, not a script gap.
  for (const symbol of ['币安人生U', 'BTCU', `${'牛'.repeat(13)}USDT`]) {
    const response = await getSpotKlines(request('/api/binance', { symbol, interval: '1d' }));
    assert.equal(response.status, 400, symbol);
  }
  assert.deepEqual(upstreamUrls, []);
});

test('spot klines still refuse letters with a case and symbols outside \\p{Lo}', async () => {
  // Cyrillic я upper-cases to Я, which is \p{Lu}: `\p{L}` would have let it through unfolded.
  // The emoji is \p{So}, two UTF-16 code units.
  for (const symbol of ['яUSDT', 'éthUSDT', '🐂USDT', '牛来-USDT', '牛来 USDT']) {
    const response = await getSpotKlines(request('/api/binance', { symbol, interval: '1d' }));
    assert.equal(response.status, 400, symbol);
  }
  assert.deepEqual(upstreamUrls, []);
});

test('futures klines pass a CJK perpetual to fapi percent-encoded', async () => {
  upstreamBody = () => [KLINE];

  const response = await getFuturesKlines(
    request('/api/binance/futures', { symbol: '牛来USDT', interval: '1h' }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [KLINE]);
  assert.ok(upstreamUrls[0]!.startsWith('https://fapi.binance.com/fapi/v1/klines?'));
  assert.ok(upstreamUrls[0]!.includes(`symbol=${NIU_LAI_ENCODED}&`), upstreamUrls[0]);
});

test('futures klines keep their 3-24 length rule for CJK perpetuals', async () => {
  upstreamBody = () => [KLINE];

  const longest = await getFuturesKlines(
    request('/api/binance/futures', { symbol: '我踏马来了USDT', interval: '1d' }),
  );
  assert.equal(longest.status, 200);

  for (const symbol of ['牛来', `${'龙'.repeat(21)}USDT`, '🦞USDT']) {
    const response = await getFuturesKlines(
      request('/api/binance/futures', { symbol, interval: '1d' }),
    );
    assert.equal(response.status, 400, symbol);
  }
  assert.equal(upstreamUrls.length, 1);
});

test('spot quotes ask Binance for a CJK pair in the JSON symbol list', async () => {
  upstreamBody = () => [tickerEntry('BTCUSDT'), tickerEntry('牛来USDT')];

  const response = await getCryptoQuotes(
    request('/api/crypto/quotes', { venue: 'binance-spot', symbols: '牛来USDT,BTCUSDT' }),
  );
  const body = (await response.json()) as { tickers: Array<{ symbol: string; highPrice: number; lowPrice: number }> };

  assert.equal(response.status, 200);
  assert.equal(
    new URL(upstreamUrls[0]!).searchParams.get('symbols'),
    JSON.stringify(['牛来USDT', 'BTCUSDT']),
  );
  const niuLai = body.tickers.find((entry) => entry.symbol === '牛来USDT');
  assert.equal(niuLai?.highPrice, 0.11432);
  assert.equal(niuLai?.lowPrice, 0.10168);
});

test('futures quotes find a CJK perpetual in the full fapi book', async () => {
  upstreamBody = () => [tickerEntry('BTCUSDT'), tickerEntry('龙虾USDT'), tickerEntry('牛来USDT')];

  const response = await getCryptoQuotes(
    request('/api/crypto/quotes', { venue: 'binance-futures', symbols: '龙虾USDT' }),
  );
  const body = (await response.json()) as { tickers: Array<{ symbol: string }> };

  assert.equal(response.status, 200);
  assert.equal(upstreamUrls[0], 'https://fapi.binance.com/fapi/v1/ticker/24hr');
  assert.deepEqual(
    body.tickers.map((entry) => entry.symbol),
    ['龙虾USDT'],
  );
});

test('quotes still refuse a list with no valid symbol', async () => {
  const response = await getCryptoQuotes(
    request('/api/crypto/quotes', { venue: 'binance-spot', symbols: '🐂USDT,яUSDT' }),
  );

  assert.equal(response.status, 400);
  assert.deepEqual(upstreamUrls, []);
});

test('ticker24 asks Binance spot for a CJK pair in the JSON symbol list', async () => {
  upstreamBody = () => [tickerEntry('币安人生USDT')];

  const response = await getTicker24(
    request('/api/binance/ticker24', { symbols: '币安人生USDT' }),
  );
  const body = (await response.json()) as { tickers: Array<{ symbol: string; lastPrice: number }> };

  assert.equal(response.status, 200);
  assert.equal(
    new URL(upstreamUrls[0]!).searchParams.get('symbols'),
    JSON.stringify(['币安人生USDT']),
  );
  assert.deepEqual(
    body.tickers.map((entry) => [entry.symbol, entry.lastPrice]),
    [['币安人生USDT', 0.10623]],
  );
});
