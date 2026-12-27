import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import {
  auditCandleSeries,
  captureCandleAuditRevision,
  defaultCandleAuditIo,
  persistAuditedCandles,
  planCandleAuditWindow,
  stockDailySessionAudit,
  type CandleAuditJob,
  type CandleAuditResult,
} from '../src/candle-audit.ts';
import {
  claimMaintenance,
  resolveQualityIssues,
  saveMaintenanceCursor,
  saveQualityIssue,
  selectMaintenanceCursor,
} from '../src/db.ts';
import {
  findOffLevelSeries,
  planLevelWindows,
  selectNextIntradayStock,
} from '../src/intraday-level.ts';
import { auditLakeConsistency, type SipDailySession } from '../src/lake-consistency.ts';
import {
  buildStoredBasisIssue,
  readBasisSample,
  requestHistoryRebase,
  requestPeriodWalks,
  selectChartedStocks,
  selectNextStock,
  selectStoredBasisState,
  STORED_BASIS_MISMATCH,
  storedBasisIssueKey,
} from '../src/stored-basis.ts';
import {
  updateIngestionState,
  upsertCandlesDetailed,
  wasWindowFetchedRecently,
  type Db,
} from '../../market-data/src/db.ts';
import { backfillSeries } from '../../market-data/src/backfill.ts';
import { getLakeCandles } from '../../market-data/src/gapfill.ts';
import type { Interval } from '../../market-data/src/intervals.ts';
import {
  ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
  ALPACA_HISTORY_START_MS,
  canonicalizePeriodCandles,
  fetchStockCandlesForPersistence,
  type StockCandleFetchResult,
} from '../../market-data/src/upstream/stocks.ts';
import type { SourcedCandle, Venue } from '../../market-data/src/types.ts';
import {
  dailyBar,
  foldPeriods,
  HOUR,
  isYahooDaily,
  openOf,
  SKYD,
  withProviders,
  type SessionRow,
} from '../../market-data/tests/intraday-providers-stub.mts';
import {
  DV_LISTING,
  DV_TRADED,
  DV_UNTRADED,
  DV_YAHOO_CUT,
  toStored,
  withListing,
  type DayRow,
} from '../../market-data/tests/pre-listing-stub.mts';

pg.types.setTypeParser(20, (value) => Number(value));
const databaseUrl = process.env.DATA_QUALITY_CANDLE_TEST_DATABASE_URL;
const now = Date.UTC(2026, 8, 21, 15);
const minute = 60_000;
const candle = (time: number, close = 100): SourcedCandle => ({
  time,
  open: 100,
  high: Math.max(102, close),
  low: Math.min(98, close),
  close,
  volume: 1000,
  sourceProvider: 'yahoo',
});
const job: CandleAuditJob = {
  venue: 'stocks',
  symbol: 'AUDIT',
  interval: '1m',
  mode: 'tail',
  cursor: null,
};

