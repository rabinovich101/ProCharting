import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  createDb,
  findRecentEmptyWindowCoveringEnd,
  hasCandleAfter,
  selectBounds,
  selectCandleTimesAtSpanShares,
  selectLatestCandlesInRange,
  selectRangeCandles,
  upsertCandlesInTransaction,
  wasWindowFetchedRecently,
  type Db,
  type DbQueryExecutor,
} from '../src/db.ts';

/**
 * Index choice of the lake's per-series reads and of the weekly/monthly write check, planned by
 * real PostgreSQL over the real `market_candles` indexes. Statistics are taken, then newer daily
 * bars are written and not analyzed: the state production is in for every live tail, where the
 * planner estimates one row on both `market_candles_pk` and
 * `market_candles_venue_interval_time_idx` and, with the bounds visible at plan time, took the
 * census index (todo.md, "Database index and query audit (2026-12-08)"). Set
 * CANDLE_READ_PLANS_TEST_DATABASE_URL to an empty, disposable candle_read_plans_test database.
 */

const databaseUrl = process.env.CANDLE_READ_PLANS_TEST_DATABASE_URL;

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** 2024-01-01 14:30 UTC. */
const FIRST_DAILY_TIME = Date.UTC(2024, 0, 1, 14, 30);
/**
 * Monday 2019-01-07 00:00 UTC, a weekly row keyed at the start of its UTC week. The 300 weeks end
 * in 2024-09, before the last analyzed daily bar, so the newer daily bars lie past the histogram.
 */
const FIRST_WEEKLY_TIME = Date.UTC(2019, 0, 7);
const SYMBOL_COUNT = 200;
const ANALYZED_DAILY_BARS = 500;
const NEWER_DAILY_BARS = 5;
const WEEKLY_SYMBOL_COUNT = 5;
const WEEKLY_BARS = 300;

const dailyTime = (bar: number): number => FIRST_DAILY_TIME + bar * DAY_MS;
const fixtureSymbol = (index: number): string => `PLAN${String(index).padStart(3, '0')}`;

interface CapturedQuery {
  text: string;
  values: unknown[];
}

/** Passes every query through to `db` and keeps the ones `matches` selects. */
const capturingExecutor = (
  db: DbQueryExecutor,
  matches: (text: string) => boolean,
): { executor: Db; captured: CapturedQuery[] } => {
  const captured: CapturedQuery[] = [];
  const executor = {
    query: (text: string, values: unknown[] = []) => {
      if (matches(text)) captured.push({ text, values });
      return db.query(text, values);
    },
  };
  return { executor: executor as unknown as Db, captured };
};

interface PlannedIndexScan {
  indexName: string;
  indexCond: string;
}

/** Every index scan in an EXPLAIN (FORMAT JSON) tree, init plans and subplans included. */
const collectIndexScans = (node: unknown, scans: PlannedIndexScan[] = []): PlannedIndexScan[] => {
  if (Array.isArray(node)) {
    for (const child of node) collectIndexScans(child, scans);
  } else if (node !== null && typeof node === 'object') {
    const fields = node as Record<string, unknown>;
    if (typeof fields['Index Name'] === 'string') {
      scans.push({
        indexName: fields['Index Name'],
        indexCond: typeof fields['Index Cond'] === 'string' ? fields['Index Cond'] : '',
      });
    }
    for (const value of Object.values(fields)) collectIndexScans(value, scans);
  }
  return scans;
};

/** Plans the captured statement with its own bind values, as node-pg sends it. */
const plannedIndexScans = async (db: Db, query: CapturedQuery): Promise<PlannedIndexScan[]> => {
  const result = await db.query(`explain (format json) ${query.text}`, query.values);
  return collectIndexScans(result.rows[0]['QUERY PLAN']);
};

const describeScans = (scans: readonly PlannedIndexScan[]): string =>
  scans.map((scan) => `${scan.indexName} [${scan.indexCond}]`).join('; ') || 'no index';

