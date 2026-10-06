import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import pg from 'pg';
import { closeHttpServer } from '../../graceful-shutdown.ts';
import { createScannerDatabasePools } from '../src/database-pools.ts';
import { ScannerWorkerLeader, type AdvisoryLockClient } from '../src/leader-lock.ts';
import { createServer, type ServerOptions } from '../src/server.ts';

const databaseUrl = process.env.SCANNER_API_POOL_TEST_DATABASE_URL;

test('background queries wait outside pg while leadership keeps its reserved connection', {
  skip: !databaseUrl,
}, async () => {
  const pools = createScannerDatabasePools(databaseUrl!, 3, true);
  const leadership = await pools.background.connect();
  let settled: Promise<PromiseSettledResult<pg.QueryResult>[]> = Promise.resolve([]);
  try {
    // Establish the query connection before shortening pg's acquisition timeout. Real connection
    // establishment retains its normal timeout; this fixture isolates waiting for a busy pool.
    await pools.background.query('select 1');
    pools.background.options.connectionTimeoutMillis = 25;
    const queries = Array.from({ length: 4 }, (_, index) =>
      pools.background.query('select pg_sleep(0.075), $1::int as ordinal', [index]),
    );
    settled = Promise.allSettled(queries);
    // pg checks out an idle connection on nextTick, which briefly appears in waitingCount.
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(pools.background.waitingCount, 0, 'only admitted work may reach pg acquisition');
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    assert.equal(pools.background.waitingCount, 0, 'queued work must outlive pg acquisition timeout');
    assert.equal(pools.background.totalCount, 2, 'leadership plus one admitted query fit the budget');
    assert.equal((await pools.api.query('select 42 as value')).rows[0].value, 42);
    const results = await settled;
    assert.deepEqual(results.map((result) => result.status), Array(4).fill('fulfilled'));
    assert.deepEqual(results.map((result) =>
      result.status === 'fulfilled' ? result.value.rows[0].ordinal : result.reason,
    ), [0, 1, 2, 3]);
  } finally {
    await settled;
    leadership.release();
    await pools.close();
  }
});

test('scanner pool reservations preserve the total connection budget', async () => {
  for (const [total, apiMaximum, backgroundMaximum] of [
    [3, 1, 2],
    [6, 2, 4],
    [10, 2, 8],
  ]) {
    const pools = createScannerDatabasePools('postgresql://localhost/unused', total, true);
    try {
      assert.notEqual(pools.api, pools.background);
      assert.equal(pools.api.options.max, apiMaximum);
      assert.equal(pools.background.options.max, backgroundMaximum);
      assert.equal(apiMaximum + backgroundMaximum, total);
    } finally {
      await pools.close();
    }
  }
});

test('API-only scanner replicas retain the entire budget in one pool', async () => {
  const pools = createScannerDatabasePools('postgresql://localhost/unused', 6, false);
  assert.equal(pools.api, pools.background);
  assert.equal(pools.api.options.max, 6);
  await pools.close();
});

// pg-pool's idleListener discards a client that fails while idle, then calls
// `pool.emit('error', error, client)`. With no listener Node throws, as at 05:00:04 UTC on 2026-10-06.
test('an idle client error on either scanner pool is logged instead of thrown', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  for (const workersEnabled of [true, false]) {
    const pools = createScannerDatabasePools('postgresql://localhost/unused', 3, workersEnabled);
    try {
      for (const pool of new Set([pools.api, pools.background])) {
        assert.equal(pool.listenerCount('error'), 1);
        const client = new pg.Client();
        const error = Object.assign(
          new Error('terminating connection due to administrator command'),
          { code: '57P01', client },
        );
        assert.doesNotThrow(() => pool.emit('error', error, client));
      }
    } finally {
      await pools.close();
    }
  }
  assert.deepEqual(
    logged.mock.calls.map((call) => call.arguments),
    Array(3).fill([
      '[scanner] idle database client failed:',
      '57P01',
      'terminating connection due to administrator command',
    ]),
  );
});