/** Interrupt the real transaction immediately after its revision snapshot is read. */
const afterRevisionRead = (
  db: Db,
  concurrentWrite: () => Promise<unknown>,
): Pick<Db, 'connect'> => ({
  connect: async () => {
    const client = await db.connect();
    return new Proxy(client, {
      get(target, property) {
        if (property === 'query') {
          return async (...args: Parameters<typeof client.query>) => {
            const result = await Reflect.apply(target.query, target, args);
            if (typeof args[0] === 'string' && args[0].includes('select revision::text')) {
              await concurrentWrite();
            }
            return result;
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  },
});

test(
  'PostgreSQL fences stale audit responses and rolls back conflicting canonical writes',
  { skip: !databaseUrl },
  async (context) => {
    assert.equal(
      new URL(databaseUrl!).pathname,
      '/candle_audit_test',
      'Use the dedicated disposable candle_audit_test database',
    );
    const db = new pg.Pool({
      connectionString: databaseUrl,
      max: 4,
      options: '-c statement_timeout=5000',
    });
    const roundedOutputDb = new pg.Pool({
      connectionString: databaseUrl,
      max: 1,
      options: '-c extra_float_digits=0 -c statement_timeout=5000',
    });
    let ownsFixture = false;
    try {
      const existing = await db.query(
        "select count(*)::int count from pg_tables where schemaname = 'public'",
      );
      assert.equal(existing.rows[0].count, 0, 'Use an empty disposable database');
      ownsFixture = true;
      await db.query(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$; create table public.scanner_metrics (fixture boolean);`);
      for (const migration of [
        '006_market_data_candles.sql',
        '007_market_data_backfill_progress.sql',
        '013_market_candles_integrity.sql',
        '016_market_fetch_window_claims.sql',
        '017_market_candle_provenance.sql',
        '018_market_candle_revisions.sql',
        '024_market_candles_period_unique.sql',
        '037_data_quality.sql',
        '048_data_quality_lease_cursor.sql',
        '049_market_candles_extended_hours_venue.sql',
        '050_data_quality_extended_hours_venue.sql',
        '053_market_ingestion_history_start.sql',
        // Applied twice: a replay changes nothing.
        '053_market_ingestion_history_start.sql',
      ]) {
        await db.query(
          await readFile(
            new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
            'utf8',
          ),
        );
      }
      const reset = async () => {
        await db.query(
          'truncate public.market_candles, public.market_series_revisions, public.market_candle_revisions',
        );
      };
      const stored = async () =>
        (
          await db.query(
            'select time,close,source_provider from public.market_candles order by time',
          )
        ).rows;

      await context.test(
        "an extended-hours series is rewritten onto the provider's split-adjusted basis",
        async () => {
          await reset();
          const extendedJob: CandleAuditJob = {
            venue: 'stocks_extended',
            symbol: 'SPLIT',
            interval: '5m',
            mode: 'tail',
            cursor: null,
          };
          // Pre-market SIP rows stored at 100; after a 10:1 split SIP serves them at 10.
          const times = [now - 5 * 60 * minute, now - 5 * 60 * minute + 5 * minute];
          const onBasis = (close: number) =>
            times.map((time) => ({
              ...candle(time, close),
              open: close,
              high: close + 1,
              low: close - 1,
              sourceProvider: 'alpaca_sip' as const,
            }));
          await upsertCandlesDetailed(
            db,
            extendedJob.venue,
            extendedJob.symbol,
            extendedJob.interval,
            onBasis(100),
          );
          const window = planCandleAuditWindow(extendedJob, now);
          const result = await auditCandleSeries(
            db,
            extendedJob,
            { now, timeoutMs: 1000 },
            {
              ...defaultCandleAuditIo,
              fetch: async () => ({
                candles: onBasis(10),
                provider: 'alpaca',
                providers: ['alpaca'],
                degraded: false,
                coverageStart: window.start,
                coverageEnd: window.end,
              }),
              recordCoverage: undefined,
            },
          );
          assert.equal(result.status, 'repaired');
          assert.equal(result.details.defectCount, 2);
          assert.deepEqual(
            (await stored()).map((row) => [Number(row.close), row.source_provider]),
            [
              [10, 'alpaca_sip'],
              [10, 'alpaca_sip'],
            ],
          );
        },
      );

      await context.test(
        'a provider response older than an intervening ingestion is discarded',
        async () => {
          await reset();
          const old = candle(now - minute);
          await upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [old]);
          const window = planCandleAuditWindow(job, now);
          const result = await auditCandleSeries(
            db,
            job,
            { now, timeoutMs: 1000 },
            {
              ...defaultCandleAuditIo,
              fetch: async () => {
                await db.query('update public.market_candles set close = 101 where symbol = $1', [
                  job.symbol,
                ]);
                return {
                  candles: [old],
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: window.start,
                  coverageEnd: window.end,
                };
              },
              recordCoverage: undefined,
            },
          );
          assert.equal(result.status, 'unresolved');
          assert.equal(result.details.reason, 'concurrent-change');
          assert.equal(result.changed, 0);
          assert.equal((await stored())[0].close, 101);
        },
      );

      await context.test(
        'a same-row direct write after the transaction snapshot wins',
        async () => {
          await reset();
          await upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [
            candle(now - minute),
          ]);
          const revision = await captureCandleAuditRevision(db, job);
          const guardedDb = afterRevisionRead(db, () =>
            db.query('update public.market_candles set close = 102 where symbol = $1', [
              job.symbol,
            ]),
          );
          const result = await persistAuditedCandles(
            guardedDb,
            job,
            planCandleAuditWindow(job, now),
            [candle(now - minute, 99)],
            revision,
          );
          assert.equal(result.status, 'concurrent-change');
          assert.equal((await stored())[0].close, 102);
        },
      );

      await context.test(
        'the series trigger fences a different-row write and rolls back the audit tuple',
        async () => {
          await reset();
          await upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [
            candle(now - 2 * minute),
          ]);
          const revision = await captureCandleAuditRevision(db, job);
          const guardedDb = afterRevisionRead(db, () =>
            upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [
              candle(now - minute, 102),
            ]),
          );
          const result = await persistAuditedCandles(
            guardedDb,
            job,
            planCandleAuditWindow(job, now),
            [candle(now - 2 * minute, 99)],
            revision,
          );
          assert.equal(result.status, 'concurrent-change');
          assert.deepEqual(
            (await stored()).map((row) => row.close),
            [100, 102],
          );
        },
      );

      await context.test(
        'an absent series revision is also fenced against first-writer insertion',
        async () => {
          await reset();
          const revision = await captureCandleAuditRevision(db, job);
          assert.equal(revision, '0');
          const guardedDb = afterRevisionRead(db, () =>
            upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [
              candle(now - minute, 102),
            ]),
          );
          const result = await persistAuditedCandles(
            guardedDb,
            job,
            planCandleAuditWindow(job, now),
            [candle(now - 2 * minute)],
            revision,
          );
          assert.equal(result.status, 'concurrent-change');
          assert.deepEqual(
            (await stored()).map((row) => row.close),
            [102],
          );
        },
      );

      await context.test(
        'a conflicting period rewrite rolls back deletion of the original key',
        async () => {
          await reset();
          const weekly = { ...job, interval: '1w' as const };
          const originalTime = Date.UTC(2026, 8, 7, 5);
          const replacementTime = Date.UTC(2026, 8, 7, 4);
          await upsertCandlesDetailed(db, weekly.venue, weekly.symbol, weekly.interval, [
            candle(originalTime),
          ]);
          const revision = await captureCandleAuditRevision(db, weekly);
          const guardedDb = afterRevisionRead(db, () =>
            upsertCandlesDetailed(db, weekly.venue, weekly.symbol, weekly.interval, [
              candle(Date.UTC(2026, 8, 14, 4), 102),
            ]),
          );
          const result = await persistAuditedCandles(
            guardedDb,
            weekly,
            planCandleAuditWindow(weekly, now),
            [candle(replacementTime, 99)],
            revision,
          );
          assert.equal(result.status, 'concurrent-change');
          const times = (await stored()).map((row) => row.time);
          assert.ok(times.includes(originalTime));
          assert.ok(!times.includes(replacementTime));
        },
      );

      await context.test(
        'uncontended repair commits and stronger source provenance remains protected',
        async () => {
          await reset();
          const sip = { ...candle(now - 2 * minute, 102), sourceProvider: 'alpaca_sip' as const };
          await upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [sip]);
          const revision = await captureCandleAuditRevision(db, job);
          const result = await persistAuditedCandles(
            db,
            job,
            planCandleAuditWindow(job, now),
            [candle(sip.time, 99), candle(now - minute)],
            revision,
          );
          assert.equal(result.status, 'saved');
          if (result.status !== 'saved') return;
          assert.equal(result.persisted.changed, 1);
          assert.deepEqual(
            result.final.map((row) => row.close),
            [102, 100],
          );
          assert.equal((await stored())[0].source_provider, 'alpaca_sip');
        },
      );

      const auditPrecision = async (provider: SourcedCandle) => {
        const window = planCandleAuditWindow(job, now);
        return auditCandleSeries(
          roundedOutputDb,
          job,
          { now, timeoutMs: 1000 },
          {
            ...defaultCandleAuditIo,
            fetch: async () => ({
              candles: [provider],
              provider: 'yahoo',
              providers: ['yahoo'],
              degraded: false,
              coverageStart: window.start,
              coverageEnd: window.end,
            }),
            recordCoverage: undefined,
          },
        );
      };

      await context.test(
        'reduced float text output does not turn unchanged stored bytes into a defect',
        async () => {
          await reset();
          const provider = candle(now - 60 * minute, 4.855999946594238);
          await upsertCandlesDetailed(roundedOutputDb, job.venue, job.symbol, job.interval, [
            provider,
          ]);
          const before =
            await roundedOutputDb.query(`select close, current_setting('extra_float_digits') as setting,
          encode(float8send(close),'hex') as bytes from public.market_candles`);
          assert.equal(before.rows[0].setting, '0');
          assert.equal(before.rows[0].close, 4.85599994659424);
          assert.notEqual(before.rows[0].close, provider.close);
          assert.equal(before.rows[0].bytes, '40136c8b40000000');
          const result = await auditPrecision(provider);
          assert.equal(result.status, 'healthy');
          assert.equal(result.changed, 0);
          assert.equal(result.remaining, 0);
          assert.equal(result.details.revised, 0);
          assert.equal(result.details.latestStoredClose, provider.close);
          const after = await roundedOutputDb.query(
            "select current_setting('extra_float_digits') as setting",
          );
          assert.equal(
            after.rows[0].setting,
            '0',
            'precision applies only to the audit transaction',
          );
        },
      );

      await context.test(
        'an actual tiny price correction is still detected, repaired, and verified exactly',
        async () => {
          await reset();
          const previous = {
            ...candle(now - 60 * minute),
            open: 1e-10,
            high: 1.1e-10,
            low: 0.9e-10,
            close: 1e-10,
          };
          const provider = { ...previous, close: 1.0000000000000002e-10 };
          assert.notEqual(provider.close, previous.close);
          await upsertCandlesDetailed(roundedOutputDb, job.venue, job.symbol, job.interval, [
            previous,
          ]);
          const result = await auditPrecision(provider);
          assert.equal(result.status, 'repaired');
          assert.equal(result.changed, 1);
          assert.equal(result.remaining, 0);
          assert.equal(result.details.revised, 1);
          assert.equal(result.details.latestStoredClose, provider.close);
        },
      );

      await context.test(
        'a genuine tiny volume discrepancy remains unresolved when stronger provenance rejects it',
        async () => {
          await reset();
          const provider = { ...candle(now - 60 * minute), volume: 1e-10 };
          const previous = {
            ...provider,
            volume: 1.0000000000000002e-10,
            sourceProvider: 'alpaca_sip' as const,
          };
          assert.notEqual(provider.volume, previous.volume);
          await upsertCandlesDetailed(roundedOutputDb, job.venue, job.symbol, job.interval, [
            previous,
          ]);
          const result = await auditPrecision(provider);
          assert.equal(result.status, 'unresolved');
          assert.equal(result.changed, 0);
          assert.equal(result.remaining, 1);
          assert.equal(result.details.revised, 1);
        },
      );
      // The forming period is whichever calendar week the DATABASE clock is in, so
      // these have to derive their key at run time. Every other weekly test here
      // uses a fixed past date, which is exactly how a guard that latches only
      // inside the current period shipped without coverage.
      const formingWeek = (() => {
        const today = new Date();
        return (
          Date.UTC(
            today.getUTCFullYear(),
            today.getUTCMonth(),
            today.getUTCDate() - ((today.getUTCDay() + 6) % 7),
          ) +
          4 * 3_600_000
        );
      })();
      const weeklyBar = (
        open: number,
        high: number,
        low: number,
        close: number,
        volume: number,
        time = formingWeek,
      ): SourcedCandle => ({ time, open, high, low, close, volume, sourceProvider: 'yahoo' });
      const weeklyRow = async () =>
        (
          await db.query(
            `select open, high, low, close, volume from public.market_candles
               where interval = '1w' order by time desc limit 1`,
          )
        ).rows[0];
      // Production values captured 2026-09-22 while META's 1W chart was frozen.
      const frozen = () =>
        weeklyBar(
          680.380004882812,
          724.349975585938,
          679.599975585938,
          724.330017089844,
          19_845_680,
        );
      const refreshed = () =>
        weeklyBar(
          680.2999877929688,
          757.27001953125,
          679.5999755859375,
          742.10009765625,
          67_012_346,
        );

      await context.test(
        'a forming weekly period accepts a restated open and keeps the richer snapshot',
        async () => {
          await reset();
          // Yahoo restated the forming week's open from 680.380004882812 to
          // 680.2999877929688 -- an 8-cent correction, not a regression. The old
          // guard rejected the whole candle for it, so the stored bar kept a
          // Monday-morning close of 724.33 while the quote was 742.10 and the
          // symbol's own daily bars had already printed a 757.27 high inside that
          // same week. Nothing could repair it: the auditor writes through here too.
          await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [frozen()]);
          const result = await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
            refreshed(),
          ]);
          assert.deepEqual(result, { changed: 1, rejected: 0 });
          const row = await weeklyRow();
          assert.equal(row.close, 742.10009765625);
          assert.equal(row.high, 757.27001953125);
          assert.equal(row.open, 680.2999877929688);
          assert.equal(row.volume, 67_012_346);
        },
      );

      await context.test(
        'a poorer forming weekly snapshot cannot narrow the stored period',
        async () => {
          await reset();
          await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [refreshed()]);
          // A Monday-only partition -- the regression commit 76d0250 was written
          // for. The extremes and volume must not narrow. Close is deliberately not
          // protected: gating it on volume latches the bar whenever a summed
          // partition inflates the stored figure, so a poorer snapshot is allowed to
          // move the close and the next relay poll restores it.
          const result = await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
            weeklyBar(680.2999877929688, 700, 679.6, 695, 30_000_000),
          ]);
          assert.equal(result.rejected, 0);
          const row = await weeklyRow();
          assert.equal(row.high, 757.27001953125);
          assert.equal(row.low, 679.5999755859375);
          assert.equal(row.volume, 67_012_346);
        },
      );

      await context.test(
        'a poorer forming snapshot that merges back to the stored bar is not a write',
        async () => {
          await reset();
          await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [refreshed()]);
          const revision = async () =>
            (
              await db.query(
                `select revision from public.market_series_revisions where interval = '1w'`,
              )
            ).rows[0].revision;
          const before = await revision();
          // Same open and close, less of the period seen: the merge keeps every stored
          // field, so the UPDATE would rewrite identical values. Postgres still fires
          // the statement triggers for such a row, bumping the series revision (which
          // fences concurrent audits) and re-queueing the scanner on every relay poll.
          const result = await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
            weeklyBar(680.2999877929688, 745, 679.6, 742.10009765625, 30_000_000),
          ]);
          assert.deepEqual(result, { changed: 0, rejected: 0 });
          assert.equal(await revision(), before);
          assert.equal((await weeklyRow()).volume, 67_012_346);
        },
      );

      await context.test(
        'the auditor accepts a stored forming bar that already holds the provider extremes',
        async () => {
          await reset();
          // The production shape on 2026-09-22 (seen on 1M; this is the weekly
          // equivalent): Yahoo's forming-period response had seen less of the period,
          // so the provider reported less volume than the merge had already stored. An
          // exact reread called that unresolved on every attempt, climbing toward the
          // live-chart priority cutoff. Nothing needs writing, so the audit is healthy.
          await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
            weeklyBar(
              680.2999877929688,
              757.27001953125,
              679.5999755859375,
              742.10009765625,
              134_024_692,
            ),
          ]);
          const auditNow = Math.max(Date.now(), formingWeek + 3_600_000);
          // A history cycle's first window also ends at now and holds the forming bar.
          for (const mode of ['tail', 'history'] as const) {
            const weeklyJob: CandleAuditJob = { ...job, interval: '1w', mode };
            const window = planCandleAuditWindow(weeklyJob, auditNow);
            const result = await auditCandleSeries(
              db,
              weeklyJob,
              { now: auditNow, timeoutMs: 1000 },
              {
                ...defaultCandleAuditIo,
                fetch: async () => ({
                  candles: [refreshed()],
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: window.start,
                  coverageEnd: window.end,
                }),
                recordCoverage: undefined,
              },
            );
            assert.equal(result.status, 'healthy', mode);
            assert.equal(result.remaining, 0, mode);
            assert.equal(result.changed, 0, mode);
            assert.equal(result.details.defectCount, 0, mode);
          }
          assert.equal((await weeklyRow()).volume, 134_024_692);
        },
      );

      await context.test('an inflated stored volume cannot latch the forming close', async () => {
        await reset();
        // `canonicalizePeriodCandles` sums partitions across days, so one
        // double-counted response can leave the stored volume permanently above
        // anything the provider will report again for this period. Close must
        // still track, or the bar freezes exactly as it did before this change.
        await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
          weeklyBar(680.3, 757.27, 679.6, 700, 134_024_692),
        ]);
        await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [refreshed()]);
        assert.equal((await weeklyRow()).close, 742.10009765625);
      });

      await context.test(
        'a live-quote-keyed weekly row alone is still refused inside the forming period',
        async () => {
          await reset();
          await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [refreshed()]);
          const result = await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
            weeklyBar(731, 758, 730, 745, 18_000_000, formingWeek + 36 * 3_600_000),
          ]);
          assert.deepEqual(result, { changed: 0, rejected: 1 });
          assert.equal((await weeklyRow()).close, 742.10009765625);
        },
      );

      await context.test(
        "an eastern exchange's week anchor clears the live row stored after it",
        async () => {
          await reset();
          // London under BST keys each week at Sunday 23:00 UTC, the last UTC day of
          // the previous UTC week. Before its periods were grouped by the exchange's
          // calendar, the week's live row was stored alone in the next UTC week at the
          // quote time (USDTRY=X 1W at Monday 01:01 UTC) and froze the bar.
          const anchorCurrent = formingWeek - 5 * 3_600_000;
          const anchorPrevious = anchorCurrent - 7 * 86_400_000;
          const stub = anchorCurrent + 2 * 3_600_000 + 67_000;
          await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
            weeklyBar(48.2, 48.6, 48.1, 48.5, 0, anchorPrevious),
            weeklyBar(48.5, 48.9, 48.4, 48.8, 0, anchorCurrent),
          ]);
          await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
            weeklyBar(48.76, 48.7913, 48.4625, 48.7745, 0, stub),
          ]);
          const times = async () =>
            (
              await db.query(
                `select time from public.market_candles where interval = '1w' order by time`,
              )
            ).rows.map((row) => row.time);

          // A batch that stops at an older week (a history window, a chart scrolling
          // back) must not touch the next week's anchor on its UTC week's last day.
          await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
            weeklyBar(48.2, 48.6, 48.1, 48.55, 0, anchorPrevious),
          ]);
          assert.deepEqual(await times(), [anchorPrevious, anchorCurrent, stub]);

          // Writing the current week's anchor clears the stub in the UTC week after it.
          const result = await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
            weeklyBar(48.2, 48.6, 48.1, 48.55, 0, anchorPrevious),
            weeklyBar(48.5, 48.9, 48.4, 48.75, 0, anchorCurrent),
          ]);
          assert.equal(result.rejected, 0);
          assert.deepEqual(await times(), [anchorPrevious, anchorCurrent]);
        },
      );

      await context.test("an eastern exchange's forming week is merged, not replaced", async () => {
        await reset();
        // Keyed Sunday 23:00 UTC, the previous UTC week, yet it is the week forming.
        const anchor = formingWeek - 5 * 3_600_000;
        await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
          weeklyBar(48.5, 48.95, 48.3, 48.8, 1000, anchor),
        ]);
        await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
          weeklyBar(48.5, 48.85, 48.4, 48.75, 600, anchor),
        ]);
        const row = await weeklyRow();
        assert.equal(row.high, 48.95);
        assert.equal(row.low, 48.3);
        assert.equal(row.volume, 1000);
        assert.equal(row.close, 48.75);
      });

      await context.test(
        "the auditor treats an eastern exchange's forming week as live",
        async () => {
          await reset();
          const anchor = formingWeek - 5 * 3_600_000;
          await upsertCandlesDetailed(db, 'indices', '^FTSE', '1w', [
            weeklyBar(48.5, 48.95, 48.3, 48.8, 1000, anchor),
          ]);
          const auditNow = Math.max(Date.now(), formingWeek + 3_600_000);
          const weeklyJob: CandleAuditJob = {
            ...job,
            venue: 'indices',
            symbol: '^FTSE',
            interval: '1w',
          };
          const window = planCandleAuditWindow(weeklyJob, auditNow);
          // The provider moved the close and has seen less volume: the merge keeps the
          // stored extremes, the close is a live update, not a defect.
          const result = await auditCandleSeries(
            db,
            weeklyJob,
            { now: auditNow, timeoutMs: 1000 },
            {
              ...defaultCandleAuditIo,
              fetch: async () => ({
                candles: [weeklyBar(48.5, 48.85, 48.4, 48.75, 600, anchor)],
                provider: 'yahoo',
                providers: ['yahoo'],
                degraded: false,
                coverageStart: window.start,
                coverageEnd: window.end,
              }),
              recordCoverage: undefined,
            },
          );
          assert.equal(result.status, 'healthy');
          assert.equal(result.remaining, 0);
          assert.equal(result.changed, 1);
          assert.equal(result.details.expectedLiveUpdates, 1);
        },
      );

      await context.test(
        'London periods folded at the spring switch write as one row per UTC period',
        async () => {
          await reset();
          for (const [interval, keys] of [
            [
              '1w',
              [
                '2026-03-16T00:00:00Z',
                '2026-03-23T00:00:00Z',
                '2026-03-29T23:00:00Z',
                '2026-04-05T23:00:00Z',
              ],
            ],
            [
              '1M',
              [
                '2026-02-01T00:00:00Z',
                '2026-03-01T00:00:00Z',
                '2026-03-31T23:00:00Z',
                '2026-04-30T23:00:00Z',
              ],
            ],
          ] as const) {
            const candles = canonicalizePeriodCandles(
              keys.map((key) => ({
                time: Date.parse(key),
                open: 1.08,
                high: 1.09,
                low: 1.07,
                close: 1.085,
                volume: 0,
              })),
              interval,
              [],
              'Europe/London',
            ).map((candle) => ({ ...candle, sourceProvider: 'yahoo' as const }));
            const result = await upsertCandlesDetailed(db, 'indices', '^FTSE', interval, candles);
            assert.equal(result.rejected, 0);
            const stored = (
              await db.query(
                `select time from public.market_candles where interval = $1 order by time`,
                [interval],
              )
            ).rows.map((row) => row.time);
            assert.deepEqual(stored, [
              Date.parse(keys[0]),
              Date.parse(keys[1]),
              Date.parse(keys[3]),
            ]);
          }
        },
      );

      await context.test(
        "a thin US stock's month-end quote key is neither an eastern anchor nor forming",
        async () => {
          await reset();
          // Thin US symbols get one Yahoo row per period keyed at their last trade
          // (AIIOW 1mo on 2026-09-23: 09-22 20:00 UTC). On a month's last day that key
          // must not delete the next month's row or make the next month look forming.
          const today = new Date();
          const year = today.getUTCFullYear();
          const month = today.getUTCMonth();
          const thin = (high: number, time: number): SourcedCandle => ({
            time,
            open: 0.015,
            high,
            low: 0.011,
            close: 0.013,
            volume: 40_000,
            sourceProvider: 'yahoo',
          });
          const rows = async () =>
            (
              await db.query(
                `select time, high from public.market_candles
                  where interval = '1M' order by time`,
              )
            ).rows;
          const previousMid = Date.UTC(year, month - 1, 15, 20);
          const earlierMonthEnd = Date.UTC(year, month - 1, 0, 20);
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1M', [thin(0.02, previousMid)]);
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1M', [thin(0.02, earlierMonthEnd)]);
          assert.deepEqual(
            (await rows()).map((row) => row.time),
            [earlierMonthEnd, previousMid],
          );

          await reset();
          const previousMonthEnd = Date.UTC(year, month, 0, 20);
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1M', [thin(0.02, previousMonthEnd)]);
          // A settled month is corrected outright, not merged as if it were forming.
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1M', [thin(0.018, previousMonthEnd)]);
          assert.equal((await rows())[0].high, 0.018);
        },
      );

      // FLD, 1:25 on 2026-12-23: Yahoo's answer and the lake's days are on the new price, the stored bar
      // has taken the new open and close and still reaches down to 0.15.
      const splitDays = (factor = 1): SourcedCandle[] =>
        [
          [6.25, 10.5, 5.75, 8, 90_000],
          [8, 8.25, 3.75, 4, 120_000],
        ].map(([open, high, low, close, volume], index) => ({
          time: formingWeek + index * 86_400_000 + 9.5 * 3_600_000,
          open: open! * factor,
          high: high! * factor,
          low: low! * factor,
          close: close! * factor,
          volume: volume! / factor,
          sourceProvider: 'alpaca_sip',
        }));
      const restated = () => weeklyBar(6.25, 10.5, 3.75, 4, 210_000);
      const beforeSplit = () => weeklyBar(6.25, 10.5, 0.15, 4, 5_250_000);
      const writeWeek = (bar: SourcedCandle) =>
        upsertCandlesDetailed(db, 'stocks', 'FLD', '1w', [bar]);
      const writeDays = (days: SourcedCandle[]) =>
        upsertCandlesDetailed(db, 'stocks', 'FLD', '1d', days);

      await context.test(
        "a split inside the forming week takes the old price's range with it",
        async () => {
          await reset();
          await writeWeek(beforeSplit());
          await writeDays(splitDays());
          assert.deepEqual(await writeWeek(restated()), { changed: 1, rejected: 0 });
          assert.deepEqual(await weeklyRow(), {
            open: 6.25,
            high: 10.5,
            low: 3.75,
            close: 4,
            volume: 210_000,
          });

          // The first answer after the split finds the whole stored bar on the old price.
          await reset();
          await writeWeek(weeklyBar(0.25, 0.42, 0.15, 0.16, 5_250_000));
          await writeDays(splitDays());
          assert.deepEqual(await writeWeek(restated()), { changed: 1, rejected: 0 });
          assert.deepEqual(await weeklyRow(), {
            open: 6.25,
            high: 10.5,
            low: 3.75,
            close: 4,
            volume: 210_000,
          });

          // One that lacks Tuesday: its low and its volume come from the days.
          await reset();
          await writeWeek(beforeSplit());
          await writeDays(splitDays());
          await writeWeek(weeklyBar(6.25, 10.5, 5.75, 8, 90_000));
          assert.deepEqual(await weeklyRow(), {
            open: 6.25,
            high: 10.5,
            low: 3.75,
            close: 8,
            volume: 210_000,
          });

          // GLTR, 10:1: the old price is the high one.
          await reset();
          await writeWeek(weeklyBar(16, 162.31, 14.76, 15.1, 210_000));
          await writeDays(
            splitDays().map((day) => ({ ...day, open: 16, high: 16.23, low: 14.76, close: 15 })),
          );
          await writeWeek(weeklyBar(16, 16.23, 14.76, 15.1, 210_000));
          assert.equal((await weeklyRow()).high, 16.23);
        },
      );

      await context.test(
        "a range the forming week's days bear out survives a poorer answer",
        async () => {
          await reset();
          await writeDays(splitDays());
          await writeWeek(restated());
          // Monday alone: neither Tuesday's low nor its volume.
          await writeWeek(weeklyBar(6.25, 10.5, 5.75, 8, 90_000));
          const row = await weeklyRow();
          assert.equal(row.low, 3.75);
          assert.equal(row.volume, 210_000);

          // Up to a rounding past the days it can be a session they lack.
          await writeWeek(weeklyBar(6.25, 11.4, 3.75, 11, 260_000));
          await writeWeek(weeklyBar(6.25, 9, 5.75, 8, 90_000));
          assert.equal((await weeklyRow()).high, 11.4);

          // Further past them it goes, until an answer holds that session again.
          const whole = weeklyBar(6.25, 14, 3.75, 13, 300_000);
          await writeWeek(whole);
          await writeWeek(weeklyBar(6.25, 10.5, 5.75, 8, 90_000));
          assert.equal((await weeklyRow()).high, 10.5);
          await writeWeek(whole);
          assert.equal((await weeklyRow()).high, 14);
        },
      );

      await context.test("the forming week's days bear prices out and add none", async () => {
        // The days are still on the old price, and the answer lacks Monday: only Monday's high goes.
        await reset();
        await writeDays(splitDays(1 / 25));
        await writeWeek(restated());
        await writeWeek(weeklyBar(8, 8.25, 3.75, 4, 120_000));
        assert.deepEqual(await weeklyRow(), {
          open: 8,
          high: 8.25,
          low: 3.75,
          close: 4,
          volume: 210_000,
        });

        // SBDS left its exchange, and Alpaca repeats the last price from there on days without a trade.
        await reset();
        const [monday, tuesday] = splitDays();
        await writeDays([
          { ...monday!, open: 3.61, high: 3.61, low: 3.61, close: 3.61, volume: 0 },
          { ...tuesday!, open: 1.4, high: 1.95, low: 1.13, close: 1.87, volume: 17_400 },
        ]);
        await writeWeek(weeklyBar(1.4, 3.61, 1.09, 1.26, 65_807));
        await writeWeek(weeklyBar(1.4, 1.975, 1.085, 1.87, 95_151));
        assert.equal((await weeklyRow()).high, 1.975);

        // Nor does the week before, which had not left the old price.
        await reset();
        const lastFriday = { ...splitDays(1 / 25)[1]!, time: formingWeek - 2.6 * 86_400_000 };
        await writeDays([lastFriday, ...splitDays()]);
        await writeWeek(beforeSplit());
        await writeWeek(restated());
        assert.equal((await weeklyRow()).low, 3.75);
      });

      await context.test(
        'a settled week is replaced in one write, whatever its days say',
        async () => {
          await reset();
          const settled = formingWeek - 7 * 86_400_000;
          await writeDays(splitDays().map((day) => ({ ...day, time: day.time - 7 * 86_400_000 })));
          await writeWeek({ ...beforeSplit(), time: settled });
          const corrected = weeklyBar(6.25, 10.5, 5.75, 8, 90_000, settled);
          assert.deepEqual(await writeWeek(corrected), { changed: 1, rejected: 0 });
          assert.equal((await weeklyRow()).low, 5.75);
        },
      );

      await context.test('the forming week waits for its days to leave the old price', async () => {
        await reset();
        await writeWeek(beforeSplit());
        await writeDays(splitDays(1 / 25));
        await writeWeek(restated());
        assert.equal((await weeklyRow()).low, 0.15);
        await writeDays(splitDays());
        await writeWeek(restated());
        assert.equal((await weeklyRow()).low, 3.75);

        // Without stored days nothing speaks against the range.
        await reset();
        await writeWeek(beforeSplit());
        await writeWeek(restated());
        assert.equal((await weeklyRow()).low, 0.15);
      });

      await context.test(
        'a forming week is not written again by an answer that changes nothing',
        async () => {
          await reset();
          const revision = async () =>
            (
              await db.query(
                `select revision from public.market_series_revisions where interval = '1w'`,
              )
            ).rows[0].revision;
          await writeDays(splitDays());
          // Yahoo served CAN's December like this for three weeks after its 1:25.
          await writeWeek(beforeSplit());
          const before = await revision();
          assert.deepEqual(await writeWeek(beforeSplit()), { changed: 0, rejected: 0 });
          assert.equal(await revision(), before);

          // Today's high is in Yahoo's answer alone, Tuesday's low in the days alone.
          await reset();
          await writeDays(splitDays());
          await writeWeek(weeklyBar(6.25, 14, 3.75, 13, 300_000));
          const seen = await revision();
          const today = weeklyBar(6.25, 14, 5.75, 13, 300_000);
          assert.deepEqual(await writeWeek(today), { changed: 0, rejected: 0 });
          assert.equal(await revision(), seen);
        },
      );

      await context.test('an audit repairs the forming bar of a stock nobody opens', async () => {
        const auditNow = Math.max(Date.now(), formingWeek + 3_600_000);
        for (const mode of ['tail', 'history'] as const) {
          await reset();
          await writeWeek(beforeSplit());
          await writeDays(splitDays());
          const weeklyJob: CandleAuditJob = { ...job, symbol: 'FLD', interval: '1w', mode };
          const window = planCandleAuditWindow(weeklyJob, auditNow);
          const result = await auditCandleSeries(
            db,
            weeklyJob,
            { now: auditNow, timeoutMs: 1000 },
            {
              ...defaultCandleAuditIo,
              fetch: async () => ({
                candles: [restated()],
                provider: 'yahoo',
                providers: ['yahoo'],
                degraded: false,
                coverageStart: window.start,
                coverageEnd: window.end,
              }),
              recordCoverage: undefined,
            },
          );
          assert.equal(result.status, 'healthy', mode);
          assert.equal(result.changed, 1, mode);
          assert.equal((await weeklyRow()).low, 3.75, mode);
        }
      });

      await context.test('a settled weekly period can still be corrected downward', async () => {
        await reset();
        const settled = formingWeek - 7 * 86_400_000;
        await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
          weeklyBar(657.83, 690.150024414062, 649.219970703125, 665.75, 99_577_300, settled),
        ]);
        // A withdrawn print must not become permanent once the period closes.
        const result = await upsertCandlesDetailed(db, job.venue, job.symbol, '1w', [
          weeklyBar(657.83, 688, 650, 665.75, 99_000_000, settled),
        ]);
        assert.deepEqual(result, { changed: 1, rejected: 0 });
        const row = await weeklyRow();
        assert.equal(row.high, 688);
        assert.equal(row.volume, 99_000_000);
      });

      await context.test(
        'a settled week rebuilt from SIP days replaces the Yahoo week and outranks later Yahoo rows',
        async () => {
          await reset();
          const settled = formingWeek - 7 * 86_400_000;
          // SPY's week of 2024-09-02 as Yahoo serves it: opened at the 2024-08-29 close.
          const yahoo = weeklyBar(558.35, 560.81, 539.44, 540.36, 220_583_100, settled);
          const rebuilt: SourcedCandle = {
            ...weeklyBar(560.47, 560.81, 539.44, 540.36, 220_583_115, settled),
            sourceProvider: 'alpaca_sip',
          };
          const weeks = async () =>
            (
              await db.query(
                `select time, open, volume, source_provider from public.market_candles
                  where interval = '1w' order by time`,
              )
            ).rows;
          await upsertCandlesDetailed(db, 'stocks', 'SPY', '1w', [yahoo]);
          assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'SPY', '1w', [rebuilt]), {
            changed: 1,
            rejected: 0,
          });
          // A later Yahoo response for the period (its SIP leg failed) cannot restore Yahoo's bar.
          assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'SPY', '1w', [yahoo]), {
            changed: 0,
            rejected: 1,
          });
          assert.deepEqual(await weeks(), [
            { time: settled, open: 560.47, volume: 220_583_115, source_provider: 'alpaca_sip' },
          ]);

          // A thin symbol's Yahoo week keyed at its last trade moves to the period key.
          await reset();
          await upsertCandlesDetailed(db, 'stocks', 'SPY', '1w', [
            { ...yahoo, time: settled + 2 * 86_400_000 + 16 * 3_600_000 },
          ]);
          assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'SPY', '1w', [rebuilt]), {
            changed: 1,
            rejected: 0,
          });
          assert.deepEqual(await weeks(), [
            { time: settled, open: 560.47, volume: 220_583_115, source_provider: 'alpaca_sip' },
          ]);
        },
      );

      await context.test(
        "a week rebuilt at the session open yields to Yahoo's anchor-keyed row",
        async () => {
          await reset();
          // With no anchor in Yahoo's response, the daily rebuild keys the forming week
          // at its first session open (09:30 New York). Yahoo's own row, keyed at the
          // exchange's Monday midnight, is keyed earlier and must replace it.
          const sessionOpen = formingWeek + 9.5 * 3_600_000;
          await upsertCandlesDetailed(db, 'stocks', 'VST', '1w', [
            weeklyBar(138.08, 138.33, 136.99, 137.09, 270_557, sessionOpen),
          ]);
          const result = await upsertCandlesDetailed(db, 'stocks', 'VST', '1w', [
            weeklyBar(138.08, 138.33, 135.77, 137.05, 602_549),
          ]);
          assert.equal(result.rejected, 0);
          assert.deepEqual(
            (
              await db.query(`select time from public.market_candles where interval = '1w'`)
            ).rows.map((row) => row.time),
            [formingWeek],
          );
        },
      );

      await context.test(
        "a zero-volume Yahoo restatement of a US stock's intraday row keeps its volume",
        async () => {
          await reset();
          // VST 2026-09-28: Yahoo re-served the NYSE minute fifteen minutes back with its
          // prices intact and volume 0, then restored it; SIP settles it a minute later.
          const minuteKey = Date.UTC(2026, 8, 28, 13, 31);
          const minuteBar = (volume: number, close: number, sourceProvider = 'yahoo') =>
            ({
              time: minuteKey,
              open: 137.51,
              high: 137.655,
              low: 137.27,
              close,
              volume,
              sourceProvider,
            }) as SourcedCandle;
          const minuteRow = async (interval = '1m', symbol = 'VST') =>
            (
              await db.query(
                `select close, volume, source_provider from public.market_candles
                  where symbol = $1 and interval = $2`,
                [symbol, interval],
              )
            ).rows[0];

          await upsertCandlesDetailed(db, 'stocks', 'VST', '1m', [minuteBar(9_299, 137.27)]);
          assert.deepEqual(
            await upsertCandlesDetailed(db, 'stocks', 'VST', '1m', [minuteBar(0, 137.27)]),
            { changed: 0, rejected: 0 },
            'an identical-price zero-volume restatement is not a write',
          );
          await upsertCandlesDetailed(db, 'stocks', 'VST', '1m', [minuteBar(0, 137.28)]);
          assert.deepEqual(await minuteRow(), {
            close: 137.28,
            volume: 9_299,
            source_provider: 'yahoo',
          });
          // The settled consolidated bar still replaces the whole row, volume included.
          await upsertCandlesDetailed(db, 'stocks', 'VST', '1m', [
            minuteBar(9_455, 137.27, 'alpaca_sip'),
          ]);
          assert.deepEqual(await minuteRow(), {
            close: 137.27,
            volume: 9_455,
            source_provider: 'alpaca_sip',
          });

          // The 5m bucket containing that minute dipped the same way.
          await upsertCandlesDetailed(db, 'stocks', 'VST', '5m', [
            { ...minuteBar(310_882, 137.4), time: Date.UTC(2026, 8, 28, 13, 30) },
          ]);
          await upsertCandlesDetailed(db, 'stocks', 'VST', '5m', [
            { ...minuteBar(72_921, 137.4), time: Date.UTC(2026, 8, 28, 13, 30) },
          ]);
          assert.equal((await minuteRow('5m')).volume, 310_882);

          // Daily bars and other venues keep taking the provider's latest volume.
          await upsertCandlesDetailed(db, 'stocks', 'VST', '1d', [
            { ...minuteBar(41_845, 137.3), time: Date.UTC(2026, 8, 28, 13, 30) },
          ]);
          await upsertCandlesDetailed(db, 'stocks', 'VST', '1d', [
            { ...minuteBar(9_299, 137.27), time: Date.UTC(2026, 8, 28, 13, 30) },
          ]);
          assert.equal((await minuteRow('1d')).volume, 9_299);
          await upsertCandlesDetailed(db, 'indices', '^GSPC', '1m', [minuteBar(500, 137.27)]);
          await upsertCandlesDetailed(db, 'indices', '^GSPC', '1m', [minuteBar(0, 137.28)]);
          assert.equal((await minuteRow('1m', '^GSPC')).volume, 0);
        },
      );

      await context.test(
        "the auditor accepts a stored intraday volume above Yahoo's zeroed restatement",
        async () => {
          await reset();
          // The minute fifteen minutes back is still Yahoo's (SIP has not settled it) and
          // Yahoo serves it with volume 0; the lake keeps the volume it already stored.
          const restated = candle(now - 15 * minute);
          await upsertCandlesDetailed(db, job.venue, job.symbol, job.interval, [restated]);
          const window = planCandleAuditWindow(job, now);
          const audit = (provided: SourcedCandle) =>
            auditCandleSeries(
              db,
              job,
              { now, timeoutMs: 1000 },
              {
                ...defaultCandleAuditIo,
                fetch: async () => ({
                  candles: [provided],
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: window.start,
                  coverageEnd: window.end,
                }),
                recordCoverage: undefined,
              },
            );
          const zeroed = await audit({ ...restated, volume: 0 });
          assert.equal(zeroed.status, 'healthy');
          assert.equal(zeroed.remaining, 0);
          const volume = async () =>
            (
              await db.query('select volume from public.market_candles where symbol = $1', [
                job.symbol,
              ])
            ).rows[0].volume;
          assert.equal(await volume(), 1000);

          // A price revision still lands (a live update inside the SIP delay), volume kept.
          const revised = await audit({ ...restated, close: 101, high: 102, volume: 0 });
          assert.equal(revised.status, 'healthy');
          assert.equal(revised.remaining, 0);
          assert.equal(revised.changed, 1);
          assert.deepEqual(
            (
              await db.query('select close, volume from public.market_candles where symbol = $1', [
                job.symbol,
              ])
            ).rows[0],
            { close: 101, volume: 1000 },
          );
        },
      );

      await context.test(
        'a SIP daily bad print is repaired and stays repaired when a reference is unreachable',
        async () => {
          await reset();
          // SPY 2026-02-02 as Alpaca and Yahoo served it on 2026-09-28.
          const sessionOpen = Date.parse('2026-02-02T14:30:00Z');
          const spyJob: CandleAuditJob = {
            venue: 'stocks',
            symbol: 'SPY',
            interval: '1d',
            mode: 'history',
            cursor: Date.parse('2026-02-03T00:00:00Z'),
          };
          const badPrint: SourcedCandle = {
            time: sessionOpen,
            open: 689.58,
            high: 696.93,
            low: 69.005,
            close: 695.41,
            volume: 79_286_521,
            sourceProvider: 'alpaca_sip',
          };
          await upsertCandlesDetailed(db, 'stocks', 'SPY', '1d', [badPrint]);
          const storedLow = async () =>
            (
              await db.query(
                "select low, source_provider from public.market_candles where symbol = 'SPY'",
              )
            ).rows[0];

          const stubProviders = (options: {
            yahooStatus?: number;
            yahooNoData?: boolean;
            rangeStatus?: number;
            sipClose?: number;
          }) =>
            (async (input: string | URL | Request) => {
              const url = new URL(String(input));
              const json = (body: unknown, status = 200) =>
                new Response(JSON.stringify(body), { status });
              if (url.hostname === 'api.alpaca.markets') {
                return json([{ date: '2026-02-02', open: '09:30', close: '16:00' }]);
              }
              if (url.hostname === 'query2.finance.yahoo.com') {
                if (options.yahooStatus) return json({}, options.yahooStatus);
                if (options.yahooNoData) {
                  return json(
                    {
                      chart: {
                        result: null,
                        error: {
                          code: 'Not Found',
                          description: 'No data found, symbol may be delisted',
                        },
                      },
                    },
                    404,
                  );
                }
                return json({
                  chart: {
                    result: [
                      {
                        timestamp: [sessionOpen / 1000],
                        indicators: {
                          quote: [
                            {
                              open: [689.58],
                              high: [696.93],
                              low: [689.42],
                              close: [695.41],
                              volume: [79_286_500],
                            },
                          ],
                        },
                      },
                    ],
                    error: null,
                  },
                });
              }
              if (url.searchParams.get('timeframe') === '30Min') {
                if (options.rangeStatus) return json({}, options.rangeStatus);
                return json({
                  bars: [
                    { t: '2026-02-02T14:30:00Z', o: 689.58, h: 693.84, l: 689.425, c: 692.7, v: 1 },
                    { t: '2026-02-02T17:30:00Z', o: 696.2, h: 696.93, l: 696.05, c: 696.4, v: 1 },
                  ],
                  next_page_token: null,
                });
              }
              return json({
                bars: [
                  {
                    t: '2026-02-02T05:00:00Z',
                    o: 689.58,
                    h: 696.93,
                    l: 69.005,
                    c: options.sipClose ?? 695.41,
                    v: 79_286_521,
                  },
                ],
                next_page_token: null,
              });
            }) as typeof fetch;

          const originalFetch = globalThis.fetch;
          const originalKey = process.env.ALPACA_API_KEY;
          const originalSecret = process.env.ALPACA_SECRET_KEY;
          process.env.ALPACA_API_KEY = 'test-key';
          process.env.ALPACA_SECRET_KEY = 'test-secret';
          const audit = (stub: Parameters<typeof stubProviders>[0]) => {
            globalThis.fetch = stubProviders(stub);
            return auditCandleSeries(db, spyJob, { now, timeoutMs: 5_000 });
          };
          try {
            const repaired = await audit({});
            assert.equal(repaired.status, 'repaired');
            assert.equal(repaired.changed, 1);
            assert.deepEqual(repaired.details.sipDailyDisputes, {
              refuted: 1,
              confirmed: 0,
              unverifiable: 0,
              withheld: 0,
              samples: [
                {
                  time: sessionOpen,
                  side: 'low',
                  sip: 69.005,
                  yahoo: 689.42,
                  intraday: 689.425,
                  verdict: 'refuted',
                },
              ],
            });
            assert.deepEqual(await storedLow(), { low: 689.425, source_provider: 'alpaca_sip' });

            // Yahoo down: SIP's bar comes back unchecked (degraded). The upsert keeps the
            // clamped row, so the audit reads unresolved and retries rather than restoring 69.005.
            const yahooDown = await audit({ yahooStatus: 503 });
            assert.equal(yahooDown.status, 'unresolved');
            assert.equal(yahooDown.details.providerDegraded, true);
            assert.deepEqual(await storedLow(), { low: 689.425, source_provider: 'alpaca_sip' });

            // Yahoo answers without the session: no claim, not degraded. The unchecked bar only
            // widens the stored one, so the stored row holds it and the audit is healthy.
            const yahooMissing = await audit({ yahooNoData: true });
            assert.equal(yahooMissing.status, 'healthy');
            assert.equal(yahooMissing.changed, 0);
            assert.deepEqual(await storedLow(), { low: 689.425, source_provider: 'alpaca_sip' });

            // The intraday check fails for a restated close (a new price basis, so no cached
            // verdict): Yahoo's row stands for the session and cannot replace the stored SIP row.
            const rangeDown = await audit({ rangeStatus: 503, sipClose: 695.42 });
            assert.equal(rangeDown.status, 'unresolved');
            assert.equal(rangeDown.details.providerDegraded, true);
            assert.deepEqual(await storedLow(), { low: 689.425, source_provider: 'alpaca_sip' });

            // Healthy again: the repaired row matches the provider, so nothing changes.
            const healthy = await audit({});
            assert.equal(healthy.status, 'healthy');
            assert.equal(healthy.changed, 0);
          } finally {
            globalThis.fetch = originalFetch;
            if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
            else process.env.ALPACA_API_KEY = originalKey;
            if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
            else process.env.ALPACA_SECRET_KEY = originalSecret;
          }
        },
      );

      await context.test(
        'right prices one provider contradicts stay: a spin-off SIP invented, a split Yahoo did',
        async () => {
          await reset();
          type Bar = [open: number, high: number, low: number, close: number, volume: number];
          // New York is an hour nearer to UTC in October than in December.
          const inNewYork = (date: string, hour: number, minute: number) =>
            Date.parse(`${date}T00:00:00Z`) +
            (hour + (date.slice(5, 7) === '10' ? 4 : 5)) * 3_600_000 +
            minute * 60_000;
          const at = (date: string) => inNewYork(date, 9, 30);
          const weekOf = (date: string) => inNewYork(date, 0, 0);
          const row = (time: number, bar: Bar, sourceProvider: SourcedCandle['sourceProvider']) => {
            const [open, high, low, close, volume] = bar;
            return { time, open, high, low, close, volume, sourceProvider };
          };
          const times = ([open, high, low, close, volume]: Bar, factor: number): Bar => [
            open * factor,
            high * factor,
            low * factor,
            close * factor,
            volume,
          ];
          // Date, the right bar, and the factor each provider serves it at; null where it has none.
          type Session = [date: string, bar: Bar, sip: number | null, yahoo: number];
          // SKYD fell from 9.27 to 7.6 on 2026-10-14. Alpaca lowered the days before by that fall.
          const skyd: Session[] = [
            ['2026-10-05', [9.4, 9.6, 9.3, 9.5, 1000], 0.762685, 1],
            ['2026-10-07', [9.05, 9.1, 9, 9.02, 1000], 0.762685, 1],
            ['2026-10-09', [9.35, 9.62, 9.13, 9.16, 1000], 0.762685, 1],
            ['2026-10-12', [9.13, 9.29, 8.77, 9.16, 1000], 0.762685, 1],
            ['2026-10-13', [9.15, 9.4, 8.97, 9.27, 1000], 0.762685, 1],
            ['2026-10-14', [7.6, 7.98, 6.63, 7.06, 1000], 1, 1],
            ['2026-10-16', [7.14, 7.5, 6.8, 6.91, 1000], 1, 1],
            ['2026-10-19', [6.89, 6.96, 6.61, 6.8, 1000], 1, 1],
          ];
          // BFLR, which SIP serves from 2021-12-28 on. Yahoo multiplied its prices for a split of
          // 2026-12-18 that did not happen, after the stock had left its exchange.
          const bflr: Session[] = [
            ['2021-12-20', [6.4, 6.6, 6.3, 6.45, 1000], null, 100],
            ['2021-12-21', [6.48, 6.7, 6.4, 6.6, 1000], null, 100],
            ['2021-12-23', [6.54, 6.8, 6.4, 6.71, 1000], null, 100],
            ['2021-12-27', [6.97, 8.2, 6.9, 8.1, 1000], null, 100],
            ['2021-12-28', [8.8, 8.9, 7.9, 8, 1000], 1, 100],
            ['2021-12-30', [7.8, 7.9, 7, 7.1, 1000], 1, 100],
            ['2022-01-03', [7.1, 7.2, 6.4, 6.5, 1000], 1, 100],
            ['2026-12-03', [0.0166, 0.0189, 0.0131, 0.0144, 1000], 1, 100],
            ['2026-12-04', [0.015, 0.0156, 0.0126, 0.0135, 1000], 1, 100],
            ['2026-12-07', [0.011, 0.0115, 0.0065, 0.0067, 1000], 1, 100],
            ['2026-12-18', [0.005, 0.005, 0.004, 0.004, 1000], null, 1],
            ['2026-12-21', [0.004, 0.004, 0.004, 0.004, 1000], null, 1],
          ];
          interface Stock {
            sessions: Session[];
            split?: [date: string, numerator: number, denominator: number];
            weeks?: [string, Bar, number][];
          }
          const contested: Record<string, Stock> = {
            SKYD: {
              sessions: skyd,
              weeks: [
                ['2026-10-05', [9.4, 9.62, 9, 9.16, 3000], 1],
                ['2026-10-12', [9.13, 9.4, 6.63, 6.91, 4000], 1],
                ['2026-10-19', [6.89, 6.96, 6.61, 6.8, 1000], 1],
              ],
            },
            BFLR: {
              sessions: bflr,
              split: ['2026-12-18', 1, 100],
              weeks: [
                ['2021-12-13', [6.1, 6.5, 6, 6.4, 3000], 100],
                ['2021-12-20', [6.4, 6.8, 6.3, 6.71, 3000], 100],
                ['2021-12-27', [6.97, 8.9, 6.9, 7.1, 3000], 100],
                ['2022-01-03', [7.1, 7.2, 6.4, 6.5, 1000], 100],
              ],
            },
          };
          // The same split, had it happened: Yahoo's prices run on past its day.
          const acch: Stock = {
            sessions: bflr.map(([date, bar]) => [date, bar, null, 100]),
            split: ['2026-12-18', 1, 100],
          };
          const stocks: Record<string, Stock> = { ...contested, ACCH: acch };
          const stubFetch = (async (input: string | URL | Request) => {
            const url = new URL(String(input));
            const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
            const names = url.pathname.split('/');
            const stock = stocks[names.at(-1)!] ?? stocks[names.at(-2)!];
            const { sessions = [], weeks = [], split } = stock ?? {};
            if (url.hostname === 'api.alpaca.markets') {
              const dates = [...skyd, ...bflr].map(([date]) => date).sort();
              return json(dates.map((date) => ({ date, open: '09:30', close: '16:00' })));
            }
            if (url.hostname === 'data.alpaca.markets') {
              const [start, end] = ['start', 'end'].map((name) =>
                Date.parse(url.searchParams.get(name)!),
              );
              const bars = sessions.flatMap(([date, bar, sip]) => {
                const time = `${date}T05:00:00Z`;
                if (sip === null || Date.parse(time) < start! || Date.parse(time) > end!) return [];
                const [o, h, l, c, v] = times(bar, sip);
                return [{ t: time, o, h, l, c, v }];
              });
              return json({ bars, next_page_token: null });
            }
            const [from, to] = ['period1', 'period2'].map(
              (name) => Number(url.searchParams.get(name)) * 1000,
            );
            const rows = (
              url.searchParams.get('interval') === '1wk'
                ? weeks.map(([date, bar, yahoo]) => ({
                    time: weekOf(date),
                    bar: times(bar, yahoo),
                  }))
                : sessions.map(([date, bar, , yahoo]) => ({
                    time: at(date),
                    bar: times(bar, yahoo),
                  }))
            ).filter(({ time }) => time >= from! && time <= to!);
            const column = (index: number) => rows.map(({ bar }) => bar[index]);
            const [date, numerator, denominator] = split ?? [];
            const splits = date
              ? { [date]: { date: at(date) / 1000, numerator, denominator } }
              : {};
            return json({
              chart: {
                result: [
                  {
                    meta: { exchangeTimezoneName: 'America/New_York' },
                    events: { splits },
                    timestamp: rows.map(({ time }) => time / 1000),
                    indicators: {
                      quote: [
                        {
                          open: column(0),
                          high: column(1),
                          low: column(2),
                          close: column(3),
                          volume: column(4),
                        },
                      ],
                    },
                  },
                ],
                error: null,
              },
            });
          }) as typeof fetch;
          const stored = async (symbol: string) =>
            (
              await db.query(
                `select interval, time, open, high, low, close, source_provider
                   from public.market_candles where symbol = $1 order by interval, time`,
                [symbol],
              )
            ).rows;
          const now = Date.parse('2026-12-22T12:00:00Z');
          const original = {
            fetch: globalThis.fetch,
            now: Date.now,
            key: process.env.ALPACA_API_KEY,
            secret: process.env.ALPACA_SECRET_KEY,
          };
          globalThis.fetch = stubFetch;
          Date.now = () => now;
          process.env.ALPACA_API_KEY = 'test-key';
          process.env.ALPACA_SECRET_KEY = 'test-secret';
          try {
            for (const [symbol, { sessions, weeks = [] }] of Object.entries(contested)) {
              const providerOf = (sip: number | null) => (sip === null ? 'yahoo' : 'alpaca_sip');
              await upsertCandlesDetailed(
                db,
                'stocks',
                symbol,
                '1d',
                sessions.map(([date, bar, sip]) => row(at(date), bar, providerOf(sip))),
              );
              await upsertCandlesDetailed(
                db,
                'stocks',
                symbol,
                '1w',
                weeks.map(([date, bar]) =>
                  row(weekOf(date), bar, date < '2021-12-28' ? 'yahoo' : 'alpaca_sip'),
                ),
              );
              const right = await stored(symbol);
              // Both windows a walk has these days in, then the weeks.
              const cursors = symbol === 'SKYD' ? [null] : [null, at('2022-01-10')];
              for (const interval of ['1d', '1w'] as const) {
                for (const cursor of cursors) {
                  const walked = await auditCandleSeries(
                    db,
                    { venue: 'stocks', symbol, interval, mode: 'history', cursor },
                    { now, timeoutMs: 5_000 },
                  );
                  const step = `${symbol} ${interval} ${String(cursor)}`;
                  assert.equal(walked.status, 'healthy', step);
                  assert.equal(walked.changed, 0, step);
                }
              }
              assert.deepEqual(await stored(symbol), right);
              // The stored-basis probe reports the dispute, and asks for no walk.
              for (const [date] of sessions.slice(0, 4)) {
                const { job, options } = stockDailySessionAudit(symbol, at(date));
                const outcome = await auditCandleSeries(db, job, {
                  now,
                  timeoutMs: 5_000,
                  ...options,
                });
                const sample = readBasisSample(at(date), outcome);
                assert.equal(sample.verdict, 'disputed', `${symbol} ${date}`);
              }
            }
            // ACCH's older days follow the split, beside a dropped one that keeps the old price.
            const dropped = row(at('2021-12-31'), [7.1, 7.2, 7, 7.1, 1000], 'yahoo');
            await upsertCandlesDetailed(db, 'stocks', 'ACCH', '1d', [
              ...acch.sessions.map(([date, bar]) => row(at(date), bar, 'yahoo')),
              dropped,
            ]);
            for (const cursor of [null, at('2022-01-10')]) {
              const walked = await auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'ACCH', interval: '1d', mode: 'history', cursor },
                { now, timeoutMs: 5_000 },
              );
              assert.equal(walked.status, 'repaired', `ACCH ${String(cursor)}`);
            }
            const closes = (await stored('ACCH')).map((day) => [
              Number(day.time),
              Number(day.close),
            ]);
            assert.deepEqual(
              closes,
              [
                ...acch.sessions.map(([date, bar]) => [at(date), times(bar, 100)[3]]),
                [dropped.time, dropped.close],
              ].sort(([left = 0], [right = 0]) => left - right),
            );
          } finally {
            globalThis.fetch = original.fetch;
            Date.now = original.now;
            if (original.key === undefined) delete process.env.ALPACA_API_KEY;
            else process.env.ALPACA_API_KEY = original.key;
            if (original.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
            else process.env.ALPACA_SECRET_KEY = original.secret;
          }
        },
      );

      await context.test(
        'days only Yahoo has beside SIP days follow a split that happened',
        async () => {
          // FLD, 1:25 on 2026-12-23. SIP serves it from 2024-08-02 on.
          const sessions: SessionRow[] = [
            ['2024-07-29', 275, null, 274.125, 0, 676],
            ['2024-07-30', 274.25, null, 274.125, 0, 264],
            ['2024-07-31', 274.25, null, 273.65, 0, 520],
            ['2024-08-01', 274.75, null, 274, 0, 792],
            ['2024-08-02', 275, 274.73, 274.725, 279, 280],
            ['2024-08-05', 267.5, 274.61, 274.625, 887, 888],
            ['2024-08-06', 273.25, 274.5, 274.5, 380, 380],
            // Yahoo repeats the last price on a day without a trade.
            ['2024-08-07', 274.5, null, 274.5, 0, 0],
            ['2024-08-08', 275, 273.75, 273.75, 396, 396],
            ['2026-12-22', 6.5, 6.375, 6.375, 1_000, 1_000],
            ['2026-12-23', 5.75, 4.35, 4.35, 8_000, 8_000],
          ];
          const store = (factor: number) =>
            upsertCandlesDetailed(
              db,
              'stocks',
              'FLD',
              '1d',
              sessions.flatMap(
                ([date, open, sip, yahoo, sipVolume, yahooVolume]): SourcedCandle[] => {
                  if (sip !== null) {
                    const bar = dailyBar(date, open, sip, sipVolume);
                    return [{ ...bar, sourceProvider: 'alpaca_sip' }];
                  }
                  if (yahooVolume === 0) return [];
                  const bar = dailyBar(date, open / factor, yahoo! / factor, yahooVolume);
                  // The oldest one has no known source, as 128 days of GPUS.
                  return [{ ...bar, sourceProvider: date === '2024-07-29' ? 'legacy' : 'yahoo' }];
                },
              ),
            );
          const closes = async () =>
            (await stored()).map((day) => [
              new Date(day.time).toISOString().slice(0, 10),
              day.close,
            ]);
          const walk = async (scenario: Partial<Parameters<typeof withProviders>[0]> = {}) => {
            let result: CandleAuditResult | undefined;
            await withProviders(
              { now: '2026-12-24T12:00:00Z', sessions, ...scenario },
              async () => {
                result = await auditCandleSeries(
                  db,
                  {
                    venue: 'stocks',
                    symbol: 'FLD',
                    interval: '1d',
                    mode: 'history',
                    cursor: Date.parse('2024-09-25T00:00:00Z'),
                  },
                  { now: Date.now(), timeoutMs: 5_000 },
                );
              },
            );
            return result!;
          };
          const right = sessions.flatMap(([date, , sip, yahoo, , yahooVolume]) =>
            yahooVolume === 0 ? [] : [[date, sip ?? yahoo]],
          );

          await reset();
          await store(25);
          const repaired = await walk();
          assert.equal(repaired.status, 'repaired');
          assert.equal(repaired.changed, 4);
          assert.equal(repaired.details.yahooOnlyDays, 4);
          assert.deepEqual(await closes(), right);
          assert.equal((await walk()).status, 'healthy');

          // Had the split not happened, Yahoo's older prices would not hold, and nothing is compared.
          await reset();
          await store(1);
          const invented = await walk({
            splits: { '2026-12-23': [1, 25] },
            sessions: sessions.map(([date, open, sip, yahoo, ...volumes]): SessionRow => {
              const factor = date < '2026-12-23' ? 25 : 1;
              return [date, sip === null ? open * factor : open, sip, yahoo! * factor, ...volumes];
            }),
          });
          assert.equal(invented.status, 'healthy');
          assert.equal(invented.details.yahooOnlyDays, undefined);
          assert.deepEqual(await closes(), right);

          // One Yahoo invents before SIP's first day: its prices step there, and only the day after the step
          // is compared. The real split since then, which Yahoo lists as well, changes nothing about it.
          for (const real of [{}, { '2026-12-23': [1, 25] }] as Record<
            string,
            [number, number]
          >[]) {
            const early = await walk({
              splits: { '2024-08-01': [1, 25], ...real },
              sessions: sessions.map((row): SessionRow => {
                const [date, open, , yahoo, ...volumes] = row;
                return date < '2024-08-01' ? [date, open * 25, null, yahoo! * 25, ...volumes] : row;
              }),
            });
            assert.equal(early.status, 'healthy');
            assert.equal(early.details.yahooOnlyDays, 1);
            assert.deepEqual(await closes(), right);
          }
        },
      );

      await context.test(
        'a history walk goes on past a day whose stored SIP row SIP no longer serves',
        async () => {
          // FLD, 1:25 on 2026-12-23. For days up to today SIP answers from 2025-02-19 on. Asked for
          // 2024-10-14 alone it had served that day, a share off Yahoo's, and the lake keeps its row.
          const sessions: SessionRow[] = [
            ['2024-07-31', 274.25, null, 273.65, 0, 520],
            ['2024-08-01', 274.75, null, 274, 0, 792],
            ['2024-08-02', 275, 274.73, 274.725, 279, 280],
            ['2024-10-11', 271.75, null, 270.5, 0, 512],
            ['2024-10-14', 271.75, null, 271, 0, 424],
            ['2024-10-15', 271.25, null, 271.125, 0, 300],
            ['2025-02-19', 258.75, 272.5, 272.5, 31_725, 31_824],
            ['2026-12-23', 5.75, 4.35, 4.35, 8_000, 8_000],
          ];
          const store = async (keptFactor: number) => {
            await reset();
            await upsertCandlesDetailed(
              db,
              'stocks',
              'FLD',
              '1d',
              sessions.map(([date, open, sip, yahoo, sipVolume, yahooVolume]): SourcedCandle => {
                if (sip !== null) {
                  return { ...dailyBar(date, open, sip, sipVolume), sourceProvider: 'alpaca_sip' };
                }
                if (date === '2024-10-14') {
                  const kept = dailyBar(date, open / keptFactor, yahoo! / keptFactor, 423);
                  return { ...kept, sourceProvider: 'alpaca_sip' };
                }
                const factor = date < '2024-08-02' ? 25 : 1;
                const bar = dailyBar(date, open / factor, yahoo! / factor, yahooVolume);
                return { ...bar, sourceProvider: 'yahoo' };
              }),
            );
          };
          const audit = async (cursor: number | null): Promise<CandleAuditResult> => {
            let result: CandleAuditResult | undefined;
            await withProviders({ now: '2026-12-24T12:00:00Z', sessions }, async () => {
              result = await auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'FLD', interval: '1d', mode: 'history', cursor },
                { now: Date.now(), timeoutMs: 5_000 },
              );
            });
            return result!;
          };
          const rows = async () =>
            (
              await db.query(
                `select time, close, volume from public.market_candles
                  where symbol = 'FLD' and interval = '1d' order by time`,
              )
            ).rows.map(({ time, close, volume }) => [
              new Date(time).toISOString().slice(0, 10),
              close,
              volume,
            ]);

          await store(1);
          const first = await audit(null);
          assert.equal(first.status, 'healthy');
          assert.equal(first.changed, 0);
          assert.equal(first.details.keptSipBars, 1);
          const second = await audit(first.nextCursor);
          assert.equal(second.status, 'repaired');
          assert.equal(second.changed, 2);
          assert.deepEqual(
            await rows(),
            sessions.map(([date, , sip, yahoo, sipVolume, yahooVolume]) => [
              date,
              sip ?? yahoo,
              date === '2024-10-14' ? 423 : sip === null ? yahooVolume : sipVolume,
            ]),
          );

          // LAB: the row SIP no longer serves is still on the price from before the split.
          await store(25);
          const left = await rows();
          const blocked = await audit(null);
          assert.equal(blocked.status, 'unresolved');
          assert.equal(blocked.nextCursor, null);
          assert.equal(blocked.details.keptSipBars, undefined);
          assert.deepEqual(blocked.details.unresolvedTimes, [openOf('2024-10-14')]);
          assert.deepEqual(await rows(), left);
        },
      );

      await context.test(
        "a daily and a weekly series on a basis SIP invented are rewritten from Yahoo's rows",
        async () => {
          await reset();
          // FGL as Alpaca and Yahoo served it on 2026-12-22: SIP's rows before 2026-11-30 are ten
          // times too high. Date, SIP's bar, Yahoo's bar.
          type Bar = [open: number, high: number, low: number, close: number, volume: number];
          const sessions: [string, Bar, Bar][] = [
            ['2026-11-23', [4.8, 4.966, 4.301, 4.401, 10097], [0.48, 0.497, 0.43, 0.44, 97300]],
            [
              '2026-11-24',
              [6.604, 7.471, 5.733, 6.3, 10374148],
              [0.66, 0.747, 0.573, 0.63, 103741400],
            ],
            ['2026-11-25', [6.218, 6.999, 6.023, 6.999, 154926], [0.622, 0.7, 0.602, 0.7, 1549300]],
            ['2026-11-27', [6.506, 6.8, 6.5, 6.799, 27305], [0.651, 0.68, 0.65, 0.68, 273100]],
            [
              '2026-11-30',
              [0.6762, 0.6777, 0.5, 0.5401, 253029],
              [0.676, 0.678, 0.5, 0.54, 248300],
            ],
            [
              '2026-12-01',
              [0.5374, 0.5481, 0.5, 0.5481, 140017],
              [0.537, 0.548, 0.5, 0.548, 138000],
            ],
            [
              '2026-12-02',
              [0.5294, 0.5498, 0.5113, 0.5255, 3442399],
              [0.529, 0.55, 0.511, 0.526, 3442400],
            ],
          ];
          const weeks: [string, Bar][] = [
            ['2026-11-23T05:00:00Z', [0.48, 0.747, 0.43, 0.68, 105661100]],
            ['2026-11-30T05:00:00Z', [0.676, 2.16, 0.5, 1.93, 192085000]],
          ];
          const at = (date: string) => Date.parse(`${date}T14:30:00Z`);
          const row = (time: number, bar: Bar, sourceProvider: SourcedCandle['sourceProvider']) => {
            const [open, high, low, close, volume] = bar;
            return { time, open, high, low, close, volume, sourceProvider };
          };
          // What SIP is stubbed to serve; `isCorrected` is Alpaca after it withdraws the split.
          let isCorrected = false;
          const corrected = ([open, high, low, close, volume]: Bar): Bar => [
            open / 10,
            high / 10,
            low / 10,
            close / 10,
            volume * 10,
          ];
          const sipBar = (date: string, bar: Bar): Bar =>
            isCorrected && date < '2026-11-30' ? corrected(bar) : bar;
          const stubFetch = (async (input: string | URL | Request) => {
            const url = new URL(String(input));
            const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
            if (url.hostname === 'api.alpaca.markets') {
              return json(sessions.map(([date]) => ({ date, open: '09:30', close: '16:00' })));
            }
            if (url.hostname === 'data.alpaca.markets') {
              return json({
                bars: sessions.map(([date, sip]) => {
                  const [o, h, l, c, v] = sipBar(date, sip);
                  return { t: `${date}T05:00:00Z`, o, h, l, c, v };
                }),
                next_page_token: null,
              });
            }
            const rows: [number, Bar][] =
              url.searchParams.get('interval') === '1wk'
                ? weeks.map(([time, bar]) => [Date.parse(time), bar])
                : sessions.map(([date, , yahoo]) => [at(date), yahoo]);
            const column = (index: number) => rows.map(([, bar]) => bar[index]);
            return json({
              chart: {
                result: [
                  {
                    meta: { exchangeTimezoneName: 'America/New_York' },
                    timestamp: rows.map(([time]) => time / 1000),
                    indicators: {
                      quote: [
                        {
                          open: column(0),
                          high: column(1),
                          low: column(2),
                          close: column(3),
                          volume: column(4),
                        },
                      ],
                    },
                  },
                ],
                error: null,
              },
            });
          }) as typeof fetch;
          const rowsOf = async (symbol: string, interval: string) =>
            (
              await db.query(
                `select time, open, high, low, close, volume, source_provider as "sourceProvider"
                   from public.market_candles where symbol = $1 and interval = $2 order by time`,
                [symbol, interval],
              )
            ).rows;
          const sipRows = sessions.map(([date, sip]) => row(at(date), sip, 'alpaca_sip'));
          const trustedRows = sessions.map(([date, sip, yahoo]) =>
            date < '2026-11-30' ? row(at(date), yahoo, 'yahoo') : row(at(date), sip, 'alpaca_sip'),
          );
          const auditedAt = Date.parse('2026-12-08T12:00:00Z');
          const original = {
            fetch: globalThis.fetch,
            now: Date.now,
            key: process.env.ALPACA_API_KEY,
            secret: process.env.ALPACA_SECRET_KEY,
          };
          globalThis.fetch = stubFetch;
          Date.now = () => auditedAt;
          process.env.ALPACA_API_KEY = 'test-key';
          process.env.ALPACA_SECRET_KEY = 'test-secret';
          const audit = (symbol: string, interval: '1d' | '1w', cursor: number | null = null) =>
            auditCandleSeries(
              db,
              { venue: 'stocks', symbol, interval, mode: 'history', cursor },
              { now: auditedAt, timeoutMs: 5_000 },
            );
          try {
            // The lake holds SIP's false prices, as the repair of 2026-12-22 left them.
            await upsertCandlesDetailed(db, 'stocks', 'FGL', '1d', sipRows);
            const repaired = await audit('FGL', '1d');
            assert.equal(repaired.status, 'repaired');
            assert.deepEqual(repaired.details.sipBasis, { refused: 4, unproven: 0 });
            assert.equal(repaired.remaining, 0);
            assert.deepEqual(await rowsOf('FGL', '1d'), trustedRows);
            const again = await audit('FGL', '1d');
            assert.equal(again.status, 'healthy');
            assert.equal(again.changed, 0);

            // A fetch made while Yahoo was unreadable, through any writer: SIP's prices are unproven
            // and do not undo the repair, nor fill a gap in it.
            const unproven = sipRows.map((sip) => ({ ...sip, isUnproven: true as const }));
            const refusedTimes = sipRows.slice(0, 4).map((sip) => sip.time);
            assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'FGL', '1d', unproven), {
              changed: 0,
              rejected: 4,
              heldBackTimes: new Set(refusedTimes),
            });
            assert.deepEqual(await rowsOf('FGL', '1d'), trustedRows);
            await db.query(
              "delete from public.market_candles where symbol = 'FGL' and interval = '1d' and time = $1",
              [at('2026-11-24')],
            );
            assert.equal(
              (await upsertCandlesDetailed(db, 'stocks', 'FGL', '1d', unproven)).changed,
              0,
            );
            assert.equal((await audit('FGL', '1d')).status, 'repaired');
            assert.deepEqual(await rowsOf('FGL', '1d'), trustedRows);

            // A settled week built from SIP's false days gives way to one built from Yahoo's days.
            const week = Date.parse(weeks[0]![0]);
            await upsertCandlesDetailed(db, 'stocks', 'FGL', '1w', [
              row(week, [4.8, 7.471, 4.301, 6.799, 10566476], 'alpaca_sip'),
            ]);
            assert.equal((await audit('FGL', '1w')).status, 'repaired');
            const storedWeeks = await rowsOf('FGL', '1w');
            const [first, , , last] = trustedRows;
            assert.deepEqual(storedWeeks[0], {
              time: week,
              open: first!.open,
              high: Math.max(...trustedRows.slice(0, 4).map((day) => day.high)),
              low: Math.min(...trustedRows.slice(0, 4).map((day) => day.low)),
              close: last!.close,
              volume: trustedRows.slice(0, 4).reduce((sum, day) => sum + day.volume, 0),
              sourceProvider: 'alpaca_sip',
            });
            assert.equal(storedWeeks[1].sourceProvider, 'alpaca_sip');
            assert.equal(storedWeeks[1].close, 0.5255);
            // One week is one row: an unproven one under another key does not replace it either.
            await upsertCandlesDetailed(db, 'stocks', 'FGL', '1w', [
              {
                ...row(week + 86_400_000, [4.8, 7.471, 4.301, 6.799, 10566476], 'alpaca_sip'),
                isUnproven: true,
              },
            ]);
            assert.deepEqual(await rowsOf('FGL', '1w'), storedWeeks);

            // A split both providers would restate, of a stock Yahoo does not hold: the stored days
            // from before it jump to its first session, and Alpaca's unproven ones replace them.
            const beforeSplit = sipRows.map((sip, index) =>
              index < 4
                ? row(
                    sip.time,
                    corrected([sip.open, sip.high, sip.low, sip.close, sip.volume]),
                    'alpaca_sip',
                  )
                : sip,
            );
            const factor = 25;
            const restated = beforeSplit.map((sip) => ({
              ...sip,
              open: sip.open * factor,
              high: sip.high * factor,
              low: sip.low * factor,
              close: sip.close * factor,
              isUnproven: true as const,
            }));
            const later = ['2026-12-03', '2026-12-04'].map((date) => ({
              ...restated.at(-1)!,
              time: at(date),
            }));
            await upsertCandlesDetailed(db, 'stocks', 'QUIET', '1d', beforeSplit);
            for (const batch of [restated, [...restated, later[0]!]]) {
              const waiting = await upsertCandlesDetailed(db, 'stocks', 'QUIET', '1d', batch);
              assert.equal(waiting.changed, 0, 'Alpaca restates the evening before a split');
            }
            await upsertCandlesDetailed(db, 'stocks', 'QUIET', '1d', [...restated, ...later]);
            assert.deepEqual(
              await rowsOf('QUIET', '1d'),
              [...restated, ...later].map(({ isUnproven: _isUnproven, ...sip }) => sip),
            );

            // A lake that was right before the false split stays as it is.
            const rightRows = sessions.map(([date, sip]) =>
              row(at(date), date < '2026-11-30' ? corrected(sip) : sip, 'alpaca_sip'),
            );
            await upsertCandlesDetailed(db, 'stocks', 'RIGHT', '1d', rightRows);
            const untouched = await audit('RIGHT', '1d');
            assert.equal(untouched.status, 'healthy');
            assert.equal(untouched.changed, 0);
            assert.deepEqual(await rowsOf('RIGHT', '1d'), rightRows);

            // Alpaca withdraws the split: its rows agree with Yahoo's and take over again.
            isCorrected = true;
            assert.equal((await audit('FGL', '1d')).status, 'repaired');
            assert.deepEqual(await rowsOf('FGL', '1d'), rightRows);

            // A writer moved the series after the fetch: nothing is deleted.
            const fenced = await persistAuditedCandles(
              db,
              { venue: 'stocks', symbol: 'FGL', interval: '1d', mode: 'history', cursor: null },
              {
                start: at('2026-11-23'),
                end: at('2026-12-02'),
                nextCursor: null,
                retentionStart: 1,
              },
              trustedRows,
              '0',
              undefined,
              [at('2026-11-23')],
            );
            assert.deepEqual(fenced, { status: 'concurrent-change', conflict: 'revision' });
            assert.deepEqual(await rowsOf('FGL', '1d'), rightRows);

            // A rise from 10 to 95 under refused days. Yahoo's rows for them go in first: beside
            // the refused ones, SIP's unproven older days, ten times too high, would seem right.
            const closes = [10, 10.1, 10, 12, 30, 60, 95, 100, 101, 100];
            const rise = closes.map((close, index): SourcedCandle => {
              const open = closes[index - 1] ?? close;
              const bar: Bar = [open, Math.max(open, close), Math.min(open, close), close, 1000];
              return row(at(`2026-08-${String(index + 10)}`), bar, 'alpaca_sip');
            });
            const tenfold = rise.map((day) => ({
              ...day,
              ...{
                open: day.open * 10,
                high: day.high * 10,
                low: day.low * 10,
                close: day.close * 10,
              },
            }));
            const refused = rise.slice(3, 7);
            await upsertCandlesDetailed(db, 'stocks', 'RISE', '1d', [
              ...rise.slice(0, 3),
              ...tenfold.slice(3, 7),
              ...rise.slice(7),
            ]);
            const riseJob: CandleAuditJob = {
              venue: 'stocks',
              symbol: 'RISE',
              interval: '1d',
              mode: 'history',
              cursor: null,
            };
            const saved = await persistAuditedCandles(
              db,
              riseJob,
              { start: rise[0]!.time, end: rise[9]!.time, nextCursor: null, retentionStart: 1 },
              [
                ...tenfold.slice(0, 3).map((day) => ({ ...day, isUnproven: true as const })),
                ...refused.map((day) => ({ ...day, sourceProvider: 'yahoo' as const })),
                ...rise.slice(7),
              ],
              await captureCandleAuditRevision(db, riseJob),
              undefined,
              refused.map(({ time }) => time),
            );
            assert.equal(saved.status, 'saved');
            assert.deepEqual(
              (await rowsOf('RISE', '1d')).map((day) => day.close),
              closes,
            );
          } finally {
            globalThis.fetch = original.fetch;
            Date.now = original.now;
            if (original.key === undefined) delete process.env.ALPACA_API_KEY;
            else process.env.ALPACA_API_KEY = original.key;
            if (original.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
            else process.env.ALPACA_SECRET_KEY = original.secret;
          }
        },
      );
      await context.test(
        'stored SIP days and weeks a split left behind move where SIP no longer serves them',
        async () => {
          type Split = [numerator: number, denominator: number];
          type Scenario = Partial<Parameters<typeof withProviders>[0]>;
          // LAB as Yahoo served it on 2026-12-26: 1:35 on 2026-11-30, and no price after 2026-11-18. SIP
          // has the ticker from 2022-04-06 on. Its three days across the split are made up.
          const yahooDays = JSON.parse(
            await readFile(
              new URL(
                '../../market-data/tests/fixtures/yahoo-lab-daily-2026-12-26.json',
                import.meta.url,
              ),
              'utf8',
            ),
          ) as [date: string, open: number, close: number, volume: number][];
          const isUnserved = (date: string) => date < '2022-04-06';
          const lab: SessionRow[] = [
            ...yahooDays.map(
              ([date, open, close, volume]): SessionRow =>
                isUnserved(date)
                  ? [date, open, null, close, 0, volume]
                  : [date, open, close, close, volume, volume],
            ),
            ['2026-11-27', 20.3, 20.65, null],
            ['2026-11-30', 20.4, 20.1, null],
            ['2026-12-08', 20.2, 21.68, null],
          ];
          const splits: Record<string, Split> = { '2026-11-30': [1, 35] };
          const unserved = lab.filter(([date]) => isUnserved(date));
          assert.equal(unserved.length, 428);

          /** The lake's SIP days; those SIP no longer serves are on `priceOf` times today's price. */
          const storeDays = async (
            sessions: readonly SessionRow[],
            priceOf: (date: string, index: number) => number,
          ) => {
            await reset();
            await upsertCandlesDetailed(
              db,
              'stocks',
              'LAB',
              '1d',
              sessions.map(([date, open, sip, yahoo, sipVolume, yahooVolume], index) => {
                const price = sip === null ? priceOf(date, index) : 1;
                const volume = sip === null ? yahooVolume! - 1 : sipVolume;
                const bar = dailyBar(date, open * price, (sip ?? yahoo)! * price, volume);
                return { ...bar, sourceProvider: 'alpaca_sip' as const };
              }),
            );
          };
          const walk = async (
            cursor: string | null,
            interval: Interval = '1d',
            scenario: Scenario = {},
          ): Promise<CandleAuditResult> => {
            let result: CandleAuditResult | undefined;
            await withProviders(
              { now: '2026-12-26T12:00:00Z', sessions: lab, splits, ...scenario },
              async () => {
                result = await auditCandleSeries(
                  db,
                  {
                    venue: 'stocks',
                    symbol: 'LAB',
                    interval,
                    mode: 'history',
                    cursor: cursor === null ? null : Date.parse(cursor),
                  },
                  { now: Date.now(), timeoutMs: 5_000 },
                );
              },
            );
            return result!;
          };
          const rows = async (interval: Interval = '1d') =>
            (
              await db.query(
                `select time, open, high, low, close, volume, source_provider
                   from public.market_candles where symbol = 'LAB' and interval = $1 order by time`,
                [interval],
              )
            ).rows;
          const closes = async () =>
            (await rows()).map(({ time, close }) => [
              new Date(time).toISOString().slice(0, 10),
              close,
            ]);
          const right = lab.map(([date, , sip, yahoo]) => [date, sip ?? yahoo]);
          // Windows across SIP's first day in the lake (2020-07-27), after it, and without a SIP day.
          const windows: [cursor: string, days: number][] = [
            ['2022-07-01T00:00:00Z', 428],
            ['2022-12-01T00:00:00Z', unserved.filter(([date]) => date > '2020-09-02').length],
            ['2022-04-05T20:00:00Z', 428],
          ];
          for (const [cursor, days] of windows) {
            await storeDays(lab, () => 1 / 35);
            const repaired = await walk(cursor);
            assert.equal(repaired.status, 'repaired', cursor);
            assert.deepEqual(repaired.details.leftBehindDays, { found: days, replaced: days });
            assert.equal(repaired.changed, days, cursor);
            assert.deepEqual((await closes()).slice(-days), right.slice(-days), cursor);
            assert.equal((await rows()).length, lab.length, cursor);
            const settled = await walk(cursor);
            assert.equal(settled.status, 'healthy', cursor);
            assert.equal(settled.details.leftBehindDays, undefined, cursor);
          }

          // The weeks follow their days: 89 of them, and none before the days have moved.
          const storeWeeks = async (leftFrom = '2020-07-27') => {
            const weeks = new Map<number, SourcedCandle>();
            for (const [date, open, sip, yahoo] of lab) {
              const day = dailyBar(date, open, (sip ?? yahoo)!);
              const price = isUnserved(date) && date >= leftFrom ? 1 / 35 : 1;
              const time = Date.parse(`${date}T04:00:00Z`);
              const key = time - ((new Date(time).getUTCDay() + 6) % 7) * 24 * HOUR;
              const week = weeks.get(key) ?? {
                ...day,
                time: key,
                open: day.open * price,
                high: 0,
              };
              weeks.set(key, {
                ...week,
                high: Math.max(week.high, day.high * price),
                low: Math.min(week.low, day.low * price),
                close: day.close * price,
                sourceProvider: 'alpaca_sip',
              });
            }
            await upsertCandlesDetailed(db, 'stocks', 'LAB', '1w', [...weeks.values()]);
          };
          const SIP_WEEK = Date.parse('2022-04-11T00:00:00Z');
          await storeDays(lab, () => 1 / 35);
          await storeWeeks();
          const leftWeeks = async () => (await rows('1w')).filter(({ time }) => time < SIP_WEEK);
          const oldWeeks = await leftWeeks();
          assert.equal(oldWeeks.length, 89);
          const early = await walk('2022-07-01T00:00:00Z', '1w');
          assert.equal(early.status, 'unresolved');
          assert.deepEqual(await leftWeeks(), oldWeeks);
          await walk('2022-07-01T00:00:00Z');
          const weekly = await walk('2022-07-01T00:00:00Z', '1w');
          assert.deepEqual(weekly.details.leftBehind, { replaced: 89, rebuilt: 0 });
          const closeOfWeek = new Map(
            lab.map(([date, , sip, yahoo]) => {
              const time = Date.parse(`${date}T12:00:00Z`);
              return [Math.floor((time / 86_400_000 + 3) / 7), sip ?? yahoo];
            }),
          );
          const checkWeeks = async () => {
            for (const { time, close } of await rows('1w')) {
              assert.equal(close, closeOfWeek.get(Math.floor((time / 86_400_000 + 3) / 7)));
            }
          };
          await checkWeeks();
          // Where the first ones are right, the days asked for begin after SIP's first in the lake.
          await db.query(`delete from public.market_candles where interval = '1w'`);
          await storeWeeks('2021-01-04');
          const newer = await walk('2022-07-01T00:00:00Z', '1w');
          assert.deepEqual(newer.details.leftBehind, { replaced: 66, rebuilt: 0 });
          await checkWeeks();

          // One bar on today's price stays SIP's own, and a day Yahoo lacks too is not deleted.
          const [acrossStart] = windows[0]!;
          const [keptDate, lackedDate] = ['2021-03-01', '2021-06-01'];
          const rowOf = async (date: string) =>
            (await rows()).find(({ time }) => time === openOf(date));
          await storeDays(lab, (date) => (date === keptDate ? 1 : 1 / 35));
          const [keptBar, lackedBar] = [await rowOf(keptDate), await rowOf(lackedDate)];
          const mixed = await walk(acrossStart, '1d', {
            sessions: lab.filter(([date]) => date !== lackedDate),
          });
          assert.deepEqual(mixed.details.leftBehindDays, { found: 426, replaced: 426 });
          assert.equal((await rows()).length, lab.length);
          assert.deepEqual([await rowOf(keptDate), await rowOf(lackedDate)], [keptBar, lackedBar]);

          // Two splits: some days lack both, the others the newer one.
          await storeDays(lab, (_date, index) => (index < 200 ? 1 / 140 : 1 / 35));
          const twice = await walk(acrossStart, '1d', {
            splits: { ...splits, '2022-06-01': [1, 4] },
          });
          assert.deepEqual(twice.details.leftBehindDays, { found: 428, replaced: 428 });
          assert.deepEqual(await closes(), right);

          // A later split moves the replaced days as any of Yahoo's.
          const later = (price: number): SessionRow[] => [
            ...lab.map(([date, open, sip, yahoo, ...volumes]): SessionRow => {
              const of = (value: number | null) => value && value * price;
              return [date, open * price, of(sip), of(yahoo), ...volumes];
            }),
            ['2026-12-22', 21 * price, 21.5 * price, 21.5 * price],
          ];
          const moved = await walk(acrossStart, '1d', {
            sessions: later(10),
            splits: { ...splits, '2026-12-22': [1, 10] },
          });
          assert.equal(moved.status, 'repaired');
          assert.equal(moved.details.leftBehindDays, undefined);
          assert.deepEqual(
            (await closes()).slice(0, 428),
            right.slice(0, 428).map(([date, close]) => [date, Number(close) * 10]),
          );

          // FLD's 2024-10-14, a SIP bar kept beside Yahoo's, after a later 1:25. In a range up to now SIP
          // serves FLD from 2025-02-19 on; one that ended in September 2024 began on 2024-08-02.
          const fld: SessionRow[] = [
            ['2024-08-02', 275, 274.73, 274.73],
            ['2024-10-11', 271.75, 270.5, 270.5],
            ['2024-10-14', 271.75, 271, 271],
            ['2024-10-15', 271.25, 271.125, 271.125],
            ['2025-02-19', 258.75, 272.5, 272.5],
            ['2026-12-22', 162.5, 159.375, 159.375],
            ['2026-12-23', 143.75, 108.75, 108.75],
          ];
          const isKept = (date: string) => date === '2024-10-14';
          await reset();
          await upsertCandlesDetailed(
            db,
            'stocks',
            'LAB',
            '1d',
            fld.map(([date, open, sip]): SourcedCandle => {
              const price = isKept(date) ? 1 / 25 : 1;
              return {
                ...dailyBar(date, open * price, sip! * price),
                sourceProvider: isKept(date) || date >= '2025-02-19' ? 'alpaca_sip' : 'yahoo',
              };
            }),
          );
          const single = await walk(null, '1d', {
            sessions: fld,
            splits: { '2026-12-23': [1, 25] },
            isServedBySip: (date, end) =>
              date >= (end < openOf('2024-10-14') ? '2024-08-02' : '2025-02-19'),
          });
          assert.equal(single.status, 'repaired');
          assert.deepEqual(single.details.leftBehindDays, { found: 1, replaced: 1 });
          assert.deepEqual(
            await closes(),
            fld.map(([date, , , yahoo]) => [date, yahoo]),
          );

          // Whatever does not prove the split leaves every row, and the window is asked again.
          const scaled = (price: number, isScaled: (date: string) => boolean) =>
            lab.map(([date, open, sip, yahoo, ...volumes]): SessionRow => {
              const factor = isScaled(date) ? price : 1;
              const isBoth = sip !== null && isScaled(date) && yahoo === null;
              return [
                date,
                sip === null || isBoth ? open * factor : open,
                sip,
                yahoo === null ? null : yahoo * factor,
                ...volumes,
              ];
            });
          /** Both providers' prices with a split on that day the market did not make. */
          const inventedOn = (day: string, factor = 1 / 35) =>
            lab.map(([date, open, sip, yahoo, ...volumes]): SessionRow => {
              const price = date < day ? 1 : factor;
              const of = (value: number | null) => value && value * price;
              return [date, open * price, of(sip), of(yahoo), ...volumes];
            });
          const drift = (_date: string, index: number) => Math.exp(-3.55 + Math.sin(index / 40));
          const toNow = (url: URL) =>
            Date.parse(url.searchParams.get('end') ?? '') > Date.parse('2026-12-01') ||
            Number(url.searchParams.get('period2')) > Date.parse('2026-12-01') / 1000;
          const left = () => 1 / 35;
          const cases: [string, (date: string, index: number) => number, Scenario, boolean?][] = [
            // CAPS: the lake is right, and Yahoo has not applied the split to the older days.
            ['Yahoo is late', () => 1, { sessions: scaled(1 / 35, isUnserved) }],
            ['Yahoo is late all over', () => 1, { sessions: scaled(1 / 35, () => true) }],
            ['another company', drift, {}],
            [
              'another company at first',
              (date, index) => (index < 200 ? drift(date, index) : 1 / 35),
              {},
            ],
            // Within a rounding's distance of the split's factor all the time, but not one factor apart.
            ['a company close by', (_date, index) => (1 + Math.sin(index / 40) / 15) / 35, {}],
            ['Yahoo applied it twice', () => 1, { sessions: scaled(35, isUnserved) }],
            // Yahoo's answer for the window differs from the one up to now: the first would be written.
            [
              'two answers of Yahoo, the first wrong',
              () => 1,
              { sessionsOf: (url) => (toNow(url) ? lab : scaled(35, isUnserved)) },
            ],
            [
              'two answers of Yahoo, one day apart',
              left,
              {
                sessionsOf: (url) =>
                  toNow(url) ? lab : scaled(1.05, (date) => date === '2022-04-05'),
              },
            ],
            [
              'two answers of Yahoo, the second without a day',
              left,
              {
                sessionsOf: (url) =>
                  toNow(url) ? lab.filter(([date]) => date !== '2022-04-05') : lab,
              },
            ],
            // Yahoo and SIP part on 2022-07-01, and SIP's prices are the smoother ones.
            [
              'Yahoo is not proven',
              () => 1.25 / 35,
              { sessions: scaled(1.25, (date) => date < '2022-07-01') },
            ],
            ['no split', left, { splits: {} }],
            ['another split', left, { splits: { '2026-11-30': [1, 20] } }],
            ['the other way', left, { splits: { '2026-11-30': [35, 1] } }],
            ['a split before the days', left, { splits: { '2020-07-20': [1, 35] } }],
            ['a spin-off', () => 0.8, { splits: { '2026-11-30': [4, 5] } }],
            // Both providers moved the older prices, and the market did not: the lake is right.
            ['an invented split', left, { sessions: inventedOn('2026-11-30') }],
            ['a split not traded yet', left, { now: '2026-11-30T12:00:00Z' }],
            ['SIP serves nothing', left, { isServedBySip: () => false }],
            ['no answer of SIP', left, { refuse: (url) => !isYahooDaily(url) && toNow(url) }, true],
            [
              'no answer of Yahoo',
              left,
              { refuse: (url) => isYahooDaily(url) && toNow(url) },
              true,
            ],
          ];
          // A bar with its open or its close alone on the old price (BURU, PCSA) is no day a split left.
          for (const column of ['open', 'close']) {
            await storeDays(lab, () => 1);
            await db.query(
              `update public.market_candles set ${column} = ${column} / 35, low = low / 35
                where symbol = 'LAB' and time = $1`,
              [openOf('2022-03-28')],
            );
            const before = await rows();
            const kept = await walk(acrossStart);
            assert.equal(kept.status, 'unresolved', column);
            assert.deepEqual(kept.details.leftBehindDays, { found: 1, replaced: 0 }, column);
            assert.deepEqual(await rows(), before, column);
          }
          // Weeks and months: whatever Yahoo's answers for them and for their days say, a bar that does not
          // match proven days is not written.
          const isPeriods = (url: URL) =>
            ['1wk', '1mo'].includes(url.searchParams.get('interval') ?? '');
          const tooHigh = scaled(35, isUnserved);
          const tooLow = scaled(1 / 35, isUnserved);
          const periodCases: [
            string,
            days: number,
            periods: number,
            (url: URL) => readonly SessionRow[],
            scenario?: Scenario & { isRepaired?: boolean },
          ][] = [
            ['left, and proven', 1, 1 / 35, () => lab, { isRepaired: true }],
            // Both providers applied a split the market did not make, and the lake's days followed.
            ['right, beside an invented split', 1, 1 / 35, () => inventedOn('2026-11-30')],
            [
              'right, beside an invented split Yahoo does not list',
              1,
              1 / 35,
              () => inventedOn('2026-11-30'),
              { splits: {} },
            ],
            [
              'right, beside an invented split of SIP and Yahoo inside the days both serve',
              1,
              1 / 35,
              () => inventedOn('2022-05-02'),
              { splits: { '2022-05-02': [1, 35] } },
            ],
            [
              'right, beside an invented 2:3',
              1,
              2 / 3,
              () => inventedOn('2026-11-30', 2 / 3),
              { splits: { '2026-11-30': [2, 3] } },
            ],
            [
              'right, before a split that has not traded',
              1,
              1 / 35,
              () => lab,
              { now: '2026-11-30T12:00:00Z' },
            ],
            ['right, and served too high', 1, 1, (url) => (isPeriods(url) ? tooHigh : lab)],
            ['left, and served too high', 1, 1 / 35, (url) => (isPeriods(url) ? tooHigh : lab)],
            [
              'left, their days served too high',
              1,
              1 / 35,
              (url) => (isPeriods(url) ? lab : tooHigh),
            ],
            // The lake's days are the ones left behind, and Yahoo has not applied the split.
            ['right, and everything else late', 1 / 35, 1, () => tooLow],
            [
              'right, and late but for the answer up to now',
              1 / 35,
              1,
              (url) => (isPeriods(url) || !toNow(url) ? tooLow : lab),
            ],
          ];
          for (const interval of ['1w', '1M'] as const) {
            const cut = Date.parse(interval === '1w' ? '2022-04-04' : '2022-04-01');
            for (const [name, days, periods, sessionsOf, scenario] of periodCases) {
              const step = `${interval} ${name}`;
              await storeDays(lab, () => days);
              const barsAt = (factor: number) =>
                foldPeriods(
                  lab.map(([date, open, sip, yahoo]): SourcedCandle => {
                    const price = isUnserved(date) ? factor : 1;
                    const bar = dailyBar(date, open * price, (sip ?? yahoo)! * price);
                    return { ...bar, sourceProvider: 'alpaca_sip' };
                  }),
                  interval,
                );
              await upsertCandlesDetailed(db, 'stocks', 'LAB', interval, barsAt(periods));
              const before = (await rows(interval)).filter(({ time }) => time < cut);
              const kept = await walk('2022-07-01T00:00:00Z', interval, {
                sessionsOf,
                ...scenario,
              });
              const after = (await rows(interval)).filter(({ time }) => time < cut);
              if (scenario?.isRepaired) {
                const right = barsAt(1).filter(({ time }) => time < cut);
                assert.deepEqual(
                  after.map(({ close }) => close),
                  right.map(({ close }) => close),
                  step,
                );
                continue;
              }
              assert.deepEqual(after, before, step);
              assert.equal(kept.status, 'unresolved', step);
            }
          }
          for (const [name, priceOf, scenario, isUnanswered] of cases) {
            for (const [cursor] of windows) {
              const step = `${name} ${cursor}`;
              await storeDays(lab, priceOf);
              const before = await rows();
              const kept = await walk(cursor, '1d', scenario);
              assert.deepEqual(await rows(), before, step);
              assert.equal(kept.status, 'unresolved', step);
              assert.equal(kept.nextCursor, Date.parse(cursor), step);
              const found = kept.details.leftBehindDays as Record<string, unknown>;
              assert.equal(found.replaced, 0, step);
              assert.equal(found.unanswered, isUnanswered, step);
            }
          }
        },
      );

      await context.test(
        "a stock's unsettled session is not stored and the audit's receipt does not cover it",
        async () => {
          await reset();
          // `now` is Monday 2026-09-21 11:00 New York: Friday has settled, Monday is forming.
          const dailyJob: CandleAuditJob = { ...job, symbol: 'FORM', interval: '1d' };
          const thursday = Date.UTC(2026, 8, 17, 13, 30);
          const friday = Date.UTC(2026, 8, 18, 13, 30);
          const monday = Date.UTC(2026, 8, 21, 13, 30);
          const afterClose = Date.UTC(2026, 8, 21, 20, 30);
          await upsertCandlesDetailed(db, 'stocks', 'FORM', '1d', [candle(friday)]);
          const audit = (at: number) => {
            const window = planCandleAuditWindow(dailyJob, at);
            return auditCandleSeries(
              db,
              dailyJob,
              { now: at, timeoutMs: 1000 },
              {
                ...defaultCandleAuditIo,
                fetch: async () => ({
                  candles: [candle(thursday), candle(friday), candle(monday, 103)],
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: window.start,
                  coverageEnd: window.end,
                }),
              },
            );
          };
          const ingestion = async () =>
            (
              await db.query(
                `select oldest_time, newest_time from public.market_ingestion_state
                  where venue = 'stocks' and symbol = 'FORM' and interval = '1d'`,
              )
            ).rows[0];
          const vouchedFor = (start: number, end: number) =>
            wasWindowFetchedRecently(db, 'stocks', 'FORM', '1d', 'yahoo', start, end, 3_600_000);

          const session = await audit(now);
          assert.equal(session.status, 'repaired');
          assert.equal(session.details.unsettledSkipped, 1);
          assert.deepEqual(
            (await stored()).map((row) => row.time),
            [thursday, friday],
          );
          assert.deepEqual(await ingestion(), { oldest_time: thursday, newest_time: friday });
          const receipt = (
            await db.query(
              `select window_start, window_end, bars from public.market_fetch_windows
                where symbol = 'FORM'`,
            )
          ).rows;
          assert.deepEqual(receipt, [
            {
              window_start: planCandleAuditWindow(dailyJob, now).start,
              window_end: monday - 1,
              bars: 2,
            },
          ]);
          // The non-tail gap-fill range for this lake is [friday, end]: its cooldown check must
          // not find a receipt for Monday, or that read would serve the series without it.
          assert.equal(await vouchedFor(friday, now), false);
          assert.equal(await vouchedFor(friday, monday - 1), true);

          // Once settled, the same row is audited and stored like any other.
          const settled = await audit(afterClose);
          assert.equal(settled.status, 'repaired');
          assert.equal(settled.details.unsettledSkipped, 0);
          assert.deepEqual(
            (await stored()).map((row) => [row.time, row.close]),
            [
              [thursday, 100],
              [friday, 100],
              [monday, 103],
            ],
          );
          assert.deepEqual(await ingestion(), { oldest_time: thursday, newest_time: monday });
          assert.equal(await vouchedFor(friday, afterClose), true);
        },
      );

      await context.test(
        "history mode marks a daily series' first stored candle; the receipt records Yahoo's first trade",
        async () => {
          await reset();
          const day = 86_400_000;
          const walk = { venue: 'stocks', interval: '1d', mode: 'history' } as const;
          const window = (symbol: string, cursor: number | null) =>
            planCandleAuditWindow({ ...walk, symbol, cursor }, now);
          // The walk's second window. Its first, `first`, holds the listing.
          const first = window('YOUNG', null);
          const secondCursor = first.nextCursor!;
          const listing = Date.UTC(2026, 6, 1, 13, 30);
          const sessions = [listing, listing + day, listing + 2 * day];
          const audit = (
            symbol: string,
            cursor: number | null,
            batch: Partial<StockCandleFetchResult> = {},
            markableFirstTime: number | null = null,
          ) => {
            const planned = window(symbol, cursor);
            return auditCandleSeries(
              db,
              { ...walk, symbol, cursor, markableFirstTime },
              { now, timeoutMs: 1000 },
              {
                ...defaultCandleAuditIo,
                fetch: async () => ({
                  candles: [],
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: planned.start,
                  coverageEnd: planned.end,
                  ...batch,
                }),
              },
            );
          };
          const seed = async (symbol: string, times: number[]) => {
            await upsertCandlesDetailed(
              db,
              'stocks',
              symbol,
              '1d',
              times.map((time) => candle(time)),
            );
            await updateIngestionState(
              db,
              'stocks',
              symbol,
              '1d',
              times[0]!,
              times.at(-1)!,
              times[0]!,
              times.at(-1)!,
              day,
            );
          };
          const state = async (symbol: string) =>
            (
              await db.query(
                `select oldest_time, newest_time, first_trade_time, history_start_time,
                        history_start_verified_at is not null as verified
                   from public.market_ingestion_state
                  where venue = 'stocks' and symbol = $1 and interval = '1d'`,
                [symbol],
              )
            ).rows[0];
          const young = (firstTrade: number | null) => ({
            oldest_time: listing,
            newest_time: sessions[2],
            first_trade_time: firstTrade,
            history_start_time: listing,
            verified: true,
          });

          // Step 1: the window holding the listing vouches for its first candle.
          assert.ok(listing >= first.start);
          await seed('YOUNG', sessions);
          const stepOne = await audit('YOUNG', null, {
            candles: sessions.map((time) => candle(time)),
          });
          assert.equal(stepOne.details.markableFirstTime, listing);
          // Step 2: the empty window right below marks it.
          assert.equal(
            (await audit('YOUNG', secondCursor, {}, listing)).details.reason,
            'verified-empty-history',
          );
          assert.deepEqual(await state('YOUNG'), young(null));

          // A stored cluster below the empty window is history the provider does not serve.
          const cluster = Date.UTC(2021, 0, 4, 14, 30);
          assert.ok(cluster < window('CLUSTER', secondCursor).start);
          await seed('CLUSTER', [cluster]);
          await upsertCandlesDetailed(
            db,
            'stocks',
            'CLUSTER',
            '1d',
            sessions.map((time) => candle(time)),
          );
          assert.equal(
            (await audit('CLUSTER', secondCursor, {}, listing)).details.reason,
            'verified-empty-history',
          );
          assert.equal((await state('CLUSTER')).history_start_time, null);

          // The walk passed these dates before the series was stored, perhaps from a later depth
          // than the listing: a deeper empty window marks nothing.
          await seed('LATE', sessions);
          const deeperCursor = window('LATE', secondCursor).nextCursor!;
          assert.equal((await audit('LATE', deeperCursor)).details.reason, 'verified-empty-history');
          assert.equal((await state('LATE')).history_start_time, null);

          // A stock whose window across SIP's first session holds only SIP rows, with Yahoo serving
          // nothing there (LEG is listed from 2026-07-17 at Yahoo), vouches for no first bar, so the
          // empty window below it marks nothing.
          const sipStart = ALPACA_DAILY_CANONICAL_HISTORY_START_MS;
          const sipSessions = [sipStart + day, sipStart + 2 * day, sipStart + 3 * day];
          await seed('TRUNC', sipSessions);
          const straddleCursor = sipStart + 300 * day;
          assert.ok(window('TRUNC', straddleCursor).start < sipStart);
          const straddle = await audit('TRUNC', straddleCursor, {
            candles: sipSessions.map((time) => ({ ...candle(time), sourceProvider: 'alpaca_sip' })),
            providers: ['yahoo', 'alpaca'],
            referenceCandles: [],
          });
          assert.equal(straddle.details.markableFirstTime, null);
          const belowSip = window('TRUNC', straddleCursor).nextCursor!;
          assert.equal(
            (await audit('TRUNC', belowSip, {}, straddle.details.markableFirstTime as null))
              .details.reason,
            'verified-empty-history',
          );
          assert.equal((await state('TRUNC')).history_start_time, null);

          // The receipt of a window that holds candles records Yahoo's claim and moves no marker.
          const holding = (firstTradeTime?: number) =>
            audit('YOUNG', null, {
              candles: sessions.map((time) => candle(time)),
              ...(firstTradeTime === undefined ? {} : { firstTradeTime }),
            });
          const claimed = Date.UTC(1972, 5, 2, 13, 30);
          assert.equal((await holding(claimed)).status, 'healthy');
          assert.deepEqual(await state('YOUNG'), young(claimed));
          // A later claim replaces it; a response without one leaves it.
          await holding(listing);
          assert.deepEqual(await state('YOUNG'), young(listing));
          await holding();
          assert.deepEqual(await state('YOUNG'), young(listing));

          // The next pass re-verifies against the current first candle.
          const earlier = listing - 2 * day;
          await upsertCandlesDetailed(db, 'stocks', 'YOUNG', '1d', [candle(earlier)]);
          await audit('YOUNG', secondCursor, {}, earlier);
          assert.equal((await state('YOUNG')).history_start_time, earlier);
          // A vouched candle that is no longer the first stored one marks nothing.
          await upsertCandlesDetailed(db, 'stocks', 'YOUNG', '1d', [candle(earlier - day)]);
          await audit('YOUNG', secondCursor, {}, earlier);
          assert.equal((await state('YOUNG')).history_start_time, earlier);
        },
      );

      await context.test(
        'the lake consistency sweep reports cross-interval defects, repairs a SIP bad print, resumes',
        async () => {
          await reset();
          await db.query(
            `truncate public.data_quality_jobs, public.data_quality_issues, public.data_quality_leases,
               public.market_ingestion_state`,
          );
          const day = (date: string, hour = '14:30') => Date.parse(`${date}T${hour}:00Z`);
          const bar = (
            time: number,
            [open, high, low, close]: [number, number, number, number],
            sourceProvider: SourcedCandle['sourceProvider'] = 'alpaca_sip',
          ): SourcedCandle => ({ time, open, high, low, close, volume: 1, sourceProvider });
          // Week of 2026-02-02 as production held it: SPY's Monday low is a SIP bad print.
          const week = ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06'];
          const dailies = (lowMonday: number, scale = 1, dates = week) =>
            dates.map((date, index) =>
              bar(day(date), [
                690 * scale,
                697 * scale,
                (index === 0 ? lowMonday : 676) * scale,
                691 * scale,
              ]),
            );
          const weekly = (scale = 1, high = 697, time = Date.parse('2026-02-02T05:00:00Z')) =>
            bar(time, [690 * scale, high * scale, 676 * scale, 691 * scale], 'yahoo');
          const seed = async (
            symbol: string,
            daily: SourcedCandle[],
            periods: SourcedCandle[],
            options: { before?: boolean; after?: boolean; interval?: '1w' | '1M' } = {},
          ) => {
            // Sessions on either side, so the daily history covers the week and has moved past it.
            await upsertCandlesDetailed(db, 'stocks', symbol, '1d', [
              ...(options.before === false ? [] : [bar(day('2026-01-30'), [690, 695, 687, 692])]),
              ...daily,
              ...(options.after === false ? [] : [bar(day('2026-02-09'), [691, 695, 688, 692])]),
            ]);
            await upsertCandlesDetailed(db, 'stocks', symbol, options.interval ?? '1w', periods);
            await db.query(
              `insert into public.data_quality_jobs (venue, symbol, interval, mode)
               values ('stocks', $1, '1d', 'tail')`,
              [symbol],
            );
          };
          await seed('SPY', dailies(69.005), [weekly()]);
          await seed('CLEAN', dailies(686), [weekly()]);
          // AMC 2020: Yahoo's week sits on a basis 1.63 times the SIP dailies.
          await seed('AMC', dailies(686), [weekly(1.63)]);
          // XLE 2024-09-02: a weekly high no daily reached.
          await seed('XLE', dailies(686), [weekly(1, 1_390)]);
          // QQQ 2026-09-08: a second daily row for one session, keyed at the quote time.
          await seed('QQQ', [...dailies(686), bar(day('2026-02-03', '20:00'), [690, 697, 676, 691])], [
            weekly(),
          ]);
          // Not comparable yet: the daily history has not moved past the week (forming period or
          // a lagging daily tail), or it starts mid-week (a listing).
          await seed('FORMING', dailies(69.005), [weekly()], { after: false });
          // LISTED's week also traded Monday and Tuesday before the lake's history begins.
          await seed(
            'LISTED',
            dailies(686).slice(2),
            [bar(Date.parse('2026-02-02T05:00:00Z'), [690, 697, 600, 691], 'yahoo')],
            { before: false },
          );
          // A thin symbol's month keyed at its last trade (2026-03-31 16:00 New York) is March's.
          const march = ['2026-03-02', '2026-03-31'];
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1d', [
            bar(day('2026-02-27'), [1, 1, 1, 1]),
            ...march.map((date) => bar(day(date), [0.9, 0.95, 0.85, 0.9])),
            bar(day('2026-04-01'), [0.5, 0.5, 0.45, 0.45]),
            bar(day('2026-05-01'), [0.5, 0.5, 0.45, 0.45]),
          ]);
          await upsertCandlesDetailed(db, 'stocks', 'THIN', '1M', [
            bar(day('2026-03-31', '20:00'), [0.9, 0.95, 0.85, 0.9], 'yahoo'),
          ]);
          await db.query(
            `insert into public.data_quality_jobs (venue, symbol, interval, mode)
             values ('stocks', 'THIN', '1d', 'tail')`,
          );
          // A week whose Friday never reached the lake: its close differs, and the evidence
          // says four sessions.
          await seed('GAPPY', dailies(686).slice(0, 4), [weekly(1, 697)].map((row) => ({
            ...row,
            close: 760,
            high: 760,
          })));
          // The same Monday low on a Yahoo daily row, in a week SIP supplied otherwise: reported,
          // but the SIP check cannot judge it, so the provider must be the low row's own.
          await seed(
            'YHOO',
            dailies(69.005).map((row, index) =>
              index === 0 ? { ...row, sourceProvider: 'yahoo' as const } : row,
            ),
            [weekly()],
          );
          // A SIP bad print in a week whose Wednesday is Yahoo's: the low row's provider decides.
          await seed(
            'MIXED',
            dailies(69.005).map((row, index) =>
              index === 2 ? { ...row, sourceProvider: 'yahoo' as const } : row,
            ),
            [weekly()],
          );
          // DHY 2026-04-30 as the first pass after #647 found it: the stored dailies and week sit on
          // the pre-split basis, a tenth of the provider's. One session cannot rebase the series.
          await seed('SPLIT', dailies(69.005, 0.1), [weekly(0.1)]);
          // CM 2022-03-28: a 2:1 forward split effective Wednesday that the lake never rebased. The
          // week's bar and its last sessions are on the new basis, so the closes agree and the
          // old-basis Monday's high is blamed; the provider serves it at half the stored price.
          await seed(
            'FSPLIT',
            [...dailies(676, 2, week.slice(0, 2)), ...dailies(676, 1, week.slice(2))],
            [weekly()],
          );
          await claimMaintenance(db, 'lake-consistency', 3_600_000);
          const seededBounds = { oldest_time: day('2026-01-30'), newest_time: day('2026-02-09') };
          await db.query(
            `insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, newest_time)
             values ('stocks', 'SPY', '1d', $1, $2)`,
            [seededBounds.oldest_time, seededBounds.newest_time],
          );

          // Providers as they answer for SPY's Monday: Alpaca's 1Day bar keeps the 69.005 print,
          // Yahoo and SIP's own 30-minute bars bottom near 689.4.
          const monday = day('2026-02-02');
          const providers = (async (input: string | URL | Request) => {
            const url = new URL(String(input));
            const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
            if (url.hostname === 'api.alpaca.markets') {
              return json([{ date: '2026-02-02', open: '09:30', close: '16:00' }]);
            }
            if (url.hostname === 'query2.finance.yahoo.com') {
              return json({
                chart: {
                  result: [
                    {
                      timestamp: [monday / 1000],
                      indicators: {
                        quote: [
                          { open: [690], high: [697], low: [689.42], close: [691], volume: [1] },
                        ],
                      },
                    },
                  ],
                  error: null,
                },
              });
            }
            if (url.searchParams.get('timeframe') === '30Min') {
              return json({
                bars: [
                  { t: '2026-02-02T14:30:00Z', o: 690, h: 694, l: 689.425, c: 693, v: 1 },
                  { t: '2026-02-02T17:30:00Z', o: 696, h: 697, l: 690.5, c: 691, v: 1 },
                ],
                next_page_token: null,
              });
            }
            return json({
              bars: [{ t: '2026-02-02T05:00:00Z', o: 690, h: 697, l: 69.005, c: 691, v: 1 }],
              next_page_token: null,
            });
          }) as typeof fetch;
          const reverified: SipDailySession[] = [];
          const outcomes: CandleAuditResult[] = [];
          // The worker's re-verify: the same job and options, through the real provider path.
          const reverify = async (session: SipDailySession) => {
            reverified.push(session);
            const { job: sessionJob, options } = stockDailySessionAudit(
              session.symbol,
              session.time,
              session.lastTime,
            );
            outcomes.push(
              await auditCandleSeries(db, sessionJob, { now, timeoutMs: 5_000, ...options }),
            );
          };
          // Every pass runs against the stubbed providers: a refused session is asked again.
          const withProviders = async <T,>(action: () => Promise<T>): Promise<T> => {
            const originalFetch = globalThis.fetch;
            const originalKey = process.env.ALPACA_API_KEY;
            const originalSecret = process.env.ALPACA_SECRET_KEY;
            globalThis.fetch = providers;
            process.env.ALPACA_API_KEY = 'test-key';
            process.env.ALPACA_SECRET_KEY = 'test-secret';
            try {
              return await action();
            } finally {
              globalThis.fetch = originalFetch;
              if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
              else process.env.ALPACA_API_KEY = originalKey;
              if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
              else process.env.ALPACA_SECRET_KEY = originalSecret;
            }
          };
          const sweep = (resumeAfter?: string) =>
            withProviders(() =>
              auditLakeConsistency(db, {
                batchSize: 2,
                resumeAfter,
                pause: async () => undefined,
                save: (issue) => saveQualityIssue(db, 'candles', issue),
                resolve: (keys) => resolveQualityIssues(db, keys),
                reverify,
                checkpoint: (afterSymbol) =>
                  saveMaintenanceCursor(db, 'lake-consistency', afterSymbol),
              }),
            );
          const openIssues = async () =>
            (
              await db.query(
                `select issue_key, kind, details from public.data_quality_issues
                  where status = 'open' order by issue_key`,
              )
            ).rows;
          const storedMonday = async (symbol: string) =>
            (
              await db.query(
                `select low, source_provider from public.market_candles
                  where symbol = $1 and interval = '1d' and time = $2`,
                [symbol, monday],
              )
            ).rows[0];

          const fsplitMonday = async () =>
            (
              await db.query(
                `select open, high, low, close, volume, source_provider from public.market_candles
                  where symbol = 'FSPLIT' and interval = '1d' and time = $1`,
                [monday],
              )
            ).rows;
          const seededFsplitMonday = await fsplitMonday();
          assert.equal(seededFsplitMonday[0].close, 1_382);

          const first = await sweep();
          assert.equal(first.series, 13);
          assert.deepEqual(
            (await openIssues()).map((issue) => issue.issue_key),
            [
              'consistency:stocks:AMC:period_close_mismatch',
              'consistency:stocks:FSPLIT:period_extreme_mismatch',
              'consistency:stocks:GAPPY:period_close_mismatch',
              'consistency:stocks:MIXED:period_extreme_mismatch',
              'consistency:stocks:QQQ:duplicate_daily_session',
              'consistency:stocks:SPLIT:period_extreme_mismatch',
              'consistency:stocks:SPY:period_extreme_mismatch',
              'consistency:stocks:XLE:period_extreme_mismatch',
              'consistency:stocks:YHOO:period_extreme_mismatch',
            ],
          );
          const issues = await openIssues();
          const spy = issues.find((issue) => issue.issue_key.includes(':SPY:'));
          assert.equal(spy.details.samples[0].dailyLow, 69.005);
          assert.equal(spy.details.samples[0].dailyLowTime, monday);
          assert.equal(spy.details.samples[0].dailyLowProvider, 'alpaca_sip');
          assert.equal(spy.details.samples[0].sessions, 5);
          const gappy = issues.find((issue) => issue.issue_key.includes(':GAPPY:'));
          assert.equal(gappy.details.samples[0].sessions, 4);
          assert.equal(gappy.details.samples[0].lastDailyTime, day('2026-02-05'));

          // Only the SIP Mondays went back through the extreme check (a week and its month blame
          // one session once), and the audit wrote the clamp where the provider's bar shares the
          // stored basis. YHOO's Yahoo row and XLE's weekly high did not go back.
          assert.equal(first.reverified, 4);
          assert.deepEqual(reverified, [
            { symbol: 'FSPLIT', time: monday },
            { symbol: 'MIXED', time: monday },
            { symbol: 'SPLIT', time: monday },
            { symbol: 'SPY', time: monday },
          ]);
          assert.deepEqual(
            outcomes.map((outcome) => [outcome.status, outcome.details.reason]),
            [
              ['unresolved', 'off-stored-basis'],
              ['repaired', undefined],
              ['unresolved', 'off-stored-basis'],
              ['repaired', undefined],
            ],
          );
          for (const refused of [outcomes[0]!, outcomes[2]!]) {
            assert.deepEqual(refused.details.offBasisTimes, [monday]);
            assert.equal(refused.changed, 0);
          }
          // Half the stored close is as far off its basis as ten times it.
          assert.deepEqual(await fsplitMonday(), seededFsplitMonday);
          assert.equal(outcomes[3]!.checked, 1);
          assert.equal(outcomes[3]!.details.incompleteCoverage, false);
          assert.deepEqual(
            (outcomes[3]!.details.sipDailyDisputes as { samples: unknown[] }).samples,
            [
              {
                time: monday,
                side: 'low',
                sip: 69.005,
                yahoo: 689.42,
                intraday: 689.425,
                verdict: 'refuted',
              },
            ],
          );
          assert.deepEqual(await storedMonday('SPY'), {
            low: 689.425,
            source_provider: 'alpaca_sip',
          });
          assert.deepEqual(await storedMonday('MIXED'), {
            low: 689.425,
            source_provider: 'alpaca_sip',
          });
          assert.deepEqual(await storedMonday('YHOO'), { low: 69.005, source_provider: 'yahoo' });
          // Not 689.425 among neighbours of 69: the row keeps its basis and its issue stays open.
          assert.deepEqual(await storedMonday('SPLIT'), {
            low: 6.9005,
            source_provider: 'alpaca_sip',
          });
          // The one-session audit leaves SPY's ingestion bounds where the series has them.
          assert.deepEqual(
            (
              await db.query(
                `select oldest_time, newest_time from public.market_ingestion_state
                  where symbol = 'SPY' and interval = '1d'`,
              )
            ).rows,
            [seededBounds],
          );
          assert.equal(await selectMaintenanceCursor(db, 'lake-consistency'), null);

          // The next pass finds both weeks whole again and closes their issues; it asks SPLIT and
          // FSPLIT again and refuses them again.
          const second = await sweep();
          assert.equal(second.reverified, 2);
          assert.deepEqual(
            outcomes.slice(4).map((outcome) => outcome.details.reason),
            ['off-stored-basis', 'off-stored-basis'],
          );
          assert.deepEqual(
            (await openIssues()).map((issue) => issue.issue_key),
            [
              'consistency:stocks:AMC:period_close_mismatch',
              'consistency:stocks:FSPLIT:period_extreme_mismatch',
              'consistency:stocks:GAPPY:period_close_mismatch',
              'consistency:stocks:QQQ:duplicate_daily_session',
              'consistency:stocks:SPLIT:period_extreme_mismatch',
              'consistency:stocks:XLE:period_extreme_mismatch',
              'consistency:stocks:YHOO:period_extreme_mismatch',
            ],
          );

          // A pass cut short resumes after its last finished batch, then clears the position.
          await saveMaintenanceCursor(db, 'lake-consistency', 'QQQ');
          const cursor = await selectMaintenanceCursor(db, 'lake-consistency');
          assert.equal(cursor, 'QQQ');
          const resumed = await sweep(cursor!);
          assert.equal(resumed.series, 5);
          assert.equal(await selectMaintenanceCursor(db, 'lake-consistency'), null);
        },
      );

      await context.test(
        'the sweep reads the days of a week again that Alpaca has completed since',
        async () => {
          await reset();
          await db.query('truncate public.data_quality_jobs, public.data_quality_issues');
          // KO's week of 2022-03-07 in production on 2026-12-25. Alpaca's Tuesday held the closing print
          // alone until December 2026. The weekly walk has been back since, the daily one has not.
          const whole: SessionRow[] = [
            ['2022-03-07', 62.01, 61.08, 61.08, 33_314_175, 29_151_400],
            ['2022-03-08', 61.45, 58.66, 58.66, 29_600_586, 30_242_100],
            ['2022-03-09', 59.82, 58.96, 58.96, 26_437_193, 23_022_700],
            ['2022-03-10', 58.48, 57.88, 57.88, 23_719_701, 20_887_300],
            ['2022-03-11', 57.96, 57.92, 57.92, 21_791_327, 19_855_600],
          ];
          const tuesday = openOf('2022-03-08');
          const sip = (row: Omit<SourcedCandle, 'sourceProvider'>): SourcedCandle => ({
            ...row,
            sourceProvider: 'alpaca_sip',
          });
          const wholeDays = whole.map(([date, open, close, , volume]) =>
            sip(dailyBar(date, open, close!, volume)),
          );
          const closingPrint = { open: 58.66, high: 58.66, low: 58.66, close: 58.66, volume: 2_179_697 };
          const days = wholeDays.map((day) =>
            day.time === tuesday ? { ...day, ...closingPrint } : day,
          );
          const weekOf = (rows: readonly SourcedCandle[]): SourcedCandle =>
            sip({
              time: Date.parse('2022-03-07T05:00:00Z'),
              open: rows[0]!.open,
              high: Math.max(...rows.map(({ high }) => high)),
              low: Math.min(...rows.map(({ low }) => low)),
              close: rows.at(-1)!.close,
              volume: rows.reduce((sum, { volume }) => sum + volume, 0),
            });
          const seed = async (symbol: string, week: SourcedCandle, rows = days) => {
            const around = [
              sip(dailyBar('2022-03-04', 61.46, 62.57, 19_184_446)),
              sip(dailyBar('2022-03-14', 57.97, 58.54, 21_148_523)),
            ];
            await upsertCandlesDetailed(db, 'stocks', symbol, '1d', [...rows, ...around]);
            await upsertCandlesDetailed(db, 'stocks', symbol, '1w', [week]);
            await db.query(
              `insert into public.data_quality_jobs (venue, symbol, interval, mode)
               values ('stocks', $1, '1d', 'tail')`,
              [symbol],
            );
          };
          await seed('KO', weekOf(wholeDays));
          // A quiet Tuesday, as thin stocks have them: the week holds what its days hold.
          await seed('QUIET', weekOf(days));
          // Just inside the tolerance: Alpaca restates volumes a little all the time.
          await seed('ALMOST', { ...weekOf(days), volume: weekOf(days).volume / 0.951 });
          // Yahoo counts another volume, so its week and its days say nothing about Alpaca's.
          await seed('YWEEK', { ...weekOf(wholeDays), sourceProvider: 'yahoo' });
          await seed(
            'YDAY',
            weekOf(wholeDays),
            days.map((day, index) => (index === 3 ? { ...day, sourceProvider: 'yahoo' } : day)),
          );
          // A 2:1 split that has moved the week and not its days yet: another price, twice the volume.
          const split = weekOf(days);
          await seed('SPLIT', {
            ...split,
            open: split.open / 2,
            high: split.high / 2,
            low: split.low / 2,
            close: split.close / 2,
            volume: split.volume * 2,
          });
          // Its week finds a short day first: a month would only ask for the same days again.
          const around = ['2022-02-28', '2022-04-01'].map((date) => sip(dailyBar(date, 60, 60)));
          await seed('MONTH', weekOf(days), [...days, ...around]);
          const march = { ...weekOf(days), time: Date.parse('2022-03-01T05:00:00Z'), close: 58.54 };
          await upsertCandlesDetailed(db, 'stocks', 'MONTH', '1M', [
            { ...march, volume: march.volume * 2 },
          ]);

          const storedDays = async (symbol: string) =>
            (
              await db.query(
                `select time, open, high, low, close, volume, source_provider as "sourceProvider"
                   from public.market_candles
                  where symbol = $1 and interval = '1d' and time between $2 and $3 order by time`,
                [symbol, wholeDays[0]!.time, wholeDays.at(-1)!.time],
              )
            ).rows;
          const outcomes: CandleAuditResult[] = [];
          const reverified: SipDailySession[] = [];
          const sweep = () =>
            auditLakeConsistency(db, {
              batchSize: 10,
              pause: async () => undefined,
              save: (issue) => saveQualityIssue(db, 'candles', issue),
              resolve: (keys) => resolveQualityIssues(db, keys),
              reverify: async (session) => {
                reverified.push(session);
                const { symbol, time, lastTime } = session;
                const { job: weekJob, options } = stockDailySessionAudit(symbol, time, lastTime);
                outcomes.push(
                  await auditCandleSeries(db, weekJob, {
                    now: Date.now(),
                    timeoutMs: 5_000,
                    ...options,
                  }),
                );
              },
              checkpoint: async () => undefined,
            });
          const issues = async () =>
            (
              await db.query(
                `select issue_key, status, details from public.data_quality_issues order by issue_key`,
              )
            ).rows;

          await withProviders({ now: '2026-12-25T12:00:00Z', sessions: whole }, async (requests) => {
            const first = await sweep();
            assert.deepEqual(reverified, [
              { symbol: 'KO', time: wholeDays[0]!.time, lastTime: wholeDays[4]!.time },
            ]);
            assert.equal(first.findings.period_volume_mismatch, 1);
            assert.equal(first.findings.period_close_mismatch, 1);
            assert.equal(outcomes[0]!.status, 'repaired');
            assert.deepEqual(outcomes[0]!.details.revisedTimes, [tuesday]);
            assert.deepEqual(await storedDays('KO'), wholeDays);
            // The calendar, Alpaca's days and Yahoo's, and nothing for the other stocks.
            assert.equal(requests.length, 3);
            const [ko, splitIssue, ...others] = await issues();
            assert.deepEqual(others, []);
            assert.equal(ko.issue_key, 'consistency:stocks:KO:period_volume_mismatch');
            assert.deepEqual(ko.details.samples, [
              {
                interval: '1w',
                period: '2022-03-07',
                time: Date.parse('2022-03-07T05:00:00Z'),
                volume: 134_862_982,
                dailyVolume: 107_442_093,
                firstDailyTime: wholeDays[0]!.time,
                lastDailyTime: wholeDays[4]!.time,
                sessions: 5,
              },
            ]);
            assert.equal(splitIssue.issue_key, 'consistency:stocks:SPLIT:period_close_mismatch');

            const second = await sweep();
            assert.equal(second.findings.period_volume_mismatch, 0);
            assert.equal(second.reverified, 0);
            assert.deepEqual(
              (await issues()).map(({ issue_key, status }) => [issue_key, status]),
              [
                ['consistency:stocks:KO:period_volume_mismatch', 'resolved'],
                ['consistency:stocks:SPLIT:period_close_mismatch', 'open'],
              ],
            );
          });
          assert.deepEqual(await storedDays('QUIET'), days);
        },
      );

      await context.test(
        'a stored-basis rebase restarts the walks no worker holds, and the state follows the daily one',
        async () => {
          await db.query(`delete from public.data_quality_jobs where symbol in ('BASIS', 'OTHER')`);
          await db.query(
            `insert into public.data_quality_jobs
               (venue, symbol, interval, mode, cursor, attempts, next_check_at, checked_at, status,
                lease_token, locked_until)
             values
               ('stocks', 'BASIS', '1d', 'history', 1700000000000, 4, now() + interval '1 day',
                now() - interval '1 hour', 'unresolved', null, null),
               ('stocks', 'BASIS', '1w', 'history', 1600000000000, 0, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', null, null),
               ('stocks', 'BASIS', '1M', 'history', null, 0, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', null, now() - interval '1 minute'),
               ('stocks', 'BASIS', '1h', 'history', 1690000000000, 2, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', null, null),
               ('stocks_extended', 'BASIS', '5m', 'history', 1690000000000, 0,
                now() + interval '1 day', now() - interval '1 hour', 'healthy', null, null),
               ('stocks', 'BASIS', '4h', 'history', 1680000000000, 1, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', gen_random_uuid(), now() + interval '1 minute'),
               ('stocks', 'BASIS', '1d', 'tail', 1500000000000, 3, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', null, null),
               ('stocks', 'OTHER', '1d', 'history', 1700000000000, 4, now() + interval '1 day',
                now() - interval '1 hour', 'healthy', null, null)`,
          );
          const jobs = async () =>
            (
              await db.query(
                `select venue || ':' || symbol || ':' || interval || ':' || mode as job, cursor,
                        attempts, round(extract(epoch from next_check_at - now()) / 3600)::int as hours,
                        coalesce(priority_until > now() + interval '1 day', false) as prioritized
                   from public.data_quality_jobs where symbol in ('BASIS', 'OTHER')
                  order by 1`,
              )
            ).rows;
          const untouched = { hours: 24, prioritized: false };
          const restarted = { cursor: null, attempts: 0, hours: 0 };

          assert.equal(await selectStoredBasisState(db, 'BASIS'), null);
          const rebase = await requestHistoryRebase(db, 'BASIS');
          assert.equal(rebase.restarted, 5);
          const databaseNow = Number(
            (await db.query(`select floor(extract(epoch from now()) * 1000)::bigint as now`))
              .rows[0].now,
          );
          assert.ok(
            rebase.requestedAt! <= databaseNow && rebase.requestedAt! > databaseNow - 5_000,
          );
          assert.deepEqual(await jobs(), [
            // Daily, weekly and monthly walks take the history lane's priority, the last two after
            // the daily one; an expired lease (1M) does not hold a job.
            { job: 'stocks:BASIS:1M:history', ...restarted, hours: 1, prioritized: true },
            { job: 'stocks:BASIS:1d:history', ...restarted, prioritized: true },
            { job: 'stocks:BASIS:1d:tail', cursor: 1500000000000, attempts: 3, ...untouched },
            { job: 'stocks:BASIS:1h:history', ...restarted, prioritized: false },
            { job: 'stocks:BASIS:1w:history', ...restarted, hours: 1, prioritized: true },
            // A worker holds this one.
            { job: 'stocks:BASIS:4h:history', cursor: 1680000000000, attempts: 1, ...untouched },
            { job: 'stocks:OTHER:1d:history', cursor: 1700000000000, attempts: 4, ...untouched },
            { job: 'stocks_extended:BASIS:5m:history', ...restarted, prioritized: false },
          ]);

          // The state: the issue's recorded sessions and request time, beside the daily walk.
          const session = Date.parse('2026-02-02T14:30:00Z');
          const sample = {
            time: session,
            verdict: 'off' as const,
            storedClose: 10,
            providerClose: 5,
          };
          await upsertCandlesDetailed(db, 'stocks', 'BASIS', '1d', [candle(session)]);
          await saveQualityIssue(
            db,
            'candles',
            buildStoredBasisIssue(
              'BASIS',
              STORED_BASIS_MISMATCH,
              // The lake does not store the second one (the owner reset the series).
              [sample, { ...sample, time: session + 86_400_000 }],
              { rebaseRequestedAt: rebase.requestedAt, restarts: 1 },
              5,
            ),
          );
          const state = async () => selectStoredBasisState(db, 'BASIS');
          assert.deepEqual(await state(), {
            status: 'open',
            kind: STORED_BASIS_MISMATCH,
            sessions: [session],
            rebaseRequestedAt: rebase.requestedAt,
            restarts: 1,
            // The walk has not stepped since the restart.
            walkedTo: Number.MAX_SAFE_INTEGER,
          });
          const walk = (cursor: number | null, status: string) =>
            db.query(
              `update public.data_quality_jobs
                  set cursor = $1, status = $2, checked_at = now() + interval '1 second'
                where venue = 'stocks' and symbol = 'BASIS' and interval = '1d' and mode = 'history'`,
              [cursor, status],
            );
          await walk(1650000000000, 'repaired');
          assert.equal((await state())!.walkedTo, 1650000000000, 'mid-walk');
          await walk(null, 'unavailable');
          assert.equal(
            (await state())!.walkedTo,
            Number.MAX_SAFE_INTEGER,
            'the first window failed',
          );
          await walk(null, 'repaired');
          assert.equal((await state())!.walkedTo, 0, 'the cycle finished');

          // A closed issue keeps its request time, which bounds the next restart.
          await resolveQualityIssues(db, [storedBasisIssueKey('BASIS')]);
          const closed = await state();
          assert.equal(closed!.status, 'resolved');
          assert.equal(closed!.rebaseRequestedAt, rebase.requestedAt);

          // The days are right again: the weekly and monthly walks alone start over, at once.
          await db.query(
            `insert into public.data_quality_jobs (venue, symbol, interval, mode)
             values ('stocks', 'BASIS', '1w', 'tail')`,
          );
          await db.query(
            `update public.data_quality_jobs
                set cursor = 1600000000000, attempts = 2, next_check_at = now() + interval '1 day',
                    priority_until = null
              where symbol in ('BASIS', 'OTHER')`,
          );
          const walked = await jobs();
          await requestPeriodWalks(db, 'BASIS');
          assert.deepEqual(
            await jobs(),
            walked.map((row) =>
              ['stocks:BASIS:1M:history', 'stocks:BASIS:1w:history'].includes(row.job)
                ? { job: row.job, ...restarted, prioritized: true }
                : row,
            ),
          );
          // One a worker holds is left to it.
          await db.query(
            `update public.data_quality_jobs
                set cursor = 1600000000000, lease_token = gen_random_uuid(),
                    locked_until = now() + interval '1 minute'
              where symbol = 'BASIS' and interval = '1w'`,
          );
          await requestPeriodWalks(db, 'BASIS');
          assert.equal(
            (await jobs()).find((row) => row.job === 'stocks:BASIS:1w:history').cursor,
            1600000000000,
          );
          await db.query(
            `update public.data_quality_jobs set lease_token = null, locked_until = null
              where symbol = 'BASIS' and interval = '1w'`,
          );

          // A worker holds the daily walk: the others restart and no request time is returned.
          await db.query(
            `update public.data_quality_jobs
                set lease_token = gen_random_uuid(), locked_until = now() + interval '1 minute'
              where venue = 'stocks' and symbol = 'BASIS' and interval = '1d' and mode = 'history'`,
          );
          assert.deepEqual(await requestHistoryRebase(db, 'BASIS'), {
            restarted: 4,
            requestedAt: null,
          });
          // A stock with no daily walk and no issue.
          assert.equal(await selectStoredBasisState(db, 'NOSUCH'), null);
          assert.deepEqual(await requestHistoryRebase(db, 'NOSUCH'), {
            restarted: 0,
            requestedAt: null,
          });
        },
      );
      await context.test(
        'weeks a split left behind are rewritten under any rank, and stay right',
        async () => {
          await reset();
          // Six weeks after a 1:10. Yahoo serves the last two: its history was cut, as PASG's.
          const mondays = Array.from(
            { length: 6 },
            (_, week) => Date.UTC(2026, 7, 3, 13, 30) + week * 7 * 86_400_000,
          );
          const row = (
            time: number,
            price: number,
            sourceProvider: SourcedCandle['sourceProvider'],
          ): SourcedCandle => ({
            time,
            open: price,
            high: price + 1,
            low: price - 1,
            close: price,
            volume: 500,
            sourceProvider,
          });
          const keyOf = (week: number) => mondays[0]! - 9.5 * 3_600_000 + week * 7 * 86_400_000;
          const daily = mondays.map((time, week) => row(time, 50 + week, 'alpaca_sip'));
          const oldPrice = (week: number, sourceProvider: SourcedCandle['sourceProvider']) => ({
            ...row(keyOf(week), (50 + week) / 10, sourceProvider),
            high: (51 + week) / 10,
            low: (49 + week) / 10,
          });
          await upsertCandlesDetailed(db, 'stocks', 'LEFT', '1d', daily);
          await upsertCandlesDetailed(db, 'stocks', 'LEFT', '1w', [
            oldPrice(0, 'alpaca_sip'),
            oldPrice(1, 'alpaca_sip'),
            oldPrice(2, 'alpaca_sip'),
            oldPrice(3, 'alpaca_sip'),
            // Disputed: the provider's bar is Yahoo's, and the stored one outranks it.
            oldPrice(4, 'alpaca_sip'),
            row(keyOf(5), 55, 'alpaca_sip'),
          ]);
          const served = [row(keyOf(4), 54, 'yahoo'), row(keyOf(5), 55, 'alpaca_sip')];
          let answer: SourcedCandle[] = daily;
          const audit = (auditDb: Db = db) =>
            auditCandleSeries(
              auditDb,
              { venue: 'stocks', symbol: 'LEFT', interval: '1w', mode: 'history', cursor: null },
              { now, timeoutMs: 1_000 },
              {
                ...defaultCandleAuditIo,
                fetch: async (_symbol, interval, start, end) => ({
                  candles: interval === '1d' ? answer : served,
                  provider: 'yahoo',
                  providers: ['yahoo'],
                  degraded: false,
                  coverageStart: start,
                  coverageEnd: end,
                }),
                // The days as served, and none since, so that the upsert judges SIP's word alone.
                selectProvenDays: async (_symbol, _from, days) => ({
                  days: [...days],
                  prices: [],
                  sipCandles: [],
                }),
              },
            );
          const weeks = async () =>
            (
              await db.query(
                `select time, open, high, low, close, volume, source_provider as "sourceProvider"
                   from public.market_candles where symbol = 'LEFT' and interval = '1w' order by time`,
              )
            ).rows;
          const right = [
            ...[0, 1, 2, 3].map((week) => ({ ...daily[week], time: keyOf(week) })),
            ...served,
          ];
          const repaired = await audit();
          assert.equal(repaired.status, 'repaired');
          assert.equal(repaired.remaining, 0);
          assert.deepEqual(repaired.details.leftBehind, { replaced: 1, rebuilt: 4 });
          assert.deepEqual(await weeks(), right);
          const again = await audit();
          assert.equal(again.status, 'healthy');
          assert.equal(again.changed, 0);
          assert.deepEqual(await weeks(), right);

          // Yahoo has cut the stock, so SIP alone serves the older days. The stored weeks that jump
          // where the split was are replaced (HKIT). Right ones stay beside days SIP has wrong (BSFC).
          answer = daily.map((row, week) => (week < 4 ? { ...row, isUnproven: true } : row));
          await upsertCandlesDetailed(
            db,
            'stocks',
            'LEFT',
            '1w',
            [0, 1, 2, 3].map((week) => oldPrice(week, 'alpaca_sip')),
          );
          assert.equal((await audit()).status, 'repaired');
          assert.deepEqual(await weeks(), right);
          const wrongDays = daily.map((row, week) =>
            week < 4
              ? { ...oldPrice(week, 'alpaca_sip'), time: row.time, isUnproven: true as const }
              : row,
          );
          answer = wrongDays;
          await db.query(
            "delete from public.market_candles where symbol = 'LEFT' and interval = '1d'",
          );
          await upsertCandlesDetailed(
            db,
            'stocks',
            'LEFT',
            '1d',
            wrongDays.map(({ isUnproven: _isUnproven, ...row }) => row),
          );
          const kept = await audit();
          assert.equal(kept.status, 'healthy');
          assert.deepEqual(kept.details.leftBehind, { replaced: 0, rebuilt: 4 });
          assert.equal(kept.details.rejected, 4);
          assert.deepEqual(await weeks(), right);
          await upsertCandlesDetailed(db, 'stocks', 'LEFT', '1d', daily);
          answer = daily;

          // A chart saves the same series right after the audit's delete. It waits its turn: the lock
          // every writer of weeks takes comes before the rows, so neither can block the other.
          await upsertCandlesDetailed(db, 'stocks', 'LEFT', '1w', [oldPrice(4, 'alpaca_sip')]);
          let chartWrite: Promise<unknown> | undefined;
          const racing = {
            query: db.query.bind(db),
            connect: async () => {
              const client = await db.connect();
              return new Proxy(client, {
                get(target, property) {
                  if (property === 'query') {
                    return async (...args: Parameters<typeof client.query>) => {
                      const result = await Reflect.apply(target.query, target, args);
                      const isDelete = String(args[0]).startsWith(
                        'delete from public.market_candles',
                      );
                      if (isDelete && !chartWrite) {
                        chartWrite = upsertCandlesDetailed(db, 'stocks', 'LEFT', '1w', [
                          row(keyOf(6), 56, 'yahoo'),
                        ]);
                        chartWrite.catch(() => undefined);
                        await delay(200);
                      }
                      return result;
                    };
                  }
                  const value = Reflect.get(target, property);
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              });
            },
          } as unknown as Db;
          assert.equal((await audit(racing)).status, 'repaired');
          await chartWrite;
          assert.deepEqual(await weeks(), [...right, row(keyOf(6), 56, 'yahoo')]);
        },
      );
      await context.test(
        'a week and a month Yahoo no longer serves take the volume their day was completed with',
        async () => {
          await reset();
          // LEG, AES, AVB and ATKR: Yahoo serves one row, the last quote. SIP has completed Monday
          // 2021-04-19 since the lake built its week and month from a tenth of the day.
          const short = openOf('2021-04-19');
          const dates = Array.from({ length: 61 }, (_, index) =>
            new Date(Date.UTC(2021, 2, 29) + index * 86_400_000).toISOString().slice(0, 10),
          ).filter((date) => ![0, 6].includes(new Date(date).getUTCDay()) && date !== '2021-04-02');
          const sessions: SessionRow[] = [
            ...dates.map((date): SessionRow => [date, 50, 50.5, null, 1_000]),
            ['2026-12-04', 52, 52.2, 52.2, 1_000, 1_000],
          ];
          const whole = sessions.map(
            ([date, open, close]): SourcedCandle => ({
              ...dailyBar(date, open, close!),
              sourceProvider: 'alpaca_sip',
            }),
          );
          const partial = whole.map((bar) => (bar.time === short ? { ...bar, volume: 100 } : bar));
          const barOf = (from: string, count: number, volume: number): SourcedCandle => ({
            ...whole[0]!,
            time: openOf(from) - 9.5 * HOUR,
            volume: count * 1_000 - 1_000 + volume,
          });
          let throughToday = sessions;
          const sessionsOf = (url: URL) =>
            Date.parse(url.searchParams.get('end') ?? '') > Date.parse('2026-01-01')
              ? throughToday
              : sessions;
          const scenario = { now: '2026-12-26T15:00:00Z', sessions, sessionsOf };
          await withProviders(scenario, async () => {
            const audit = (
              interval: Interval,
              cursor: number | null = null,
              io = defaultCandleAuditIo,
            ) =>
              auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'CUT', interval, mode: 'history', cursor },
                { now: Date.now(), timeoutMs: 5_000 },
                io,
              );
            const volumeAt = async (interval: Interval, time: number) =>
              (
                await db.query(
                  `select volume from public.market_candles
                    where symbol = 'CUT' and interval = $1 and time = $2`,
                  [interval, time],
                )
              ).rows[0]?.volume;
            const week = openOf('2021-04-19') - 9.5 * HOUR;
            const month = openOf('2021-04-01') - 9.5 * HOUR;
            await upsertCandlesDetailed(db, 'stocks', 'CUT', '1d', partial);
            await upsertCandlesDetailed(db, 'stocks', 'CUT', '1w', [
              barOf('2021-04-12', 5, 1_000),
              barOf('2021-04-19', 5, 100),
            ]);
            await upsertCandlesDetailed(db, 'stocks', 'CUT', '1M', [barOf('2021-04-01', 21, 100)]);

            // While the lake's day is the short one, its week is no better known.
            assert.equal((await audit('1w')).details.leftBehind, undefined);
            assert.equal(await volumeAt('1w', week), 4_100);

            assert.equal((await audit('1d', Date.UTC(2021, 11, 1))).status, 'repaired');
            assert.equal(await volumeAt('1d', short), 1_000);
            // Only the bounded answer confirms Monday. SIP's answer through today can disagree
            // on volume, disagree on price, or omit that day entirely.
            for (const monday of [
              ['2021-04-19', 50, 50.5, null, 100],
              ['2021-04-19', 50, 51, null, 1_000],
              null,
            ] as const) {
              throughToday = sessions.flatMap((row): SessionRow[] => {
                if (row[0] !== '2021-04-19') return [row];
                return monday ? [[...monday]] : [];
              });
              assert.equal((await audit('1w')).details.leftBehind, undefined);
              assert.equal(await volumeAt('1w', week), 4_100);
              assert.equal((await audit('1M')).details.leftBehind, undefined);
              assert.equal(await volumeAt('1M', month), 20_100);
            }
            throughToday = sessions;
            // Without the calendar the days are not known to be all of them.
            const unanswered = await audit('1w', null, {
              ...defaultCandleAuditIo,
              fetchSessions: () => Promise.reject(new Error('unavailable')),
            });
            assert.equal(unanswered.status, 'unresolved');
            assert.equal(unanswered.details.leftBehind, 'unanswered');
            assert.equal(await volumeAt('1w', week), 4_100);
            for (const [interval, time, volume] of [
              ['1w', week, 5_000],
              ['1M', month, 21_000],
            ] as const) {
              const repaired = await audit(interval);
              assert.equal(await volumeAt(interval, time), volume, interval);
              assert.deepEqual(repaired.details.leftBehind, { replaced: 0, rebuilt: 1 });
              assert.equal(repaired.details.rejected, 0);
              const again = await audit(interval);
              assert.deepEqual([again.status, again.changed], ['healthy', 0]);
            }
          });
        },
      );
      await context.test(
        'the pass selects every audited daily stock once, and charted stocks by their live claims',
        async () => {
          await db.query('truncate public.data_quality_jobs, public.market_fetch_windows');
          await db.query(
            `insert into public.data_quality_jobs (venue, symbol, interval, mode, status) values
               ('stocks', 'SPY', '1d', 'tail', 'healthy'), ('stocks', 'SPY', '1d', 'history', 'healthy'),
               ('stocks', 'SPY', '1h', 'tail', 'healthy'), ('stocks', 'BRK.B', '1d', 'tail', 'pending'),
               ('stocks', 'AAPL', '1d', 'tail', 'unavailable'), ('indices', '^GSPC', '1d', 'tail', 'healthy'),
               ('stocks', 'ONLYWK', '1w', 'tail', 'healthy')`,
          );
          const pass: (string | null)[] = [];
          for (
            let next = await selectNextStock(db, null);
            ;
            next = await selectNextStock(db, next)
          ) {
            pass.push(next);
            if (next === null) break;
          }
          assert.deepEqual(pass, ['AAPL', 'BRK.B', 'SPY', null]);

          await db.query(
            `insert into public.market_fetch_windows
               (venue, symbol, interval, provider, window_start, window_end, claim_bucket_start)
             select venue, symbol, interval, 'yahoo', 1, 2,
                    floor(extract(epoch from now() - age) * 1000)::bigint
               from (values ('stocks', 'SNDK', '1d', interval '10 seconds'),
                            ('stocks', 'SNDK', '5m', interval '20 seconds'),
                            ('stocks_extended', 'ENVX', '5m', interval '30 seconds'),
                            ('stocks', 'CLOSED', '1d', interval '10 minutes'),
                            ('indices', '^GSPC', '1d', interval '10 seconds'))
                 as claim (venue, symbol, interval, age)`,
          );
          assert.deepEqual(await selectChartedStocks(db), ['ENVX', 'SNDK']);
        },
      );
      await context.test(
        "stored intraday bars off their days are found, audited again, and end on the days' price",
        async () => {
          await reset();
          await db.query('truncate public.data_quality_jobs, public.market_candles_quarantine');
          const now = '2026-12-22T09:00:00Z';
          const intervals = ['5m', '15m', '1h', '4h'] as const;
          const seedJobs = (symbol: string, venue: Venue, series: readonly string[]) =>
            db.query(
              `insert into public.data_quality_jobs (venue, symbol, interval, mode)
               select $2, $1, unnest($3::text[]), 'history'`,
              [symbol, venue, series],
            );
          const store = (
            symbol: string,
            interval: Interval,
            candles: SourcedCandle[],
            venue: Venue = 'stocks',
          ) => upsertCandlesDetailed(db, venue, symbol, interval, candles);
          const sipDays = (rows: readonly SessionRow[], closes: readonly number[]) =>
            rows.map(
              ([date, open, close], index): SourcedCandle => ({
                ...dailyBar(date, (open * closes[index]!) / close, closes[index]!, 1_000_000),
                sourceProvider: 'alpaca_sip',
              }),
            );
          /** Every bar SIP serves for the sessions, at the price it serves them, times a factor. */
          const servedBars = async (
            symbol: string,
            interval: Interval,
            rows: readonly SessionRow[],
            factor = 1,
          ): Promise<SourcedCandle[]> => {
            const { candles, contested } = await fetchStockCandlesForPersistence(
              symbol,
              interval,
              openOf(rows[0]![0]) - 9.5 * HOUR,
              openOf(rows.at(-1)![0]) + 14 * HOUR,
              10_000,
              5_000,
            );
            return [
              ...(contested?.sessions.flatMap((session) => session.candles) ?? []),
              ...candles,
            ].map((bar) => ({
              ...bar,
              open: bar.open * factor,
              high: bar.high * factor,
              low: bar.low * factor,
              close: bar.close * factor,
            }));
          };
          /** What the worker's pass does with a stock: the statuses of its aimed audits. */
          const settle = async (symbol: string): Promise<string[]> => {
            const statuses: string[] = [];
            for (const series of await findOffLevelSeries(db, symbol)) {
              const { venue, interval } = series;
              for (const window of planLevelWindows(series, Date.now())) {
                const result = await auditCandleSeries(
                  db,
                  { venue, symbol, interval, mode: 'history', cursor: null },
                  { now: Date.now(), timeoutMs: 5_000, window },
                );
                statuses.push(`${interval} ${result.status}`);
              }
            }
            return statuses;
          };
          const sessionCloses = async (symbol: string, interval: string) => {
            const { rows } = await db.query<{ date: string; close: number }>(
              `select date, close from (
                 select (to_timestamp(time / 1000.0) at time zone 'America/New_York')::date::text as date,
                        close, time,
                        row_number() over (partition by (to_timestamp(time / 1000.0)
                          at time zone 'America/New_York')::date order by time desc) as place
                   from public.market_candles where symbol = $1 and interval = $2) as bars
                where place = 1 order by date`,
              [symbol, interval],
            );
            return rows.map(({ date, close }) => [date, close]);
          };
          const revisions = async (symbol: string) =>
            (
              await db.query(
                `select interval, revision::text from public.market_series_revisions
                  where symbol = $1 and interval <> '1d' order by interval`,
                [symbol],
              )
            ).rows;

          // SKYD: the days were restored to 9.27 and before, the bars are as Alpaca serves them.
          await withProviders({ now, sessions: SKYD }, async () => {
            const right = SKYD.map(([date, , , yahoo]) => [date, yahoo]);
            await seedJobs('SKYD', 'stocks', [...intervals, '30m']);
            await store(
              'SKYD',
              '1d',
              sipDays(
                SKYD,
                SKYD.map((row) => row[3]!),
              ),
            );
            for (const interval of intervals) {
              await store('SKYD', interval, await servedBars('SKYD', interval, SKYD));
            }
            assert.equal(await selectNextIntradayStock(db, null), 'SKYD');
            assert.equal(await selectNextIntradayStock(db, 'SKYD'), null);
            assert.deepEqual(
              (await findOffLevelSeries(db, 'SKYD')).map((series) => [
                series.interval,
                series.sessions,
                series.offTimes,
                series.dailyClose,
                series.intradayClose,
              ]),
              ['15m', '1h', '4h', '5m'].map((interval) => [
                interval,
                5,
                ['2026-10-13', '2026-10-12', '2026-10-09'].map(openOf),
                9.27,
                7.07,
              ]),
            );
            assert.deepEqual(
              await settle('SKYD'),
              ['15m', '1h', '4h', '5m'].map((interval) => `${interval} repaired`),
            );
            assert.deepEqual(await findOffLevelSeries(db, 'SKYD'), []);
            for (const interval of intervals) {
              assert.deepEqual(await sessionCloses('SKYD', interval), right, interval);
            }
            // The next walk and tail audits confirm them, and a chart's new page is right as well.
            const settled = await revisions('SKYD');
            for (const interval of intervals) {
              const result = await auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'SKYD', interval, mode: 'history', cursor: null },
                {
                  now: Date.now(),
                  timeoutMs: 5_000,
                  window: { start: openOf('2026-10-09'), end: openOf('2026-10-16') },
                },
              );
              assert.deepEqual([result.status, result.changed], ['healthy', 0], interval);
            }
            assert.deepEqual(await revisions('SKYD'), settled);
            const page = await getLakeCandles(db, {
              venue: 'stocks',
              symbol: 'SKYD',
              interval: '30m',
              limit: 60,
              end: openOf('2026-10-14') + 6 * HOUR,
            });
            assert.equal(page.source, 'upstream');
            assert.deepEqual(await sessionCloses('SKYD', '30m'), right.slice(0, 4));
          });
          // Alpaca's false prices cannot come back while Yahoo is unreadable: the audit asks again.
          await withProviders(
            { now: '2026-12-22T10:00:00Z', sessions: SKYD, refuse: isYahooDaily },
            async () => {
              const settled = await revisions('SKYD');
              const result = await auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'SKYD', interval: '5m', mode: 'history', cursor: null },
                {
                  now: Date.now(),
                  timeoutMs: 5_000,
                  window: { start: openOf('2026-10-09'), end: openOf('2026-10-16') },
                },
              );
              assert.deepEqual([result.status, result.changed], ['unresolved', 0]);
              assert.deepEqual(await revisions('SKYD'), settled);
            },
          );

          // A real 1:50 split. Both providers serve every session on the new price.
          const split: SessionRow[] = [
            ['2026-11-24', 11.2, 11.4, 11.4],
            ['2026-11-25', 11.4, 9.5, 9.5],
            ['2026-11-27', 9.75, 10.76, 10.76],
            ['2026-12-01', 12, 12.89, 12.89],
            ['2026-12-02', 12.5, 12.2, 12.2],
          ];
          const before = split.slice(0, 3);
          const closes = split.map((row) => row[2]);
          const oldCloses = closes.map((close, index) => (index < 3 ? close / 50 : close));
          await withProviders({ now, sessions: split }, async () => {
            for (const symbol of ['DAYS', 'BARS']) {
              await seedJobs(symbol, 'stocks', ['5m']);
              await store(symbol, '1d', sipDays(split, oldCloses));
              const [first, second, ...later] = [
                ...(await servedBars(symbol, '5m', before, 1 / 50)),
                ...(await servedBars(symbol, '5m', split.slice(3))),
              ];
              // Yahoo stored one of them first. SIP serves that time, so its bar replaces it.
              await store(symbol, '5m', [
                first!,
                { ...second!, sourceProvider: 'yahoo' },
                ...later,
              ]);
            }
            const right = split.map(([date, , close]) => [date, close]);
            // The bars go first: beside days still on the old price they move all the same.
            assert.deepEqual(await findOffLevelSeries(db, 'BARS'), []);
            const window = { start: openOf('2026-11-24'), end: openOf('2026-12-03') };
            const audit = () =>
              auditCandleSeries(
                db,
                { venue: 'stocks', symbol: 'BARS', interval: '5m', mode: 'history', cursor: null },
                { now: Date.now(), timeoutMs: 5_000, window },
              );
            assert.equal((await audit()).status, 'repaired');
            assert.deepEqual(await sessionCloses('BARS', '5m'), right);
            // Now the days are the ones left behind. The pass finds a difference and changes nothing.
            assert.deepEqual(await settle('BARS'), ['5m healthy']);
            assert.deepEqual(await sessionCloses('BARS', '5m'), right);
            await store('BARS', '1d', sipDays(split, closes));
            assert.deepEqual(await findOffLevelSeries(db, 'BARS'), []);

            // The days go first. Yahoo left a quote at the close of a short day, a bar SIP lacks, and
            // one on the new price.
            await store('DAYS', '1d', sipDays(split, closes));
            const quote = (time: number, price: number): SourcedCandle => ({
              time,
              open: price,
              high: price,
              low: price,
              close: price,
              volume: 402_958,
              sourceProvider: 'yahoo',
            });
            const noon = openOf('2026-11-25') + 3 * HOUR;
            await store('DAYS', '5m', [
              quote(openOf('2026-11-27') + 6.5 * HOUR, 0.2153),
              quote(noon, 0.21),
              // A fifth below its session: too little for a split, so it stays.
              quote(openOf('2026-11-24') + 6.5 * HOUR, 9),
              quote(openOf('2026-12-01') + 6.5 * HOUR, 12.9),
              // SIP has nothing of this date to measure it by.
              quote(openOf('2026-11-26'), 0.22),
              // One of SIP's own: an audit moves those it serves.
              { ...quote(noon + HOUR, 0.21), sourceProvider: 'alpaca_sip' },
            ]);
            assert.deepEqual(
              (await findOffLevelSeries(db, 'DAYS')).map(({ offTimes, intradayClose }) => [
                offTimes,
                intradayClose,
              ]),
              [[['2026-11-27', '2026-11-25', '2026-11-24'].map(openOf), 0.2152]],
            );
            assert.deepEqual(await settle('DAYS'), ['5m repaired']);
            assert.deepEqual(await findOffLevelSeries(db, 'DAYS'), []);
            assert.deepEqual(await sessionCloses('DAYS', '5m'), [
              ['2026-11-24', 9],
              right[1],
              ['2026-11-26', 0.22],
              right[2],
              ['2026-12-01', 12.9],
              right[4],
            ]);
            const quarantined = await db.query(
              `select symbol, interval, time, close, volume, quarantine_reason
                 from public.market_candles_quarantine order by time`,
            );
            assert.deepEqual(
              quarantined.rows.map((row) => [
                row.symbol,
                row.interval,
                row.time,
                row.close,
                row.volume,
              ]),
              [
                ['DAYS', '5m', noon, 0.21, 402_958],
                ['DAYS', '5m', openOf('2026-11-27') + 6.5 * HOUR, 0.2153, 402_958],
              ],
            );
            // AAOG on 2026-11-30 and 2026-12-01: a closing auction 10% above the last trade, and a session
            // of which a request that began in it had moved all bars but the first.
            await seedJobs('EDGE', 'stocks', ['5m']);
            await store(
              'EDGE',
              '1d',
              sipDays(split, closes).map((day) =>
                day.time === openOf('2026-11-27') ? { ...day, high: 11.85, close: 11.85 } : day,
              ),
            );
            await store('EDGE', '5m', await servedBars('EDGE', '5m', split));
            const leftBehind = (await servedBars('EDGE', '5m', split, 1 / 50)).filter(
              ({ time }) => time >= openOf('2026-11-27') && time <= openOf('2026-12-01'),
            );
            await store('EDGE', '5m', leftBehind);
            assert.deepEqual(
              (await findOffLevelSeries(db, 'EDGE')).map(({ offTimes, intradayClose }) => [
                offTimes,
                intradayClose,
              ]),
              [[['2026-12-01', '2026-11-27'].map(openOf), leftBehind.at(-1)!.close]],
            );
            assert.deepEqual(await settle('EDGE'), ['5m repaired']);
            assert.deepEqual(await findOffLevelSeries(db, 'EDGE'), []);
            assert.deepEqual(await sessionCloses('EDGE', '5m'), right);
            // Alone in a series whose bars are right, such a quote is found as well. So is one twice as
            // high as the close, after a 2:1 split, on a day that opened a fifth above it.
            await store('DAYS', '5m', [
              quote(openOf('2026-11-24') + 6.5 * HOUR, 11.4),
              quote(openOf('2026-11-25') + 6.5 * HOUR, 19),
            ]);
            assert.deepEqual(await settle('DAYS'), ['5m repaired']);
            assert.deepEqual(await findOffLevelSeries(db, 'DAYS'), []);
            assert.deepEqual((await sessionCloses('DAYS', '5m')).slice(0, 2), right.slice(0, 2));
          });
        },
      );
      await context.test(
        "days from before a listing do not enter the lake, through no writer",
        async () => {
          await reset();
          const now = Date.parse('2026-12-26T12:00:00Z');
          const listing = openOf(DV_LISTING);
          const untraded = toStored(DV_UNTRADED, 'alpaca_sip');
          const traded = toStored(DV_TRADED, 'alpaca_sip');
          const sip = [...DV_UNTRADED, ...DV_TRADED];
          const period = (time: string, open: number): SourcedCandle => ({
            ...{ time: Date.parse(time), open, high: 38.28, low: 31.43, close: 35.21 },
            ...{ volume: 14_214_829, sourceProvider: 'alpaca_sip' },
          });
          const store = async (symbol: string, days: readonly SourcedCandle[]) => {
            await upsertCandlesDetailed(db, 'stocks', symbol, '1d', days);
            const [from, to] = [days[0]!.time, days.at(-1)!.time];
            await updateIngestionState(db, 'stocks', symbol, '1d', from, to, from, to, 86_400_000);
          };
          const storePeriods = async (symbol: string) => {
            await upsertCandlesDetailed(db, 'stocks', symbol, '1w', [
              period('2021-04-19T04:00:00Z', 35),
            ]);
            await upsertCandlesDetailed(db, 'stocks', symbol, '1M', [
              period('2021-04-01T04:00:00Z', 36.9),
            ]);
          };
          const start = async (symbol: string) =>
            (
              await db.query(
                `select min(candle.time) as first, count(*) filter (where volume = 0)::int as untraded,
                        min(state.oldest_time) as oldest
                   from public.market_candles as candle
                   left join public.market_ingestion_state as state using (venue, symbol, interval)
                  where candle.symbol = $1 and candle.interval = '1d'`,
                [symbol],
              )
            ).rows[0];
          const listed = { first: listing, untraded: 0, oldest: listing };
          const walk = (symbol: string, cursor = Date.parse('2022-03-16T00:00:00Z')) =>
            auditCandleSeries(
              db,
              { venue: 'stocks', symbol, interval: '1d', mode: 'history', cursor },
              { now, timeoutMs: 5_000 },
            );
          const page = (symbol: string) =>
            getLakeCandles(db, {
              ...{ venue: 'stocks', symbol, interval: '1d', limit: 300 },
              end: openOf('2021-04-26'),
            });

          // DV as production held it on the morning of 2026-12-26, Yahoo's history cut.
          await withListing({ sip, yahoo: { raw: DV_YAHOO_CUT } }, async () => {
            await store('DV', traded);
            await storePeriods('DV');
            const audited = await walk('DV');
            assert.equal(audited.status, 'healthy');
            assert.equal(audited.details.preListingDays, 185);
            assert.deepEqual(await start('DV'), listed);
            assert.equal((await page('DV')).candles[0]!.time, listing);
            assert.deepEqual(await start('DV'), listed);

            // Those already stored stay: a repair script takes them out, and they do not come back.
            await upsertCandlesDetailed(db, 'stocks', 'DV', '1d', untraded);
            assert.equal((await walk('DV')).status, 'healthy');
            assert.equal((await start('DV')).untraded, 185);
            await db.query(
              "delete from public.market_candles where symbol = 'DV' and interval = '1d' and volume = 0",
            );
            assert.equal((await walk('DV')).details.preListingDays, 185);
            await page('DV');
            assert.deepEqual(await start('DV'), listed);

            // A window that holds nothing but such days, still stored: the walk steps past it, and the
            // empty window below it settles the series again.
            await store('DVF', untraded);
            await upsertCandlesDetailed(db, 'stocks', 'DVF', '1d', traded);
            await storePeriods('DVF');
            const passed = await walk('DVF', openOf('2021-04-20') + HOUR);
            assert.equal(passed.status, 'unavailable');
            assert.equal(passed.details.reason, 'provider-empty-for-stored-history');
            assert.ok(passed.nextCursor !== null && passed.nextCursor < openOf('2020-07-27'));
            assert.equal((await walk('DVF', passed.nextCursor)).status, 'healthy');

            // Without the lake's weeks and months nothing shows the listing, and the days are stored.
            await store('DVX', traded);
            await walk('DVX');
            assert.equal((await start('DVX')).untraded, 185);
            // A stock listed before SIP's first session, without a trade until DV's first day.
            await store('DVY', [
              ...toStored([['2019-05-01', 30, 31, 29, 30.5, 1_000]], 'yahoo'),
              ...traded,
            ]);
            await storePeriods('DVY');
            await walk('DVY');
            assert.equal((await start('DVY')).untraded, 185);
          });

          // Alpaca's whole history lacks a day, or all of them: none is stored, and the walk stays until
          // an answer holds the days it judges.
          for (const [symbol, keep] of [
            ['DVD', (_row, at) => at !== 4],
            ['DVE', () => false],
            ['DVS', (_row, at) => at >= 185],
          ] as [string, (row: DayRow, at: number) => boolean][]) {
            let isBroken = true;
            const changeSip = (rows: DayRow[], isWhole: boolean) =>
              isWhole && isBroken ? rows.filter(keep) : rows;
            await withListing({ sip, yahoo: { raw: DV_YAHOO_CUT }, changeSip }, async () => {
              await store(symbol, traded);
              await storePeriods(symbol);
              for (let step = 0; step < 2; step += 1) {
                assert.equal((await walk(symbol)).status, 'unresolved');
                assert.equal((await page(symbol)).candles[0]!.time, listing);
                assert.deepEqual(await start(symbol), listed);
              }
              isBroken = false;
              assert.equal((await walk(symbol)).status, 'healthy');
              assert.deepEqual(await start(symbol), listed);
            });
          }
          // A trade in the walk's own answer is stored, though the whole history has none that day.
          const trade: DayRow = [DV_UNTRADED[4]![0], 35.1, 40, 30, 36.9, 200];
          const changeSip = (rows: DayRow[], isWhole: boolean) =>
            isWhole ? rows : rows.map((row) => (row[0] === trade[0] ? trade : row));
          await withListing({ sip, yahoo: { raw: DV_YAHOO_CUT }, changeSip }, async () => {
            await store('DVT', traded);
            await storePeriods('DVT');
            assert.equal((await walk('DVT')).status, 'unresolved');
            assert.deepEqual(await start('DVT'), {
              first: openOf(trade[0]),
              untraded: 0,
              oldest: listing,
            });
          });

          // A new stock both providers date: a chart's first request, and the backfill.
          const scenario = { sip, yahoo: { days: DV_TRADED, firstTrade: DV_LISTING } };
          await withListing(scenario, async () => {
            assert.equal((await page('DVN')).candles[0]!.time, listing);
            assert.equal((await start('DVN')).untraded, 0);
            await backfillSeries(
              db as pg.Pool,
              {
                venue: 'stocks',
                symbols: ['DVB'],
                intervals: ['1d'],
                from: Date.parse('2020-04-03T00:00:00Z'),
                to: Date.parse('2022-03-16T00:00:00Z'),
                sleepMs: 0,
                maxWindows: 3,
                tailOnly: false,
              },
              'DVB',
              '1d',
            );
            assert.deepEqual(await start('DVB'), listed);
          });

          // Yahoo is down: the days are not stored, and the walk asks again.
          const isYahoo = (url: URL): boolean => url.hostname === 'query2.finance.yahoo.com';
          await withListing({ ...scenario, refuse: isYahoo }, async () => {
            const waiting = await walk('DVW');
            assert.equal(waiting.status, 'unresolved');
            assert.equal((await start('DVW')).untraded, 0);
          });
        },
      );
      await context.test(
        "a walk puts SIP's bars over legacy ones down to the first session, at the times SIP has",
        async () => {
          await reset();
          // LMT. Its bars from before providers were recorded are adjusted for dividends too, so the
          // last one of a session closed at this share of the day.
          const sessions: SessionRow[] = [
            ['2020-07-27', 384.73, 382.09, 382.09],
            ['2021-03-05', 338.47, 340.43, 340.43],
            ['2022-01-20', 377.01, 375.13, 375.13],
            ['2024-06-21', 467.15, 467.6, 467.6],
            ['2026-12-21', 605.4, 609.81, 609.81],
          ];
          const legacyShares = [0.8378, 0.8552, 0.8877, 0.9486, 1];
          await withProviders({ now: '2026-12-22T09:00:00Z', sessions }, async () => {
            const auditNow = Date.now() - 600;
            const walk = async (interval: Interval): Promise<number> => {
              const walkJob: CandleAuditJob = { ...job, symbol: 'LMT', interval, mode: 'history' };
              let last: CandleAuditResult;
              do {
                last = await auditCandleSeries(db, walkJob, { now: auditNow, timeoutMs: 5_000 });
                assert.match(
                  last.status,
                  /healthy|repaired/,
                  `${interval}: ${last.details.reason}`,
                );
                walkJob.cursor = last.nextCursor;
              } while (walkJob.cursor !== null);
              return Number(last.details.start);
            };
            const bars = async (interval: Interval) =>
              (
                await db.query<{ time: number; close: number; source_provider: string }>(
                  `select time, close, source_provider from public.market_candles
                    where symbol = 'LMT' and interval = $1 order by time`,
                  [interval],
                )
              ).rows;
            // One of the 37 half-hour bars LMT and VSH hold outside trading hours. No walk moves it.
            const afterClose = candle(openOf('2022-01-20') + 7 * HOUR, 332.92);
            for (const interval of ['30m', '8h', '12h'] as const) {
              const served: SourcedCandle[] = [];
              for (const [index, row] of sessions.entries()) {
                const { candles } = await fetchStockCandlesForPersistence(
                  'LMT',
                  interval,
                  openOf(row[0]) - 9.5 * HOUR,
                  openOf(row[0]) + 14 * HOUR,
                  10_000,
                  5_000,
                );
                served.push(
                  ...candles.map((bar) => ({ ...bar, close: bar.close * legacyShares[index]! })),
                );
              }
              const legacy = [...served, ...(interval === '30m' ? [afterClose] : [])].map(
                (bar) => ({
                  ...bar,
                  low: Math.min(bar.low, bar.close),
                  sourceProvider: 'legacy' as const,
                }),
              );
              await upsertCandlesDetailed(db, 'stocks', 'LMT', interval, legacy);
              assert.equal(await walk(interval), ALPACA_HISTORY_START_MS);
              const stored = await bars(interval);
              const left = stored.filter(({ source_provider }) => source_provider !== 'alpaca_sip');
              assert.deepEqual(
                left.map(({ time, close }) => [time, close]),
                interval === '30m' ? [[afterClose.time, 332.92]] : [],
              );
              assert.equal(stored.length, legacy.length);
              const closes = sessions.map(
                ([date]) =>
                  stored.findLast(
                    ({ time, source_provider }) =>
                      source_provider === 'alpaca_sip' && time < openOf(date) + 6.5 * HOUR,
                  )!.close,
              );
              assert.deepEqual(
                closes,
                sessions.map(([, , close]) => close),
              );
            }
          });
        },
      );
      await context.test(
        'only SIP bars beside a traded day count as off: by one factor, or outside its range at an end',
        async () => {
          await reset();
          await db.query('truncate public.data_quality_jobs');
          const dates = ['2026-11-24', '2026-11-25', '2026-11-27'];
          const seed = async (
            symbol: string,
            venue: Venue,
            day: Partial<SourcedCandle>,
            bars: {
              open: number;
              close: number;
              sourceProvider: SourcedCandle['sourceProvider'];
              interval?: Interval;
              /** Hours from the session's open to each bar's. */
              hours?: number[];
            },
          ) => {
            const { open, close, sourceProvider, interval = '1h', hours = [0, 6] } = bars;
            await db.query(
              `insert into public.data_quality_jobs (venue, symbol, interval, mode)
               values ($2, $1, $3, 'history'), ('stocks', $1, '1d', 'history')`,
              [symbol, venue, interval],
            );
            const base = { open: 10, high: 10.2, low: 9.8, close: 10, volume: 1_000 };
            await upsertCandlesDetailed(
              db,
              'stocks',
              symbol,
              '1d',
              dates.map((date) => ({
                ...base,
                sourceProvider: 'alpaca_sip',
                ...day,
                time: openOf(date),
              })),
            );
            await upsertCandlesDetailed(
              db,
              venue,
              symbol,
              interval,
              dates.flatMap((date) =>
                hours.map((hour, index) => {
                  const priceAt = (bar: number) => open + ((close - open) * bar) / hours.length;
                  const [from, to] = [priceAt(index), priceAt(index + 1)];
                  return {
                    time: openOf(date) + hour * HOUR,
                    open: from,
                    high: Math.max(from, to),
                    low: Math.min(from, to),
                    close: to,
                    volume: 10,
                    sourceProvider,
                  };
                }),
              ),
            );
          };
          const flat = { open: 1.05, high: 1.05, low: 1.05, close: 1.05, volume: 0 };
          const sip = 'alpaca_sip' as const;
          const off = { open: 7.6, close: 7.6, sourceProvider: sip };
          await seed('OFF', 'stocks', {}, off);
          await seed('LATE', 'stocks_extended', {}, off);
          // The bar that holds the open starts before it, on the UTC grid. A fall in the morning hides
          // the factor from the ones after it.
          await seed(
            'MORNING',
            'stocks',
            { open: 14, high: 14 },
            { open: 10.64, close: 7.6, sourceProvider: sip, interval: '4h', hours: [-2.5, 1.5] },
          );
          // With extended hours these start at 04:00: no 12h bar opens inside the session.
          await seed(
            'LATE8',
            'stocks_extended',
            {},
            { ...off, interval: '8h', hours: [-5.5, 2.5] },
          );
          await seed('LATE12', 'stocks_extended', {}, { ...off, interval: '12h', hours: [-5.5] });
          // Trades before the open or after the close can lie outside the range of the session.
          const early = { close: 10, sourceProvider: sip, interval: '12h', hours: [-5.5] } as const;
          await seed('RISE12', 'stocks_extended', {}, { ...early, open: 8.5, hours: [-5.5] });
          await seed('FALL12', 'stocks_extended', {}, { ...early, open: 11.5, hours: [-5.5] });
          const wide = { high: 11.5 };
          await seed('EARLY', 'stocks_extended', wide, {
            open: 13,
            close: 10,
            sourceProvider: sip,
            hours: [-1.5, 0.5],
          });
          await seed('AFTER', 'stocks_extended', wide, {
            open: 10,
            close: 13,
            sourceProvider: sip,
            hours: [5.5, 6.5],
          });
          // The closing auction hides that both ends are off by one factor.
          await seed(
            'AUCTION',
            'stocks',
            { high: 11, close: 11 },
            { open: 0.2, close: 0.2, sourceProvider: sip },
          );
          // Sessions that are right but for their first bar, or for their last one.
          const at = (price: number) => ({ open: price, high: price, low: price, close: price });
          for (const [symbol, hour, price] of [
            ['HALF', 0, 0.2],
            ['TAIL', 6, 500],
          ] as const) {
            await seed(symbol, 'stocks', {}, { open: 10, close: 10, sourceProvider: sip });
            await upsertCandlesDetailed(db, 'stocks', symbol, '1h', [
              {
                time: openOf('2026-11-25') + hour * HOUR,
                volume: 10,
                ...at(price),
                sourceProvider: sip,
              },
            ]);
          }
          // A spin-off's tenth, inside the range of a wide day.
          await seed(
            'SPINOFF',
            'stocks',
            { low: 8.9, high: 11.5 },
            { open: 9, close: 9, sourceProvider: sip },
          );
          // A day of which only Yahoo's bars are stored is not compared.
          const monday = { time: openOf('2026-11-30'), volume: 10, ...at(10) };
          await upsertCandlesDetailed(db, 'stocks', 'HALF', '1d', [
            { ...monday, sourceProvider: 'alpaca_sip' },
          ]);
          await upsertCandlesDetailed(db, 'stocks', 'HALF', '1h', [
            { ...monday, sourceProvider: 'yahoo' },
          ]);
          // TAIT: Alpaca repeats a price after the stock has left its exchange.
          await seed('TAIT', 'stocks', flat, { open: 1.73, close: 1.73, sourceProvider: sip });
          // A closing auction far from the last trade, a wide day that ends elsewhere, and bars 8% outside
          // the day on either side.
          await seed('CROSS', 'stocks', wide, { open: 10, close: 11.5, sourceProvider: sip });
          await seed(
            'WIDE',
            'stocks',
            { low: 8, high: 12 },
            { open: 8, close: 12, sourceProvider: sip },
          );
          await seed('ABOVE', 'stocks', {}, { open: 10.3, close: 11.05, sourceProvider: sip });
          await seed('BELOW', 'stocks', {}, { open: 9.7, close: 9.1, sourceProvider: sip });
          // Yahoo's own bars, and rows from before providers were recorded.
          await seed(
            'OTC',
            'stocks',
            { sourceProvider: 'yahoo' },
            {
              open: 13,
              close: 13,
              sourceProvider: 'yahoo',
            },
          );
          await seed('LMT', 'stocks', {}, { open: 8.7, close: 8.7, sourceProvider: 'legacy' });
          const findAll = async (now: string) => {
            const found: [string, string, string][] = [];
            await withProviders({ now, sessions: [] }, async () => {
              let symbol = await selectNextIntradayStock(db, null);
              while (symbol !== null) {
                for (const { venue, offTimes, sessions } of await findOffLevelSeries(db, symbol)) {
                  found.push([symbol, venue, `${offTimes.length} of ${sessions}`]);
                }
                symbol = await selectNextIntradayStock(db, symbol);
              }
            });
            return found;
          };
          assert.deepEqual(await findAll('2026-12-01T22:00:00Z'), [
            ['AUCTION', 'stocks', '3 of 3'],
            ['HALF', 'stocks', '1 of 3'],
            ['LATE', 'stocks_extended', '3 of 3'],
            ['LATE12', 'stocks_extended', '3 of 3'],
            ['LATE8', 'stocks_extended', '3 of 3'],
            ['MORNING', 'stocks', '3 of 3'],
            ['OFF', 'stocks', '3 of 3'],
            ['SPINOFF', 'stocks', '3 of 3'],
            ['TAIL', 'stocks', '1 of 3'],
          ]);
          // On the evening of the last day its row can still be a chart's from before the close.
          assert.deepEqual((await findAll('2026-11-27T22:00:00Z')).at(-2), [
            'SPINOFF',
            'stocks',
            '2 of 2',
          ]);
        },
      );
    } finally {
      await roundedOutputDb.end();
      if (ownsFixture) {
        await db.query(`drop table if exists public.data_quality_jobs, public.data_quality_issues,
        public.data_quality_events, public.data_quality_leases, public.data_quality_github_issues,
        public.market_series_revisions, public.scanner_metrics, public.market_candles,
        public.market_fetch_windows, public.market_ingestion_state, public.market_candles_quarantine,
        public.market_candle_revisions cascade`);
        await db.query('drop function if exists public.record_market_series_revision() cascade');
      }
      await db.end();
    }
  },
);
