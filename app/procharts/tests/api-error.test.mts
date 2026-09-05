import assert from 'node:assert/strict';

import {
  apiErrorCodeForStatus,
  apiErrorResponse,
  readApiErrorCode,
  readApiErrorMessage,
} from '../lib/api-error.ts';

// ---- status -> code ---------------------------------------------------------------

assert.equal(apiErrorCodeForStatus(400), 'INVALID_INPUT');
assert.equal(apiErrorCodeForStatus(401), 'UNAUTHENTICATED');
assert.equal(apiErrorCodeForStatus(403), 'FORBIDDEN');
assert.equal(apiErrorCodeForStatus(404), 'NOT_FOUND');
assert.equal(apiErrorCodeForStatus(409), 'CONFLICT');
assert.equal(apiErrorCodeForStatus(429), 'RATE_LIMITED');
assert.equal(apiErrorCodeForStatus(500), 'INTERNAL');
assert.equal(apiErrorCodeForStatus(503), 'UNAVAILABLE');
// An unnamed 4xx is still the caller's mistake; anything else is ours.
assert.equal(apiErrorCodeForStatus(422), 'INVALID_INPUT');
assert.equal(apiErrorCodeForStatus(418), 'INVALID_INPUT');
// An upstream that answered badly and one that did not answer are both retryable.
assert.equal(apiErrorCodeForStatus(502), 'UNAVAILABLE');
assert.equal(apiErrorCodeForStatus(504), 'INTERNAL');

// ---- the reader tolerates both shapes ---------------------------------------------
// This is the property the whole cutover rests on: consumers moved to this reader BEFORE
// the routes changed shape, so no build ever renders an object where a string was expected.

assert.equal(readApiErrorMessage({ error: { code: 'NOT_FOUND', message: 'Gone.' } }, 'fb'), 'Gone.');
assert.equal(readApiErrorMessage({ error: 'Gone.' }, 'fb'), 'Gone.');

// Everything that is not a usable message falls back rather than leaking a shape at a user.
assert.equal(readApiErrorMessage(null, 'fb'), 'fb');
assert.equal(readApiErrorMessage(undefined, 'fb'), 'fb');
assert.equal(readApiErrorMessage('a bare string body', 'fb'), 'fb');
assert.equal(readApiErrorMessage({}, 'fb'), 'fb');
assert.equal(readApiErrorMessage({ error: '' }, 'fb'), 'fb');
assert.equal(readApiErrorMessage({ error: {} }, 'fb'), 'fb');
assert.equal(readApiErrorMessage({ error: { code: 'INTERNAL' } }, 'fb'), 'fb');
assert.equal(readApiErrorMessage({ error: { message: '' } }, 'fb'), 'fb');
assert.equal(readApiErrorMessage({ error: { message: 42 } }, 'fb'), 'fb');
// An HTML proxy error page parses to nothing useful; the caller's fallback is the message.
assert.equal(readApiErrorMessage([], 'fb'), 'fb');

// ---- the code half ----------------------------------------------------------------

assert.equal(readApiErrorCode({ error: { code: 'RATE_LIMITED', message: 'Slow down.' } }), 'RATE_LIMITED');
// The legacy string shape carries no code, and saying so is better than guessing one.
assert.equal(readApiErrorCode({ error: 'Slow down.' }), null);
assert.equal(readApiErrorCode(null), null);
assert.equal(readApiErrorCode({ error: { message: 'no code' } }), null);
assert.equal(readApiErrorCode({ error: { code: 'UNKNOWN_UPSTREAM_CODE' } }), null);
assert.equal(readApiErrorCode({ error: { code: '' } }), null);
assert.equal(readApiErrorCode({ error: { code: 429 } }), null);

// ---- the response builder ---------------------------------------------------------

const notFound = apiErrorResponse('No such run.', 404);
assert.equal(notFound.status, 404);
assert.deepEqual(await notFound.json(), { error: { code: 'NOT_FOUND', message: 'No such run.' } });

// A route may override the code where the status alone is too coarse.
const conflict = apiErrorResponse('Already published.', 400, { code: 'CONFLICT' });
assert.deepEqual(await conflict.json(), { error: { code: 'CONFLICT', message: 'Already published.' } });

// Headers and sibling fields survive — the scanner export carries `warnings` beside the error.
const limited = apiErrorResponse('Too many.', 429, {
  headers: { 'retry-after': '60' },
  extra: { warnings: ['partial results'] },
});
assert.equal(limited.headers.get('retry-after'), '60');
assert.deepEqual(await limited.json(), {
  error: { code: 'RATE_LIMITED', message: 'Too many.' },
  warnings: ['partial results'],
});

// ---- round trip -------------------------------------------------------------------
// What the builder writes is what the reader reads. Neither side can drift alone.
const roundTrip = await apiErrorResponse('Log in to export.', 401).json();
assert.equal(readApiErrorMessage(roundTrip, 'fb'), 'Log in to export.');
assert.equal(readApiErrorCode(roundTrip), 'UNAUTHENTICATED');

console.log('api error contract: builder and reader agree, reader tolerates the legacy shape');