/** The relation of every sequential scan in an EXPLAIN (FORMAT JSON) tree. */
const collectSeqScanRelations = (node: unknown, relations: string[] = []): string[] => {
  if (Array.isArray(node)) {
    for (const child of node) collectSeqScanRelations(child, relations);
  } else if (node !== null && typeof node === 'object') {
    const fields = node as Record<string, unknown>;
    if (fields['Node Type'] === 'Seq Scan' && typeof fields['Relation Name'] === 'string') {
      relations.push(fields['Relation Name']);
    }
    for (const value of Object.values(fields)) collectSeqScanRelations(value, relations);
  }
  return relations;
};

/**
 * The statements of a migration file, as `psql` sends them. One query carrying the whole file is
 * an implicit transaction block, and `create index concurrently` refuses to run in one. Comments
 * are stripped first because a semicolon inside one is not a boundary, and a dollar-quoted body is
 * kept whole because every semicolon inside it belongs to it.
 */
const migrationStatements = (sql: string): string[] => {
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  const statements: string[] = [];
  let current = '';
  let tag: string | null = null;
  for (let index = 0; index < withoutComments.length; index += 1) {
    const rest = withoutComments.slice(index);
    const opening = tag === null ? rest.match(/^\$[A-Za-z_]*\$/) : null;
    if (opening) {
      tag = opening[0];
      current += tag;
      index += tag.length - 1;
      continue;
    }
    if (tag !== null && rest.startsWith(tag)) {
      current += tag;
      index += tag.length - 1;
      tag = null;
      continue;
    }
    if (tag === null && withoutComments[index] === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += withoutComments[index];
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
};

const FETCH_WINDOW_SERIES_COUNT = 500;
const FETCH_WINDOWS_PER_SERIES = 100;
/** Every 50th window is empty: 2% of the receipts, as the audit stream leaves few empty ones. */
const EMPTY_WINDOW_EVERY = 50;
/** `EMPTY_HISTORY_CACHE_MS` in backfill.ts. */
const EMPTY_HISTORY_COOLDOWN_MS = 30 * DAY_MS;
/** `fetchWindowCooldownMs` default in config.ts (`FETCH_WINDOW_COOLDOWN_MS`). */
const FETCH_WINDOW_COOLDOWN_MS = 3_600_000;

test(
  'PostgreSQL: series reads and the period write check plan on their own indexes after ANALYZE goes stale',
  { skip: !databaseUrl },
  async (context) => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/candle_read_plans_test$/,
      'Use the dedicated disposable candle_read_plans_test database.',
    );
    const db = createDb(databaseUrl!, 2);
    let ownsFixture = false;
    try {
      const existing = await db.query(
        "select count(*)::int as count from pg_tables where schemaname = 'public'",
      );
      assert.equal(existing.rows[0].count, 0, 'Use an empty disposable database');
      ownsFixture = true;
      // Roles are cluster-wide, so a sibling test file may create them at the same moment.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      await db.query('create table public.scanner_metrics (fixture boolean)');
      for (const migration of [
        '006_market_data_candles.sql',
        '007_market_data_backfill_progress.sql',
        '013_market_candles_integrity.sql',
        '016_market_fetch_window_claims.sql',
        '017_market_candle_provenance.sql',
        '018_market_candle_revisions.sql',
        '024_market_candles_period_unique.sql',
        '037_data_quality.sql',
      ]) {
        await db.query(
          await readFile(
            new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
            'utf8',
          ),
        );
      }
      for (const statement of migrationStatements(
        await readFile(
          new URL(
            '../../../infra/supabase/migrations/063_market_fetch_windows_empty_recent_idx.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )) {
        await db.query(statement);
      }
      // Built by an operator rather than a migration (038, docs/runbooks/data-quality.md).
      await db.query(
        `create index concurrently market_candles_venue_interval_time_idx
           on public.market_candles (venue, interval, time desc)`,
      );
      // Keeps the statistics as the test leaves them: an autoanalyze after the newer rows would
      // hide the stale-histogram state under test.
      await db.query('alter table public.market_candles set (autovacuum_enabled = false)');

      await db.query(
        `insert into public.market_candles
           (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
         select 'stocks', 'PLAN' || lpad(symbol_index::text, 3, '0'), '1d',
                $1::bigint + bar * $2::bigint, 10, 11, 9, 10, 1000, 'yahoo'
           from generate_series(0, $3::int - 1) as symbol_index
           cross join generate_series(0, $4::int - 1) as bar`,
        [FIRST_DAILY_TIME, DAY_MS, SYMBOL_COUNT, ANALYZED_DAILY_BARS],
      );
      await db.query(
        `insert into public.market_candles
           (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
         select 'stocks', 'PLAN' || lpad(symbol_index::text, 3, '0'), '1w',
                $1::bigint + bar * $2::bigint, 10, 11, 9, 10, 5000, 'yahoo'
           from generate_series(0, $3::int - 1) as symbol_index
           cross join generate_series(0, $4::int - 1) as bar`,
        [FIRST_WEEKLY_TIME, WEEK_MS, WEEKLY_SYMBOL_COUNT, WEEKLY_BARS],
      );
      await db.query('analyze public.market_candles');
      // Newer than every analyzed time, and deliberately not analyzed.
      await db.query(
        `insert into public.market_candles
           (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
         select 'stocks', 'PLAN' || lpad(symbol_index::text, 3, '0'), '1d',
                $1::bigint + bar * $2::bigint, 10, 11, 9, 10, 1000, 'yahoo'
           from generate_series(0, $3::int - 1) as symbol_index
           cross join generate_series($4::int, $5::int - 1) as bar`,
        [
          FIRST_DAILY_TIME,
          DAY_MS,
          SYMBOL_COUNT,
          ANALYZED_DAILY_BARS,
          ANALYZED_DAILY_BARS + NEWER_DAILY_BARS,
        ],
      );

      const symbol = fixtureSymbol(42);
      const start = dailyTime(ANALYZED_DAILY_BARS);
      const end = dailyTime(ANALYZED_DAILY_BARS + NEWER_DAILY_BARS - 1);
      const isSeriesRead = (text: string): boolean => text.includes('from public.market_candles');

      const readers: Array<[string, (executor: Db) => Promise<unknown[]>]> = [
        [
          'selectRangeCandles',
          (executor) => selectRangeCandles(executor, 'stocks', symbol, '1d', start, end),
        ],
        [
          'selectLatestCandlesInRange',
          (executor) => selectLatestCandlesInRange(executor, 'stocks', symbol, '1d', start, end, 3),
        ],
        [
          'selectBounds',
          async (executor) => {
            const bounds = await selectBounds(executor, 'stocks', symbol, '1d', start, end);
            assert.deepEqual(bounds, { count: NEWER_DAILY_BARS, minTime: start, maxTime: end });
            return [bounds];
          },
        ],
        [
          'hasCandleAfter',
          async (executor) => {
            assert.equal(await hasCandleAfter(executor, 'stocks', symbol, '1d', start), true);
            return [true];
          },
        ],
        [
          'selectCandleTimesAtSpanShares',
          async (executor) => {
            // A quarter of the way from the first bar to `end`, and the bar before `end`.
            const times = await selectCandleTimesAtSpanShares(
              executor,
              'stocks',
              symbol,
              '1d',
              end,
              [0.25, 0.999],
            );
            assert.deepEqual(times, [dailyTime(126), dailyTime(503)]);
            return times;
          },
        ],
      ];
      for (const [name, read] of readers) {
        await context.test(
          `${name} plans on market_candles_pk for a range past the statistics`,
          async () => {
            const { executor, captured } = capturingExecutor(db, isSeriesRead);
            assert.ok((await read(executor)).length > 0);
            assert.equal(captured.length, 1, `${name} sends one statement`);
            const scans = await plannedIndexScans(db, captured[0]!);
            const indexes = new Set(scans.map((scan) => scan.indexName));
            assert.ok(
              indexes.has('market_candles_pk'),
              `${name} plans on market_candles_pk; got ${describeScans(scans)}`,
            );
            assert.ok(
              !indexes.has('market_candles_venue_interval_time_idx'),
              `${name} must not walk the census index and filter on symbol`,
            );
          },
        );
      }

      await context.test('span shares pick within one series and collapse repeats', async () => {
        const pick = (
          before: number,
          shares: number[],
          series = symbol,
          interval = '1d' as const,
        ) => selectCandleTimesAtSpanShares(db, 'stocks', series, interval, before, shares);
        // The first bar, the newest bar at `before`, and a bar strictly between them.
        assert.deepEqual(await pick(end, [0, 0.5, 1]), [dailyTime(0), dailyTime(252), end]);
        // Both shares land on the same bar.
        assert.deepEqual(await pick(end, [0.5, 0.5001]), [dailyTime(252)]);
        // A bound between two bars takes the older one.
        assert.deepEqual(await pick(dailyTime(10) + DAY_MS / 2, [1]), [dailyTime(10)]);
        // Nothing stored before the bound, or no such series.
        assert.deepEqual(await pick(dailyTime(0), [0, 1]), []);
        assert.deepEqual(await pick(end, [0, 1], 'NOSUCH'), []);
        assert.deepEqual(await pick(end, []), []);
        // The weekly series of the same symbol keeps its own times.
        const weekly = fixtureSymbol(1);
        assert.deepEqual(await pick(FIRST_WEEKLY_TIME + 10 * WEEK_MS, [0, 1], weekly, '1w'), [
          FIRST_WEEKLY_TIME,
          FIRST_WEEKLY_TIME + 10 * WEEK_MS,
        ]);
        // A flat candle without volume is passed over: a day without a trade, or one from before the
        // listing. One with a price range traded, whatever its volume was rounded to.
        const flat = { open: 5, high: 5, low: 5, close: 5, volume: 0 };
        const traded = { ...flat, high: 6 };
        const candles = [flat, flat, { ...traded, volume: 9 }, traded, flat].map((bar, index) => ({
          ...bar,
          time: dailyTime(index),
          sourceProvider: 'alpaca_sip' as const,
        }));
        await upsertCandlesInTransaction(db, 'stocks', 'QUIET', '1d', candles);
        assert.deepEqual(await pick(end, [0, 1], 'QUIET'), [dailyTime(2), dailyTime(3)]);
      });

      await context.test(
        'the 1w write check probes market_candles_calendar_period_unique',
        async () => {
          const weeklySymbol = fixtureSymbol(1);
          const lastWeek = FIRST_WEEKLY_TIME + (WEEKLY_BARS - 1) * WEEK_MS;
          const { executor, captured } = capturingExecutor(db, (text) =>
            text.includes('with ordinality as incoming'),
          );
          await upsertCandlesInTransaction(executor, 'stocks', weeklySymbol, '1w', [
            {
              time: lastWeek,
              open: 10,
              high: 12,
              low: 9,
              close: 11,
              volume: 6000,
              sourceProvider: 'yahoo',
            },
          ]);
          assert.equal(captured.length, 1, 'a 1w write classifies its candles once');
          const scans = await plannedIndexScans(db, captured[0]!);
          // Used on its leading columns alone, the partial index reads the whole series like the
          // primary key does; only a period condition in the probe makes it one row per candle.
          assert.ok(
            scans.some(
              (scan) =>
                scan.indexName === 'market_candles_calendar_period_unique' &&
                scan.indexCond.includes('date_trunc'),
            ),
            `the stored period match probes the period index by period; got ${describeScans(scans)}`,
          );
        },
      );

      await context.test(
        '063 adds a partial fetch-window index over empty windows and keeps the full one',
        async () => {
          const indexes = await db.query(
            `select indexname, indexdef from pg_indexes
              where schemaname = 'public' and tablename = 'market_fetch_windows'`,
          );
          const definitions = new Map<string, string>(
            indexes.rows.map((row) => [row.indexname as string, row.indexdef as string]),
          );
          assert.match(
            definitions.get('market_fetch_windows_empty_recent_idx') ?? '',
            /WHERE \(bars = 0\)$/,
            `market_fetch_windows_empty_recent_idx is partial over empty windows; got ${[...definitions.keys()].join(', ')}`,
          );
          // The 1 h cooldown reader needs it until receipts past retention are purged.
          assert.ok(
            definitions.has('market_fetch_windows_provider_recent_idx'),
            'market_fetch_windows_provider_recent_idx stays',
          );
        },
      );

      await context.test(
        'findRecentEmptyWindowCoveringEnd plans on an index, not a scan of market_fetch_windows',
        async () => {
          await db.query(
            `insert into public.market_fetch_windows
               (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at)
             select 'stocks', 'FW' || lpad(series::text, 3, '0'), '1d', 'yahoo',
                    $1::bigint + fetch_window * $2::bigint,
                    $1::bigint + (fetch_window + 1) * $2::bigint - 1,
                    case when fetch_window % $3::int = 0 then 0 else 20 end,
                    now() - fetch_window * interval '1 minute'
               from generate_series(0, $4::int - 1) as series
               cross join generate_series(0, $5::int - 1) as fetch_window`,
            [
              FIRST_DAILY_TIME,
              DAY_MS,
              EMPTY_WINDOW_EVERY,
              FETCH_WINDOW_SERIES_COUNT,
              FETCH_WINDOWS_PER_SERIES,
            ],
          );
          // Only this table: the candle reads above depend on market_candles staying unanalyzed.
          await db.query('analyze public.market_fetch_windows');

          const emptyWindowStart = FIRST_DAILY_TIME + EMPTY_WINDOW_EVERY * DAY_MS;
          const { executor, captured } = capturingExecutor(db, (text) =>
            text.includes('from public.market_fetch_windows'),
          );
          const found = await findRecentEmptyWindowCoveringEnd(
            executor,
            'stocks',
            'FW042',
            '1d',
            'yahoo',
            emptyWindowStart + DAY_MS / 2,
            EMPTY_HISTORY_COOLDOWN_MS,
          );
          assert.deepEqual(found, { start: emptyWindowStart, end: emptyWindowStart + DAY_MS - 1 });
          assert.equal(captured.length, 1, 'the reader sends one statement');
          const result = await db.query(
            `explain (format json) ${captured[0]!.text}`,
            captured[0]!.values,
          );
          const plan = result.rows[0]['QUERY PLAN'];
          const scans = collectIndexScans(plan);
          assert.ok(
            !collectSeqScanRelations(plan).includes('market_fetch_windows'),
            `the reader must not scan the receipt heap; got ${describeScans(scans)}`,
          );
          assert.ok(
            scans.some((scan) => scan.indexName === 'market_fetch_windows_empty_recent_idx'),
            `the reader plans on market_fetch_windows_empty_recent_idx; got ${describeScans(scans)}`,
          );
        },
      );

      await context.test(
        'the 1 h cooldown reader keeps its index plan, not a scan of market_fetch_windows',
        async () => {
          // Reads the receipts the previous subtest seeded and analyzed; window 10 was fetched
          // 10 minutes ago.
          const windowStart = FIRST_DAILY_TIME + 10 * DAY_MS;
          const { executor, captured } = capturingExecutor(db, (text) =>
            text.includes('from public.market_fetch_windows'),
          );
          const fetched = await wasWindowFetchedRecently(
            executor,
            'stocks',
            'FW042',
            '1d',
            'yahoo',
            windowStart,
            windowStart + DAY_MS - 1,
            FETCH_WINDOW_COOLDOWN_MS,
          );
          assert.equal(fetched, true);
          assert.equal(captured.length, 1, 'the reader sends one statement');
          const result = await db.query(
            `explain (format json) ${captured[0]!.text}`,
            captured[0]!.values,
          );
          const plan = result.rows[0]['QUERY PLAN'];
          const scans = collectIndexScans(plan);
          assert.ok(
            !collectSeqScanRelations(plan).includes('market_fetch_windows'),
            `the reader must not scan the receipt heap; got ${describeScans(scans)}`,
          );
          assert.ok(
            scans.some(
              (scan) =>
                scan.indexName === 'market_fetch_windows_provider_recent_idx' ||
                scan.indexName === 'market_fetch_windows_provider_pk',
            ),
            `the reader plans on the full recent index or the primary key; got ${describeScans(scans)}`,
          );
        },
      );
    } finally {
      // The database started empty, so everything in `public` is this fixture's.
      if (ownsFixture) {
        await db.query(`do $$
          declare item record;
          begin
            for item in select tablename from pg_tables where schemaname = 'public' loop
              execute format('drop table if exists public.%I cascade', item.tablename);
            end loop;
            for item in
              select procedure.oid::regprocedure as signature
                from pg_proc as procedure
                join pg_namespace as namespace on namespace.oid = procedure.pronamespace
               where namespace.nspname = 'public'
            loop
              execute format('drop function if exists %s cascade', item.signature);
            end loop;
          end $$`);
      }
      await db.end();
    }
  },
);
