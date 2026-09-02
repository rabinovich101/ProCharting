import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FundamentalsWorker } from '../src/fundamentals-worker.ts';
import { SnapshotWorker } from '../src/snapshot-worker.ts';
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

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 1_000;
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
