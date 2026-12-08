import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { SCANNER_ALGO_VERSION } from '../../../packages/scanner-core/src/index.ts';
import { healthCheck, upsertSnapshotRows } from '../../scanner/src/db.ts';
import { auditScannerReadiness } from '../src/scanner-audit.ts';

const databaseUrl = process.env.DATA_QUALITY_SCANNER_TEST_DATABASE_URL;

test(
  'PostgreSQL audits source revisions and preserves live repair leases',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query("select to_regclass('public.scanner_metrics') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(`
      create table public.market_ingestion_state (venue text, symbol text, interval text);
      create table public.market_series_revisions (
        venue text, symbol text, interval text, revision bigint, updated_at timestamptz default now(),
        primary key (venue, symbol, interval));
      create table public.market_candles (
        venue text, symbol text, interval text, time bigint, ingested_at timestamptz default now(),
        open float8, high float8, low float8, close float8, volume float8,
        primary key (venue, symbol, interval, time));
      create table public.scanner_metrics (
        venue text, symbol text, interval text, as_of bigint, algo_version text,
        candle_revision bigint, source_revision bigint default 0, bars int,
        open float8, high float8, low float8, close float8, volume float8,
        values jsonb, previous_values jsonb, updated_at timestamptz,
        primary key (venue, symbol, interval));
      create table public.scanner_refresh_queue (
        venue text check (venue in ('stocks', 'indices')), symbol text, interval text,
        enqueued_at timestamptz default now(), locked_until timestamptz, attempts int default 0,
        primary key (venue, symbol, interval));
      create table public.scanner_trendline_settings (venue text, interval text, signature text, options jsonb);
      create table public.scanner_volume_zone_settings (venue text, signature text, options jsonb);
      create table public.scanner_fundamentals (
        symbol text, fetched_at timestamptz, unconfirmed_since timestamptz);
      create table public.scanner_fundamentals_runs (
        started_at timestamptz, status text, rows_fetched integer);
      create table public.symbol_directory (symbol text primary key);
      create table public.scanner_session_bars (
        symbol text primary key, time bigint not null, previous_time bigint not null);
      insert into public.scanner_fundamentals values ('AAPL', now());
      insert into public.symbol_directory values ('AAPL');
      insert into public.market_ingestion_state values ('forex', 'EURUSD', '1d');
      insert into public.market_series_revisions (venue, symbol, interval, revision)
        values ('stocks', 'AAPL', '1d', 1), ('stocks', 'MSFT', '1d', 1);
      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
        values ('stocks', 'AAPL', '1d', 1700000000000, 100, 110, 90, 105, 1000),
               ('stocks', 'MSFT', '1d', 1700000000000, 100, 110, 90, 105, 1000);
      insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at, locked_until, attempts)
        values ('stocks', 'AAPL', '1d', now() - interval '10 minutes', now() + interval '2 minutes', 3);
    `);
      const leaseBefore = (await db.query('select * from public.scanner_refresh_queue')).rows[0];
      assert.equal(await healthCheck(db as never), true);
      const first = await auditScannerReadiness(db, { intervals: ['1d'], batchSize: 1 });
      assert.equal(
        first.checked,
        2,
        'non-scanner venues are excluded even with ingestion metadata',
      );
      assert.equal(first.queued, 1, 'only the missing queue entry is inserted');
      assert.equal(first.issues[0].details.count, 2);
      const leaseAfter = (
        await db.query("select * from public.scanner_refresh_queue where symbol = 'AAPL'")
      ).rows[0];
      assert.deepEqual(
        leaseAfter,
        leaseBefore,
        'active lease, generation, and attempt count survive audit',
      );

      await upsertSnapshotRows(
        db,
        ['AAPL', 'MSFT'].map((symbol) => ({
          venue: 'stocks' as const,
          symbol,
          interval: '1d' as const,
          asOf: 1700000000000,
          algoVersion: SCANNER_ALGO_VERSION,
          candleRevision: 1,
          sourceRevision: 1,
          bars: 1,
          open: 100,
          high: 110,
          low: 90,
          close: 105,
          volume: 1000,
          values: { ATLOK: 1, SRVZOK: 1, VWAPOK: 1 },
          previousValues: {},
        })),
      );
      assert.deepEqual((await auditScannerReadiness(db, { intervals: ['1d'] })).issues, []);

      // The next session's bar (2023-11-15 09:30 New York) folds over the stored 2023-11-14 candle:
      // the row built from the candle is behind, and a row built from the bar is current.
      const sessionBar = Date.UTC(2023, 10, 15, 14, 30);
      const onSession = { intervals: ['1d'], now: sessionBar + 2 * 3_600_000 };
      await db.query(`insert into public.scanner_session_bars values ('AAPL', $1, $2)`, [
        sessionBar,
        Date.UTC(2023, 10, 14, 14, 30),
      ]);
      assert.deepEqual(
        (await auditScannerReadiness(db, onSession)).issues.map((issue) => issue.details.sampleSymbol),
        ['AAPL'],
      );
      await db.query(`update public.scanner_metrics set as_of = $1, close = 120 where symbol = 'AAPL'`, [
        sessionBar,
      ]);
      assert.deepEqual((await auditScannerReadiness(db, onSession)).issues, []);
      await db.query(`delete from public.scanner_session_bars`);
      await db.query(
        `update public.scanner_metrics set as_of = 1700000000000, close = 105 where symbol = 'AAPL'`,
      );

      await db.query(`
        insert into public.scanner_fundamentals values ('DELISTED', now() - interval '30 days');
        insert into public.symbol_directory values ('SPY');
      `);
      assert.deepEqual(
        (await auditScannerReadiness(db, { intervals: ['1d'] })).issues,
        [],
        'retired fundamentals and directory-only ETFs cannot create a permanent stale incident',
      );
      await db.query(`update public.scanner_fundamentals
        set fetched_at = now() - interval '1 hour' where symbol = 'AAPL'`);
      const staleFundamentals = await auditScannerReadiness(db, { intervals: ['1d'] });
      const staleIssue = staleFundamentals.issues.find(
        (issue) => issue.key === 'scanner:fundamentals',
      );
      assert.equal(staleIssue?.details.total, 1);
      assert.equal(
        staleIssue?.details.stale,
        1,
        'a currently listed stale stock is still reported',
      );

      // The refresh leaves an unchanged row alone, so an hour-old `fetched_at` is ordinary once a
      // run confirms it. Only the newest succeeded run counts, and only for rows it returned.
      const fundamentalsIssue = async () =>
        (await auditScannerReadiness(db, { intervals: ['1d'] })).issues.find(
          (issue) => issue.key === 'scanner:fundamentals',
        );
      await db.query(`insert into public.scanner_fundamentals_runs values
        (now() - interval '2 hours', 'succeeded', 11400), (now(), 'failed', null),
        (now() - interval '2 minutes', 'succeeded', null)`);
      assert.equal(
        (await fundamentalsIssue())?.details.stale,
        1,
        'an old succeeded run, a newer failed one and a pre-042 run confirm nothing recent',
      );
      await db.query(
        "insert into public.scanner_fundamentals_runs values (now() - interval '1 minute', 'succeeded', 11400)",
      );
      assert.equal(
        await fundamentalsIssue(),
        undefined,
        'an unchanged row is confirmed by the newest succeeded run',
      );
      // `unconfirmed_since` is the last confirmation of a row the newest run left out.
      await db.query(`update public.scanner_fundamentals
        set unconfirmed_since = now() - interval '30 minutes' where symbol = 'AAPL'`);
      const omitted = await fundamentalsIssue();
      assert.equal(omitted?.details.stale, 1, 'a row the newest run left out is not confirmed by it');
      await db.query(`update public.scanner_fundamentals
        set unconfirmed_since = now() - interval '1 minute' where symbol = 'AAPL'`);
      assert.equal(
        await fundamentalsIssue(),
        undefined,
        'an omitted row last confirmed within the threshold is not yet stale',
      );

      // A run that committed its upsert and then failed: the newest succeeded run is two hours old,
      // but the content was fetched a moment ago.
      await db.query(`delete from public.scanner_fundamentals_runs
        where status = 'succeeded' and started_at > now() - interval '1 hour'`);
      await db.query(
        "update public.scanner_fundamentals set fetched_at = now(), unconfirmed_since = null where symbol = 'AAPL'",
      );
      assert.equal(await fundamentalsIssue(), undefined, 'fresh content is never stale');

      // The financials worker's heartbeat: silent before migration 044 and before the worker ever
      // ran, an issue once the last beat is more than 10 minutes old.
      const financialsIssue = async () =>
        (await auditScannerReadiness(db, { intervals: ['1d'] })).issues.find(
          (issue) => issue.kind === 'financials_worker_stale',
        );
      assert.equal(await financialsIssue(), undefined, 'no heartbeat table, no issue');
      await db.query(`create table public.financials_worker_heartbeat (
        id smallint primary key default 1, beat_at timestamptz not null, state text not null)`);
      assert.equal(await financialsIssue(), undefined, 'a worker that never ran is not stale');
      await db.query(`insert into public.financials_worker_heartbeat
        values (1, clock_timestamp() - interval '11 minutes', 'idle')`);
      const stale = await financialsIssue();
      assert.equal(stale?.key, 'scanner:financials-worker');
      assert.equal(stale?.details.state, 'idle');
      assert.ok(Number(stale?.details.ageMs) >= 11 * 60_000);
      await db.query(`update public.financials_worker_heartbeat
        set beat_at = clock_timestamp() - interval '9 minutes', state = 'quiet-window'`);
      assert.equal(await financialsIssue(), undefined, 'a beat within 10 minutes is live');

      // The quote and Yahoo status rows (migration 045): silent without the table, without rows
      // and for a source switched off; an issue for a protocol pause, three failures in a row
      // within a day, or a row nobody rewrites while the worker beats.
      const sourceIssues = async () =>
        (await auditScannerReadiness(db, { intervals: ['1d'] })).issues.filter(
          (issue) => issue.kind === 'financials_source_degraded',
        );
      assert.deepEqual(await sourceIssues(), [], 'no status table');
      await db.query(`create table public.financials_source_status (
        source text primary key, state text not null, reason text, paused_until timestamptz,
        failures integer not null default 0, last_success_at timestamptz,
        last_failure_at timestamptz, last_error text, content_revision smallint not null default 1,
        beat_at timestamptz not null)`);
      assert.deepEqual(await sourceIssues(), [], 'no row');
      await db.query(`insert into public.financials_source_status
          (source, state, last_success_at, last_failure_at, beat_at)
        values ('tradingview-quote', 'enabled', clock_timestamp() - interval '1 hour',
                clock_timestamp() - interval '2 hours', clock_timestamp()),
               ('yahoo-dividends', 'disabled', null, clock_timestamp() - interval '3 days',
                clock_timestamp() - interval '1 day')`);
      assert.deepEqual(await sourceIssues(), [], 'healthy, and a source switched off');

      // `failures` counts failures in a row; a success resets it. Yahoo failed three times in a
      // row two days ago and has had no request since: idle, not an outage.
      await db.query(`update public.financials_source_status
        set state = 'enabled', failures = 3,
            last_success_at = clock_timestamp() - interval '3 days',
            last_failure_at = clock_timestamp() - interval '2 days', beat_at = clock_timestamp()
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'a source idle since an old failure');
      await db.query(`update public.financials_source_status
        set failures = 1, last_failure_at = clock_timestamp() - interval '1 hour',
            last_error = 'Yahoo answered HTTP 503'
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'one failure after a quiet spell');
      await db.query(`update public.financials_source_status
        set last_success_at = null, last_failure_at = clock_timestamp()
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'a failed first-ever request');
      await db.query(`update public.financials_source_status
        set last_success_at = clock_timestamp() - interval '25 hours'
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'one failure in a daily request');
      await db.query(`update public.financials_source_status set failures = 2
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'two failures in a row');

      // The third failure in a row within the day is an outage, though the last success is only
      // two hours old; `enabled` between circuit openings.
      await db.query(`update public.financials_source_status
        set failures = 3, last_success_at = clock_timestamp() - interval '2 hours',
            last_failure_at = clock_timestamp() - interval '1 hour'
        where source = 'yahoo-dividends'`);
      const [yahooOutage] = await sourceIssues();
      assert.equal(yahooOutage?.key, 'scanner:financials-source:yahoo-dividends');
      assert.equal(yahooOutage?.details.repair, 'source_outage_review');
      assert.equal(yahooOutage?.details.state, 'enabled');
      await db.query(`update public.financials_source_status
        set failures = 0, last_success_at = clock_timestamp()
        where source = 'yahoo-dividends'`);
      assert.deepEqual(await sourceIssues(), [], 'three failures, then a success');
      await db.query(`update public.financials_source_status set state = 'disabled'
        where source = 'yahoo-dividends'`);

      // A protocol pause opens at once, after a single failure.
      await db.query(`update public.financials_source_status
        set state = 'paused', reason = 'protocol', paused_until = clock_timestamp() + interval '6 hours',
            failures = 1, last_failure_at = clock_timestamp(), last_error = 'earnings fields absent'
        where source = 'tradingview-quote'`);
      const [protocol] = await sourceIssues();
      assert.equal(protocol?.key, 'scanner:financials-source:tradingview-quote');
      assert.equal(protocol?.details.repair, 'quote_protocol_review');
      assert.equal(protocol?.details.reason, 'protocol');
      assert.equal(protocol?.details.lastError, 'earnings fields absent');

      // Refused twice in a row since a success an hour ago: not yet an outage; three times: one.
      await db.query(`update public.financials_source_status
        set reason = 'refused', paused_until = clock_timestamp() + interval '1 hour', failures = 2
        where source = 'tradingview-quote'`);
      assert.deepEqual(await sourceIssues(), [], 'refused twice in a row');
      await db.query(`update public.financials_source_status
        set paused_until = clock_timestamp() + interval '2 hours', failures = 3
        where source = 'tradingview-quote'`);
      assert.equal((await sourceIssues())[0]?.details.repair, 'source_outage_review');

      // Healthy again, but the row stopped moving while the worker beats.
      await db.query(`update public.financials_source_status
        set state = 'enabled', reason = null, paused_until = null, failures = 0,
            last_success_at = clock_timestamp() - interval '11 minutes',
            beat_at = clock_timestamp() - interval '11 minutes'
        where source = 'tradingview-quote'`);
      assert.equal((await sourceIssues())[0]?.details.repair, 'source_status_writer');
      await db.query(`update public.financials_worker_heartbeat
        set beat_at = clock_timestamp() - interval '20 minutes'`);
      assert.deepEqual(await sourceIssues(), [], 'a stopped worker is the heartbeat issue');
      await db.query(`update public.financials_worker_heartbeat
        set beat_at = clock_timestamp() - interval '9 minutes'`);

      // Model a historical rewrite that leaves latest OHLC unchanged, with a lost queue entry.
      // Its source revision advances before snapshot completion time, defeating timestamp-only checks.
      await db.query(`delete from public.scanner_refresh_queue;
      update public.market_series_revisions set revision = 2 where symbol = 'AAPL';
      update public.scanner_metrics set updated_at = clock_timestamp();`);
      const restated = await auditScannerReadiness(db, { intervals: ['1d'] });
      assert.equal(restated.queued, 1);
      assert.equal(restated.issues[0].kind, 'scanner_snapshot_stale');
      assert.equal(restated.issues[0].details.sampleSymbol, 'AAPL');
      assert.equal(
        Number(
          (await db.query('select source_revision from public.scanner_metrics limit 1')).rows[0]
            .source_revision,
        ),
        1,
      );
      await db.query('alter table public.scanner_metrics drop column source_revision');
      assert.equal(
        await healthCheck(db as never),
        false,
        'migration 037 is required for scanner readiness',
      );
    } finally {
      await db.query('rollback');
      await db.end();
    }
  },
);

