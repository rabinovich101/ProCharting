import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { FundamentalsWorker } from '../src/fundamentals-worker.ts';
import { SnapshotWorker, drainSnapshotQueue } from '../src/snapshot-worker.ts';
import {
  SymbolClassificationWorker,
  refreshSymbolClassification,
} from '../src/symbol-classification-worker.ts';
import { SymbolDirectoryWorker } from '../src/symbol-directory-worker.ts';

const LONG_SLEEP_MS = 60_000;

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const waitFor = async (condition: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for worker lifecycle state.');
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const assertStopsPromptly = async (stop: Promise<void>): Promise<void> => {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      stop,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Worker stop did not interrupt its idle sleep.')), 250);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

test('snapshot worker stop interrupts an idle poll', async () => {
  let claimed = false;
  const db = {
    query: async (text: string) => {
      assert.match(text, /for update skip locked/);
      claimed = true;
      return { rows: [], rowCount: 0 };
    },
  };
  const worker = new SnapshotWorker(db as never, {
    intervals: ['1d'],
    bars: 1_000,
    batchSize: 200,
    concurrency: 1,
    idlePollMs: LONG_SLEEP_MS,
    leaseMs: 120_000,
  });

  worker.start();
  await waitFor(() => claimed);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await assertStopsPromptly(worker.stop());
});

test('worker cancellation also covers an idle poll reached after stop begins', async () => {
  const claim = deferred<{ rows: unknown[]; rowCount: number }>();
  let claimStarted = false;
  const db = {
    query: async (text: string) => {
      assert.match(text, /for update skip locked/);
      claimStarted = true;
      return claim.promise;
    },
  };
  const worker = new SnapshotWorker(db as never, {
    intervals: ['1d'],
    bars: 1_000,
    batchSize: 200,
    concurrency: 1,
    idlePollMs: LONG_SLEEP_MS,
    leaseMs: 120_000,
  });

  worker.start();
  await waitFor(() => claimStarted);
  const stopping = worker.stop();
  claim.resolve({ rows: [], rowCount: 0 });
  await assertStopsPromptly(stopping);
});

const SNAPSHOT_OPTIONS = {
  intervals: ['1d'],
  bars: 1_000,
  batchSize: 200,
  concurrency: 1,
  idlePollMs: LONG_SLEEP_MS,
  leaseMs: 120_000,
};

const CLAIMED_ROW = {
  venue: 'stocks',
  symbol: 'AAPL',
  interval: '1d',
  enqueuedAt: '2026-09-28 00:00:00',
};

test('snapshot worker pauses when every claimed series failed instead of re-claiming at once', { timeout: 10_000 }, async () => {
  // A release clears the lease and the claim orders by age, so the same rows come straight back.
  let claims = 0;
  let releases = 0;
  const db = {
    query: async (text: string) => {
      if (text.includes('for update skip locked')) {
        claims += 1;
        // A real round trip yields to timers; without this a spinning loop would starve the test.
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { rows: [CLAIMED_ROW], rowCount: 1 };
      }
      if (text.includes('cross join lateral')) throw new Error('candle read failed');
      if (text.includes('set locked_until = null')) releases += 1;
      return { rows: [], rowCount: 0 };
    },
  };
  const worker = new SnapshotWorker(db as never, SNAPSHOT_OPTIONS);

  worker.start();
  try {
    await waitFor(() => releases === 1);
    // Without the pause the loop claims again on every pass; 50 ms is hundreds of passes.
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    assert.equal(claims, 1);
  } finally {
    await assertStopsPromptly(worker.stop());
  }
});

test('snapshot worker stop releases unfinished claims with the stop note and reads nothing more', { timeout: 10_000 }, async () => {
  // 150 claims are three 50-symbol units at concurrency 1. Stop lands while the first unit's candle
  // read is in flight, so that unit is interrupted after its read and the other two before theirs.
  const claimedRows = Array.from({ length: 150 }, (_, index) => ({
    ...CLAIMED_ROW,
    symbol: `S${index}`,
  }));
  const candleRead = deferred<{ rows: unknown[]; rowCount: number }>();
  let claims = 0;
  let candleReads = 0;
  const released: string[] = [];
  const releaseNotes: string[] = [];
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('for update skip locked')) {
        claims += 1;
        const rows = claims === 1 ? claimedRows : [];
        return { rows, rowCount: rows.length };
      }
      if (text.includes('cross join lateral')) {
        candleReads += 1;
        return candleRead.promise;
      }
      if (text.includes('set locked_until = null')) {
        released.push(...(params[1] as string[]));
        releaseNotes.push(params[3] as string);
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  const worker = new SnapshotWorker(db as never, SNAPSHOT_OPTIONS);
  try {
    worker.start();
    await waitFor(() => candleReads === 1);
    const stopping = worker.stop();
    candleRead.resolve({ rows: [], rowCount: 0 });
    await assertStopsPromptly(stopping);
    assert.equal(candleReads, 1, 'a unit read candles after stop');
    assert.deepEqual([...new Set(releaseNotes)], ['released: snapshot worker stopped']);
    assert.deepEqual(
      [...released].sort(),
      claimedRows.map((row) => row.symbol).sort(),
    );
    // An interrupted drain is not a failed one.
    assert.deepEqual(warnings, []);
  } finally {
    console.warn = originalWarn;
    await worker.stop();
  }
});

test('the running snapshot worker computes rows on its calculation threads', { timeout: 30_000 }, async () => {
  const candles = Array.from({ length: 300 }, (_, index) => ({
    time: Date.UTC(2024, 0, 1) + index * 86_400_000,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));
  const fakeDb = () => {
    let claims = 0;
    const inserts: string[] = [];
    return {
      inserts,
      query: async (text: string, params: unknown[] = []) => {
        if (text.includes('for update skip locked')) {
          claims += 1;
          const rows = claims === 1 ? [CLAIMED_ROW] : [];
          return { rows, rowCount: rows.length };
        }
        if (text.includes('cross join lateral')) {
          return { rows: candles.map((candle) => ({ symbol: 'AAPL', ...candle })) };
        }
        if (text.includes('insert into public.scanner_metrics')) {
          inserts.push(JSON.stringify(params));
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
  };
  const inline = fakeDb();
  await drainSnapshotQueue(inline as never, SNAPSHOT_OPTIONS);
  const threaded = fakeDb();
  const worker = new SnapshotWorker(threaded as never, { ...SNAPSHOT_OPTIONS, cpuWorkers: 4 });
  // A thread stop() leaves running keeps this file's process alive after every test has passed,
  // which no test timeout reports. Recording the threads turns that leak into a failed assertion.
  const threads = new Set<Worker>();
  const terminated = new Set<Worker>();
  const { postMessage, terminate } = Worker.prototype;
  Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
    threads.add(this);
    return postMessage.apply(this, args);
  };
  Worker.prototype.terminate = function (this: Worker) {
    terminated.add(this);
    return terminate.call(this);
  };
  try {
    worker.start();
    // The first calculation also starts the thread and loads its modules.
    await waitFor(() => threaded.inserts.length === 1, 20_000);
    assert.deepEqual(threaded.inserts, inline.inserts);
    await worker.stop();
    assert.ok(threads.size > 0, 'the calculation must run on a thread');
    for (const thread of threads) assert.ok(terminated.has(thread), 'stop left a thread running');
  } finally {
    await worker.stop();
    Worker.prototype.postMessage = postMessage;
    Worker.prototype.terminate = terminate;
    await Promise.all(
      [...threads].filter((thread) => !terminated.has(thread)).map((thread) => terminate.call(thread)),
    );
  }
});

test('fundamentals worker stop interrupts its refresh interval', async () => {
  const originalFetch = globalThis.fetch;
  let finished = false;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  const db = {
    query: async (text: string) => {
      if (text.includes('insert into public.scanner_fundamentals_runs')) {
        return { rows: [{ id: 1 }], rowCount: 1 };
      }
      assert.match(text, /update public\.scanner_fundamentals_runs/);
      finished = true;
      return { rows: [], rowCount: 1 };
    },
  };
  const worker = new FundamentalsWorker(db as never, {
    refreshMs: LONG_SLEEP_MS,
    timeoutMs: 1_000,
    minPruneRows: 1,
  });

  try {
    worker.start();
    await waitFor(() => finished);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assertStopsPromptly(worker.stop());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('symbol-directory worker stop interrupts its refresh interval', async () => {
  const originalFetch = globalThis.fetch;
  let finished = false;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  const db = {
    query: async (text: string) => {
      if (text.includes('insert into public.symbol_directory_runs')) {
        return { rows: [{ id: 1 }], rowCount: 1 };
      }
      assert.match(text, /update public\.symbol_directory_runs/);
      finished = true;
      return { rows: [], rowCount: 1 };
    },
  };
  const worker = new SymbolDirectoryWorker(db as never, {
    refreshMs: LONG_SLEEP_MS,
    timeoutMs: 1_000,
    minPruneRows: 1,
  });

  try {
    worker.start();
    await waitFor(() => finished);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assertStopsPromptly(worker.stop());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('symbol-classification worker stop interrupts its refresh interval', async () => {
  const originalFetch = globalThis.fetch;
  let finished = false;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  const db = {
    query: async (text: string) => {
      if (text.includes('insert into public.symbol_classification_runs')) {
        return { rows: [{ id: 1 }], rowCount: 1 };
      }
      assert.match(text, /update public\.symbol_classification_runs/);
      finished = true;
      return { rows: [], rowCount: 1 };
    },
  };
  const worker = new SymbolClassificationWorker(db as never, {
    refreshMs: LONG_SLEEP_MS,
    timeoutMs: 1_000,
  });

  try {
    worker.start();
    await waitFor(() => finished);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assertStopsPromptly(worker.stop());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a failed classification refresh is recorded and swallowed, never thrown', async () => {
  // The details pane already falls back to its per-asset-class constant, so a provider outage must
  // degrade the line to what shipped before this feature -- not take the worker down with it.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  let recordedStatus: string | null = null;
  const db = {
    query: async (text: string, values?: unknown[]) => {
      if (text.includes('insert into public.symbol_classification_runs')) {
        return { rows: [{ id: 7 }], rowCount: 1 };
      }
      recordedStatus = String((values as unknown[])[1]);
      return { rows: [], rowCount: 1 };
    },
  };

  try {
    const summary = await refreshSymbolClassification(db as never, {
      refreshMs: LONG_SLEEP_MS,
      timeoutMs: 1_000,
    });
    assert.equal(summary.status, 'failed');
    assert.equal(summary.rowsWritten, 0);
    assert.match(summary.error ?? '', /HTTP 503/);
    assert.equal(recordedStatus, 'failed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
