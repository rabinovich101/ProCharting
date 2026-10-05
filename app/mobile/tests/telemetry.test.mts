import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { sendMobileTelemetry } from '../components/mobile-telemetry-transport.ts';

const require = createRequire(import.meta.url);
const requireNative = createRequire(require.resolve('react-native/package.json'));
const nativeAbort = requireNative('abort-controller');

test('native telemetry sends authenticated safe categories with React Native AbortSignal', async () => {
  assert.equal(nativeAbort.AbortSignal.timeout, undefined);
  let calls = 0;
  await sendMobileTelemetry(
    'https://app.test',
    'session-token',
    'runtime_error',
    new TypeError('private@example.test password=secret'),
    {
      AbortController: nativeAbort.AbortController,
      fetch: async (_url, init) => {
        calls += 1;
        assert.ok(init?.signal instanceof nativeAbort.AbortSignal);
        assert.equal(
          (init?.headers as Record<string, string>).authorization,
          'Bearer session-token',
        );
        assert.deepEqual(JSON.parse(String(init?.body)), {
          source: 'mobile',
          event: 'runtime_error',
          category: 'TypeError',
          route: '/[page]',
        });
        return new Response(null, { status: 204 });
      },
    },
  );
  assert.equal(calls, 1);
});

test('native telemetry aborts stuck delivery using the native controller', async () => {
  await assert.rejects(
    sendMobileTelemetry('https://app.test', 'session-token', 'heartbeat', undefined, {
      AbortController: nativeAbort.AbortController,
      timeoutMs: 5,
      fetch: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        }),
    }),
    /aborted/u,
  );
});