test(
  'PostgreSQL migration 037 leaves an already populated snapshot universe ready',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const migration = await readFile(
      new URL('../../../infra/supabase/migrations/037_data_quality.sql', import.meta.url),
      'utf8',
    );
    const revisionOf = async (symbol: string): Promise<number> =>
      Number(
        (
          await db.query(
            'select revision from public.market_series_revisions where symbol = $1',
            [symbol],
          )
        ).rows[0]?.revision,
      );
    try {
      // Roles are cluster-wide, so a sibling test file may create them at the same moment.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      // The schema and inventory as they stand before migration 037: no source revision anywhere.
      await db.query(`
        create table public.market_candles (
          venue text, symbol text, interval text, time bigint, ingested_at timestamptz default now(),
          open float8, high float8, low float8, close float8, volume float8,
          primary key (venue, symbol, interval, time));
        create table public.scanner_metrics (
          venue text, symbol text, interval text, as_of bigint, algo_version text,
          candle_revision bigint, bars int, open float8, high float8, low float8, close float8,
          volume float8, values jsonb, previous_values jsonb, updated_at timestamptz,
          primary key (venue, symbol, interval));
        create table public.market_ingestion_state (venue text, symbol text, interval text);
        create table public.market_fetch_windows (venue text, symbol text, interval text,
          claim_bucket_start bigint);
        create table public.scanner_refresh_queue (
          venue text check (venue in ('stocks', 'indices')), symbol text, interval text,
          enqueued_at timestamptz default now(), locked_until timestamptz, attempts int default 0,
          primary key (venue, symbol, interval));
        create table public.scanner_trendline_settings (venue text, interval text, signature text, options jsonb);
        create table public.scanner_volume_zone_settings (venue text, signature text, options jsonb);
        create table public.scanner_fundamentals (
        symbol text, fetched_at timestamptz, unconfirmed_since timestamptz);
      create table public.scanner_fundamentals_runs (
        started_at timestamptz, status text, rows_fetched integer);
        create table public.symbol_directory (symbol text primary key);
        create table public.scanner_session_bars (
        symbol text primary key, time bigint not null, previous_time bigint not null);
        insert into public.symbol_directory values ('AAPL');
        insert into public.scanner_fundamentals values ('AAPL', now());
        insert into public.market_candles (venue, symbol, interval, time, ingested_at,
          open, high, low, close, volume)
          values ('stocks', 'AAPL', '1d', 1700000000000, now() - interval '1 minute',
            100, 110, 90, 105, 1000);
      `);
      // Ready by every check that existed before migration 037 introduced source revisions.
      await db.query(
        `insert into public.scanner_metrics (venue, symbol, interval, as_of, algo_version,
           candle_revision, bars, open, high, low, close, volume, values, previous_values, updated_at)
         values ('stocks', 'AAPL', '1d', 1700000000000, $1, 1, 1, 100, 110, 90, 105, 1000,
           '{"ATLOK":1,"SRVZOK":1,"VWAPOK":1}', '{}', now())`,
        [SCANNER_ALGO_VERSION],
      );

      await db.query(migration);
      assert.equal(await revisionOf('AAPL'), 0, 'a bootstrapped series matches source_revision 0');
      const ready = await auditScannerReadiness(db, { intervals: ['1d'] });
      assert.deepEqual(ready.issues, [], 'migration 037 alone cannot restate an existing snapshot');
      assert.equal(ready.queued, 0, 'no pre-existing series is pushed into the refresh queue');

      // An older bar leaves the latest candle untouched, so only the revision can flag this row.
      await db.query(`insert into public.market_candles (venue, symbol, interval, time,
        ingested_at, open, high, low, close, volume)
        values ('stocks', 'AAPL', '1d', 1699913600000, now() - interval '1 minute', 1, 2, 0.5, 1, 1)`);
      assert.equal(await revisionOf('AAPL'), 1, 'the first write after the bootstrap reaches 1');
      const restated = await auditScannerReadiness(db, { intervals: ['1d'] });
      assert.equal(restated.issues[0]?.kind, 'scanner_snapshot_stale');
      assert.equal(restated.queued, 1);

      await db.query(migration);
      assert.equal(await revisionOf('AAPL'), 1, 'a replay does not reset an advanced revision');

      // A series first written after the migration stays distinguishable from an absent row.
      await db.query(`insert into public.market_candles (venue, symbol, interval, time,
        open, high, low, close, volume) values ('stocks', 'MSFT', '1d', 1700000000000, 1, 2, 0.5, 1, 1)`);
      assert.equal(await revisionOf('MSFT'), 1, 'an unbootstrapped series records its first write');

      // The upgrade path: a database that ran the earlier form, whose first restatement wave the
      // snapshot worker has since drained. A rebuild copies `revision` into `source_revision` and
      // does not touch `updated_at`, so a converged series sits at 1/1 still carrying the epoch
      // sentinel. Replaying this migration must leave it alone: normalising it to 0 would make a
      // healthy row stale again and re-queue the universe the seed exists to protect.
      await db.query(
        `update public.market_series_revisions set revision = 1, updated_at = to_timestamp(0)
         where symbol = 'AAPL'`,
      );
      await db.query("update public.scanner_metrics set source_revision = 1 where symbol = 'AAPL'");
      // MSFT has candles but no snapshot, so it is legitimately reported throughout. Only the
      // converged series' verdict is under test here.
      const staleKeys = (result: { issues: Array<{ kind: string }> }): string[] =>
        result.issues.filter((issue) => issue.kind === 'scanner_snapshot_stale').map((i) => i.kind);
      const queuedAapl = async (): Promise<number> =>
        Number(
          (
            await db.query(
              "select count(*)::int as count from public.scanner_refresh_queue where symbol = 'AAPL'",
            )
          ).rows[0].count,
        );
      await db.query("delete from public.scanner_refresh_queue where symbol = 'AAPL'");
      assert.deepEqual(staleKeys(await auditScannerReadiness(db, { intervals: ['1d'] })), []);
      assert.equal(await queuedAapl(), 0, 'the drained wave left this series healthy');

      await db.query(migration);
      assert.equal(await revisionOf('AAPL'), 1, 'a replay does not restate an already-migrated row');
      assert.deepEqual(
        staleKeys(await auditScannerReadiness(db, { intervals: ['1d'] })),
        [],
        'a replay cannot re-stale a converged database',
      );
      assert.equal(await queuedAapl(), 0, 'and cannot re-queue it');
    } finally {
      await db.query(`drop table if exists public.data_quality_jobs, public.data_quality_issues,
        public.data_quality_events, public.data_quality_leases, public.data_quality_github_issues,
        public.market_series_revisions, public.market_candles, public.scanner_metrics,
        public.market_ingestion_state, public.market_fetch_windows, public.scanner_refresh_queue,
        public.scanner_trendline_settings, public.scanner_volume_zone_settings,
        public.scanner_fundamentals, public.scanner_fundamentals_runs, public.symbol_directory,
        public.scanner_session_bars cascade`);
      await db.query('drop function if exists public.record_market_series_revision() cascade');
      await db.end();
    }
  },
);

