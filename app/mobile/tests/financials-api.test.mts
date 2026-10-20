import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AssetDetailsRequestError,
  fetchStockInstrument,
} from '../features/financials/api/asset-details-api.ts';
import {
  fetchFinancialsAnswer,
  FinancialsRequestError,
} from '../features/financials/api/financials-api.ts';

const request = { chartKey: 'STOCK:BRK.B', accessToken: 'access-1', etag: null };

test('sends the STOCK: key with the Bearer and no credentials', async (t) => {
  const calls: { url: URL; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', (input: string, init: RequestInit) => {
    calls.push({ url: new URL(input), init });
    return Promise.resolve(Response.json({ status: 'ready' }, { headers: { ETag: '"tag-1"' } }));
  });
  const answer = await fetchFinancialsAnswer(request, undefined, 'https://app.example/');
  assert.equal(calls[0]?.url.pathname, '/api/financials');
  assert.equal(calls[0]?.url.searchParams.get('symbol'), 'STOCK:BRK.B');
  assert.deepEqual(calls[0]?.init.headers, {
    Accept: 'application/json',
    Authorization: 'Bearer access-1',
  });
  assert.equal(calls[0]?.init.credentials, 'omit');
  assert.deepEqual(answer, {
    status: 200,
    body: { status: 'ready' },
    retryAfter: null,
    stale: false,
    etag: '"tag-1"',
  });
});

test('revalidates with If-None-Match and reads a 304 with no body', async (t) => {
  let sent: RequestInit['headers'];
  t.mock.method(globalThis, 'fetch', (_input: string, init: RequestInit) => {
    sent = init.headers;
    return Promise.resolve(
      new Response(null, {
        status: 304,
        headers: { ETag: '"tag-1"', 'x-financials-stale': '1' },
      }),
    );
  });
  const answer = await fetchFinancialsAnswer({ ...request, etag: '"tag-1"' }, undefined, '');
  assert.equal((sent as Record<string, string>)['If-None-Match'], '"tag-1"');
  assert.deepEqual(answer, {
    status: 304,
    body: undefined,
    retryAfter: null,
    stale: true,
    etag: '"tag-1"',
  });
});

test('reads a 202 body and its Retry-After, and no body on refusals', async (t) => {
  const answers = [
    Response.json(
      { status: 'pending', retryAfterMs: 4_200 },
      { status: 202, headers: { 'Retry-After': '5' } },
    ),
    Response.json({ error: 'Log in to see financials.' }, { status: 401 }),
    Response.json({ error: 'Too many' }, { status: 429, headers: { 'Retry-After': '60' } }),
    Response.json({ error: 'Down' }, { status: 503, headers: { 'Retry-After': '30' } }),
    new Response('not json', { status: 200, headers: { ETag: '"tag-2"' } }),
  ];
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(answers.shift()));
  const read = () => fetchFinancialsAnswer(request, undefined, '');
  assert.deepEqual(await read(), {
    status: 202,
    body: { status: 'pending', retryAfterMs: 4_200 },
    retryAfter: '5',
    stale: false,
    etag: null,
  });
  assert.deepEqual(await read(), {
    status: 401,
    body: undefined,
    retryAfter: null,
    stale: false,
    etag: null,
  });
  assert.equal((await read()).retryAfter, '60');
  assert.equal((await read()).status, 503);
  assert.deepEqual(await read(), {
    status: 200,
    body: undefined,
    retryAfter: null,
    stale: false,
    etag: '"tag-2"',
  });
});

test('tells a cancelled request from a failed one', async (t) => {
  t.mock.method(globalThis, 'fetch', () => Promise.reject(new TypeError('Network down')));
  await assert.rejects(fetchFinancialsAnswer(request, undefined, ''), FinancialsRequestError);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchFinancialsAnswer(request, controller.signal, ''), {
    name: 'AbortError',
  });
});

test("asset details asks the stocks venue and reads the listing's type", async (t) => {
  const calls: URL[] = [];
  const payloads: unknown[] = [
    { details: { instrument: { type: 'fund', typespecs: ['etf'] } } },
    { details: { name: 'No directory row' } },
    { details: { instrument: { type: 'stock', typespecs: [1] } } },
  ];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    calls.push(new URL(input));
    return Promise.resolve(Response.json(payloads.shift()));
  });
  assert.deepEqual(await fetchStockInstrument('SPY', undefined, 'https://app.example'), {
    type: 'fund',
    typespecs: ['etf'],
  });
  assert.equal(calls[0]?.pathname, '/api/asset-details');
  assert.equal(calls[0]?.searchParams.get('venue'), 'stocks');
  assert.equal(calls[0]?.searchParams.get('symbol'), 'SPY');
  // The route refuses a request without `base`; a stock's base is its symbol.
  assert.equal(calls[0]?.searchParams.get('base'), 'SPY');
  assert.equal(await fetchStockInstrument('XYZ', undefined, 'https://app.example'), null);
  assert.equal(await fetchStockInstrument('XYZ', undefined, 'https://app.example'), null);
});

test('asset details failures are AssetDetailsRequestError', async (t) => {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json({ error: 'Invalid asset details request.' }, { status: 400 })),
  );
  await assert.rejects(fetchStockInstrument('^GSPC', undefined, ''), AssetDetailsRequestError);
});