test(
  'PostgreSQL terminating every scanner session leaves the process serving',
  { skip: !databaseUrl, timeout: 30_000 },
  async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const sessionUrl = new URL(databaseUrl!);
    sessionUrl.searchParams.set('application_name', 'scanner-pool-error-test');
    const observer = new pg.Client({ connectionString: databaseUrl });
    const pools = createScannerDatabasePools(sessionUrl.toString(), 3, true);
    let leading!: () => void;
    const leadershipStarted = new Promise<void>((resolve) => (leading = resolve));
    const leader = new ScannerWorkerLeader({
      connect: () => pools.background.connect(),
      lockKeys: [0x54455354, 0x4b494c4c],
      // Keep the lock session idle: the case where pg emits 'error' twice on the checked-out client.
      heartbeatIntervalMs: 60_000,
      onLeadershipStart: () => leading(),
      onLeadershipEnd: () => {},
    });
    await observer.connect();
    const running = leader.start();
    try {
      await leadershipStarted;
      await pools.api.query('select 1');
      await pools.background.query('select 1');
      const killed = await observer.query(
        `select count(*) filter (where pg_terminate_backend(pid))::int as total
           from pg_stat_activity where application_name = 'scanner-pool-error-test'`,
      );
      assert.equal(killed.rows[0].total, 3, 'one idle API, one idle background, one lock session');

      await assert.rejects(running, /terminating connection due to administrator command/);
      const poolErrors = () =>
        logged.mock.calls.filter(
          (call) => call.arguments[0] === '[scanner] idle database client failed:',
        );
      for (let attempt = 0; poolErrors().length < 2; attempt += 1) {
        assert.ok(attempt < 100, 'both idle pool clients should report their termination');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(poolErrors().some((call) => call.arguments[1] === '57P01'));
      assert.equal((await pools.api.query('select 1 as value')).rows[0].value, 1);
      assert.equal((await pools.background.query('select 1 as value')).rows[0].value, 1);
    } finally {
      await leader.stop().catch(() => {});
      await running.catch(() => {});
      await pools.close();
      await observer.end();
    }
  },
);

test('worker configurations reject a budget that cannot serve leadership, work, and requests', () => {
  for (const maximum of [1, 2]) {
    assert.throws(
      () => createScannerDatabasePools('unused', maximum, true),
      /DB_POOL_MAX must be at least 3/,
    );
  }
  for (const maximum of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => createScannerDatabasePools('unused', maximum, false),
      /DB_POOL_MAX must be a positive integer/,
    );
  }
});

const options = (isReady: () => boolean): ServerOptions => ({
  maintainedIntervals: ['1d'],
  fundamentalsStaleMs: 900_000,
  maxLimit: 500,
  maxRows: 25_000,
  maxInFlight: 16,
  maxBodyBytes: 128 * 1024,
  refineConcurrency: 4,
  refineMaxCandidates: 2_000,
  trendlineMaxSets: 4,
  trendlineSettingsTtlMs: 604_800_000,
  trendlineSweepRetryMs: 300_000,
  trendlineSnapshotMaxBars: 15_100,
  proscriptMaxSets: 8,
  proscriptSettingsTtlMs: 604_800_000,
  proscriptSweepRetryMs: 300_000,
  volumeZoneMaxSets: 4,
  volumeZoneSettingsTtlMs: 604_800_000,
  volumeZoneSweepRetryMs: 1_800_000,
  symbolDirectoryMaxLimit: 50,
  symbolClassificationMaxSymbols: 50,
  isReady,
});

