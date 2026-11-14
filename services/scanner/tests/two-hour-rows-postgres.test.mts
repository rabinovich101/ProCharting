import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
} from '../../../packages/scanner-core/src/index.ts';
import { countPendingTwoHourRows, enqueuePendingTwoHourRows } from '../src/db.ts';
import {
  clearTrendlineSettingsCache,
  enqueueTrendlineSweep,
  registerTrendlineSettingSets,
} from '../src/trendline-settings.ts';

const databaseUrl = process.env.SCANNER_TWO_HOUR_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

/** The replay test's install chain up to 037, then the registry and the two `2h` widenings. */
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
  '037_data_quality.sql',
  '031_scanner_trendline_settings.sql',
  '032_scanner_trendline_sweep_state.sql',
  '051_scanner_metrics_two_hour_interval.sql',
  '052_scanner_trendline_settings_two_hour_interval.sql',
];

/**
 * The derived `2h` rows against the real constraints and the real statements: the widened CHECKs
 * and their replay, the pending predicate the scan and the activation share, and the trend-line
 * sweep that must queue the `1h` source rather than a `2h` series the queue refuses.
 *
 * Not one transaction: 051 and 052 commit on their own, as they do on deploy. The database must
 * be empty and dedicated; everything the suite creates is dropped at the end.
 */
