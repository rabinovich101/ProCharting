import assert from 'node:assert/strict';
import { test } from 'node:test';

import { activateScannerWorkers } from '../src/worker-activation.ts';

interface Recorded {
  order: string[];
  swept: number[];
  failures: unknown[];
}

const activation = (recorded: Recorded, overrides: Record<string, unknown> = {}) => ({
  aborted: () => false,
  startWorkers: () => recorded.order.push('workers'),
  markReady: () => recorded.order.push('ready'),
  sweepStaleSeries: async () => {
    recorded.order.push('sweep');
    return 7;
  },
  onSwept: (queued: number) => recorded.swept.push(queued),
  onSweepFailed: (error: unknown) => recorded.failures.push(error),
  ...overrides,
});

const recorder = (): Recorded => ({ order: [], swept: [], failures: [] });

test('readiness is published before the stale-series sweep runs', async () => {
  const recorded = recorder();
  await activateScannerWorkers(activation(recorded));
  // The sweep groups the whole candle lake and grows with it. Behind readiness, it spends the
  // container healthcheck's retry budget and fails a deploy on a healthy image.
  assert.deepEqual(recorded.order, ['workers', 'ready', 'sweep']);
  assert.deepEqual(recorded.swept, [7]);
});

test('activation does not settle until the sweep does, so it cannot race the heartbeat', async () => {
  const recorded = recorder();
  let release!: () => void;
  const sweeping = new Promise<void>((resolve) => {
    release = resolve;
  });
  let settled = false;
  const active = activateScannerWorkers(
    activation(recorded, {
      sweepStaleSeries: async () => {
        recorded.order.push('sweep');
        await sweeping;
        return 0;
      },
    }),
  ).then(() => {
    settled = true;
  });
  await Promise.resolve();
  // The leader starts its heartbeat once this callback settles, and both share the one advisory
  // lock session: a detached sweep would queue ahead of a heartbeat that times out in 3s.
  assert.equal(settled, false);
  assert.deepEqual(recorded.order, ['workers', 'ready', 'sweep']);
  release();
  await active;
  assert.equal(settled, true);
});

test('a failed sweep is reported without costing this process its leadership', async () => {
  const recorded = recorder();
  const failure = new Error('lake unavailable');
  await activateScannerWorkers(
    activation(recorded, {
      sweepStaleSeries: async () => {
        throw failure;
      },
    }),
  );
  assert.deepEqual(recorded.failures, [failure]);
  assert.deepEqual(recorded.swept, []);
  assert.deepEqual(recorded.order, ['workers', 'ready']);
});

test('revoked leadership starts nothing and publishes nothing', async () => {
  const recorded = recorder();
  await activateScannerWorkers(activation(recorded, { aborted: () => true }));
  assert.deepEqual(recorded.order, []);
});
