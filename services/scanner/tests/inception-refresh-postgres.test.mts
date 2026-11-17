import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  enqueueListingDependents,
  selectFirstTradedPeriodBars,
  selectListingInceptionMarkers,
  selectStoredFromListing,
} from '../src/db.ts';

const databaseUrl = process.env.SCANNER_INCEPTION_REFRESH_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

/** The replay test's install chain through the queue's venue narrowing, then the marker and 054. */
const MIGRATIONS = [
  '006_market_data_candles.sql',
  '007_market_data_backfill_progress.sql',
  '013_market_candles_integrity.sql',
  '016_market_fetch_window_claims.sql',
  '017_market_candle_provenance.sql',
  '018_market_candle_revisions.sql',
  '019_scanner_metrics.sql',
  '021_scanner_refresh_queue.sql',
  '023_market_candles_period_dedupe.sql',
  '024_market_candles_period_unique.sql',
  '026_multi_asset_venues.sql',
  '053_market_ingestion_history_start.sql',
  '054_scanner_refresh_on_listing_inception.sql',
];

/**
 * Migration 054 against the real tables: a change to a daily series' listing-inception marker
 * queues that symbol's daily snapshot, and nothing else does. The statements are market-data's
 * marker writers (`updateFirstTradeTime`, `markHistoryStartVerified`) and the bound update every
 * candle write makes. Also the snapshot worker's own reads and writes around the marker.
 *
 * Not one transaction: 053 and 054 commit on their own, as they do on deploy. The database must be
 * empty and dedicated; everything the suite creates is dropped at the end.
 */
