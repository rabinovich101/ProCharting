import assert from 'node:assert/strict';
import test from 'node:test';
import { CandleRequestPool } from '../features/chart/lib/candle-request-pool.ts';

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

test('identical consumers share one request', async () => {
  const pool = new CandleRequestPool<number>();
  const result = deferred<number>();
  let loads = 0;
  const load = () => {
    loads += 1;
    return result.promise;
  };

  const first = pool.acquire('same', new AbortController().signal, load);
  const second = pool.acquire('same', new AbortController().signal, load);
  assert.equal(loads, 1);

  result.resolve(42);
  assert.deepEqual(await Promise.all([first, second]), [42, 42]);
  assert.equal(pool.size, 0);
});

test('aborting one lease preserves the shared request for another pane', async () => {
  const pool = new CandleRequestPool<number>();
  const result = deferred<number>();
  let upstreamAborted = false;
  const load = (signal: AbortSignal) => {
    signal.addEventListener('abort', () => {
      upstreamAborted = true;
    });
    return result.promise;
  };
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = pool.acquire('same', firstController.signal, load);
  const second = pool.acquire('same', secondController.signal, load);

  firstController.abort();
  await assert.rejects(
    first,
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  );
  assert.equal(upstreamAborted, false);

  result.resolve(7);
  assert.equal(await second, 7);
  assert.equal(upstreamAborted, false);
});

test('the upstream request aborts after its last consumer leaves', async () => {
  const pool = new CandleRequestPool<number>();
  const controller = new AbortController();
  let upstreamAborted = false;
  const pending = new Promise<number>(() => undefined);
  const promise = pool.acquire('only', controller.signal, (signal) => {
    signal.addEventListener('abort', () => {
      upstreamAborted = true;
    });
    return pending;
  });

  controller.abort();
  await assert.rejects(
    promise,
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  );
  assert.equal(upstreamAborted, true);
  assert.equal(pool.size, 0);
});

test('an already-aborted consumer never starts an upstream request', async () => {
  const pool = new CandleRequestPool<number>();
  const controller = new AbortController();
  controller.abort();
  let loads = 0;

  await assert.rejects(
    pool.acquire('cancelled', controller.signal, async () => {
      loads += 1;
      return 1;
    }),
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  );
  assert.equal(loads, 0);
  assert.equal(pool.size, 0);
});
