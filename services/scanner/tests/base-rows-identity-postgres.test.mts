import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { SCANNER_ALGO_VERSION, scannerCompatibleAlgoVersions } from '../../../packages/scanner-core/src/index.ts';
import { config } from '../src/config.ts';
import {
  deleteUnreturnedFundamentalsRows,
  markOmittedFundamentalsRows,
  upsertFundamentals,
  upsertSymbolDirectory,
  type FundamentalsRow,
  type SymbolDirectoryRow,
} from '../src/db.ts';
import { clearScannerRowCache, readWatermark, type SnapshotWatermark } from '../src/scan.ts';

const databaseUrl = process.env.SCANNER_IDENTITY_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

const fundamentalsRow = (symbol: string, marketCap: number): FundamentalsRow => ({
  symbol,
  name: `${symbol} Inc`,
  market: 'NASDAQ',
  currency: 'USD',
  sector: 'Technology Services',
  industry: 'Packaged Software',
  country: 'United States',
  iconUrl: null,
  indexIds: ['SP:SPX'],
  earningsNextDate: null,
  earningsDate: null,
  values: { marketCap, peRatio: 25.5 },
});

const directoryRow = (symbol: string): SymbolDirectoryRow => ({
  symbol,
  name: `${symbol} Inc`,
  exchange: 'NASDAQ',
  instrumentType: 'stock',
  typespecs: ['common'],
  currency: 'USD',
  country: 'United States',
  iconUrl: null,
  marketCap: 1_000_000,
  navTotalReturn: null,
});

/**
 * The base-row cache identity read against the real tables and the real queue trigger.
 *
 * On 2026-10-02 two stamps in it moved without the scan's answer changing: the fundamentals
 * refresh restamped every row each minute, and the ingestion trigger moved `max(enqueued_at)` on
 * every candle write. Either one put a full universe read in front of the next scan. This suite
 * writes the way production does and checks which part of the identity each write moves.
 *
 * Not one transaction: the upsert stamps `now()`, which is constant inside a transaction, so a
 * second write there could never move `max(fetched_at)`. The database must be empty and dedicated;
 * everything the suite creates is dropped at the end.
 *
 * Run twice: with the source revisions of migration 061 (the default) and with
 * `SCANNER_SOURCE_REVISIONS_ENABLED=0`, which reads the tables' `max(fetched_at)` and `count(*)`.
 * Every case states the same expectation for both.
 */
