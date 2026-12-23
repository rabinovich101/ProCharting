import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { retainRecentSymbols } from '../features/chart/lib/recent-symbols.ts';
import { buildChartEarnings } from '../features/chart/lib/chart-earnings.ts';
import {
  CHART_EARNINGS_REFRESH_MS,
  CHART_EARNINGS_RETRY_DELAYS_MS,
  requestChartEarnings,
  type ChartEarningsEntry,
} from '../features/chart/lib/use-chart-earnings.ts';
import type { FinancialsAccessTokenReader } from '../features/financials/types.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * One request of the chart's earnings markers (features/chart/lib/use-chart-earnings.ts): what it
 * sends and when the symbol is due again. `fetch` is stubbed per test.
 */

interface SentRequest {
  url: string;
  headers: Record<string, string>;
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Answers each request with the next response and records what was sent. */
const stubFetch = (responses: Response[]): SentRequest[] => {
  const sent: SentRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) } });
    const response = responses.shift();
    assert.ok(response, `no response left for ${String(input)}`);
    return response;
  }) as typeof fetch;
  return sent;
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** Hands out `token-1`, `token-2`, … and records each call's `forceRefresh`. */
const createTokenReader = () => {
  const forceRefreshes: boolean[] = [];
  const read: FinancialsAccessTokenReader = async (options) => {
    forceRefreshes.push(options?.forceRefresh ?? false);
    return `token-${forceRefreshes.length}`;
  };
  return { read, forceRefreshes };
};

const signal = new AbortController().signal;

test('a company answer: the reader is named, the markers are built, the symbol is due in an hour', async () => {
  const sent = stubFetch([json(loadReadyFixture('aapl'), 200, { etag: '"aapl-1"' })]);
  const tokens = createTokenReader();
  const before = Date.now();
  const entry = await requestChartEarnings('STOCK:AAPL', undefined, tokens.read, signal);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/api/financials?symbol=STOCK%3AAAPL&reader=chart-earnings');
  assert.equal(sent[0].headers.Authorization, 'Bearer token-1');
  assert.equal(sent[0].headers['If-None-Match'], undefined);
  assert.deepEqual(tokens.forceRefreshes, [false]);
  assert.ok(entry.events.length > 0);
  assert.equal(entry.etag, '"aapl-1"');
  assert.equal(entry.retries, 0);
  assert.ok(entry.dueAt >= before + CHART_EARNINGS_REFRESH_MS);
  assert.ok(entry.dueAt <= Date.now() + CHART_EARNINGS_REFRESH_MS);
});

test('a fund answer is not asked again this session', async () => {
  stubFetch([json(loadReadyFixture('spy'), 200, { etag: '"spy-1"' })]);
  const entry = await requestChartEarnings('STOCK:SPY', undefined, createTokenReader().read, signal);
  assert.deepEqual(entry.events, []);
  assert.equal(entry.dueAt, Infinity);
});

test('a 401 is asked once more with a refreshed session', async () => {
  const sent = stubFetch([
    json({ error: 'unauthorized' }, 401),
    json(loadReadyFixture('aapl'), 200, { etag: '"aapl-1"' }),
  ]);
  const tokens = createTokenReader();
  const entry = await requestChartEarnings('STOCK:AAPL', undefined, tokens.read, signal);

  assert.deepEqual(tokens.forceRefreshes, [false, true]);
  assert.deepEqual(
    sent.map((request) => request.headers.Authorization),
    ['Bearer token-1', 'Bearer token-2'],
  );
  assert.ok(entry.events.length > 0);
  assert.equal(entry.retries, 0);
});

test('refused again after the refresh, the markers already shown stay until the hourly refresh', async () => {
  const shown = buildChartEarnings(loadReadyFixture('aapl'));
  const previous: ChartEarningsEntry = { events: shown, etag: '"aapl-1"', dueAt: 0, retries: 0 };
  const sent = stubFetch([json({ error: 'unauthorized' }, 401), json({ error: 'unauthorized' }, 401)]);
  const tokens = createTokenReader();
  const before = Date.now();
  const entry = await requestChartEarnings('STOCK:AAPL', previous, tokens.read, signal);

  assert.equal(sent.length, 2);
  assert.deepEqual(tokens.forceRefreshes, [false, true]);
  assert.equal(entry.events, shown);
  assert.equal(entry.etag, '"aapl-1"');
  assert.ok(entry.dueAt >= before + CHART_EARNINGS_REFRESH_MS);
});

test('a 304 keeps the markers and sends the stored ETag', async () => {
  const previous: ChartEarningsEntry = { events: [], etag: '"aapl-1"', dueAt: 0, retries: 0 };
  const sent = stubFetch([new Response(null, { status: 304 })]);
  const entry = await requestChartEarnings('STOCK:AAPL', previous, createTokenReader().read, signal);
  assert.equal(sent[0].headers['If-None-Match'], '"aapl-1"');
  assert.equal(entry.events, previous.events);
  assert.equal(entry.etag, '"aapl-1"');
});

test('a 202 is asked again after the first wait or the route\'s Retry-After, whichever is longer', async () => {
  stubFetch([
    json(
      { status: 'pending', symbol: 'AAOI', sections: { statements: 'pending', tradingview: 'pending' }, retryAfterMs: 20_000 },
      202,
      { 'retry-after': '20' },
    ),
  ]);
  const before = Date.now();
  const entry = await requestChartEarnings('STOCK:AAOI', undefined, createTokenReader().read, signal);
  assert.equal(entry.retries, 1);
  assert.ok(entry.dueAt >= before + Math.max(CHART_EARNINGS_RETRY_DELAYS_MS[0], 20_000));
});

test('signed out, nothing is asked', async () => {
  const sent = stubFetch([]);
  const entry = await requestChartEarnings('STOCK:AAPL', undefined, async () => null, signal);
  assert.equal(sent.length, 0);
  assert.deepEqual(entry.events, []);
  assert.equal(entry.dueAt, Infinity);
});

test('rotating symbols preserves active panes and evicts the least recently used entries', () => {
  const entries = new Map([['active', 0]]);
  for (let i = 1; i <= 200; i++) {
    entries.set(String(i), i);
    retainRecentSymbols(entries, ['active', String(i)]);
  }

  assert.equal(entries.size, 32);
  assert.equal(entries.get('active'), 0);
  assert.equal(entries.has('169'), false);
  retainRecentSymbols(entries, ['active', '170']);
  entries.set('201', 201);
  retainRecentSymbols(entries, ['active', '201']);
  assert.equal(entries.has('170'), true);
  assert.equal(entries.has('171'), false);
});
