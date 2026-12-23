import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'node:util';

import {
  BREADTH_INTERVALS,
  BREADTH_PERIODS,
  BREADTH_UNIVERSES,
  aggregateBreadthCandles,
  readBreadthPayload,
  readBreadthStatus,
  readStoredBreadth,
  selectBreadthSessionCounts,
  selectBreadthSessions,
  selectCoveredSessions,
  type BreadthInterval,
  type BreadthPayload,
  type BreadthPeriod,
  type BreadthPeriodSession,
  type BreadthRequest,
  type BreadthSession,
  type BreadthUniverseId,
} from '../src/breadth.ts';
import {
  BREADTH_FULL_BUILD_FROM,
  BreadthWorker,
  applyBreadthReadLimits,
  loadBreadthUniverses,
  runBreadthTransaction,
  type StoredBreadthUniverse,
} from '../src/breadth-worker.ts';
import { createDb, upsertCandlesInTransaction, type Db, type DbQueryExecutor } from '../src/db.ts';
import type { Interval } from '../src/intervals.ts';
import { createServer } from '../src/server.ts';
import type { CandleTuple, Venue } from '../src/types.ts';
import { verifyBreadthUniverse } from '../src/verify-breadth.ts';

/**
 * Stored market breadth against real PostgreSQL: the real migrations, candles written through
 * `upsertCandlesInTransaction` so the series-revision triggers leave their change marks, the
 * worker driven through its public API with an injected clock, and stored reads through the HTTP
 * server. Set BREADTH_STORE_TEST_DATABASE_URL to an empty, disposable breadth_store_test database.
 */

// ---------------------------------------------------------------------------------------------
// The on-demand read as it stood before stored breadth (e0b0dd5:services/market-data/src/
// breadth.ts), copied verbatim apart from the names: float8 running sums over each member's latest
// rows. Coverage and the weekly and monthly roll-up are unchanged since, so they are imported.

const LEGACY_SESSIONS_PER_BAR: Record<BreadthInterval, number> = { '1d': 1, '1w': 5, '1M': 23 };
const LEGACY_MAX_LOOKBACK_SESSIONS = 2_600;
const LEGACY_EXTRA_SESSIONS = 20;

const legacyBreadthLookbackSessions = ({ period, interval, limit }: BreadthRequest): number => {
  const bucketSessions = LEGACY_SESSIONS_PER_BAR[interval];
  const bucketsRead = interval === '1d' ? limit : limit + 1;
  return (
    Math.min(LEGACY_MAX_LOOKBACK_SESSIONS, bucketsRead * bucketSessions) +
    LEGACY_EXTRA_SESSIONS +
    period -
    1
  );
};

const legacySelectBreadthSessions = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthSession[]> => {
  const priorSessions = request.period - 1;
  const result = await db.query(
    `with requested as (
       select symbol from unnest($1::text[]) as symbols(symbol)
     ), sessions as (
       select requested.symbol, candle.time, candle.open, candle.high, candle.low, candle.close
         from requested
         cross join lateral (
           select candle.time, candle.open, candle.high, candle.low, candle.close
             from public.market_candles as candle
            where candle.venue = 'stocks' and candle.symbol = requested.symbol
              and candle.interval = '1d' and candle.time <= $2
            order by candle.time desc
            limit $3
         ) as candle
     ), running as (
       select symbol, time, open, high, low, close,
              sum(close) over series as running_sum,
              row_number() over series as ordinal
         from sessions
       window series as (partition by symbol order by time rows unbounded preceding)
     ), averaged as (
       select time, open, high, low, close, ordinal,
              (lag(running_sum, 1) over series - coalesce(lag(running_sum, $4 + 1) over series, 0))
                / $4 as prior_mean
         from running
       window series as (partition by symbol order by time)
     )
     select time,
            count(*)::int as counted,
            count(*) filter (where open > prior_mean)::int as above_open,
            count(*) filter (where high > prior_mean)::int as above_high,
            count(*) filter (where low > prior_mean)::int as above_low,
            count(*) filter (where close > prior_mean)::int as above_close
       from averaged
      where ordinal > $4
      group by time
      order by time`,
    [request.symbols, request.endTime, legacyBreadthLookbackSessions(request), priorSessions],
  );
  return (
    result.rows as Array<{
      time: number | string;
      counted: number;
      above_open: number;
      above_high: number;
      above_low: number;
      above_close: number;
    }>
  ).map((row) => ({
    time: Number(row.time),
    counted: row.counted,
    aboveOpen: row.above_open,
    aboveHigh: row.above_high,
    aboveLow: row.above_low,
    aboveClose: row.above_close,
  }));
};

const legacyPercent = (above: number, counted: number): number =>
  Math.round((above / counted) * 10_000) / 100;

const legacyToTuple = (session: BreadthSession): CandleTuple => [
  session.time,
  legacyPercent(session.aboveOpen, session.counted),
  legacyPercent(session.aboveHigh, session.counted),
  legacyPercent(session.aboveLow, session.counted),
  legacyPercent(session.aboveClose, session.counted),
  0,
];

const legacyReadBreadthPayload = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthPayload> => {
  const sessions = selectCoveredSessions(
    await legacySelectBreadthSessions(db, request),
    request.symbols.length,
  );
  const daily = sessions.map(legacyToTuple);
  // The oldest bucket read is cut at the lookback edge, so its open would be a mid-period one.
  const candles =
    request.interval === '1d' ? daily : aggregateBreadthCandles(daily, request.interval).slice(1);
  return {
    candles: candles.slice(-request.limit),
    requested: request.symbols.length,
    counted: sessions.at(-1)?.counted ?? null,
  };
};

// ---------------------------------------------------------------------------------------------
// Fixtures.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Friday 15:00 UTC: after that day's session and outside the worker's 02:00-12:00 night window. */
const FIRST_CLOCK = Date.UTC(2026, 8, 25, 15);
/** The worker's defaults, which the tests run with. */
const TAIL_INTERVAL_MS = 5 * MINUTE_MS;
const MEMBERSHIP_SETTLE_MS = 15 * MINUTE_MS;
const TAIL_HORIZON_MS = 45 * DAY_MS;
const SESSION_COUNT = 700;

/** Weekday 13:30 UTC session times, oldest first: SESSION_COUNT up to Thursday, then Friday's. */
const SESSION_TIMES = (() => {
  const times: number[] = [];
  for (let day = Date.UTC(2026, 8, 25); times.length <= SESSION_COUNT; day -= DAY_MS) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) times.push(day + 13.5 * HOUR_MS);
  }
  return times.reverse();
})();
const sessionTime = (index: number): number => SESSION_TIMES[index]!;
/**
 * 3,000 weekday sessions up to the last fixture session, oldest first: more history than the
 * 2,620 sessions a capped stored read holds.
 */
const LONG_SESSION_TIMES = (() => {
  const times: number[] = [];
  for (let day = Date.UTC(2026, 8, 24); times.length < 3_000; day -= DAY_MS) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) times.push(day + 13.5 * HOUR_MS);
  }
  return times.reverse();
})();
/** The session that lands during a test; the fixtures stop the day before it. */
const NEW_SESSION_INDEX = SESSION_COUNT;

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** mulberry32: a small seeded generator, so every run writes the same candles. */
const seededRandom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
  return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
};

/**
 * Unrounded prices from session `first` to `last` of `times`. With no price on a cent grid no
 * average ties exactly, so the legacy float8 read and the exact kernel agree on every flag.
 */
const randomWalk = (
  seed: number,
  first = 0,
  last = SESSION_COUNT - 1,
  times: readonly number[] = SESSION_TIMES,
): Bar[] => {
  const random = seededRandom(seed);
  let close = 20 + 80 * random();
  const bars: Bar[] = [];
  for (let index = first; index <= last; index += 1) {
    const open = close * (1 + (random() - 0.5) * 0.04);
    close = open * (1 + (random() - 0.5) * 0.06);
    bars.push({
      time: times[index]!,
      open,
      high: Math.max(open, close) * (1 + random() * 0.02),
      low: Math.min(open, close) * (1 - random() * 0.02),
      close,
    });
  }
  return bars;
};

/** `bar` with its close moved by `factor` and the range widened to hold it. */
const restate = (bar: Bar, factor: number): Bar => {
  const close = bar.close * factor;
  return { ...bar, close, high: Math.max(bar.high, close), low: Math.min(bar.low, close) };
};