for (const revisions of [true, false]) await test(
  `the base-row identity moves with what a scan returns, not with refresh stamps (source revisions ${revisions ? 'on' : 'off'})`,
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    let ownsSchema = false;
    const savedConfig = {
      enabled: config.sourceRevisionsEnabled,
      shadowEvery: config.sourceRevisionShadowEvery,
    };
    config.sourceRevisionsEnabled = revisions;
    config.sourceRevisionShadowEvery = 0;
    clearScannerRowCache();
    try {
      const existing = await db.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      ownsSchema = true;
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) await db.query(`create role ${role}`);
      }
      for (const migration of [
        '006_market_data_candles.sql',
        '019_scanner_metrics.sql',
        '021_scanner_refresh_queue.sql',
        '020_scanner_fundamentals.sql',
        '039_scanner_fundamentals_storage.sql',
        '042_scanner_fundamentals_change_only_writes.sql',
        '022_symbol_directory.sql',
        '027_symbol_directory_classification.sql',
        '041_symbol_directory_fund_details.sql',
        '061_scanner_source_revisions.sql',
      ]) {
        await db.query(await readMigration(migration));
      }

      await db.query(
        `insert into public.scanner_metrics
           (venue, symbol, interval, as_of, algo_version, candle_revision, bars,
            open, high, low, close, volume)
         select 'stocks', symbol, '1d', 1, $1, 1, 1, 1, 1, 1, 1, 1
           from unnest(array['AAPL', 'MSFT']) as listed(symbol)`,
        [SCANNER_ALGO_VERSION],
      );
      await upsertFundamentals(
        db,
        [fundamentalsRow('AAPL', 3e12), fundamentalsRow('MSFT', 2e12), fundamentalsRow('NVDA', 1e12)],
        'identity-test',
      );
      await upsertSymbolDirectory(db, ['AAPL', 'MSFT'].map(directoryRow), 'identity-test');

      const statements: string[] = [];
      const recording = {
        query: (text: string, params?: unknown[]) => {
          statements.push(text);
          return db.query(text, params);
        },
      };
      const identity = () => readWatermark(recording as never, 'stocks', '1d');
      const parts = (watermark: SnapshotWatermark) => ({
        metrics: watermark.metricsWatermark,
        membership: watermark.membership,
        joined: watermark.joinedWatermark,
      });
      let held = await identity();

      await t.test('a refresh that returns identical content moves nothing', async () => {
        const written = await upsertFundamentals(
          db,
          [fundamentalsRow('AAPL', 3e12), fundamentalsRow('MSFT', 2e12), fundamentalsRow('NVDA', 1e12)],
          'identity-test',
        );
        assert.equal(written, 0);
        assert.deepEqual(parts(await identity()), parts(held));
      });

      await t.test('a candle write for a snapshotted series moves nothing', async () => {
        const candle = (time: number) =>
          db.query(
            `insert into public.market_candles
               (venue, symbol, interval, time, open, high, low, close, volume)
             values ('stocks', 'AAPL', '1d', $1, 1, 2, 1, 2, 10)`,
            [time],
          );
        const stamp = async () =>
          (
            await db.query<{ stamp: string }>(
              'select max(enqueued_at)::text as stamp from public.scanner_refresh_queue',
            )
          ).rows[0].stamp;
        await candle(1_700_000_000_000);
        const first = await stamp();
        assert.ok(first, 'the trigger queued the series');
        await candle(1_700_086_400_000);
        assert.notEqual(await stamp(), first, 'the trigger moved the queue stamp');
        // AAPL already has a compatible snapshot, so the queue entry changes nothing a scan reports.
        assert.deepEqual(parts(await identity()), parts(held));
      });

      await t.test('a queued series with no snapshot changes membership only', async () => {
        await db.query(
          `insert into public.market_candles
             (venue, symbol, interval, time, open, high, low, close, volume)
           values ('stocks', 'NEWCO', '1d', 1700000000000, 1, 2, 1, 2, 10)`,
        );
        const next = await identity();
        assert.notEqual(next.membership, held.membership);
        assert.equal(next.joinedWatermark, held.joinedWatermark);
        assert.equal(next.metricsWatermark, held.metricsWatermark);
        held = next;
      });

      await t.test('a metrics write moves only the metrics stamp', async () => {
        await db.query(
          `update public.scanner_metrics set close = 3, updated_at = clock_timestamp()
            where symbol = 'MSFT'`,
        );
        const next = await identity();
        assert.notEqual(next.metricsWatermark, held.metricsWatermark);
        assert.deepEqual(
          { membership: next.membership, joined: next.joinedWatermark },
          { membership: held.membership, joined: held.joinedWatermark },
        );
        held = next;
      });

      await t.test('changed fundamentals move the joined stamp only', async () => {
        const written = await upsertFundamentals(
          db,
          [fundamentalsRow('AAPL', 3.1e12), fundamentalsRow('MSFT', 2e12), fundamentalsRow('NVDA', 1e12)],
          'identity-test',
        );
        assert.equal(written, 1);
        const next = await identity();
        assert.notEqual(next.joinedWatermark, held.joinedWatermark);
        assert.deepEqual(
          { metrics: next.metricsWatermark, membership: next.membership },
          { metrics: held.metricsWatermark, membership: held.membership },
        );
        held = next;
      });

      await t.test('an omission mark moves nothing, a prune moves the joined stamp', async () => {
        assert.equal(await markOmittedFundamentalsRows(db, ['AAPL', 'MSFT']), 1);
        assert.deepEqual(parts(await identity()), parts(held), 'the mark is never projected');

        assert.equal(await deleteUnreturnedFundamentalsRows(db, ['AAPL', 'MSFT']), 1);
        const next = await identity();
        assert.notEqual(next.joinedWatermark, held.joinedWatermark, 'a delete moves the count');
        assert.equal(next.membership, held.membership, 'fundamentals never decide which rows exist');
        held = next;
      });

      await t.test('a directory refresh moves the joined stamp', async () => {
        await upsertSymbolDirectory(db, ['AAPL', 'MSFT'].map(directoryRow), 'identity-test');
        const next = await identity();
        assert.notEqual(next.joinedWatermark, held.joinedWatermark);
        assert.equal(next.membership, held.membership);
      });

      await t.test('the statement reads neither joined table in full', { skip: !revisions }, async () => {
        const sent = statements.at(-1);
        assert.ok(sent, 'the identity statement was recorded');
        assert.match(sent, /scanner_source_revisions/);
        // No scan node of any kind on either table: the plan reads only the two revision rows.
        const plan = await db.query<{ 'QUERY PLAN': string }>(`explain ${sent}`, [
          'stocks',
          '1d',
          scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION),
        ]);
        const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
        assert.doesNotMatch(text, / on (scanner_fundamentals|symbol_directory)\b/, text);
        assert.match(text, /Index Scan using scanner_source_revisions_pkey/, text);
      });
    } finally {
      config.sourceRevisionsEnabled = savedConfig.enabled;
      config.sourceRevisionShadowEvery = savedConfig.shadowEvery;
      if (ownsSchema) {
        await db.query(`do $$
          declare item record;
          begin
            for item in select tablename from pg_tables where schemaname = 'public' loop
              execute format('drop table if exists public.%I cascade', item.tablename);
            end loop;
            for item in select oid::regprocedure as signature from pg_proc
                         where pronamespace = 'public'::regnamespace loop
              execute format('drop function if exists %s cascade', item.signature);
            end loop;
          end $$`);
      }
      await db.end();
    }
  },
);
