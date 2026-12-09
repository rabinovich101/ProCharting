import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { Db } from '../../market-data/src/db.ts';
import { createQualityServer, QUALITY_STATUS_TTL_MS, reuseFor } from '../src/server.ts';

test('reuseFor keeps a successful read for the TTL and reads again after it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let reads = 0;
  const read = reuseFor(1_000, async () => (reads += 1));
  assert.equal(await read(), 1);
  t.mock.timers.tick(999);
  assert.equal(await read(), 1, 'inside the TTL the first value is reused');
  t.mock.timers.tick(1);
  assert.equal(await read(), 2, 'after the TTL the source is read again');
});

test('reuseFor shares one in-flight read between concurrent callers', async () => {
  let reads = 0;
  let release: (value: number) => void = () => undefined;
  const read = reuseFor(60_000, () => {
    reads += 1;
    return new Promise<number>((resolve) => {
      release = resolve;
    });
  });
  const first = read();
  const second = read();
  release(7);
  assert.deepEqual(await Promise.all([first, second]), [7, 7]);
  assert.equal(reads, 1);
});

test('reuseFor does not keep a failed read', async () => {
  let reads = 0;
  const read = reuseFor(60_000, async () => {
    reads += 1;
    if (reads === 1) throw new Error('database unavailable');
    return reads;
  });
  await assert.rejects(read(), /database unavailable/);
  assert.equal(await read(), 2, 'the next call reads again instead of replaying the failure');
  assert.equal(await read(), 2);
});

const countingServer = (statusTtlMs?: number) => {
  const statements: string[] = [];
  const db = {
    query: async (sql: string) => {
      statements.push(sql);
      return { rows: [] };
    },
  } as unknown as Db;
  const now = Date.now();
  const server = createQualityServer(
    db,
    {
      startedAt: now,
      lastProgressAt: now,
      lastScannerAuditAt: null,
      completed: 0,
      failed: 0,
      stopping: false,
    },
    true,
    {
      intervals: ['1d'],
      catalogueIntervals: ['1d'],
      unsuspectedDeferMs: 21_600_000,
      unsuspectedFloorMs: 86_400_000,
      tailSweepSloMs: 345_600_000,
      historySweepSloMs: 604_800_000,
    },
    statusTtlMs,
  );
  return { server, statements };
};

const withServer = async (
  server: ReturnType<typeof createQualityServer>,
  run: (base: string) => Promise<void>,
): Promise<void> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
};

const aggregates = (statements: string[]): number =>
  statements.filter((sql) => /group by/.test(sql)).length;
const openCounts = (statements: string[]): number =>
  statements.filter((sql) => /count\(\*\)::text as count/.test(sql)).length;

test('two /status and /metrics polls inside the TTL read the database once', async () => {
  assert.equal(QUALITY_STATUS_TTL_MS, 5 * 60_000);
  const { server, statements } = countingServer();
  await withServer(server, async (base) => {
    for (let poll = 0; poll < 2; poll += 1) {
      const response = await fetch(`${base}/status`);
      assert.equal(response.status, 200);
      // The configured targets are not part of the cached read, so every poll carries them.
      assert.deepEqual((await response.json()).verification.sweepWithinMs, {
        tail: 345_600_000,
        history: 604_800_000,
      });
      assert.equal((await fetch(`${base}/metrics`)).status, 200);
    }
  });
  assert.equal(aggregates(statements), 3, 'the three status aggregates run once');
  assert.equal(openCounts(statements), 1, 'the open-issue count runs once');
});

test('statusTtlMs = 0 reads the database on every poll', async () => {
  const { server, statements } = countingServer(0);
  await withServer(server, async (base) => {
    for (let poll = 0; poll < 2; poll += 1) {
      assert.equal((await fetch(`${base}/status`)).status, 200);
      assert.equal((await fetch(`${base}/metrics`)).status, 200);
    }
  });
  assert.equal(aggregates(statements), 6);
  assert.equal(openCounts(statements), 2);
});
