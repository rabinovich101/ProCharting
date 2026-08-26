import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  ShutdownDeadlineError,
  runGracefulShutdown,
  shutdownTimeoutFromEnv,
} from '../../graceful-shutdown.ts';

const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

test('graceful shutdown drains HTTP and workers before closing PostgreSQL', async () => {
  const server = deferred();
  const workers = deferred();
  const events: string[] = [];

  const shutdown = runGracefulShutdown({
    timeoutMs: 1_000,
    closeServer: () => {
      events.push('server:start');
      return server.promise.then(() => {
        events.push('server:done');
      });
    },
    stopWorkers: () => {
      events.push('workers:start');
      return workers.promise.then(() => {
        events.push('workers:done');
      });
    },
    closeDatabase: async () => {
      events.push('database');
    },
  });

  assert.deepEqual(events, ['server:start', 'workers:start']);
  server.resolve();
  await Promise.resolve();
  assert.equal(events.includes('database'), false);
  workers.resolve();
  await shutdown;
  assert.deepEqual(events, [
    'server:start',
    'workers:start',
    'server:done',
    'workers:done',
    'database',
  ]);
});

test('graceful shutdown rejects a hard deadline instead of reporting forced success', async () => {
  await assert.rejects(
    runGracefulShutdown({
      timeoutMs: 20,
      closeServer: () => new Promise<void>(() => {}),
      stopWorkers: async () => {},
      closeDatabase: async () => {},
    }),
    ShutdownDeadlineError,
  );
});

test('shutdown timeout configuration remains inside the Kubernetes grace budget', () => {
  assert.equal(shutdownTimeoutFromEnv(undefined), DEFAULT_SHUTDOWN_TIMEOUT_MS);
  assert.equal(shutdownTimeoutFromEnv('invalid'), DEFAULT_SHUTDOWN_TIMEOUT_MS);
  assert.equal(shutdownTimeoutFromEnv('5000'), 5_000);
  assert.equal(shutdownTimeoutFromEnv('999999'), DEFAULT_SHUTDOWN_TIMEOUT_MS);
  assert.equal(shutdownTimeoutFromEnv('10'), 1_000);
});
