import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  LIVE_TAIL_CACHE_MS,
  SETTLED_WINDOW_CACHE_MS,
  SETTLED_WINDOW_MIN_AGE_MS,
  fetchUpstreamKlines,
  resetUpstreamKlinesCache,
  resolveKlinesCacheMs,
  upstreamErrorMessage,
} from '../lib/crypto-klines-upstream.ts';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetUpstreamKlinesCache();
});

interface StubOptions {
  ok?: boolean;
  status?: number;
  payload?: unknown;
  delayMs?: number;
}

const stubFetch = ({ ok = true, status = 200, payload = [], delayMs = 0 }: StubOptions = {}) => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { ok, status, json: async () => payload } as unknown as Response;
  }) as typeof fetch;
  return () => calls;
};

test('only a window that ends in the settled past earns the long TTL', () => {
  const now = 1_000_000_000_000;

  // No endTime is the live tail: its newest bar is still forming.
  assert.equal(resolveKlinesCacheMs(null, now), LIVE_TAIL_CACHE_MS);
  // An endTime near now still covers the forming bar.
  assert.equal(resolveKlinesCacheMs(String(now - 1_000), now), LIVE_TAIL_CACHE_MS);
  assert.equal(
    resolveKlinesCacheMs(String(now - SETTLED_WINDOW_MIN_AGE_MS + 1), now),
    LIVE_TAIL_CACHE_MS,
  );
  // Far enough back that the exchange cannot revise it.
  assert.equal(
    resolveKlinesCacheMs(String(now - SETTLED_WINDOW_MIN_AGE_MS), now),
    SETTLED_WINDOW_CACHE_MS,
  );
  // A malformed value fails closed to the short TTL.
  assert.equal(resolveKlinesCacheMs('not-a-number', now), LIVE_TAIL_CACHE_MS);
});

test('concurrent identical requests share one upstream call', async () => {
  const calls = stubFetch({ payload: [[1, 2, 3]], delayMs: 20 });

  const results = await Promise.all([
    fetchUpstreamKlines('https://api.example/klines?a=1', { cacheMs: 0 }),
    fetchUpstreamKlines('https://api.example/klines?a=1', { cacheMs: 0 }),
    fetchUpstreamKlines('https://api.example/klines?a=1', { cacheMs: 0 }),
  ]);

  assert.equal(calls(), 1);
  for (const result of results) assert.deepEqual(result.payload, [[1, 2, 3]]);

  // A different URL is a different series and must not be coalesced into it.
  await fetchUpstreamKlines('https://api.example/klines?a=2', { cacheMs: 0 });
  assert.equal(calls(), 2);
});

test('a cached window is reused until it expires', async () => {
  const calls = stubFetch({ payload: [[1]] });
  const url = 'https://api.example/klines?a=1';

  await fetchUpstreamKlines(url, { cacheMs: 1_000, now: 0 });
  await fetchUpstreamKlines(url, { cacheMs: 1_000, now: 500 });
  assert.equal(calls(), 1, 'served from cache');

  // The entry is written with a wall-clock expiry, so an explicitly far-future
  // read must miss.
  await fetchUpstreamKlines(url, { cacheMs: 1_000, now: Date.now() + 60_000 });
  assert.equal(calls(), 2);
});

test('failures are never cached', async () => {
  const calls = stubFetch({ ok: false, status: 418, payload: { msg: 'teapot' } });
  const url = 'https://api.example/klines?a=1';

  const first = await fetchUpstreamKlines(url, { cacheMs: 60_000 });
  assert.equal(first.ok, false);
  assert.equal(first.status, 418);

  // A failing exchange must not be pinned for the whole TTL.
  await fetchUpstreamKlines(url, { cacheMs: 60_000 });
  assert.equal(calls(), 2);
});

test('a custom predicate rejects an error body served with a 200', async () => {
  // Bybit's shape: HTTP 200 carrying an application failure.
  const calls = stubFetch({ ok: true, status: 200, payload: { retCode: 10001, retMsg: 'bad' } });
  const url = 'https://api.example/kline?a=1';
  const isCacheable = (result: { ok: boolean; payload: unknown }) =>
    result.ok && (result.payload as { retCode?: number }).retCode === 0;

  await fetchUpstreamKlines(url, { cacheMs: 60_000, isCacheable });
  await fetchUpstreamKlines(url, { cacheMs: 60_000, isCacheable });
  assert.equal(calls(), 2, 'retCode!=0 must not be cached as a success');
});

test('an aborted consumer rejects without poisoning the cache', async () => {
  const calls = stubFetch({ payload: [[1]], delayMs: 30 });
  const url = 'https://api.example/klines?a=1';
  const controller = new AbortController();

  const pending = fetchUpstreamKlines(url, { cacheMs: 1_000, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => (error as Error).name === 'AbortError');

  // The next caller gets a real request rather than an aborted remnant.
  const next = await fetchUpstreamKlines(url, { cacheMs: 0 });
  assert.deepEqual(next.payload, [[1]]);
  assert.equal(calls(), 2);
});

test('exchange error messages are read from either vendor field', () => {
  assert.equal(upstreamErrorMessage({ msg: 'binance said no' }), 'binance said no');
  assert.equal(upstreamErrorMessage({ retMsg: 'bybit said no' }), 'bybit said no');
  assert.equal(upstreamErrorMessage({ msg: '' }), null);
  assert.equal(upstreamErrorMessage([]), null);
  assert.equal(upstreamErrorMessage(null), null);
  assert.equal(upstreamErrorMessage('nope'), null);
});
