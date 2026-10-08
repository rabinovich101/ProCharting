import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const state = { failure: null as unknown, diagnostics: [] as unknown[] };
Object.assign(globalThis, { __scannerFailureTest: state });
const mocks: Record<string, string> = {
  'next/server': 'export const NextResponse = Response;',
  '@/lib/scanner': `export class ScannerQueryError extends Error {} export const parseScannerSearchParams = (params) => { if (params.has('filters')) throw new ScannerQueryError('filters[0] has no active condition.'); return {}; };`,
  '@/lib/scannerServer': `export class ScannerDataError extends Error { constructor(message,warnings,status=502){super(message);this.warnings=warnings;this.status=status;} } export async function executeScannerQuery(){throw globalThis.__scannerFailureTest.failure;}`,
  '@/lib/project-logger':
    'export function logHandledProjectFailure(route,error,options){globalThis.__scannerFailureTest.diagnostics.push({route,status:options.status});}',
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier])
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
      };
    if (specifier.startsWith('@/'))
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    return nextResolve(specifier, context);
  },
});
const { GET } = await import('../app/api/scanner/route.ts');
const { ScannerDataError } = await import(
  'data:text/javascript,' + encodeURIComponent(mocks['@/lib/scannerServer']!)
);

test('scanner keeps expected pending/throttled/cancelled requests out of failure logs', async () => {
  const request = new Request('https://app.test/api/scanner');
  for (const status of [202, 422, 429]) {
    state.failure = new ScannerDataError('Expected status', [], status);
    assert.equal((await GET(request)).status, status);
  }
  const controller = new AbortController();
  controller.abort();
  state.failure = new Error('Cancelled work');
  assert.equal((await GET(new Request(request, { signal: controller.signal }))).status, 499);
  assert.deepEqual(state.diagnostics, []);
  state.failure = new ScannerDataError('Dependency failed', [], 503);
  assert.equal((await GET(request)).status, 503);
  assert.deepEqual(state.diagnostics, [{ route: '/api/scanner', status: 503 }]);
});

test('a refused scanner query is a 400 that reaches neither the engine nor the failure log', async () => {
  state.diagnostics.length = 0;
  // The mocked engine throws this, so reaching it would answer 502 and log a failure.
  state.failure = new Error('The engine must not be asked.');
  const response = await GET(new Request('https://app.test/api/scanner?filters=%5B%5D'));
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    error: { code: 'INVALID_INPUT', message: 'filters[0] has no active condition.' },
  });
  assert.deepEqual(state.diagnostics, []);
});