test(
  'HTTP readiness stays responsive while every background connection is occupied',
  { skip: !databaseUrl, timeout: 30_000 },
  async () => {
    const fixture = new pg.Client({ connectionString: databaseUrl });
    const pools = createScannerDatabasePools(databaseUrl!, 6, true);
    const heldClients: pg.PoolClient[] = [];
    let leadershipReady = true;
    const server = createServer(
      pools.api,
      options(() => leadershipReady),
    );
    let schemaCreated = false;
    let waitingBackgroundQuery: Promise<unknown> | undefined;
    let backgroundQueryCompleted = false;
    await fixture.connect();
    try {
      const existing = await fixture.query(`select count(*)::int as total
        from information_schema.tables where table_schema = 'public'`);
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      await fixture.query(`
        create table public.scanner_metrics (source_revision bigint);
        create table public.scanner_fundamentals (symbol text);
        create table public.scanner_refresh_queue (symbol text);
        create table public.market_candles (symbol text);
        create table public.market_series_revisions (symbol text);
      `);
      schemaCreated = true;
      for (let index = 0; index < 4; index += 1) heldClients.push(await pools.background.connect());
      waitingBackgroundQuery = pools.background.query('select 1').then(() => {
        backgroundQueryCompleted = true;
      });
      assert.equal(pools.background.waitingCount, 1);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/health`;
      const checkHealth = async (status: number, database: string, leadership: string) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        assert.equal(response.status, status);
        const body = await response.json();
        assert.equal(body.database, database);
        assert.equal(body.leadership, leadership);
        assert.equal(backgroundQueryCompleted, false);
        assert.equal(pools.background.waitingCount, 1);
      };
      await checkHealth(200, 'up', 'acquired');
      leadershipReady = false;
      await checkHealth(503, 'up', 'waiting');
      leadershipReady = true;
      await fixture.query('alter table public.scanner_metrics drop column source_revision');
      await checkHealth(503, 'down', 'acquired');
      await fixture.query('alter table public.scanner_metrics add column source_revision bigint');
      await checkHealth(200, 'up', 'acquired');

      if (process.env.SCANNER_API_BROWSER_TEST === '1') {
        const require = createRequire(
          new URL('../../../app/procharts/package.json', import.meta.url),
        );
        const { chromium } = require('@playwright/test');
        const browser = await chromium.launch({ headless: true });
        try {
          const page = await browser.newPage();
          const devtools = await page.context().newCDPSession(page);
          const statuses: number[] = [];
          const exceptions: string[] = [];
          await devtools.send('Network.enable');
          await devtools.send('Runtime.enable');
          devtools.on(
            'Network.responseReceived',
            (event: { response: { url: string; status: number } }) => {
              if (event.response.url === url) statuses.push(event.response.status);
            },
          );
          devtools.on(
            'Runtime.exceptionThrown',
            (event: { exceptionDetails: { text: string } }) => {
              exceptions.push(event.exceptionDetails.text);
            },
          );
          for (const ready of [true, false, true]) {
            leadershipReady = ready;
            const response = await page.goto(url, { timeout: 2_000 });
            assert.equal(response.status(), ready ? 200 : 503);
            assert.equal((await response.json()).leadership, ready ? 'acquired' : 'waiting');
            assert.equal(backgroundQueryCompleted, false);
          }
          assert.deepEqual(statuses, [200, 503, 200]);
          assert.deepEqual(exceptions, []);
          console.log(
            JSON.stringify({
              browserProof: 'scanner-pool-readiness',
              statuses,
              runtimeExceptions: exceptions.length,
              occupiedBackgroundConnections: heldClients.length,
            }),
          );
        } finally {
          await browser.close();
        }
      }
    } finally {
      await closeHttpServer(server);
      for (const client of heldClients) client.release();
      await waitingBackgroundQuery;
      await pools.close();
      if (schemaCreated)
        await fixture.query(`drop table public.scanner_metrics,
        public.scanner_fundamentals, public.scanner_refresh_queue,
        public.market_candles, public.market_series_revisions`);
      await fixture.end();
    }
  },
);

// On 2026-10-01 a deploy SIGKILLed the leader 25 minutes into its stale-series sweep, which runs on
// the lock session. PostgreSQL kept executing the orphaned statement and held the worker lock for
// ~3 minutes, past the incoming container's healthcheck budget. Destroying the socket is what the
// kernel does to a killed process's connections: it sends FIN, and nothing reads it mid-statement.
test(
  'the worker lock is freed within seconds when its holder dies mid-statement',
  { skip: !databaseUrl, timeout: 30_000 },
  async () => {
    const lockKeys = [0x54455354, 0x4c4f434b] as const;
    const observer = new pg.Client({ connectionString: databaseUrl });
    const pools = createScannerDatabasePools(databaseUrl!, 3, true);
    let lockClient: AdvisoryLockClient | null = null;
    const leader = new ScannerWorkerLeader({
      connect: () => pools.background.connect(),
      lockKeys,
      onLeadershipStart: async (_signal, client) => {
        lockClient = client;
        await client.query('select pg_sleep(60)').catch(() => {});
      },
      onLeadershipEnd: () => {},
    });
    await observer.connect();
    const running = leader.start().catch(() => {});
    try {
      // Keyed on this leader's own backend, so a session another run left behind cannot pass.
      const sleeping = async (): Promise<boolean> => {
        const pid = (lockClient as unknown as { processID?: number } | null)?.processID;
        if (pid === undefined) return false;
        const result = await observer.query(
          `select count(*)::int as total from pg_stat_activity activity
             join pg_locks lock on lock.pid = activity.pid
            where activity.pid = $3 and lock.locktype = 'advisory' and lock.classid = $1
              and lock.objid = $2 and lock.granted and activity.query = 'select pg_sleep(60)'`,
          [lockKeys[0], lockKeys[1], pid],
        );
        return result.rows[0].total === 1;
      };
      for (let attempt = 0; !(await sleeping()); attempt += 1) {
        assert.ok(attempt < 200, 'the leader never started its statement on the lock session');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const socket = (lockClient as unknown as { connection: { stream: { destroy(): void } } })
        .connection.stream;
      socket.destroy();
      const killedAt = Date.now();

      let freed = false;
      while (!freed && Date.now() - killedAt < 6_000) {
        freed = (
          await observer.query('select pg_try_advisory_lock($1::integer, $2::integer) as locked', [
            lockKeys[0],
            lockKeys[1],
          ])
        ).rows[0].locked === true;
        if (!freed) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.ok(freed, `the dead leader still held the lock ${Date.now() - killedAt}ms after it died`);
      await observer.query('select pg_advisory_unlock($1::integer, $2::integer)', [
        lockKeys[0],
        lockKeys[1],
      ]);
    } finally {
      await leader.stop().catch(() => {});
      await running;
      await pools.close();
      await observer.end();
    }
  },
);