const WALKERS = Array.from({ length: 40 }, (_, index) => `BW${String(index).padStart(2, '0')}`);
/** Listed at session 250, so it lacks the longer averages for a while. */
const LATE_LISTED = 'BW03';
/** Has no row at session 650. */
const GAPPED = 'BW05';
const GAPPED_TIME = sessionTime(650);
/** The first of the 25 sessions three members miss in the equivalence test. */
const HALT_START = 500;

// ---------------------------------------------------------------------------------------------

const databaseUrl = process.env.BREADTH_STORE_TEST_DATABASE_URL;

test(
  'PostgreSQL: stored market breadth equals the on-demand read through every change',
  { skip: !databaseUrl },
  async (context) => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/breadth_store_test$/,
      'Use the dedicated disposable breadth_store_test database.',
    );
    const db = createDb(databaseUrl!, 8);
    const logged = { warnings: [] as string[], errors: [] as string[] };
    context.mock.method(console, 'log', () => {});
    context.mock.method(console, 'warn', (...args: unknown[]) => {
      logged.warnings.push(format(...args));
    });
    context.mock.method(console, 'error', (...args: unknown[]) => {
      logged.errors.push(format(...args));
    });
    let ownsFixture = false;
    let server: Server | null = null;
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
      const applyMigration = async (migration: string): Promise<void> => {
        await db.query(
          await readFile(
            new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
            'utf8',
          ),
        );
      };
      // What market_candles, its revision triggers and upsertCandlesInTransaction need, then
      // the change marks (037) and the breadth store (040).
      for (const migration of [
        '006_market_data_candles.sql',
        '007_market_data_backfill_progress.sql',
        '013_market_candles_integrity.sql',
        '016_market_fetch_window_claims.sql',
        '017_market_candle_provenance.sql',
        '018_market_candle_revisions.sql',
        '024_market_candles_period_unique.sql',
        '037_data_quality.sql',
        '040_market_breadth.sql',
      ]) {
        await applyMigration(migration);
      }

      server = createServer(db);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      // -----------------------------------------------------------------------------------------
      // Helpers.

      let clock = FIRST_CLOCK;
      /** Runs after each of the hooked worker's kernel reads, before the counts are returned. */
      let afterRead:
        | ((read: { symbols: readonly string[]; fromTime: number }) => Promise<void>)
        | null = null;
      /** Runs after the hooked worker loads the universe rows, before it takes the marks. */
      let afterLoad: (() => Promise<void>) | null = null;

      const createWorker = (workerId: string, hooked = true): BreadthWorker =>
        new BreadthWorker(db, {
          workerId,
          dependencies: {
            now: () => clock,
            // Pacing: a read takes no time on the injected clock, so the worker rests for none.
            sleep: async (ms) => {
              clock += ms;
            },
            ...(hooked
              ? {
                  loadUniverses: async () => {
                    const universes = await loadBreadthUniverses(
                      db,
                      Object.keys(BREADTH_UNIVERSES) as BreadthUniverseId[],
                    );
                    await afterLoad?.();
                    return universes;
                  },
                  readSessionCounts: async (
                    symbols: readonly string[],
                    fromTime: number,
                    minPriorRows: number,
                  ) => {
                    const counts = await runBreadthTransaction(db, async (client) => {
                      await applyBreadthReadLimits(client);
                      return selectBreadthSessionCounts(client, symbols, fromTime, minPriorRows);
                    });
                    await afterRead?.({ symbols, fromTime });
                    return counts;
                  },
                }
              : {}),
          },
        });

      /** Every warning a scenario expects is asserted and cleared where it happens. */
      const assertNoStrayWarnings = (): void => {
        assert.deepEqual(logged.warnings, [], 'an unexpected warning was logged');
      };

      /** A fresh scenario: empty candle and breadth tables, the first clock, a new worker. */
      const startScenario = async (): Promise<BreadthWorker> => {
        await db.query(`truncate public.market_candles, public.market_series_revisions,
          public.market_candle_revisions, public.market_breadth_sessions,
          public.market_breadth_universes, public.market_breadth_leases`);
        clock = FIRST_CLOCK;
        afterRead = null;
        afterLoad = null;
        logged.warnings.length = 0;
        logged.errors.length = 0;
        return createWorker('breadth-store-test');
      };

      /** One worker tick, one tail interval after the last, so tail spacing never holds it. */
      const tick = async (worker: BreadthWorker): Promise<void> => {
        assertNoStrayWarnings();
        clock += TAIL_INTERVAL_MS;
        await worker.runOnce();
        assert.deepEqual(logged.errors, [], 'the worker logged a failed pass');
      };

      const moveToNextNight = (): void => {
        clock = Math.floor(clock / DAY_MS) * DAY_MS + DAY_MS + 3 * HOUR_MS;
      };
      const moveToAfternoon = (): void => {
        clock = Math.floor(clock / DAY_MS) * DAY_MS + 15 * HOUR_MS;
      };

      /** Writes the way the candle writers do, in a transaction of its own. */
      const writeCandles = async (
        symbol: string,
        bars: readonly Bar[],
        venue: Venue = 'stocks',
        interval: Interval = '1d',
      ): Promise<number> => {
        const client = await db.connect();
        try {
          await client.query('begin');
          const changed = await upsertCandlesInTransaction(
            client,
            venue,
            symbol,
            interval,
            bars.map((bar) => ({ ...bar, volume: 1_000, sourceProvider: 'yahoo' as const })),
          );
          await client.query('commit');
          return changed;
        } catch (error) {
          await client.query('rollback');
          throw error;
        } finally {
          client.release();
        }
      };

      const deleteCandle = async (symbol: string, time: number): Promise<void> => {
        const result = await db.query(
          `delete from public.market_candles
            where venue = 'stocks' and symbol = $1 and interval = '1d' and time = $2`,
          [symbol, time],
        );
        assert.equal(result.rowCount, 1);
      };

      /**
       * The 40 walkers' daily history, with a late listing and a missing day, plus rows breadth
       * must ignore: a weekly bar and an index series under a member's symbol, at times no daily
       * stock row has, and an index row on a stock session.
       */
      const writeFixture = async (): Promise<Map<string, Bar[]>> => {
        const series = new Map<string, Bar[]>();
        for (const [index, symbol] of WALKERS.entries()) {
          let bars = randomWalk(index + 1);
          if (symbol === LATE_LISTED) bars = bars.slice(250);
          if (symbol === GAPPED) bars = bars.filter(({ time }) => time !== GAPPED_TIME);
          series.set(symbol, bars);
          await writeCandles(symbol, bars);
        }
        const flat = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1 });
        const weekOpen =
          sessionTime(600) - 13.5 * HOUR_MS - (new Date(sessionTime(600)).getUTCDay() - 1) * DAY_MS;
        await writeCandles('BW00', [flat(weekOpen)], 'stocks', '1w');
        await writeCandles(
          'BW00',
          [flat(sessionTime(690) + HOUR_MS), flat(sessionTime(695))],
          'indices',
        );
        return series;
      };

      /** The newest bar of `symbol` carried into the new session. */
      const newSessionBar = (series: Map<string, Bar[]>, symbol: string): Bar => {
        const last = series.get(symbol)!.at(-1)!;
        const open = last.close * 1.01;
        const close = last.close * 1.02;
        return {
          time: sessionTime(NEW_SESSION_INDEX),
          open,
          high: close * 1.01,
          low: last.close * 0.99,
          close,
        };
      };

      const postBreadth = async (
        universe: BreadthUniverseId | null,
        body: {
          symbols?: string[];
          period?: BreadthPeriod;
          interval?: BreadthInterval;
          limit?: number;
          endTime?: number;
        },
      ): Promise<{ status: number; retryAfter: string | null; body: unknown }> => {
        const response = await fetch(
          `${baseUrl}/breadth${universe === null ? '' : `?universe=${universe}`}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              period: 50,
              interval: '1d',
              limit: 300,
              endTime: clock,
              ...body,
            }),
          },
        );
        return {
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
          body: await response.json(),
        };
      };

      const countMarks = async (): Promise<number> =>
        (
          await db.query(
            `select count(*)::int as count from public.market_series_revisions
              where venue = 'stocks' and interval = '1d' and changed_from is not null`,
          )
        ).rows[0].count;

      const markOf = async (symbol: string): Promise<number | null> =>
        (
          await db.query(
            `select changed_from from public.market_series_revisions
              where venue = 'stocks' and symbol = $1 and interval = '1d'`,
            [symbol],
          )
        ).rows[0]?.changed_from ?? null;

      const loadUniverse = async (universe: BreadthUniverseId): Promise<StoredBreadthUniverse> => {
        const [row] = await loadBreadthUniverses(db, [universe]);
        assert.ok(row, `${universe} is registered`);
        return row;
      };

      const statusOf = async (universe: BreadthUniverseId) => {
        const status = (await readBreadthStatus(db)).universes.find(
          (entry) => entry.universe === universe,
        );
        assert.ok(status, `${universe} is in the status`);
        return status;
      };

      const selectStoredRows = async (
        universe: BreadthUniverseId,
      ): Promise<BreadthPeriodSession[]> =>
        (
          (
            await db.query(
              `select period, time, counted, above_open, above_high, above_low, above_close
                 from public.market_breadth_sessions
                where universe = $1
                order by period, time`,
              [universe],
            )
          ).rows as Array<{
            period: BreadthPeriod;
            time: number;
            counted: number;
            above_open: number;
            above_high: number;
            above_low: number;
            above_close: number;
          }>
        ).map((row) => ({
          period: row.period,
          time: row.time,
          counted: row.counted,
          aboveOpen: row.above_open,
          aboveHigh: row.above_high,
          aboveLow: row.above_low,
          aboveClose: row.above_close,
        }));

      /** The row versions, so a test can tell a tick that rewrote nothing. */
      const selectStoredRowVersions = async (universe: BreadthUniverseId): Promise<unknown[]> =>
        (
          await db.query(
            `select xmin::text as version, period, time from public.market_breadth_sessions
              where universe = $1 order by period, time`,
            [universe],
          )
        ).rows;

      /** A single-pass kernel run over the universe's built list and the current candles. */
      const buildFresh = async (universe: BreadthUniverseId): Promise<BreadthPeriodSession[]> =>
        selectBreadthSessionCounts(
          db,
          (await loadUniverse(universe)).symbols,
          BREADTH_FULL_BUILD_FROM,
          BREADTH_UNIVERSES[universe].minPriorRows,
        );

      const before = (rows: readonly BreadthPeriodSession[], time: number) =>
        rows.filter((row) => row.time < time);
      const from = (rows: readonly BreadthPeriodSession[], time: number) =>
        rows.filter((row) => row.time >= time);

      /** Stored rows equal a fresh full build, and verify-breadth finds nothing, pending or not. */
      const assertCaughtUp = async (universe: BreadthUniverseId, label: string): Promise<void> => {
        assert.deepEqual(
          await selectStoredRows(universe),
          await buildFresh(universe),
          `${label}: ${universe} stored rows equal a fresh full build`,
        );
        for (const sessions of [300, 100_000]) {
          const verification = await verifyBreadthUniverse(db, universe, sessions);
          assert.ok(verification, `${label}: ${universe} is built`);
          assert.equal(verification.pendingFrom, null, `${label}: ${universe} has nothing pending`);
          assert.deepEqual(
            verification.comparison.mismatches,
            [],
            `${label}: verify-breadth --universe=${universe} --sessions=${sessions}`,
          );
          assert.deepEqual(verification.comparison.pending, []);
          assert.ok(verification.comparison.compared > 0);
        }
      };

      const liveRequest = (
        symbols: string[],
        query: Pick<BreadthRequest, 'period' | 'interval' | 'limit' | 'endTime'>,
      ): BreadthRequest => ({ ...query, symbols, universe: null });

      /** The stored payload equals the new on-demand read of `symbols` for a spread of queries. */
      const assertStoredPayloadMatchesLive = async (
        universe: BreadthUniverseId,
        symbols: string[],
        label: string,
      ): Promise<void> => {
        for (const period of [5, 200] as const) {
          for (const interval of BREADTH_INTERVALS) {
            const query = { period, interval, limit: 30, endTime: clock };
            const stored = await postBreadth(universe, query);
            assert.equal(stored.status, 200);
            assert.deepEqual(
              stored.body,
              await readBreadthPayload(db, liveRequest(symbols, query)),
              `${label}: ${universe} period ${period} ${interval}`,
            );
          }
        }
      };

      const readStoredPayload = async (
        universe: BreadthUniverseId,
        query: Pick<BreadthRequest, 'period' | 'interval' | 'limit' | 'endTime'>,
      ): Promise<BreadthPayload> => {
        const stored = await postBreadth(universe, query);
        assert.equal(stored.status, 200);
        return stored.body as BreadthPayload;
      };

      /** Registers `symbols` as `universe`'s list the way the app does, with a breadth request. */
      const pushMembership = async (universe: BreadthUniverseId, symbols: string[]) =>
        postBreadth(universe, { symbols });

      /** pending_since is the database's clock; line it up with the worker's injected one. */
      const alignPendingSince = async (universe: BreadthUniverseId, time = clock) => {
        await db.query(
          `update public.market_breadth_universes set pending_since = $2 where universe = $1`,
          [universe, new Date(time)],
        );
      };

      const takeLease = async (owner: string) => {
        await db.query(
          `update public.market_breadth_leases
              set owner = $1, locked_until = now() + interval '3 minutes'
            where name = 'breadth'`,
          [owner],
        );
      };
      const expireLease = async () => {
        await db.query(
          `update public.market_breadth_leases set locked_until = now() - interval '1 second'`,
        );
      };
      const assertLeaseLost = (label: string) => {
        assert.deepEqual(
          logged.warnings,
          ['[market-data] breadth worker lost its lease; the tick was abandoned.'],
          label,
        );
        logged.warnings.length = 0;
      };

      // -----------------------------------------------------------------------------------------

      await context.test(
        'the stored payload equals the pre-change on-demand read and the new one',
        async () => {
          const worker = await startScenario();
          const series = await writeFixture();
          // Coverage at work: three members halted for 25 sessions, and a newest session only
          // 30 members have so far.
          await db.query(
            `delete from public.market_candles
              where venue = 'stocks' and symbol = any($1::text[]) and interval = '1d'
                and time between $2 and $3`,
            [['BW20', 'BW21', 'BW22'], sessionTime(HALT_START), sessionTime(HALT_START + 24)],
          );
          for (const symbol of WALKERS.slice(0, 30)) {
            await writeCandles(symbol, [newSessionBar(series, symbol)]);
          }
          // Only stocks/1d writes leave a mark, at their earliest changed time.
          assert.deepEqual(
            (
              await db.query(
                `select venue, interval, changed_from from public.market_series_revisions
                  where symbol = 'BW00' order by venue, interval`,
              )
            ).rows,
            [
              { venue: 'indices', interval: '1d', changed_from: null },
              { venue: 'stocks', interval: '1d', changed_from: sessionTime(0) },
              { venue: 'stocks', interval: '1w', changed_from: null },
            ],
          );
          // No universe is registered yet, so the tick clears every mark.
          await tick(worker);
          assert.equal(await countMarks(), 0);

          // Unbuilt, the universe answers from the live read and registers its list.
          const unbuilt = await pushMembership('sp500', WALKERS);
          assert.equal(unbuilt.status, 200);
          assert.deepEqual(
            unbuilt.body,
            await legacyReadBreadthPayload(
              db,
              liveRequest(WALKERS, { period: 50, interval: '1d', limit: 300, endTime: clock }),
            ),
          );
          await tick(worker);
          assert.equal((await loadUniverse('sp500')).algorithm, 'exact-sum-v1:min0');
          const versions = await selectStoredRowVersions('sp500');
          await tick(worker);
          assert.deepEqual(await selectStoredRowVersions('sp500'), versions, 'the worker is quiet');

          const queries: Array<Pick<BreadthRequest, 'period' | 'interval' | 'limit' | 'endTime'>> =
            [];
          const endTimes = [
            clock,
            sessionTime(400) + 3 * HOUR_MS,
            sessionTime(205),
            // Before any session has four prior closes: nothing is covered at any period.
            sessionTime(3),
          ];
          for (const period of BREADTH_PERIODS) {
            for (const interval of BREADTH_INTERVALS) {
              for (const limit of [1, 10, 300, 1_000]) {
                for (const endTime of endTimes) queries.push({ period, interval, limit, endTime });
              }
            }
          }
          // Short reads ending in and after the halt, where the 20 reference sessions a read takes
          // before its first bar decide whether a halted session is kept.
          for (let index = HALT_START + 5; index <= HALT_START + 30; index += 1) {
            for (const period of [5, 50] as const) {
              for (const interval of ['1d', '1w'] as const) {
                for (const limit of [1, 10]) {
                  queries.push({ period, interval, limit, endTime: sessionTime(index) });
                }
              }
            }
          }
          let empty = 0;
          for (const query of queries) {
            const { period, interval, limit, endTime } = query;
            const label = `period ${period} ${interval} limit ${limit} endTime ${endTime}`;
            const legacy = await legacyReadBreadthPayload(db, liveRequest(WALKERS, query));
            assert.deepEqual(await readStoredPayload('sp500', query), legacy, `stored, ${label}`);
            assert.deepEqual(
              await readBreadthPayload(db, liveRequest(WALKERS, query)),
              legacy,
              `new on-demand, ${label}`,
            );
            if (legacy.candles.length === 0) empty += 1;
          }
          assert.equal(queries.length, 496);
          assert.ok(empty >= 72 && empty < queries.length, `${empty} empty payloads`);
          const newest = await readStoredPayload('sp500', {
            period: 200,
            interval: '1d',
            limit: 1_000,
            endTime: clock,
          });
          // Session 199 is the first with 199 prior closes. The first 20 halted sessions are
          // withheld; from the 21st on, the reference sessions are all halted ones too. The new
          // session is withheld.
          assert.equal(newest.candles.length, SESSION_COUNT - 199 - 20);
          assert.equal(newest.candles.at(-1)![0], sessionTime(SESSION_COUNT - 1));
          assert.equal(newest.requested, 40);
          assert.equal(newest.counted, 40);
        },
      );

      await context.test(
        'an exact tie reads the same from every start, stored or on demand',
        async () => {
          const worker = await startScenario();
          const tieSymbol = 'BWTIE';
          // The four closes before the last session sum to exactly 4 x 10.25, so its open and close
          // sit on the 5-day average and neither is above it. The filler rows put the start of a
          // read at a different row for each lookback.
          const closes = [...Array.from({ length: 300 }, () => 0.1), 1.86, 10.1, 10.2, 10.3, 10.4];
          const firstIndex = SESSION_COUNT - closes.length - 1;
          const bars: Bar[] = closes.map((close, index) => ({
            time: sessionTime(firstIndex + index),
            open: close,
            high: close,
            low: close,
            close,
          }));
          const tieTime = sessionTime(SESSION_COUNT - 1);
          bars.push({ time: tieTime, open: 10.25, high: 10.5, low: 10, close: 10.25 });
          await writeCandles(tieSymbol, bars);
          await tick(worker);

          const tie = {
            time: tieTime,
            counted: 1,
            aboveOpen: 0,
            aboveHigh: 1,
            aboveLow: 0,
            aboveClose: 0,
          };
          const limits = Array.from({ length: 40 }, (_, index) => index + 1);
          const tieRequest = (limit: number): BreadthRequest =>
            liveRequest([tieSymbol], { period: 5, interval: '1d', limit, endTime: tieTime });

          // The legacy float8 running sum puts the tie on either side of the average, depending
          // on how far back the read starts.
          const legacyOpens = new Set<number>();
          for (const limit of limits) {
            legacyOpens.add(
              (await legacySelectBreadthSessions(db, tieRequest(limit))).at(-1)!.aboveOpen,
            );
          }
          assert.deepEqual([...legacyOpens].sort(), [0, 1]);

          // The exact kernel answers the same from every lookback and from every range start.
          for (const limit of limits) {
            assert.deepEqual(
              (await selectBreadthSessions(db, tieRequest(limit))).at(-1),
              tie,
              `live read, limit ${limit}`,
            );
          }
          for (const [index, bar] of bars.entries()) {
            const counts = await selectBreadthSessionCounts(db, [tieSymbol], bar.time, 0);
            assert.deepEqual(
              counts.find((count) => count.period === 5 && count.time === tieTime),
              { period: 5, ...tie },
              `range pass from row ${index + 1}`,
            );
          }

          // Stored equals the new on-demand read after the build and after a tail pass.
          assert.equal((await pushMembership('djua', [tieSymbol])).status, 200);
          await tick(worker);
          const assertStoredMatchesLive = async (label: string) => {
            let legacyDiffers = false;
            for (const limit of limits) {
              const query = {
                period: 5 as const,
                interval: '1d' as const,
                limit,
                endTime: tieTime,
              };
              const stored = await readStoredPayload('djua', query);
              assert.deepEqual(
                stored,
                await readBreadthPayload(db, tieRequest(limit)),
                `${label}, limit ${limit}`,
              );
              assert.deepEqual(stored.candles.at(-1), [tieTime, 0, 100, 0, 0, 0]);
              const legacy = await legacyReadBreadthPayload(db, tieRequest(limit));
              legacyDiffers ||= legacy.candles.at(-1)![1] === 100;
            }
            assert.ok(legacyDiffers, 'the legacy read calls the tie above at some lookback');
          };
          await assertStoredMatchesLive('after the first build');
          // A restated high marks the tie session, so a tail pass starts there.
          await writeCandles(tieSymbol, [{ ...bars.at(-1)!, high: 10.6 }]);
          assert.equal(await markOf(tieSymbol), tieTime);
          await tick(worker);
          assert.equal((await statusOf('djua')).tailWrittenAt, new Date(clock).toISOString());
          await assertStoredMatchesLive('after a tail pass from the tie');
          await assertCaughtUp('djua', 'the tie');

          // Members whose every price is on the prior mean, at every period, not only at N = 5
          // where N - 1 is a power of two and a float8 product would be exact too.
          const flatSymbols = ['BWFLATA', 'BWFLATB'];
          for (const [index, price] of [1.07, 25.35].entries()) {
            await writeCandles(
              flatSymbols[index]!,
              SESSION_TIMES.slice(SESSION_COUNT - 260, SESSION_COUNT).map((time) => ({
                time,
                open: price,
                high: price,
                low: price,
                close: price,
              })),
            );
          }
          // No universe holds them yet, so the tick clears their marks; the next one builds.
          await tick(worker);
          await pushMembership('djca', flatSymbols);
          await tick(worker);
          const flatRows = await selectStoredRows('djca');
          for (const period of BREADTH_PERIODS) {
            const rows = flatRows.filter((row) => row.period === period);
            assert.equal(rows.length, 260 - (period - 1), `period ${period}`);
            assert.deepEqual(
              rows.filter(
                (row) =>
                  row.counted !== 2 ||
                  row.aboveOpen + row.aboveHigh + row.aboveLow + row.aboveClose > 0,
              ),
              [],
              `period ${period}: two members, none above`,
            );
            const query = { period, interval: '1d' as const, limit: 10, endTime: clock };
            assert.deepEqual(
              await readStoredPayload('djca', query),
              await readBreadthPayload(db, liveRequest(flatSymbols, query)),
              `period ${period}: stored equals on demand`,
            );
          }
          await assertCaughtUp('djca', 'prices on the prior mean');
        },
      );

      await context.test(
        'every change to candles or membership leaves the stored rows equal to a full build',
        async () => {
          const worker = await startScenario();
          const series = await writeFixture();
          await tick(worker);
          // A member with no candles yet: its history arrives later.
          const unlisted = 'BWLATE';
          const list = [...WALKERS, unlisted];
          const universes = ['sp500', 'us-stocks'] as const;
          const index = await pushMembership('sp500', list);
          assert.equal(index.status, 200);
          assert.equal((index.body as BreadthPayload).requested, 41);
          const market = await pushMembership('us-stocks', list);
          assert.equal(market.status, 503);
          assert.equal(market.retryAfter, '60');
          assert.deepEqual(market.body, {
            error: 'Market breadth for this universe is being prepared.',
          });
          await tick(worker);
          await tick(worker);
          const assertAllCaughtUp = async (label: string) => {
            for (const universe of universes) await assertCaughtUp(universe, label);
          };
          await assertAllCaughtUp('the first builds');
          await assertStoredPayloadMatchesLive('sp500', list, 'the first build');

          /** Runs `change`, ticks, and checks the stored rows moved with the candles. */
          const assertTailPassApplies = async (label: string, change: () => Promise<void>) => {
            const previous = await selectStoredRows('sp500');
            await change();
            assert.ok((await countMarks()) > 0, `${label} leaves a mark`);
            await tick(worker);
            assert.equal(await countMarks(), 0);
            assert.notDeepEqual(await selectStoredRows('sp500'), previous, `${label} matters`);
            await assertAllCaughtUp(label);
            for (const universe of universes) {
              assert.equal((await statusOf(universe)).tailWrittenAt, new Date(clock).toISOString());
            }
          };

          // A new session lands over two ticks: coverage withholds it until nearly every member
          // has it.
          const newSession = sessionTime(NEW_SESSION_INDEX);
          const addNewSession = async (symbols: readonly string[]) => {
            for (const symbol of symbols) {
              const bar = newSessionBar(series, symbol);
              series.get(symbol)!.push(bar);
              await writeCandles(symbol, [bar]);
            }
          };
          const newestCandle = async () =>
            (
              await readStoredPayload('sp500', {
                period: 5,
                interval: '1d',
                limit: 5,
                endTime: clock,
              })
            ).candles.at(-1)![0];
          await assertTailPassApplies('the first 30 members of a new session', () =>
            addNewSession(WALKERS.slice(0, 30)),
          );
          const partial = await readStoredBreadth(
            db,
            'sp500',
            liveRequest([], { period: 5, interval: '1d', limit: 1, endTime: clock }),
          );
          assert.equal(partial!.sessions.at(-1)!.counted, 30);
          assert.equal(await newestCandle(), sessionTime(SESSION_COUNT - 1), 'withheld');
          await assertStoredPayloadMatchesLive('sp500', list, 'a thinly covered new session');
          await assertTailPassApplies('the other 10 members of the new session', () =>
            addNewSession(WALKERS.slice(30)),
          );
          assert.equal(await newestCandle(), newSession, 'released');
          await assertStoredPayloadMatchesLive('sp500', list, 'a covered new session');

          await assertTailPassApplies('a close restated inside 45 days', async () => {
            await writeCandles('BW06', [restate(series.get('BW06')![690]!, 1.3)]);
          });
          await assertTailPassApplies('a deleted row', () =>
            deleteCandle('BW07', sessionTime(695)),
          );

          const twinTime = sessionTime(693) + 2 * HOUR_MS;
          const twinSessions = async () =>
            (
              await db.query(
                `select count(*)::int as count from public.market_breadth_sessions where time = $1`,
                [twinTime],
              )
            ).rows[0].count;
          await assertTailPassApplies('a twin daily key', async () => {
            await writeCandles('BW08', [
              { ...restate(series.get('BW08')![693]!, 1.1), time: twinTime },
            ]);
          });
          assert.ok((await twinSessions()) > 0);
          await assertTailPassApplies('the twin key deleted', () => deleteCandle('BW08', twinTime));
          assert.equal(await twinSessions(), 0, 'a vanished key is removed');

          // An identical rewrite marks nothing, so the worker writes nothing.
          const revisionBefore = (
            await db.query(
              `select revision from public.market_series_revisions
                where venue = 'stocks' and symbol = 'BW09' and interval = '1d'`,
            )
          ).rows[0].revision;
          const versions = await Promise.all(universes.map(selectStoredRowVersions));
          const tailsWritten = await Promise.all(
            universes.map(async (universe) => (await statusOf(universe)).tailWrittenAt),
          );
          assert.equal(await writeCandles('BW09', series.get('BW09')!.slice(-5)), 0);
          assert.equal(await countMarks(), 0);
          await tick(worker);
          assert.deepEqual(await Promise.all(universes.map(selectStoredRowVersions)), versions);
          assert.deepEqual(
            await Promise.all(
              universes.map(async (universe) => (await statusOf(universe)).tailWrittenAt),
            ),
            tailsWritten,
          );
          assert.equal(
            (
              await db.query(
                `select revision from public.market_series_revisions
                  where venue = 'stocks' and symbol = 'BW09' and interval = '1d'`,
              )
            ).rows[0].revision,
            revisionBefore,
          );

          /**
           * A change older than the tail horizon: the tail pass rewrites the horizon on and raises
           * history_changes, and the night build rewrites the rest. `staleUntilNight` says whether
           * the older stored sessions differ from a full build until then.
           */
          const assertNightBuildApplies = async (
            label: string,
            change: () => Promise<void>,
            staleUntilNight: boolean,
          ) => {
            const previous = new Map<BreadthUniverseId, BreadthPeriodSession[]>();
            for (const universe of universes) {
              previous.set(universe, await selectStoredRows(universe));
            }
            await change();
            await tick(worker);
            const horizon = clock - TAIL_HORIZON_MS;
            for (const universe of universes) {
              assert.equal((await statusOf(universe)).historyRebuildPending, true, label);
              const stored = await selectStoredRows(universe);
              const fresh = await buildFresh(universe);
              assert.deepEqual(from(stored, horizon), from(fresh, horizon), `${label}: the tail`);
              assert.deepEqual(
                before(stored, horizon),
                before(previous.get(universe)!, horizon),
                `${label}: older sessions wait for the night build`,
              );
              if (staleUntilNight) {
                assert.notDeepEqual(before(fresh, horizon), before(stored, horizon), label);
              } else {
                assert.deepEqual(stored, fresh, `${label}: a rescaled series compares the same`);
              }
              const verification = await verifyBreadthUniverse(db, universe, 100_000);
              assert.equal(verification!.pendingFrom, BREADTH_FULL_BUILD_FROM);
              assert.deepEqual(verification!.comparison.mismatches, []);
              assert.equal(verification!.comparison.pending.length > 0, staleUntilNight);
            }
            // Daytime: the history change waits.
            const rebuiltAt = await Promise.all(
              universes.map(async (universe) => (await loadUniverse(universe)).rebuiltAt),
            );
            await tick(worker);
            assert.deepEqual(
              await Promise.all(
                universes.map(async (universe) => (await loadUniverse(universe)).rebuiltAt),
              ),
              rebuiltAt,
            );
            // The night window: one build per tick, then nothing more that night.
            moveToNextNight();
            const nightStart = clock;
            await tick(worker);
            await tick(worker);
            for (const universe of universes) {
              const row = await loadUniverse(universe);
              assert.ok(row.rebuiltAt! >= nightStart, `${label}: ${universe} rebuilt at night`);
              assert.equal((await statusOf(universe)).historyRebuildPending, false);
            }
            const versionsAfterNight = await Promise.all(universes.map(selectStoredRowVersions));
            await tick(worker);
            assert.deepEqual(
              await Promise.all(universes.map(selectStoredRowVersions)),
              versionsAfterNight,
            );
            await assertAllCaughtUp(`${label}, after the night build`);
            moveToAfternoon();
          };

          await assertNightBuildApplies(
            'a bar restated older than 45 days',
            async () => {
              // Not by a split's factor: the upsert keeps such a jump of a lone Yahoo bar out.
              await writeCandles('BW10', [restate(series.get('BW10')![100]!, 0.6)]);
            },
            true,
          );
          await assertNightBuildApplies(
            "one member's whole history x 0.25",
            async () => {
              const rescaled = series.get('BW11')!.map((bar) => ({
                time: bar.time,
                open: bar.open * 0.25,
                high: bar.high * 0.25,
                low: bar.low * 0.25,
                close: bar.close * 0.25,
              }));
              assert.equal(await writeCandles('BW11', rescaled), rescaled.length);
            },
            false,
          );
          await assertNightBuildApplies(
            "a new member's full history",
            async () => {
              await writeCandles(unlisted, randomWalk(99, 300, NEW_SESSION_INDEX));
            },
            true,
          );
          await assertStoredPayloadMatchesLive('sp500', list, 'after the night builds');

          // A membership change: the stored read keeps the built list's size and counts until
          // the rebuild commits both together.
          const joining = 'BWNEW';
          await writeCandles(joining, randomWalk(77, 0, NEW_SESSION_INDEX));
          await tick(worker);
          assert.equal(await markOf(joining), null, 'a mark outside every list is cleared');
          const newList = [
            ...list.filter((symbol) => symbol !== 'BW00' && symbol !== 'BW01'),
            joining,
          ];
          for (const universe of universes) {
            const pushed = await pushMembership(universe, newList);
            assert.equal(pushed.status, 200);
            assert.equal((pushed.body as BreadthPayload).requested, 41);
            await alignPendingSince(universe);
            assert.equal((await statusOf(universe)).pendingCount, 40);
          }
          await tick(worker);
          assert.equal((await loadUniverse('sp500')).memberCount, 41, 'not settled yet');
          await assertStoredPayloadMatchesLive('sp500', list, 'a pending list');
          clock += MEMBERSHIP_SETTLE_MS;
          await tick(worker);
          const adopted = await loadUniverse('sp500');
          assert.deepEqual(adopted.symbols, [...newList].sort());
          assert.equal(adopted.pendingSymbols, null);
          await assertStoredPayloadMatchesLive('sp500', newList, 'the adopted list');
          await assertCaughtUp('sp500', 'the adopted list');
          // us-stocks adopts its list only in the night window.
          await tick(worker);
          assert.equal((await loadUniverse('us-stocks')).memberCount, 41);
          moveToNextNight();
          await tick(worker);
          assert.deepEqual((await loadUniverse('us-stocks')).symbols, [...newList].sort());
          await assertAllCaughtUp('us-stocks adopted its list at night');

          // The verify-breadth command: clean now, and exit 1 once a stored row is wrong.
          const runVerifyBreadth = () =>
            spawnSync(
              process.execPath,
              ['--experimental-strip-types', 'src/verify-breadth.ts', '--universe=all'],
              {
                cwd: new URL('..', import.meta.url),
                env: { ...process.env, DATABASE_URL: databaseUrl },
                encoding: 'utf8',
              },
            );
          const clean = runVerifyBreadth();
          assert.equal(clean.status, 0, clean.stderr);
          assert.match(
            clean.stdout,
            /sp500: 40 members, \d+ period sessions .*; 0 mismatched, 0 pending\./,
          );
          assert.match(clean.stdout, /us-stocks: 40 members, .*; 0 mismatched, 0 pending\./);
          assert.match(clean.stdout, /sp400: not built\./);
          await db.query(
            `update public.market_breadth_sessions
                set above_close = (above_close + 1) % (counted + 1)
              where universe = 'sp500' and period = 50 and time = $1`,
            [sessionTime(NEW_SESSION_INDEX)],
          );
          const corrupted = runVerifyBreadth();
          assert.equal(corrupted.status, 1);
          assert.match(corrupted.stdout, /sp500: .*; 1 mismatched, 0 pending\./);
        },
      );

      await context.test(
        'races with candle writers and other workers end with the stored rows caught up',
        async () => {
          const worker = await startScenario();
          const series = await writeFixture();
          await tick(worker);
          await pushMembership('sp500', WALKERS);
          await tick(worker);
          await assertCaughtUp('sp500', 'the first build');
          const isBuildRead = (fromTime: number) => fromTime === BREADTH_FULL_BUILD_FROM;
          const bar = (symbol: string, index: number) => series.get(symbol)![index]!;

          // A write that commits after the tail pass's claim and read is missing from what the
          // pass commits; its mark stays for the next tick.
          await writeCandles('BW11', [restate(bar('BW11', 695), 1.2)]);
          afterRead = async ({ fromTime }) => {
            if (isBuildRead(fromTime)) return;
            afterRead = null;
            await writeCandles('BW12', [restate(bar('BW12', 696), 1.5)]);
          };
          await tick(worker);
          assert.equal(await markOf('BW11'), null);
          assert.equal(await markOf('BW12'), sessionTime(696));
          assert.notDeepEqual(await selectStoredRows('sp500'), await buildFresh('sp500'));
          const racing = await verifyBreadthUniverse(db, 'sp500', 300);
          assert.equal(racing!.pendingFrom, sessionTime(696));
          assert.deepEqual(racing!.comparison.mismatches, []);
          assert.ok(racing!.comparison.pending.length > 0);
          await tick(worker);
          await assertCaughtUp('sp500', 'a write between the claim and the tail commit');

          // A mark written while a build adopts a new list is applied to that list afterwards.
          const joining = 'BWNEW';
          const joiningSeries = randomWalk(77);
          await writeCandles(joining, joiningSeries);
          await tick(worker);
          const newList = [...WALKERS.slice(1), joining];
          await pushMembership('sp500', newList);
          await alignPendingSince('sp500', clock - MEMBERSHIP_SETTLE_MS);
          afterRead = async ({ symbols, fromTime }) => {
            if (!isBuildRead(fromTime) || !symbols.includes(joining)) return;
            afterRead = null;
            await writeCandles(joining, [restate(joiningSeries[697]!, 1.6)]);
          };
          await tick(worker);
          assert.deepEqual((await loadUniverse('sp500')).symbols, [...newList].sort());
          assert.equal(await markOf(joining), sessionTime(697));
          assert.notDeepEqual(await selectStoredRows('sp500'), await buildFresh('sp500'));
          await tick(worker);
          await assertCaughtUp('sp500', 'a mark written during a build');

          // A lost lease: taking marks is fenced, so nothing is taken.
          await writeCandles('BW13', [restate(bar('BW13', 694), 0.8)]);
          afterLoad = async () => {
            afterLoad = null;
            await takeLease('intruder');
          };
          await tick(worker);
          assertLeaseLost('taking marks');
          assert.equal(await markOf('BW13'), sessionTime(694));
          assert.equal((await loadUniverse('sp500')).changedFrom, null);
          await expireLease();
          await tick(worker);
          await assertCaughtUp('sp500', 'the marks taken after the lease came back');

          // A lost lease mid-build: the renewal between chunks fails and nothing is written.
          const forceRebuild = async () => {
            await db.query(
              `update public.market_breadth_universes set algorithm = null
                where universe = 'sp500'`,
            );
          };
          await forceRebuild();
          const rebuiltAt = (await loadUniverse('sp500')).rebuiltAt;
          const versions = await selectStoredRowVersions('sp500');
          let buildReads = 0;
          afterRead = async ({ fromTime }) => {
            if (!isBuildRead(fromTime)) return;
            buildReads += 1;
            afterRead = null;
            await takeLease('intruder');
          };
          await tick(worker);
          assertLeaseLost('the renewal between build chunks');
          assert.equal(buildReads, 1);
          const abandoned = await loadUniverse('sp500');
          assert.equal(abandoned.algorithm, null);
          assert.equal(abandoned.rebuiltAt, rebuiltAt);
          assert.deepEqual(await selectStoredRowVersions('sp500'), versions);
          await expireLease();

          // A lost lease at the tail commit: the claim stays for the next holder.
          await writeCandles('BW14', [restate(bar('BW14', 693), 1.25)]);
          afterRead = async ({ fromTime }) => {
            if (isBuildRead(fromTime)) return;
            afterRead = null;
            await takeLease('intruder');
          };
          await tick(worker);
          assertLeaseLost('the tail commit');
          assert.equal((await loadUniverse('sp500')).claimedFrom, sessionTime(693));
          assert.deepEqual(await selectStoredRowVersions('sp500'), versions);
          await expireLease();
          // The claimed change and the forced rebuild both run on the next tick.
          await tick(worker);
          assert.equal((await loadUniverse('sp500')).claimedFrom, null);
          await assertCaughtUp('sp500', 'the claim applied by the next tail pass');

          // A stale build: another worker takes the lease, applies a newer write and commits,
          // and the first worker's commit is fenced off.
          await forceRebuild();
          const other = createWorker('breadth-store-test-other', false);
          const chunks = Math.ceil((await loadUniverse('sp500')).symbols.length / 25);
          let staleReads = 0;
          afterRead = async ({ fromTime }) => {
            if (!isBuildRead(fromTime) || (staleReads += 1) < chunks) return;
            afterRead = null;
            await writeCandles('BW15', [restate(bar('BW15', 698), 1.4)]);
            await expireLease();
            await other.runOnce();
          };
          await tick(worker);
          assertLeaseLost('the build commit');
          assert.equal((await loadUniverse('sp500')).algorithm, 'exact-sum-v1:min0');
          assert.deepEqual(await selectStoredRows('sp500'), await buildFresh('sp500'));
          // Without the lease the first worker leaves the next write alone.
          await writeCandles('BW16', [restate(bar('BW16', 692), 0.7)]);
          await tick(worker);
          assert.equal(await markOf('BW16'), sessionTime(692));
          await tick(other);
          await assertCaughtUp('sp500', 'the worker that holds the lease');

          // Taking marks skips a series a candle writer holds, instead of waiting for it.
          await writeCandles('BW17', [restate(bar('BW17', 691), 1.15)]);
          const writer = await db.connect();
          let tickSettled: Promise<void> | null = null;
          try {
            await writer.query('begin');
            await upsertCandlesInTransaction(writer, 'stocks', 'BW17', '1d', [
              { ...restate(bar('BW17', 696), 1.35), volume: 1_000, sourceProvider: 'yahoo' },
            ]);
            tickSettled = tick(other);
            const timeout = new AbortController();
            const outcome = await Promise.race([
              tickSettled.then(() => 'done'),
              delay(10_000, 'blocked', { signal: timeout.signal }),
            ]);
            timeout.abort();
            assert.equal(outcome, 'done', 'the tick waited for the candle writer');
            assert.equal(await markOf('BW17'), sessionTime(691), 'the held mark stays');
            await writer.query('commit');
          } finally {
            await writer.query('rollback').catch(() => {});
            writer.release();
            await tickSettled;
          }
          await tick(other);
          assert.equal(await markOf('BW17'), null);
          await assertCaughtUp('sp500', 'the mark a candle writer held');
        },
      );

      await context.test(
        "a twin daily key lowers only the live read's oldest reference session",
        async () => {
          const worker = await startScenario();
          const members = ['BW00', 'BW01', 'BW02'];
          for (const [index, symbol] of members.entries()) {
            await writeCandles(symbol, randomWalk(index + 1, 400));
          }
          // BW01 has two daily rows for session 695.
          const twinTime = sessionTime(695) + 2 * HOUR_MS;
          await writeCandles('BW01', [{ ...randomWalk(2, 400)[295]!, time: twinTime }]);
          await tick(worker);
          await pushMembership('djta', members);
          await tick(worker);
          await assertCaughtUp('djta', 'twin keys');

          const query = { period: 20 as const, interval: '1d' as const, limit: 10, endTime: clock };
          const live = await selectBreadthSessions(db, liveRequest(members, query));
          const stored = (await readStoredBreadth(db, 'djta', liveRequest([], query)))!;
          // The live read counts each member's newest 30 rows. BW01's include the twin, so they
          // reach one session less far back, and the live read's oldest session lacks BW01. The
          // other two members keep that session above the constituent floor, so the twin takes
          // no place in the stored window either: it returns the same sessions, with all three
          // members counted in the oldest.
          const oldest = sessionTime(SESSION_COUNT - 30);
          assert.deepEqual(
            live.map(({ time }) => time).filter((time) => time !== twinTime),
            SESSION_TIMES.slice(SESSION_COUNT - 30, SESSION_COUNT),
          );
          assert.equal(live[0]!.time, oldest);
          assert.equal(live[0]!.counted, 2);
          assert.equal(stored.sessions[0]!.time, oldest);
          assert.equal(stored.sessions[0]!.counted, 3);
          assert.deepEqual(stored.sessions.slice(1), live.slice(1));
          assert.ok(
            stored.sessions.some(({ time, counted }) => time === twinTime && counted === 1),
          );
          // That session only serves as a coverage reference, so the payloads agree.
          for (const [interval, limit] of [
            ['1d', 10],
            ['1w', 5],
            ['1M', 3],
          ] as const) {
            const payloadQuery = { period: 20 as const, interval, limit, endTime: clock };
            assert.deepEqual(
              await readStoredPayload('djta', payloadQuery),
              await readBreadthPayload(db, liveRequest(members, payloadQuery)),
              interval,
            );
          }
        },
      );

      await context.test('a twin daily key takes no place in a capped stored window', async () => {
        const worker = await startScenario();
        const members = WALKERS.slice(0, 10);
        const lastIndex = LONG_SESSION_TIMES.length - 1;
        for (const [index, symbol] of members.entries()) {
          await writeCandles(symbol, randomWalk(index + 1, 0, lastIndex, LONG_SESSION_TIMES));
        }
        const twinIndex = 2_900;
        await writeCandles('BW01', [
          {
            ...randomWalk(2, 0, lastIndex, LONG_SESSION_TIMES)[twinIndex]!,
            time: LONG_SESSION_TIMES[twinIndex]! + 2 * HOUR_MS,
          },
        ]);
        await tick(worker);
        // BW01 is one of djta's ten members and exactly half of djua. The live read's oldest
        // session keeps five djta members and djua's BW02, enough for the constituent floor.
        const universes = [
          ['djta', members],
          ['djua', ['BW01', 'BW02']],
        ] as const;
        for (const [universe, symbols] of universes) {
          await pushMembership(universe, [...symbols]);
        }
        await tick(worker);
        await tick(worker);
        for (const [universe] of universes) await assertCaughtUp(universe, 'a long history');

        // A 1M read of 300 bars and a 1w read of 1,000 hold the whole 2,620-session window. Over
        // two months of end sessions after the twin, the window starts on the first session of
        // a month and of a week several times: a window one session short would lose that bar.
        for (let index = twinIndex + 1; index <= twinIndex + 44; index += 1) {
          for (const [interval, limit] of [
            ['1M', 300],
            ['1w', 1_000],
          ] as const) {
            const query = {
              period: 50 as const,
              interval,
              limit,
              endTime: LONG_SESSION_TIMES[index]!,
            };
            for (const [universe, symbols] of universes) {
              const live = await readBreadthPayload(db, liveRequest([...symbols], query));
              assert.ok(live.candles.length < limit, 'the window caps the read');
              assert.deepEqual(
                await readStoredPayload(universe, query),
                live,
                `${universe} ${interval} ending at session ${index}`,
              );
            }
          }
        }
      });

      await context.test('replaying 037 and 040 changes nothing and keeps the marks', async () => {
        const worker = await startScenario();
        const members = WALKERS.slice(0, 10);
        const series = new Map<string, Bar[]>();
        for (const [index, symbol] of members.entries()) {
          series.set(symbol, randomWalk(index + 1, 450));
          await writeCandles(symbol, series.get(symbol)!);
        }
        await tick(worker);
        await pushMembership('djia', members);
        await pushMembership('djca', members.slice(0, 5));
        await tick(worker);
        await tick(worker);
        // A pending list, a history change, a lease and an untaken mark.
        await pushMembership('djca', members.slice(0, 6));
        await writeCandles('BW02', [restate(series.get('BW02')![10]!, 1.5)]);
        await tick(worker);
        assert.equal((await statusOf('djia')).historyRebuildPending, true);
        await writeCandles('BW04', [restate(series.get('BW04')![240]!, 1.5)]);
        assert.equal(await markOf('BW04'), sessionTime(690));

        const snapshot = async () => ({
          revisions: (
            await db.query(
              'select * from public.market_series_revisions order by venue, symbol, interval',
            )
          ).rows,
          universes: (await db.query('select * from public.market_breadth_universes order by 1'))
            .rows,
          sessions: (
            await db.query(`select count(*)::int as rows,
                md5(string_agg(session::text, ',' order by universe, period, time)) as digest
                from public.market_breadth_sessions as session`)
          ).rows,
          leases: (await db.query('select * from public.market_breadth_leases order by 1')).rows,
          candles: (
            await db.query(`select count(*)::int as rows,
                md5(string_agg(candle::text, ',' order by venue, symbol, interval, time)) as digest
                from public.market_candles as candle`)
          ).rows,
          revisionFunction: (
            await db.query(
              `select pg_get_functiondef('public.record_market_series_revision'::regproc) as body`,
            )
          ).rows,
          triggers: (
            await db.query(`select tgname, tgenabled, pg_get_triggerdef(oid) as definition
                from pg_trigger
               where tgrelid = 'public.market_candles'::regclass and not tgisinternal
               order by tgname`)
          ).rows,
          indexes: (
            await db.query(
              `select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1`,
            )
          ).rows,
          constraints: (
            await db.query(`select conrelid::regclass::text as relation, conname,
                     pg_get_constraintdef(oid) as definition
                from pg_constraint
               where connamespace = 'public'::regnamespace
               order by 1, 2`)
          ).rows,
          columns: (
            await db.query(`select table_name, column_name, data_type, column_default, is_nullable
                from information_schema.columns
               where table_schema = 'public'
               order by table_name, ordinal_position`)
          ).rows,
          security: (
            await db.query(`select relname, relrowsecurity, relacl::text as acl
                from pg_class
               where relnamespace = 'public'::regnamespace and relkind = 'r'
               order by relname`)
          ).rows,
        });
        const original = await snapshot();
        assert.ok(original.revisions.some((row) => row.changed_from !== null));
        for (let replay = 0; replay < 2; replay += 1) {
          await applyMigration('037_data_quality.sql');
          await applyMigration('040_market_breadth.sql');
        }
        assert.deepEqual(await snapshot(), original);

        // The replayed triggers still mark, and the worker still applies the marks.
        await writeCandles('BW05', [restate(series.get('BW05')![245]!, 0.6)]);
        assert.equal(await markOf('BW05'), sessionTime(695));
        await tick(worker);
        assert.equal(await countMarks(), 0);
        moveToNextNight();
        await tick(worker);
        await tick(worker);
        await assertCaughtUp('djia', 'after the replay');
        await assertCaughtUp('djca', 'after the replay');
      });

      await context.test(
        'a replay of 037 or 040 waits for a candle write or a worker transaction in flight',
        async () => {
          const worker = await startScenario();
          const members = WALKERS.slice(0, 3);
          for (const [index, symbol] of members.entries()) {
            await writeCandles(symbol, randomWalk(index + 1, 450));
          }
          await tick(worker);
          await pushMembership('djia', members);
          await tick(worker);
          const migrations = new Map<string, string>();
          for (const migration of ['037_data_quality.sql', '040_market_breadth.sql']) {
            migrations.set(
              migration,
              await readFile(
                new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
                'utf8',
              ),
            );
          }
          const waitUntil = async (label: string, sql: string, values: unknown[]) => {
            for (let attempt = 0; attempt < 400; attempt += 1) {
              if (((await db.query(sql, values)).rowCount ?? 0) > 0) return;
              await delay(25);
            }
            assert.fail(`timed out waiting until ${label}`);
          };
          const settled = async (label: string, work: readonly Promise<unknown>[]) => {
            const outcomes = await Promise.allSettled(work);
            assert.deepEqual(
              outcomes.map((outcome) =>
                outcome.status === 'fulfilled' ? 'fulfilled' : String(outcome.reason),
              ),
              work.map(() => 'fulfilled'),
              label,
            );
          };

          const migrator = await db.connect();
          const writer = await db.connect();
          try {
            const pidOf = async (client: DbQueryExecutor): Promise<number> =>
              (await client.query('select pg_backend_pid() as pid')).rows[0].pid;
            const migratorPid = await pidOf(migrator);
            const writerPid = await pidOf(writer);
            const waitUntilMigratorWaits = () =>
              waitUntil(
                'the replay waits on a lock',
                'select 1 from pg_locks where pid = $1 and not granted',
                [migratorPid],
              );

            // 037: a candle write whose statement is still running when the replay starts. The
            // replay queues behind it for market_candles; the write's revision trigger then needs
            // market_series_revisions, which the replay must not hold yet.
            const writeTime = sessionTime(SESSION_COUNT - 1);
            await writer.query('begin');
            const slowWrite = writer.query(
              `insert into public.market_candles
                 (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
               select 'stocks', 'BWLOCK', '1d', $1::bigint, 10, 10, 10, 10, 1000, 'yahoo'
                 from (select pg_sleep(2)) as pause`,
              [writeTime],
            );
            await waitUntil(
              'the write holds market_candles',
              `select 1 from pg_locks
                where pid = $1 and relation = 'public.market_candles'::regclass and granted`,
              [writerPid],
            );
            const replay037 = migrator.query(migrations.get('037_data_quality.sql')!);
            await waitUntilMigratorWaits();
            await settled('the candle write and the 037 replay', [
              slowWrite.then(() => writer.query('commit')),
              replay037,
            ]);
            assert.equal(await markOf('BWLOCK'), writeTime);

            // 040: a worker transaction that has renewed the lease, and not yet reached its
            // universe and mark updates, when the replay starts.
            await writeCandles('BW00', [restate(randomWalk(1, 450).at(-1)!, 1.2)]);
            const replay040: { started?: Promise<unknown> } = {};
            // The worker's own statements, with the replay started after its first lease renewal
            // inside a transaction.
            const pausedDb = {
              query: db.query.bind(db),
              connect: async () => {
                const client = await db.connect();
                return {
                  query: async (text: string, values?: unknown[]) => {
                    const result = await client.query(text, values);
                    if (
                      !replay040.started &&
                      text.includes('update public.market_breadth_leases')
                    ) {
                      replay040.started = migrator.query(migrations.get('040_market_breadth.sql')!);
                      await waitUntilMigratorWaits();
                    }
                    return result;
                  },
                  on: client.on.bind(client),
                  off: client.off.bind(client),
                  release: (discard?: boolean) => client.release(discard),
                };
              },
            } as unknown as Db;
            const paused = new BreadthWorker(pausedDb, {
              workerId: 'breadth-store-test',
              dependencies: {
                now: () => clock,
                sleep: async (ms) => {
                  clock += ms;
                },
              },
            });
            clock += TAIL_INTERVAL_MS;
            const pausedTick = paused.runOnce();
            for (let attempt = 0; !replay040.started && attempt < 400; attempt += 1) {
              await delay(25);
            }
            assert.ok(replay040.started, 'the worker renewed the lease in a transaction');
            await settled('the worker tick and the 040 replay', [pausedTick, replay040.started]);
            assert.deepEqual(logged.errors, [], 'the worker logged a failed pass');
            assert.equal(await countMarks(), 0);
          } finally {
            await writer.query('rollback').catch(() => {});
            await migrator.query('rollback').catch(() => {});
            writer.release();
            migrator.release();
          }
          await tick(worker);
          await assertCaughtUp('djia', 'after the replays');
        },
      );

      await context.test(
        'a revision bump is a HOT update once 058 drops the updated_at index',
        async () => {
          // Counts the revision row's updates in one transaction: the first candle of a series
          // inserts its row, the second bumps it. An indices series leaves changed_from null, so
          // only updated_at can block HOT. Fillfactor 50 leaves room on the page for the new tuple.
          const bumpRevision = async (symbol: string) => {
            const client = await db.connect();
            // The xact counters also hold a reused backend's earlier, not yet flushed
            // transactions, so the count is the change across this one.
            const readCounts = async () =>
              (
                await client.query(
                  `select pg_stat_get_xact_tuples_updated(oid)::int as updated,
                          pg_stat_get_xact_tuples_hot_updated(oid)::int as hot
                     from pg_class where oid = 'public.market_series_revisions'::regclass`,
                )
              ).rows[0] as { updated: number; hot: number };
            try {
              await client.query('begin');
              const before = await readCounts();
              for (const time of [sessionTime(1), sessionTime(2)]) {
                await client.query(
                  `insert into public.market_candles
                     (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
                   values ('indices', $1, '1d', $2, 10, 10, 10, 10, 1000, 'yahoo')`,
                  [symbol, time],
                );
              }
              const after = await readCounts();
              await client.query('commit');
              return { updated: after.updated - before.updated, hot: after.hot - before.hot };
            } finally {
              client.release();
            }
          };
          const indexExists = async () =>
            (
              await db.query(
                "select to_regclass('public.market_series_revisions_updated_idx') is not null as exists",
              )
            ).rows[0].exists as boolean;

          await db.query('alter table public.market_series_revisions set (fillfactor = 50)');
          assert.equal(await indexExists(), true, '037 creates the updated_at index');
          assert.deepEqual(await bumpRevision('HOTBEFORE'), { updated: 1, hot: 0 });

          // `drop index concurrently` refuses a transaction block, and one query carrying the
          // whole file is one; psql sends each statement on its own, and so does this.
          const migration = await readFile(
            new URL(
              '../../../infra/supabase/migrations/058_drop_unusable_indexes.sql',
              import.meta.url,
            ),
            'utf8',
          );
          for (const statement of migration.replace(/--[^\n]*/g, '').split(';')) {
            if (statement.trim()) await db.query(statement);
          }
          assert.equal(await indexExists(), false);
          assert.deepEqual(await bumpRevision('HOTAFTER'), { updated: 1, hot: 1 });
        },
      );
      assertNoStrayWarnings();
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server!.close(resolve));
      }
      if (ownsFixture) {
        await db.query(`drop table if exists public.market_breadth_sessions,
          public.market_breadth_universes, public.market_breadth_leases,
          public.data_quality_jobs, public.data_quality_issues, public.data_quality_events,
          public.data_quality_leases, public.data_quality_github_issues,
          public.market_series_revisions, public.scanner_metrics, public.market_candles,
          public.market_fetch_windows, public.market_ingestion_state,
          public.market_candles_quarantine, public.market_candle_revisions cascade`);
        await db.query(`drop function if exists public.record_market_series_revision(),
          public.bump_market_candle_revisions(),
          public.bump_market_candle_revisions_from_old_rows() cascade`);
      }
      await db.end();
    }
  },
);
