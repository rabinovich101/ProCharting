import assert from 'node:assert/strict';

import {
  fetchSharedProScriptIndicators,
  parseSharedProScriptIndicator,
  parseSharedProScriptIndicators,
  isIndicatorLanguage,
  publishSharedProScriptIndicator,
  updateSharedProScriptIndicator,
  deleteSharedProScriptIndicator,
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

// A row that says nothing about authorship is a ProScript row: `source` is both
// what the library stores and what its author typed, and it is nobody's to edit
// until a bearer says otherwise.
assert.deepEqual(parsed, {
  authoredSource: source,
  createdAt: Date.parse('2026-07-21T10:00:00.000Z'),
  id: 'shared-1',
  language: 'proscript',
  mine: false,
  pane: 'oscillator',
  source,
  title: 'Shared momentum',
  updatedAt: Date.parse('2026-07-21T10:00:00.000Z'),
});

// Python is authorship, not storage: the stored ProScript still drives the title
// and the pane, while the Python comes back for the editor to reopen.
const pythonAuthored = 'from procharting import indicator, ema, plot\nindicator("Shared momentum")\nplot(close)';
assert.deepEqual(
  parseSharedProScriptIndicator({
    authored_source: pythonAuthored,
    created_at: '2026-07-21T10:00:00.000Z',
    id: 'shared-py',
    language: 'python',
    mine: true,
    source,
    updated_at: '2026-07-22T08:30:00.000Z',
  }),
  {
    authoredSource: pythonAuthored,
    createdAt: Date.parse('2026-07-21T10:00:00.000Z'),
    id: 'shared-py',
    language: 'python',
    mine: true,
    pane: 'oscillator',
    source,
    title: 'Shared momentum',
    updatedAt: Date.parse('2026-07-22T08:30:00.000Z'),
  },
);

// A row that claims Python and carries none of it cannot be shown as either: the
// picker would label it Python and the editor would open ProScript underneath.
assert.equal(
  parseSharedProScriptIndicator({
    created_at: '2026-07-21T10:00:00.000Z',
    id: 'shared-py-empty',
    language: 'python',
    source,
  }),
  null,
);
assert.equal(
  parseSharedProScriptIndicator({
    authored_source: '   ',
    created_at: '2026-07-21T10:00:00.000Z',
    id: 'shared-py-blank',
    language: 'python',
    source,
  }),
  null,
);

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

let catalogRequest: { input: string | URL | Request; init?: RequestInit } | null = null;
const fetched = await fetchSharedProScriptIndicators(async (input, init) => {
  catalogRequest = { input, init };
  return new Response(
    JSON.stringify({ indicators: [{ createdAt: 10, id: 'shared-fetch', source }] }),
    { headers: { 'Content-Type': 'application/json' }, status: 200 },
  );
});
assert.equal(fetched[0]?.title, 'Shared momentum');
// The catalog is public, so a signed-out read carries no Authorization at all.
assert.equal(new Headers(catalogRequest?.init?.headers).has('Authorization'), false);

await fetchSharedProScriptIndicators(async (input, init) => {
  catalogRequest = { input, init };
  return new Response(JSON.stringify({ indicators: [] }), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  });
}, 'reader-token');
// Signed in, the bearer rides along: it is what decides which rows come back mine.
assert.equal(
  new Headers(catalogRequest?.init?.headers).get('Authorization'),
  'Bearer reader-token',
);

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

// Editing is a PATCH against the row, carrying the same { language, source } pair
// the publish did -- the author writes Python, the library keeps storing ProScript.
let editRequest: { input: string | URL | Request; init?: RequestInit } | null = null;
const edited = await updateSharedProScriptIndicator(
  'shared-1',
  { language: 'python', source: pythonSource },
  'access-token',
  async (input, init) => {
    editRequest = { input, init };
    return new Response(
      JSON.stringify({
        indicator: {
          authored_source: pythonSource,
          createdAt: 20,
          id: 'shared-1',
          language: 'python',
          mine: true,
          source,
          updatedAt: 30,
        },
        status: 'updated',
      }),
      { headers: { 'Content-Type': 'application/json' }, status: 200 },
    );
  },
);
assert.equal(String(editRequest?.input), '/api/indicators/shared-1');
assert.equal(editRequest?.init?.method, 'PATCH');
assert.equal(new Headers(editRequest?.init?.headers).get('Authorization'), 'Bearer access-token');
assert.deepEqual(JSON.parse(String(editRequest?.init?.body)), {
  language: 'python',
  source: pythonSource,
});
assert.equal(edited.language, 'python');
assert.equal(edited.authoredSource, pythonSource);
assert.equal(edited.updatedAt, 30);
assert.equal(edited.mine, true);

await assert.rejects(
  () =>
    updateSharedProScriptIndicator(
      'shared-1',
      { language: 'proscript', source },
      'someone-elses-token',
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 'FORBIDDEN', message: 'You can only edit indicators you published.' },
          }),
          { headers: { 'Content-Type': 'application/json' }, status: 403 },
        ),
    ),
  /You can only edit indicators you published/,
);

// Deleting is a DELETE against the row and carries no body: there is nothing to
// compile and nothing to send but the bearer.
let deleteRequest: { input: string | URL | Request; init?: RequestInit } | null = null;
await deleteSharedProScriptIndicator('shared-1', 'access-token', async (input, init) => {
  deleteRequest = { input, init };
  return new Response(JSON.stringify({ id: 'shared-1', status: 'deleted' }), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  });
});
assert.equal(String(deleteRequest?.input), '/api/indicators/shared-1');
assert.equal(deleteRequest?.init?.method, 'DELETE');
assert.equal(deleteRequest?.init?.body, undefined);
assert.equal(new Headers(deleteRequest?.init?.headers).get('Authorization'), 'Bearer access-token');

await assert.rejects(
  () =>
    deleteSharedProScriptIndicator('shared-1', 'someone-elses-token', async () =>
      new Response(
        JSON.stringify({
          error: { code: 'FORBIDDEN', message: 'You can only change indicators you published.' },
        }),
        { headers: { 'Content-Type': 'application/json' }, status: 403 },
      ),
    ),
  /You can only change indicators you published/,
);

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