await test(
  'derived 2h rows are admitted, tracked against their source and swept through it',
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

      const insertRow = (
        symbol: string,
        interval: string,
        stamps: { candle: number; source: number },
        values: Record<string, number> = {},
        algoVersion = SCANNER_ALGO_VERSION,
      ) =>
        db.query(
          `insert into public.scanner_metrics
             (venue, symbol, interval, as_of, algo_version, candle_revision, source_revision, bars,
              open, high, low, close, volume, values)
           values ('stocks', $1, $2, 1, $3, $4, $5, 1, 1, 1, 1, 1, 1, $6::jsonb)`,
          [symbol, interval, algoVersion, stamps.candle, stamps.source, JSON.stringify(values)],
        );
      const ready = { 'Candle.Ready|120': 1 };

      await t.test('051 admits 2h rows, replays as a no-op and leaves the queue lake-only', async () => {
        const constraintOid = async (table: string, name: string) =>
          (
            await db.query(
              `select oid::int as oid, pg_get_constraintdef(oid) as definition
                 from pg_constraint where conrelid = $1::regclass and conname = $2`,
              [table, name],
            )
          ).rows[0] as { oid: number; definition: string };
        const before = await constraintOid('public.scanner_metrics', 'scanner_metrics_interval');
        assert.match(before.definition, /'2h'::text/);
        assert.match(before.definition, /'12h'::text/);
        await db.query(await readMigration('051_scanner_metrics_two_hour_interval.sql'));
        await db.query(await readMigration('052_scanner_trendline_settings_two_hour_interval.sql'));
        const after = await constraintOid('public.scanner_metrics', 'scanner_metrics_interval');
        assert.equal(after.oid, before.oid, 'a replay keeps the widened constraint as it is');

        await insertRow('PROBE', '2h', { candle: 1, source: 1 });
        await assert.rejects(() => insertRow('PROBE', '3h', { candle: 1, source: 1 }), /scanner_metrics_interval/);
        // The `1h` job writes the `2h` row; nothing ever queues `2h`.
        await assert.rejects(
          () =>
            db.query(
              "insert into public.scanner_refresh_queue (venue, symbol, interval) values ('stocks', 'PROBE', '2h')",
            ),
          /scanner_refresh_queue_interval/,
        );
        await db.query("delete from public.scanner_metrics where symbol = 'PROBE'");
      });

      await t.test('a 2h row is pending while missing or stamped apart from its source', async () => {
        // Written beside its source: in step.
        await insertRow('AAPL', '1h', { candle: 10, source: 5 }, ready);
        await insertRow('AAPL', '2h', { candle: 10, source: 5 });
        // Never written yet.
        await insertRow('MSFT', '1h', { candle: 10, source: 5 }, ready);
        // Left behind by a rollback that rewrote only the source.
        await insertRow('NVDA', '1h', { candle: 10, source: 6 }, ready);
        await insertRow('NVDA', '2h', { candle: 10, source: 5 });
        // No two-hour bars at all: a non-US listing never has a 2h row to wait for.
        await insertRow('SAP.DE', '1h', { candle: 10, source: 5 });
        // An incompatible version is a row the readers ignore, so it is not counted either.
        await insertRow('OLD', '1h', { candle: 10, source: 5 }, ready, 'scanner-v1');

        assert.equal(await countPendingTwoHourRows(db, 'stocks', SCANNER_ALGO_VERSION), 2);
        assert.equal(await countPendingTwoHourRows(db, 'indices', SCANNER_ALGO_VERSION), 0);

        assert.equal(await enqueuePendingTwoHourRows(db, SCANNER_ALGO_VERSION), 2);
        const queued = await db.query(
          // Microsecond text: a re-raise lands within the same second.
          'select symbol, interval, enqueued_at::text as enqueued_at from public.scanner_refresh_queue order by symbol',
        );
        assert.deepEqual(
          queued.rows.map((row) => `${row.symbol}|${row.interval}`),
          ['MSFT|1h', 'NVDA|1h'],
        );

        // Waiting work keeps its place; a leased row is re-raised so the request outlives the claim.
        await db.query(
          "update public.scanner_refresh_queue set locked_until = now() + interval '2 minutes' where symbol = 'NVDA'",
        );
        const stamps = new Map(queued.rows.map((row) => [row.symbol, String(row.enqueued_at)]));
        assert.equal(await enqueuePendingTwoHourRows(db, SCANNER_ALGO_VERSION), 1);
        const requeued = await db.query(
          'select symbol, enqueued_at::text as enqueued_at from public.scanner_refresh_queue order by symbol',
        );
        const after = new Map(requeued.rows.map((row) => [row.symbol, String(row.enqueued_at)]));
        assert.equal(after.get('MSFT'), stamps.get('MSFT'));
        assert.notEqual(after.get('NVDA'), stamps.get('NVDA'));
        await db.query('delete from public.scanner_refresh_queue');
      });

      await t.test('a 2h row its source no longer backs is queued for removal, not counted', async () => {
        // Left by a rollback: the older build deleted GONE's 1h row with its emptied series, and
        // rewrote DELISTED's without the marker once it left the US exchanges.
        await insertRow('GONE', '2h', { candle: 10, source: 5 });
        await insertRow('DELISTED', '1h', { candle: 10, source: 5 });
        await insertRow('DELISTED', '2h', { candle: 10, source: 5 });
        // Readers count only what they can wait for: these two get no 2h value back.
        assert.equal(await countPendingTwoHourRows(db, 'stocks', SCANNER_ALGO_VERSION), 2);
        assert.equal(await enqueuePendingTwoHourRows(db, SCANNER_ALGO_VERSION), 4);
        const queued = await db.query(
          'select symbol, interval from public.scanner_refresh_queue order by symbol',
        );
        // The 1h job deletes their 2h rows: an empty tail or a non-US listing sends them to `gone`.
        assert.deepEqual(
          queued.rows.map((row) => `${row.symbol}|${row.interval}`),
          ['DELISTED|1h', 'GONE|1h', 'MSFT|1h', 'NVDA|1h'],
        );
        await db.query("delete from public.scanner_metrics where symbol in ('GONE', 'DELISTED')");
        await db.query('delete from public.scanner_refresh_queue');
      });

      await t.test('a 2h trend-line set registers on 2h and sweeps the 1h source', async () => {
        await db.query('delete from public.scanner_refresh_queue');
        clearTrendlineSettingsCache();
        const options = { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 7 };
        const registered = await registerTrendlineSettingSets(db, 'stocks', '2h', [options], {
          maxSets: 4,
          idleTtlMs: 7 * 24 * 3_600_000,
        });
        assert.equal(registered.active.length, 1);
        const [signature] = registered.active;
        // AAPL's 2h row carries the set but was computed before its 1h source moved on: only a
        // join on the 1h revision finds it (no revision is ever recorded at `2h`). NVDA's 2h row
        // lacks the set's marker.
        await db.query(
          `update public.scanner_metrics set values = values || jsonb_build_object($1::text, 1)
            where symbol = 'AAPL' and interval = '2h'`,
          [`ATLOK${signature}`],
        );
        await db.query(
          `insert into public.market_series_revisions (venue, symbol, interval, revision)
           values ('stocks', 'AAPL', '1h', 9)`,
        );
        assert.equal(await enqueueTrendlineSweep(db, 'stocks', '2h', [signature]), 2);
        const queued = await db.query(
          'select symbol, interval from public.scanner_refresh_queue order by symbol',
        );
        assert.deepEqual(
          queued.rows.map((row) => `${row.symbol}|${row.interval}`),
          ['AAPL|1h', 'NVDA|1h'],
        );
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
