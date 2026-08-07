import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';

import { createServer } from '../src/server.ts';
import type { Db } from '../src/db.ts';

test('nonempty external ingest clears unavailability without changing certified bounds', async () => {
  const queries: Array<{ text: string; values: unknown[] | undefined }> = [];
  const db = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venue: 'stocks',
        symbol: 'aapl',
        interval: '1d',
        candles: [[1_700_000_000_000, 100, 102, 99, 101, 1_000]],
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { upserted: 1 });
    assert.equal(queries.length, 2);
    assert.match(queries[0]!.text, /insert into public\.market_candles/);
    assert.match(queries[1]!.text, /set unavailable_until = null/);
    assert.deepEqual(queries[1]!.values, ['stocks', 'AAPL', '1d']);
    assert.doesNotMatch(queries[1]!.text, /oldest_time\s*=/);
    assert.doesNotMatch(queries[1]!.text, /newest_time\s*=/);
    assert.doesNotMatch(queries[1]!.text, /tail_cursor\s*=/);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('disconnecting a candles client aborts the in-flight upstream request', { timeout: 3_000 }, async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  let markStarted!: () => void;
  let markAborted!: () => void;
  const upstreamStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const upstreamAborted = new Promise<void>((resolve) => {
    markAborted = resolve;
  });

  globalThis.fetch = ((_input, init) => {
    upstreamCalls += 1;
    markStarted();
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      if (!signal) {
        reject(new Error('Expected an upstream abort signal.'));
        return;
      }
      const rejectAbort = () => {
        markAborted();
        reject(signal.reason);
      };
      if (signal.aborted) rejectAbort();
      else signal.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch;

  const db = {
    query: async () => ({ rowCount: 0, rows: [] }),
  } as unknown as Db;
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let clientRequest: http.ClientRequest | null = null;

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    clientRequest = http.get(
      `http://127.0.0.1:${address.port}/candles?venue=indices&symbol=%5EGSPC&interval=1d&limit=10`,
    );
    clientRequest.on('error', () => {
      // Expected when the test intentionally disconnects before a response.
    });

    await upstreamStarted;
    clientRequest.destroy();
    await upstreamAborted;
    assert.equal(upstreamCalls, 1, 'disconnect cancellation must not start an upstream retry');
  } finally {
    clientRequest?.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    globalThis.fetch = originalFetch;
  }
});