await test(
  'a listing-inception marker change re-queues the series snapshots that read it',
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    let ownsSchema = false;
    try {
      const existing = await db.query(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      ownsSchema = true;
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) await db.query(`create role ${role}`);
      }
      for (const migration of MIGRATIONS) await db.query(await readMigration(migration));

      // State rows exist only for series some writer created; AAPL has four, MSFT a daily one.
      await db.query(
        `insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, newest_time)
         values ('stocks', 'AAPL', '1d', 1, 2), ('stocks', 'AAPL', '1w', 1, 2),
                ('stocks', 'AAPL', '1M', 1, 2), ('stocks', 'AAPL', '1h', 1, 2),
                ('stocks', 'MSFT', '1d', 1, 2), ('indices', '^N225', '1d', 1, 2),
                ('forex', 'EURUSD', '1d', 1, 2)`,
      );
      const queued = async () =>
        (
          await db.query(
            `select venue || ':' || symbol || ':' || interval as series
               from public.scanner_refresh_queue order by 1`,
          )
        ).rows.map((row: { series: string }) => row.series);
      const clearQueue = () => db.query('delete from public.scanner_refresh_queue');
      // market-data's `updateFirstTradeTime`: writes only a changed value.
      const writeFirstTrade = (venue: string, symbol: string, interval: string, time: number) =>
        db.query(
          `update public.market_ingestion_state
              set first_trade_time = $4, updated_at = now()
            where venue = $1 and symbol = $2 and interval = $3
              and first_trade_time is distinct from $4`,
          [venue, symbol, interval, time],
        );
      // market-data's `markHistoryStartVerified`, with the first candle passed in.
      const writeHistoryStart = (symbol: string, time: number) =>
        db.query(
          `update public.market_ingestion_state
              set history_start_time = $2, history_start_verified_at = now(), updated_at = now()
            where venue = 'stocks' and symbol = $1 and interval = '1d'`,
          [symbol, time],
        );

      await t.test('a new first trade queues the daily snapshot, for stocks and indices', async () => {
        await clearQueue();
        await writeFirstTrade('stocks', 'AAPL', '1d', 345_479_400_000);
        // One row: the weekly and monthly rows follow the daily answer from the snapshot worker.
        assert.deepEqual(await queued(), ['stocks:AAPL:1d']);
        await clearQueue();
        await writeFirstTrade('indices', '^N225', '1d', -631_152_000_000);
        assert.deepEqual(await queued(), ['indices:^N225:1d']);
        // The writer skips an unchanged value, and the trigger would ignore it anyway.
        await clearQueue();
        await writeFirstTrade('stocks', 'AAPL', '1d', 345_479_400_000);
        await db.query(
          `update public.market_ingestion_state set first_trade_time = first_trade_time
            where venue = 'stocks' and symbol = 'AAPL' and interval = '1d'`,
        );
        assert.deepEqual(await queued(), []);
      });

      await t.test('a verified history start queues only when the start moves', async () => {
        await clearQueue();
        await writeHistoryStart('MSFT', 1_700_000_000_000);
        assert.deepEqual(await queued(), ['stocks:MSFT:1d']);
        // Each boundary pass re-verifies the same start: a new timestamp, no new answer.
        await clearQueue();
        await writeHistoryStart('MSFT', 1_700_000_000_000);
        assert.deepEqual(await queued(), []);
        await writeHistoryStart('MSFT', 1_690_000_000_000);
        assert.deepEqual(await queued(), ['stocks:MSFT:1d']);
      });

      await t.test('candle bookkeeping, other intervals and other venues queue nothing', async () => {
        await clearQueue();
        await db.query(
          `update public.market_ingestion_state set newest_time = 3, updated_at = now()
            where venue = 'stocks' and symbol = 'AAPL'`,
        );
        await writeFirstTrade('stocks', 'AAPL', '1w', 345_479_400_000);
        // The queue admits only the scanner's venues; a forex marker must not fail its writer.
        await writeFirstTrade('forex', 'EURUSD', '1d', 1_070_236_800_000);
        assert.deepEqual(await queued(), []);
      });

      await t.test('a claimed series is raised again, as a new candle raises it', async () => {
        await clearQueue();
        await db.query(
          `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at, attempts, locked_until)
           values ('stocks', 'MSFT', '1d', now() - interval '1 minute', 2, now() + interval '2 minutes')`,
        );
        const before = (
          await db.query(`select enqueued_at from public.scanner_refresh_queue`)
        ).rows[0].enqueued_at as Date;
        await writeHistoryStart('MSFT', 1_680_000_000_000);
        const after = (
          await db.query(
            `select enqueued_at, attempts, locked_until from public.scanner_refresh_queue`,
          )
        ).rows[0] as { enqueued_at: Date; attempts: number; locked_until: Date | null };
        assert.ok(after.enqueued_at > before, 'the claim sees a newer request and keeps the row');
        assert.equal(after.attempts, 0);
        assert.equal(after.locked_until, null);
      });

      await t.test('the snapshot worker reads the marker and queues the rows that follow it', async () => {
        await clearQueue();
        const markers = await selectListingInceptionMarkers(db, 'stocks', ['AAPL', 'MSFT', 'NONE']);
        assert.deepEqual(Object.fromEntries(markers), {
          AAPL: { firstTradeTime: 345_479_400_000, historyStartTime: null },
          MSFT: { firstTradeTime: null, historyStartTime: 1_680_000_000_000 },
        });
        assert.deepEqual(
          Object.fromEntries(await selectListingInceptionMarkers(db, 'indices', ['^N225'])),
          { '^N225': { firstTradeTime: -631_152_000_000, historyStartTime: null } },
        );

        await db.query(
          `insert into public.scanner_metrics
             (venue, symbol, interval, as_of, algo_version, candle_revision, bars,
              open, high, low, close, volume, values)
           values ('stocks', 'AAPL', '1d', 1, 'scanner-v14', 1, 1, 1, 1, 1, 1, 1, '{"FROMLISTING": -1}'),
                  ('stocks', 'MSFT', '1d', 1, 'scanner-v13', 1, 1, 1, 1, 1, 1, 1, '{}'),
                  ('stocks', 'NVDA', '1d', 1, 'scanner-v14', 1, 1, 1, 1, 1, 1, 1,
                   '{"FROMLISTING": 0, "VWAPWAIT@100Y": 1}')`,
        );
        assert.deepEqual(
          Object.fromEntries(await selectStoredFromListing(db, 'stocks', ['AAPL', 'MSFT', 'NVDA'])),
          {
            AAPL: { fromListing: -1, waitsOnHistory: false },
            NVDA: { fromListing: 0, waitsOnHistory: true },
          },
          'a row from before the key has no stored answer',
        );

        // AAPL holds weekly and monthly series; MSFT only a daily one.
        await enqueueListingDependents(db, 'stocks', ['AAPL', 'MSFT']);
        assert.deepEqual(await queued(), ['stocks:AAPL:1M', 'stocks:AAPL:1w']);
      });

      await t.test('the period-bar probe returns traded weekly and monthly bars before the bound', async () => {
        // PXSTF's shape: daily bars from 2026-09-22, monthly and weekly bars from 2010.
        const firstDaily = Date.UTC(2026, 8, 22, 13, 30);
        const candles: Array<[string, string, number, number]> = [
          // An untraded placeholder month comes first and is skipped.
          ['TRADED', '1M', Date.UTC(2010, 7, 1, 4), 0],
          ['TRADED', '1M', Date.UTC(2010, 8, 1, 4), 500],
          ['TRADED', '1w', Date.UTC(2010, 8, 6, 4), 300],
          // A daily row is never a period bar, however early.
          ['TRADED', '1d', Date.UTC(2009, 0, 5, 14, 30), 900],
          ['UNTRADED', '1M', Date.UTC(2020, 0, 1, 5), 0],
          // At and after the bound: the daily series' own start, not before it.
          ['AT_BOUND', '1M', firstDaily, 100],
          ['AT_BOUND', '1w', Date.UTC(2026, 8, 28, 4), 100],
        ];
        await db.query(
          `insert into public.market_candles
             (venue, symbol, interval, time, open, high, low, close, volume)
           select 'stocks', symbol, interval, time, 1, 1, 1, 1, volume
             from unnest($1::text[], $2::text[], $3::bigint[], $4::float8[])
               as fixture(symbol, interval, time, volume)`,
          [
            candles.map(([symbol]) => symbol),
            candles.map(([, interval]) => interval),
            candles.map(([, , time]) => time),
            candles.map(([, , , volume]) => volume),
          ],
        );
        try {
          const periodBars = await selectFirstTradedPeriodBars(
            db,
            'stocks',
            new Map(['TRADED', 'UNTRADED', 'AT_BOUND', 'NONE'].map((symbol) => [symbol, firstDaily])),
          );
          assert.deepEqual(Object.fromEntries(periodBars), {
            TRADED: { weekTime: Date.UTC(2010, 8, 6, 4), monthTime: Date.UTC(2010, 8, 1, 4) },
          });
          assert.equal((await selectFirstTradedPeriodBars(db, 'stocks', new Map())).size, 0);
        } finally {
          await db.query("delete from public.market_candles where venue = 'stocks'");
          await clearQueue();
        }
      });

      await t.test('a replay keeps the trigger and takes no new one', async () => {
        const trigger = async () =>
          (
            await db.query(
              `select oid::int as oid from pg_trigger
                where tgrelid = 'public.market_ingestion_state'::regclass
                  and tgname = 'market_ingestion_state_inception_scanner_enqueue'`,
            )
          ).rows;
        const before = await trigger();
        assert.equal(before.length, 1);
        await db.query(await readMigration('054_scanner_refresh_on_listing_inception.sql'));
        assert.deepEqual(await trigger(), before);
      });
    } finally {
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
