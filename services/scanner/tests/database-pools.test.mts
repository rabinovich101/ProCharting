import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import pg from 'pg';
import { closeHttpServer } from '../../graceful-shutdown.ts';
import { createScannerDatabasePools } from '../src/database-pools.ts';
import { createServer, type ServerOptions } from '../src/server.ts';

const databaseUrl = process.env.SCANNER_API_POOL_TEST_DATABASE_URL;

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
