import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { formatProjectLog } from '../lib/project-logger.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only')
      return { shortCircuit: true, url: 'data:text/javascript,export {}' };
    return nextResolve(specifier, context);
  },
});
process.env.SCANNER_URL = 'http://scanner.test';
const { fetchScannerServiceRows } = await import('../lib/scanner-service.ts');

test('scanner failure codes distinguish invalid JSON, malformed payload and rows without provider text', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [payload, diagnosticCode] of [
      ['private@example.test password=secret', 'SCANNER_INVALID_JSON'],
      ['{}', 'SCANNER_INVALID_PAYLOAD'],
      [JSON.stringify({ rows: [{}], total: 1 }), 'SCANNER_INVALID_ROW'],
    ]) {
      globalThis.fetch = async () => new Response(payload, { status: 200 });
      await assert.rejects(
        fetchScannerServiceRows('stocks', {} as Parameters<typeof fetchScannerServiceRows>[1]),
        (error: unknown) => {
          const envelope = JSON.parse(
            formatProjectLog('error', 'scanner_failed', 'Scanner failed.', {
              route: '/api/scanner',
              error,
            }),
          );
          assert.equal(envelope.context.error.diagnosticCode, diagnosticCode);
          assert.ok(!JSON.stringify(envelope).includes('private@example.test'));
          assert.ok(!JSON.stringify(envelope).includes('password=secret'));
          return true;
        },
      );
    }
    globalThis.fetch = async () => new Response('too many requests', { status: 429 });
    await assert.rejects(
      fetchScannerServiceRows('stocks', {} as Parameters<typeof fetchScannerServiceRows>[1]),
      (error: unknown) => {
        assert.equal((error as { status: number }).status, 429);
        return true;
      },
    );
    globalThis.fetch = async () => {
      throw new TypeError('private transport text', {
        cause: Object.assign(new Error('secret'), { code: 'ENOTFOUND' }),
      });
    };
    await assert.rejects(
      fetchScannerServiceRows('stocks', {} as Parameters<typeof fetchScannerServiceRows>[1]),
      (error: unknown) => {
        const envelope = JSON.parse(
          formatProjectLog('error', 'scanner_failed', 'Scanner failed.', { error }),
        );
        assert.equal(envelope.context.error.diagnosticCode, 'SCANNER_TRANSPORT_FAILED');
        assert.equal(envelope.context.error.cause.cause.code, 'ENOTFOUND');
        assert.ok(!JSON.stringify(envelope).includes('private transport text'));
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