/** Two maintained series: QUIET's candles have not moved in a day, NOISY's moved a moment ago. */
const PARTIAL_PASS_FIXTURE = `
      create table public.market_ingestion_state (venue text, symbol text, interval text);
      create table public.market_series_revisions (
        venue text, symbol text, interval text, revision bigint, updated_at timestamptz default now(),
        primary key (venue, symbol, interval));
      create table public.market_candles (
        venue text, symbol text, interval text, time bigint, ingested_at timestamptz default now(),
        open float8, high float8, low float8, close float8, volume float8,
        primary key (venue, symbol, interval, time));
      create table public.scanner_metrics (
        venue text, symbol text, interval text, as_of bigint, algo_version text,
        candle_revision bigint, source_revision bigint default 0, bars int,
        open float8, high float8, low float8, close float8, volume float8,
        values jsonb, previous_values jsonb, updated_at timestamptz,
        primary key (venue, symbol, interval));
      create table public.scanner_refresh_queue (
        venue text check (venue in ('stocks', 'indices')), symbol text, interval text,
        enqueued_at timestamptz default now(), locked_until timestamptz, attempts int default 0,
        primary key (venue, symbol, interval));
      create table public.scanner_trendline_settings (venue text, interval text, signature text, options jsonb);
      create table public.scanner_volume_zone_settings (venue text, signature text, options jsonb);
      create table public.scanner_fundamentals (
        symbol text, fetched_at timestamptz, unconfirmed_since timestamptz);
      create table public.scanner_fundamentals_runs (
        started_at timestamptz, status text, rows_fetched integer);
      create table public.symbol_directory (symbol text primary key);
      create table public.scanner_session_bars (
        symbol text primary key, time bigint not null, previous_time bigint not null);
      insert into public.symbol_directory values ('AAPL');
      insert into public.scanner_fundamentals values ('AAPL', now());
      -- QUIET's candles have not moved in a day; NOISY's moved a moment ago.
      insert into public.market_series_revisions (venue, symbol, interval, revision, updated_at)
        values ('stocks', 'QUIET', '1d', 1, now() - interval '1 day'),
               ('stocks', 'NOISY', '1d', 1, now());
      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
        values ('stocks', 'QUIET', '1d', 1700000000000, 100, 110, 90, 105, 1000),
               ('stocks', 'NOISY', '1d', 1700000000000, 100, 110, 90, 105, 1000);
`;

