import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';

// Next resolves this build-time marker; the Node test runner needs the same empty module.
const markerDirectory = mkdtempSync(join(tmpdir(), 'snr-server-marker-'));
const markerPath = join(markerDirectory, 'empty.cjs');
writeFileSync(markerPath, 'module.exports = {};');
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { url: pathToFileURL(markerPath).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const originalFetch = globalThis.fetch;
const originalUrl = process.env.SCANNER_URL;
process.env.SCANNER_URL = 'https://scanner.example.test';
let pending = true;
globalThis.fetch = (async (_input, init) => {
  const { venue } = JSON.parse(String(init?.body)) as { venue: string };
  if (pending && venue === 'stocks') {
    return Response.json({ error: 'SNR calculation in progress.' }, { status: 202 });
  }
  return Response.json({
    rows: [],
    total: 0,
    warnings: [],
    coverage: { universe: 0, localSeries: { candidates: 0, evaluated: 0, complete: true } },
  });
}) as typeof fetch;

after(() => {
  hooks.deregister();
  rmSync(markerDirectory, { recursive: true, force: true });
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.SCANNER_URL;
  else process.env.SCANNER_URL = originalUrl;
});

const { fetchScannerServiceRows, ScannerServiceError } = await import('../lib/scanner-service.ts');
const { executeScannerQuery, ScannerDataError } = await import('../lib/scannerServer.ts');
const { GET } = await import('../app/api/scanner/route.ts');
const { parseScannerSearchParams } = await import('../lib/scanner.ts');

const query = parseScannerSearchParams(new URLSearchParams({ assets: 'stocks,indices' }));

test('pending service work is distinct from an empty successful scan', async () => {
  await assert.rejects(
    fetchScannerServiceRows('stocks', query),
    (error: unknown) => error instanceof ScannerServiceError && error.status === 202,
  );
});

test('a pending venue prevents partial results for the combined requested universe', async () => {
  await assert.rejects(
    executeScannerQuery(query),
    (error: unknown) => error instanceof ScannerDataError && error.status === 202,
  );
});

test('scanner route preserves pending status and serves rows only after completion', async () => {
  const request = new Request('https://app.example.test/api/scanner?assets=stocks,indices');
  const waiting = await GET(request);
  assert.equal(waiting.status, 202);
  assert.equal(waiting.headers.get('retry-after'), '2');
  assert.equal((await waiting.json()).status, 'pending');
  pending = false;
  const completed = await GET(request);
  assert.equal(completed.status, 200);
  assert.deepEqual((await completed.json()).rows, []);
});

test('the scanner route stops the engine request when its own client leaves', async () => {
  // The engine holds an admission slot for every open scan, so a request nobody waits for any
  // more must be closed, not left to run to the app's 20s abort.
  const engineFetch = globalThis.fetch;
  let engineSignal: AbortSignal | undefined;
  globalThis.fetch = ((_input, init) => {
    engineSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof fetch;
  try {
    const client = new AbortController();
    const answered = GET(
      new Request('https://app.example.test/api/scanner?assets=stocks', { signal: client.signal }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(engineSignal?.aborted, false, 'the engine request is open while the client waits');
    client.abort();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(engineSignal?.aborted, true, 'the engine request closed with the client');
    await answered;
  } finally {
    globalThis.fetch = engineFetch;
  }
});

test('candlestick scans disclose crypto-only coverage and strict exports reject it', async () => {
  const filters = [{ field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'] }];
  const cryptoQuery = parseScannerSearchParams(new URLSearchParams({ assets: 'spot,futures', filters: JSON.stringify(filters) }));
  const result = await executeScannerQuery(cryptoQuery);
  assert.equal(result.total, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('Spot crypto and perpetual futures are not evaluated')));
  await assert.rejects(executeScannerQuery(cryptoQuery, { strictProviders: true }),
    (error: unknown) => error instanceof ScannerDataError && error.status === 422);
});
