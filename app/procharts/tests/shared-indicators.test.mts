import assert from 'node:assert/strict';

import {
  fetchSharedProScriptIndicators,
  parseSharedProScriptIndicator,
  parseSharedProScriptIndicators,
  isIndicatorLanguage,
  publishSharedProScriptIndicator,
} from '../lib/sharedIndicators.ts';

const source = `indicator "Shared momentum"
overlay = false
value = ema(close, 3)
plot value`;

const parsed = parseSharedProScriptIndicator({
  created_at: '2026-07-21T10:00:00.000Z',
  id: 'shared-1',
  pane: 'price',
  source,
  title: 'Untrusted title',
});

assert.deepEqual(parsed, {
  createdAt: Date.parse('2026-07-21T10:00:00.000Z'),
  id: 'shared-1',
  pane: 'oscillator',
  source,
  title: 'Shared momentum',
});

assert.equal(
  parseSharedProScriptIndicator({ createdAt: Date.now(), id: 'broken', source: 'not ProScript' }),
  null,
);
assert.deepEqual(
  parseSharedProScriptIndicators({
    indicators: [
      { createdAt: 1, id: 'shared-1', source },
      { createdAt: 2, id: 'shared-1', source },
      { createdAt: 3, id: 'broken', source: 'not ProScript' },
    ],
  }).map((indicator) => indicator.id),
  ['shared-1'],
);

const fetched = await fetchSharedProScriptIndicators(
  async () =>
    new Response(JSON.stringify({ indicators: [{ createdAt: 10, id: 'shared-fetch', source }] }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }),
);
assert.equal(fetched[0]?.title, 'Shared momentum');

let publishRequest: { input: string | URL | Request; init?: RequestInit } | null = null;
const program = { language: 'proscript', source } as const;
const published = await publishSharedProScriptIndicator(
  program,
  'access-token',
  async (input, init) => {
    publishRequest = { input, init };
    return new Response(
      JSON.stringify({ indicator: { createdAt: 20, id: 'shared-published', source } }),
      { headers: { 'Content-Type': 'application/json' }, status: 201 },
    );
  },
);

assert.equal(published.id, 'shared-published');
assert.equal(String(publishRequest?.input), '/api/indicators');
assert.equal(publishRequest?.init?.method, 'POST');
assert.equal(
  new Headers(publishRequest?.init?.headers).get('Authorization'),
  'Bearer access-token',
);
assert.deepEqual(JSON.parse(String(publishRequest?.init?.body)), {
  language: 'proscript',
  source,
});

// Python is authoring input: the request carries the language so the route knows
// to lower it, and the response is still an ordinary ProScript record.
const pythonSource = 'from procharting import indicator, plot\nindicator("Py")\nplot(close)';
let pythonBody: unknown = null;
const publishedFromPython = await publishSharedProScriptIndicator(
  { language: 'python', source: pythonSource },
  'access-token',
  async (_input, init) => {
    pythonBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({ indicator: { createdAt: 21, id: 'shared-python', source } }),
      { headers: { 'Content-Type': 'application/json' }, status: 201 },
    );
  },
);
assert.deepEqual(pythonBody, { language: 'python', source: pythonSource });
assert.equal(publishedFromPython.id, 'shared-python');
assert.equal(publishedFromPython.title, 'Shared momentum');

assert.equal(isIndicatorLanguage('python'), true);
assert.equal(isIndicatorLanguage('proscript'), true);
assert.equal(isIndicatorLanguage('pinescript'), false);
assert.equal(isIndicatorLanguage(null), false);

await assert.rejects(
  () =>
    publishSharedProScriptIndicator(
      program,
      'expired-token',
      async () =>
        new Response(JSON.stringify({ error: 'Your session expired.' }), {
          headers: { 'Content-Type': 'application/json' },
          status: 401,
        }),
    ),
  /Your session expired/,
);

console.log('Shared ProScript indicator catalog helpers passed');
