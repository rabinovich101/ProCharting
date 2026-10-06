import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { acceptsOperationsToken, readBacktestHealth } from '../src/backtest-health.ts';
import { BacktestWorker } from '../src/backtests.ts';
import { createServer } from '../src/server.ts';
import type { Db } from '../src/db.ts';

const token = 'test-collector-token-with-at-least-32-characters';

test('aggregate diagnostics reject missing, short or mismatched collector credentials', () => {
  assert.equal(acceptsOperationsToken(`Bearer ${token}`, token), true);
  assert.equal(acceptsOperationsToken(`Bearer ${token}`, undefined), false);
  assert.equal(acceptsOperationsToken('Bearer short', 'short'), false);
  assert.equal(acceptsOperationsToken(`Bearer ${'x'.repeat(token.length)}`, token), false);
  assert.equal(acceptsOperationsToken(`Basic ${token}`, token), false);
});

function fakeDatabase(fail = false) {
  const queries: string[] = [];
  let releases = 0;
  const db = {
    connect: async () => ({
      query: async (sql: string) => {
        queries.push(sql);
        if (fail && sql.includes('strategy_backtest_runs')) throw new Error('statement timeout');
        return {
          rows: [
            {
              queued: 2,
              running: 1,
              expired_leases: 1,
              stalled_runs: 0,
              oldest_queued_at: '2026-10-05T10:00:00Z',
            },
          ],
        };
      },
      on: () => {},
      off: () => {},
      release: () => {
        releases += 1;
      },
    }),
  } as unknown as Db;
  return { db, queries, releases: () => releases };
}

test('backtest queue reads are count-only, deadline-bounded and release their read-only transaction', async () => {
  const fixture = fakeDatabase();
  const result = await readBacktestHealth(fixture.db, {
    enabled: true,
    running: true,
    lastProgressAt: 100,
  });
  assert.deepEqual(result, {
    queued: 2,
    running: 1,
    expiredLeases: 1,
    stalledRuns: 0,
    oldestQueuedAt: '2026-10-05T10:00:00Z',
    worker: { enabled: true, running: true, lastProgressAt: 100 },
  });
  assert.equal(fixture.queries[0], 'begin read only');
  assert.equal(fixture.queries[1], "set local statement_timeout = '1500ms'");
  assert.match(fixture.queries[2]!, /where status in \('queued', 'running'\)/);
  assert.doesNotMatch(fixture.queries[2]!, /strategy_source|user_id|lease_owner/);
  assert.equal(fixture.queries.at(-1), 'commit');
  assert.equal(fixture.releases(), 1);
  const failed = fakeDatabase(true);
  await assert.rejects(readBacktestHealth(failed.db, undefined), /timeout/);
  assert.equal(failed.queries.at(-1), 'rollback');
  assert.equal(failed.releases(), 1);
});

test('private operations HTTP route authenticates before reading and accepts only GET', async () => {
  const previousToken = process.env.OBSERVABILITY_TOKEN;
  process.env.OBSERVABILITY_TOKEN = token;
  const fixture = fakeDatabase();
  const server = createServer(fixture.db);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/operations/backtests`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal(fixture.queries.length, 0);
    assert.equal(
      (await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).status,
      405,
    );
    assert.equal(fixture.queries.length, 0);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).queued, 2);
    assert.equal(fixture.releases(), 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousToken === undefined) delete process.env.OBSERVABILITY_TOKEN;
    else process.env.OBSERVABILITY_TOKEN = previousToken;
  }
});

test('idle worker reports progress only after a successful database poll and stops with its loop', async () => {
  const worker = new BacktestWorker({} as Db, {
    pollMs: 100,
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () => null,
    },
  });
  assert.deepEqual(worker.health(), {
    running: false,
    lastProgressAt: null,
    pollMs: 100,
    leaseMs: 60000,
  });
  worker.start();
  for (let attempt = 0; attempt < 20 && worker.health().lastProgressAt === null; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(worker.health().running, true);
  assert.equal(typeof worker.health().lastProgressAt, 'number');
  await worker.stop();
  assert.equal(worker.health().running, false);
  const failed = new BacktestWorker({} as Db, {
    dependencies: {
      cleanupExpiredRuns: async () => 0,
      finalizeExpiredCancellations: async () => {},
      claim: async () => {
        throw new Error('database unavailable');
      },
    },
  });
  await assert.rejects(failed.runOnce(), /database unavailable/);
  assert.equal(failed.health().lastProgressAt, null);
});
