import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  readSymbolLogoAnswer,
  SYMBOL_LOGO_MAX_BODY_CHARS,
  SYMBOL_LOGO_SPACING_MS,
  SYMBOL_LOGO_TICKER_LIMIT,
  TRADINGVIEW_GLOBAL_SCAN_URL,
  TradingViewSymbolLogoClient,
} from '../src/tradingview-symbol-logos.ts';

/**
 * The fund step's logo lookup: the answer reader over the captured lookups and hostile shapes, and
 * the client's request, spacing, limit, timeout and failures.
 */

interface CapturedLookup {
  tickers: string[];
  body: { totalCount: number; data: { s: string; d: unknown[] }[] };
}

const capture = JSON.parse(
  readFileSync(new URL('./fixtures/financials/tradingview-fund-logos.json', import.meta.url), 'utf8'),
) as { lookups: Record<string, CapturedLookup[]> };

test('the captured answers: every listing a stock fund holds, at most 10 bond rows a request', () => {
  const [spy] = capture.lookups['AMEX:SPY'];
  const spyIds = readSymbolLogoAnswer(spy.body);
  assert.equal(spy.tickers.length, 503);
  assert.equal(spy.body.data.length, 503);
  // Two rows come back without a logo id and are left out.
  assert.equal(spyIds.size, 501);
  assert.equal(spyIds.get('NASDAQ:NVDA'), 'nvidia');
  assert.equal(spyIds.get('NYSE:STT'), 'state-street');
  const [bndAll, bndTop] = capture.lookups['NASDAQ:BND'];
  assert.equal(bndAll.tickers.length, 573);
  assert.equal(bndAll.body.totalCount, 572);
  assert.equal(bndAll.body.data.length, 10);
  // One of the 10 rows has an empty id, which is left out.
  assert.equal(readSymbolLogoAnswer(bndAll.body).size, 9);
  // The largest Treasury is not among them; asked with the other drawn rows, it is answered.
  assert.equal(readSymbolLogoAnswer(bndAll.body).get('OTCB:91282CGH8'), undefined);
  assert.equal(readSymbolLogoAnswer(bndTop.body).size, bndTop.tickers.length);
  assert.equal(
    readSymbolLogoAnswer(bndTop.body).get('OTCB:91282CGH8'),
    'the-united-states-of-america',
  );
  assert.equal(readSymbolLogoAnswer(capture.lookups['CBOE:VXX'][0].body).get('LSE:BARC'), 'barclays');
});

test('the reader keeps text ids by ticker and throws only without a data array', () => {
  assert.deepEqual(
    [
      ...readSymbolLogoAnswer({
        data: [
          { s: 'NYSE:A', d: ['agilent'] },
          { s: 'NYSE:B', d: [null] },
          { s: 'NYSE:C', d: [''] },
          { s: 'NYSE:D', d: [7] },
          { s: 'NYSE:E', d: 'nope' },
          { d: ['orphan'] },
          null,
          'row',
        ],
      }),
    ],
    [['NYSE:A', 'agilent']],
  );
  assert.equal(readSymbolLogoAnswer({ totalCount: 0, data: [] }).size, 0);
  for (const body of [null, [], 'x', { data: 'rows' }, { totalCount: 3 }]) {
    assert.throws(() => readSymbolLogoAnswer(body), /without a data array/, JSON.stringify(body));
  }
});

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

interface RecordedCall {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: unknown;
}

const createClient = (
  respond: (body: { symbols: { tickers: string[] } }, signal: AbortSignal) => Response | Promise<Response>,
  options: { timeoutMs?: number } = {},
) => {
  let nowMs = Date.parse('2026-10-31T12:00:00Z');
  const sleeps: number[] = [];
  const calls: RecordedCall[] = [];
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { symbols: { tickers: string[] } };
    calls.push({ url: String(input), method: init?.method, headers: new Headers(init?.headers), body });
    return respond(body, init!.signal!);
  }) as typeof fetch;
  const client = new TradingViewSymbolLogoClient({
    fetch: fetchStub,
    now: () => nowMs,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      nowMs += ms;
    },
    timeoutMs: options.timeoutMs,
  });
  return { client, calls, sleeps };
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Resolves only when `signal` aborts, then rejects as fetch does. */
const hang = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

