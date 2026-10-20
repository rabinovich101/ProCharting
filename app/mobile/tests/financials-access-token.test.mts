import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFinancialsAccessTokenReader,
  type FinancialsSessionSource,
} from '../features/financials/lib/financials-access-token.ts';

const retryable = new Error('fetch failed');

function createReader(source: Partial<FinancialsSessionSource>) {
  const calls: string[] = [];
  const reader = createFinancialsAccessTokenReader({
    loadSessionSource: async () => ({
      getSession: async () => {
        calls.push('getSession');
        return source.getSession ? source.getSession() : { data: { session: null }, error: null };
      },
      refreshSession: async () => {
        calls.push('refreshSession');
        return source.refreshSession
          ? source.refreshSession()
          : { data: { session: null }, error: null };
      },
    }),
    isRetryableError: (error) => error === retryable,
  });
  return { reader, calls };
}

test('reads the cached session, and refreshes it only when asked', async () => {
  const { reader, calls } = createReader({
    getSession: async () => ({ data: { session: { access_token: 'cached' } }, error: null }),
    refreshSession: async () => ({ data: { session: { access_token: 'fresh' } }, error: null }),
  });
  assert.equal(await reader(), 'cached');
  assert.equal(await reader({ forceRefresh: true }), 'fresh');
  assert.deepEqual(calls, ['getSession', 'refreshSession']);
});

test('a missing session or a refused refresh token reads as signed out', async () => {
  const { reader } = createReader({
    refreshSession: async () => ({
      data: { session: null },
      error: new Error('Invalid Refresh Token'),
    }),
  });
  assert.equal(await reader(), null);
  assert.equal(await reader({ forceRefresh: true }), null);
});

test('an unreachable account server throws instead of signing out', async () => {
  const { reader } = createReader({
    refreshSession: async () => ({ data: { session: null }, error: retryable }),
  });
  await assert.rejects(reader({ forceRefresh: true }), { cause: retryable });
});