test(
  'PostgreSQL partial passes read only changed series and never recover an unexamined group',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      await db.query(PARTIAL_PASS_FIXTURE);

      const recent = await auditScannerReadiness(db, {
        intervals: ['1d'],
        recentOnlyMs: 60_000,
      });
      assert.equal(recent.checked, 1, 'only the series whose revision moved is read');
      assert.equal(
        recent.complete,
        false,
        'a partial pass must not claim the inventory was covered',
      );

      const full = await auditScannerReadiness(db, { intervals: ['1d'] });
      assert.equal(full.checked, 2, 'the full sweep still reads every maintained series');
      assert.equal(full.complete, true);

      // A non-positive window cannot be allowed to audit nothing and report it as a pass.
      const degenerate = await auditScannerReadiness(db, { intervals: ['1d'], recentOnlyMs: 0 });
      assert.equal(degenerate.checked, 2, 'a zero window falls back to the full inventory');
      assert.equal(degenerate.complete, true);
    } finally {
      await db.query('rollback');
      await db.end();
    }
  },
);

test(
  'PostgreSQL partial passes read the same changed series after 058 drops the updated_at index',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    // `drop index concurrently` refuses a transaction block, so this fixture is committed and
    // dropped by hand instead of rolled back.
    try {
      const existing = await db.query("select to_regclass('public.scanner_metrics') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(PARTIAL_PASS_FIXTURE);
      // As 037 creates it.
      await db.query(
        'create index market_series_revisions_updated_idx on public.market_series_revisions (updated_at)',
      );
      // The pass queues every series it read that lacks a snapshot, which here is every one.
      const changedSymbols = async () => {
        await db.query('delete from public.scanner_refresh_queue');
        const recent = await auditScannerReadiness(db, { intervals: ['1d'], recentOnlyMs: 60_000 });
        assert.equal(recent.checked, 1, 'only the series whose revision moved is read');
        const queued = await db.query('select symbol from public.scanner_refresh_queue order by symbol');
        return queued.rows.map((row) => row.symbol as string);
      };
      assert.deepEqual(await changedSymbols(), ['NOISY']);

      // psql sends each statement on its own; one query carrying the whole file would be one
      // transaction block.
      const migration = await readFile(
        new URL('../../../infra/supabase/migrations/058_drop_unusable_indexes.sql', import.meta.url),
        'utf8',
      );
      for (const statement of migration.replace(/--[^\n]*/g, '').split(';')) {
        if (statement.trim()) await db.query(statement);
      }
      const dropped = await db.query(
        "select to_regclass('public.market_series_revisions_updated_idx') as index",
      );
      assert.equal(dropped.rows[0].index, null);
      assert.deepEqual(await changedSymbols(), ['NOISY'], 'the pass never depended on the index');
    } finally {
      await db.query(`drop table if exists public.market_ingestion_state,
        public.market_series_revisions, public.market_candles, public.scanner_metrics,
        public.scanner_refresh_queue, public.scanner_trendline_settings,
        public.scanner_volume_zone_settings, public.scanner_fundamentals,
        public.scanner_fundamentals_runs, public.symbol_directory, public.scanner_session_bars`);
      await db.end();
    }
  },
);