const signal = new AbortController().signal;

test('the request: one POST to the global scanner with the tickers, logoid and a full range', async () => {
  const [spy] = capture.lookups['AMEX:SPY'];
  const { client, calls } = createClient(() => jsonResponse(spy.body));
  const logoIds = await client.fetchLogoIds(spy.tickers, signal);
  assert.equal(logoIds.size, 501);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, TRADINGVIEW_GLOBAL_SCAN_URL);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.get('content-type'), 'application/json');
  for (const header of ['origin', 'referer', 'cookie']) assert.equal(call.headers.get(header), null);
  // Without the range the scanner answers its first 10 rows only.
  assert.deepEqual(call.body, {
    symbols: { tickers: spy.tickers, query: { types: [] } },
    columns: ['logoid'],
    range: [0, 503],
  });
});

test('calls start 1 s apart; no tickers is no request; more than 1,001 refuse before any', async () => {
  const { client, calls, sleeps } = createClient(() => jsonResponse({ data: [] }));
  await client.fetchLogoIds(['NYSE:KO'], signal);
  await client.fetchLogoIds(['NYSE:JPM'], signal);
  await client.fetchLogoIds(['NYSE:XOM'], signal);
  assert.deepEqual(sleeps, [SYMBOL_LOGO_SPACING_MS, SYMBOL_LOGO_SPACING_MS]);
  assert.equal((await client.fetchLogoIds([], signal)).size, 0);
  assert.equal(SYMBOL_LOGO_TICKER_LIMIT, 1_001);
  const tooMany = Array.from({ length: 1_002 }, (_, index) => `NYSE:T${index}`);
  await assert.rejects(client.fetchLogoIds(tooMany, signal), /At most 1001 tickers/);
  assert.equal(calls.length, 3);
});

test('a status other than 200, an unreadable or oversized body, and a network error fail', async () => {
  for (const status of [400, 403, 429, 500, 204]) {
    const { client } = createClient(() => new Response(null, { status }));
    await assert.rejects(client.fetchLogoIds(['NYSE:KO'], signal), new RegExp(`HTTP ${status}`));
  }
  const html = createClient(() => new Response('<html></html>', { status: 200 }));
  await assert.rejects(html.client.fetchLogoIds(['NYSE:KO'], signal), /not JSON/);
  const noData = createClient(() => jsonResponse({ totalCount: 1 }));
  await assert.rejects(noData.client.fetchLogoIds(['NYSE:KO'], signal), /without a data array/);
  const oversized = createClient(
    () => new Response(`"${'x'.repeat(SYMBOL_LOGO_MAX_BODY_CHARS)}"`, { status: 200 }),
  );
  await assert.rejects(oversized.client.fetchLogoIds(['NYSE:KO'], signal), /over 500000/);
  const network = createClient(() => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(network.client.fetchLogoIds(['NYSE:KO'], signal), /fetch failed/);
});

test('a request or a body that outlasts the timeout fails', async () => {
  const silent = createClient((_body, requestSignal) => hang(requestSignal), { timeoutMs: 20 });
  await assert.rejects(silent.client.fetchLogoIds(['NYSE:KO'], signal), /timed out after 20 ms/);
  const slowBody = createClient(
    (_body, requestSignal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"data":['));
            requestSignal.addEventListener('abort', () => controller.error(requestSignal.reason));
          },
        }),
        { status: 200 },
      ),
    { timeoutMs: 20 },
  );
  await assert.rejects(slowBody.client.fetchLogoIds(['NYSE:KO'], signal), /timed out after 20 ms/);
});

test('an abort rejects with its reason, before or during the request', async () => {
  const before = new AbortController();
  before.abort(new Error('stopped before'));
  const unused = createClient(() => assert.fail('nothing is fetched after an abort'));
  await assert.rejects(unused.client.fetchLogoIds(['NYSE:KO'], before.signal), /stopped before/);
  const during = new AbortController();
  const { client } = createClient((_body, requestSignal) => {
    setImmediate(() => during.abort(new Error('stopped during')));
    return hang(requestSignal);
  });
  await assert.rejects(client.fetchLogoIds(['NYSE:KO'], during.signal), /stopped during/);
});
