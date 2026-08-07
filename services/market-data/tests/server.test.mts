import assert from 'node:assert/strict';
import { once } from 'node:events';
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
