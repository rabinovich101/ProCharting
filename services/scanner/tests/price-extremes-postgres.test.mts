import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

import {
  SCANNER_EXTREME_PERIOD_LIMITS,
  scannerExtremeWindowStart,
  type Candle,
  type ScannerExtremePeriod,
} from '../../../packages/scanner-core/src/index.ts';
import {
  selectCandleTails,
  selectDailyExtremeWindows,
  type DailyExtremeRequest,
  type DbQueryExecutor,
} from '../src/db.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';
import { seriesExtremes } from '../src/snapshot-worker.ts';

const DAY = 86_400_000;
const AS_OF = Date.UTC(2026, 8, 4, 13, 30);
const databaseUrl = process.env.SCANNER_EXTREMES_TEST_DATABASE_URL;
/** Young listings verified at AS_OF whose weekly or monthly bars may say otherwise. */
const PERIOD_BAR_SYMBOLS = ['MONTHS_EARLIER', 'UNTRADED_MONTHS', 'WEEK_EARLIER', 'SAME_WEEK'];

interface PlanNode {
  Alias?: string;
  'Actual Loops'?: number;
  Plans?: PlanNode[];
}

/** `Actual Loops` of every aliased node in an analyzed plan, grouped by alias. */
const planLoops = (plan: PlanNode): Record<string, number[]> => {
  const loops: Record<string, number[]> = {};
  const visit = (node: PlanNode): void => {
    if (node.Alias !== undefined) {
      loops[node.Alias] = [...(loops[node.Alias] ?? []), node['Actual Loops'] ?? 0];
    }
    for (const child of node.Plans ?? []) visit(child);
  };
  visit(plan);
  return loops;
};

/** Run against an empty, disposable database; all fixture DDL and data are rolled back. */
test(
  'PostgreSQL high/low windows match an independent candle oracle',
  {
    skip: !databaseUrl,
  },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query("select to_regclass('public.market_candles') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(`create table public.market_candles (
      venue text not null, symbol text not null, interval text not null,
      time bigint not null, high double precision not null, low double precision not null,
      volume double precision not null default 0,
      -- Only so the snapshot worker's tail read (selectCandleTails) runs here for All-time.
      open double precision not null default 0, close double precision not null default 0,
      primary key (venue, symbol, interval, time)
    )`);
      // The listing-inception marker (migrations 006 and 053) the window read joins for a series
      // with no candle at the window's opening.
      await db.query(`create table public.market_ingestion_state (
      venue text not null, symbol text not null, interval text not null,
      oldest_time bigint, newest_time bigint,
      first_trade_time bigint, history_start_time bigint, history_start_verified_at timestamptz,
      primary key (venue, symbol, interval)
    )`);
      // Stock daily reads also read the session bar table (migration 047); empty here.
      await db.query(`create table public.scanner_session_bars (
      symbol text primary key, time bigint not null, previous_time bigint not null,
      open double precision not null,
      high double precision not null, low double precision not null,
      close double precision not null, volume double precision not null
    )`);

      const history: Candle[] = [];
      for (let daysAgo = 4_000; daysAgo >= 0; daysAgo -= 1) {
        const time = AS_OF - daysAgo * DAY;
        if ([0, 6].includes(new Date(time).getUTCDay())) continue;
        history.push({
          time,
          open: 100,
          close: 100,
          volume: 1_000,
          high: 101 + (daysAgo % 977),
          low: 99 - (daysAgo % 97),
        });
      }
      const extra = [
        { symbol: 'BOUNDARY', time: AS_OF - 2 * DAY, high: 999, low: 1 },
        { symbol: 'BOUNDARY', time: AS_OF - DAY, high: 200, low: 20 },
        { symbol: 'BOUNDARY', time: AS_OF, high: 300, low: 10 },
        { symbol: 'BOUNDARY', time: AS_OF + DAY, high: 9_999, low: 0.1 },
        { symbol: 'SHORT', time: AS_OF, high: 120, low: 80 },
        { symbol: 'STALE', time: AS_OF - 2 * DAY, high: 120, low: 80 },
        { symbol: 'STALE', time: AS_OF - DAY, high: 150, low: 50 },
        // Listed three days ago and missing its newest session: young and stale at once.
        { symbol: 'YOUNG_STALE', time: AS_OF - 3 * DAY, high: 120, low: 80 },
        { symbol: 'YOUNG_STALE', time: AS_OF - 2 * DAY, high: 130, low: 70 },
        { symbol: 'GAP', time: AS_OF - 10 * DAY, high: 500, low: 5 },
        { symbol: 'GAP', time: AS_OF, high: 125, low: 75 },
        // Each stored only at AS_OF (STALE_MARK also six hours before): the marker cases below.
        ...[
          'SHALLOW',
          'UNMARKED',
          'VERIFIED',
          'PRE_1970',
          'DAY_AFTER',
          'TWO_DAYS_AFTER',
          ...PERIOD_BAR_SYMBOLS,
        ].map((symbol) => ({ symbol, time: AS_OF, high: 120, low: 80 })),
        { symbol: 'STALE_MARK', time: AS_OF - 6 * 3_600_000, high: 120, low: 80 },
        { symbol: 'STALE_MARK', time: AS_OF, high: 120, low: 80 },
      ];
      const records = [...history.map((candle) => ({ symbol: 'HISTORY', ...candle })), ...extra];
      await db.query(
        `insert into public.market_candles
      select 'stocks', symbol, '1d', time, high, low
      from unnest($1::text[], $2::bigint[], $3::float8[], $4::float8[])
      as fixture(symbol, time, high, low)`,
        [
          records.map((entry) => entry.symbol),
          records.map((entry) => entry.time),
          records.map((entry) => entry.high),
          records.map((entry) => entry.low),
        ],
      );
      // SHORT and YOUNG_STALE list on their first stored candle. UNMARKED has no marker row.
      const markers: Array<[string, number | null, number | null]> = [
        ['SHORT', AS_OF, null],
        ['YOUNG_STALE', AS_OF - 3 * DAY, null],
        // Yahoo lists it in 1995; the lake holds only one recent candle.
        ['SHALLOW', Date.UTC(1995, 1, 1, 14, 30), null],
        ['VERIFIED', null, AS_OF],
        // A start verified before older candles were stored below it.
        ['STALE_MARK', null, AS_OF],
        ['PRE_1970', Date.UTC(1962, 0, 2, 14, 30), AS_OF],
        ['DAY_AFTER', AS_OF + DAY, null],
        ['TWO_DAYS_AFTER', AS_OF + 2 * DAY, null],
        // Verified from AS_OF, with the weekly and monthly bars inserted below.
        ...PERIOD_BAR_SYMBOLS.map((symbol): [string, null, number] => [symbol, null, AS_OF]),
      ];
      await db.query(
        `insert into public.market_ingestion_state
           (venue, symbol, interval, first_trade_time, history_start_time)
         select 'stocks', symbol, '1d', first_trade_time, history_start_time
           from unnest($1::text[], $2::bigint[], $3::bigint[])
             as fixture(symbol, first_trade_time, history_start_time)`,
        [
          markers.map(([symbol]) => symbol),
          markers.map(([, firstTradeTime]) => firstTradeTime),
          markers.map(([, , historyStartTime]) => historyStartTime),
        ],
      );
      // Weekly and monthly bars of the verified series (`selectFirstTradedPeriodBars`'s inputs).
      const periodBars: Array<[string, string, number, number]> = [
        // IHRPF's shape: monthly trades more than a year before the first daily candle.
        ['MONTHS_EARLIER', '1M', Date.UTC(2025, 4, 1, 4), 225],
        // A placeholder with no volume is not a trade.
        ['UNTRADED_MONTHS', '1M', Date.UTC(2025, 4, 1, 4), 0],
        // AS_OF is Friday 2026-09-04: the week before it, and its own week, keyed at New York's
        // Monday midnight.
        ['WEEK_EARLIER', '1w', Date.UTC(2026, 7, 24, 4), 100],
        ['SAME_WEEK', '1w', Date.UTC(2026, 7, 31, 4), 100],
      ];
      await db.query(
        `insert into public.market_candles (venue, symbol, interval, time, high, low, volume)
         select 'stocks', symbol, interval, time, 120, 80, volume
           from unnest($1::text[], $2::text[], $3::bigint[], $4::float8[])
             as fixture(symbol, interval, time, volume)`,
        [
          periodBars.map(([symbol]) => symbol),
          periodBars.map(([, interval]) => interval),
          periodBars.map(([, , time]) => time),
          periodBars.map(([, , , volume]) => volume),
        ],
      );

      await t.test(
        'every supported day, week, month and year count uses the right bounds',
        async () => {
          const requests: DailyExtremeRequest[] = [];
          for (const [unit, limit] of Object.entries(SCANNER_EXTREME_PERIOD_LIMITS)) {
            for (let count = 1; count <= limit; count += 1) {
              const period = `${count}${unit}` as ScannerExtremePeriod;
              const asOfDate = new Date(AS_OF);
              const months = unit === 'Y' ? count * 12 : count;
              const month = new Date(
                Date.UTC(asOfDate.getUTCFullYear(), asOfDate.getUTCMonth() - months, 1),
              );
              const lastDay = new Date(
                Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0),
              ).getUTCDate();
              const opened =
                unit === 'D' || unit === 'W'
                  ? AS_OF - count * (unit === 'W' ? 7 : 1) * DAY
                  : Date.UTC(
                      month.getUTCFullYear(),
                      month.getUTCMonth(),
                      Math.min(asOfDate.getUTCDate(), lastDay),
                      13,
                      30,
                    );
              assert.equal(scannerExtremeWindowStart(AS_OF, period), opened, `${period} boundary`);
              requests.push({ symbol: 'HISTORY', period, asOf: AS_OF, opened });
            }
          }
          assert.equal(requests.length, 4_300);
          const results = await selectDailyExtremeWindows(db, 'stocks', requests);
          assert.equal(results.length, requests.length);
          for (let index = 0; index < results.length; index += 1) {
            const request = requests[index];
            const candles = history.filter((candle) => candle.time >= request.opened);
            assert.deepEqual(
              results[index],
              {
                symbol: 'HISTORY',
                period: request.period,
                complete: true,
                listedInsideWindow: false,
                high: Math.max(...candles.map((candle) => candle.high)),
                low: Math.min(...candles.map((candle) => candle.low)),
              },
              request.period,
            );
          }
        },
      );

      await t.test(
        'preset snapshots agree with the SQL calendar windows and all stored history',
        async () => {
          // The snapshot worker's All-time levels: the whole daily tail, read with a null limit.
          const [tail] = await selectCandleTails(db, 'stocks', ['HISTORY'], '1d', null);
          const allTime = seriesExtremes(tail?.candles ?? []);
          assert.deepEqual(allTime, {
            high: Math.max(...history.map((candle) => candle.high)),
            low: Math.min(...history.map((candle) => candle.low)),
          });
          const metrics = computeSeriesMetrics(history.slice(-1_000), allTime);
          assert.ok(metrics);
          const periods = ['52W', '1M', '3M', '6M'] as const;
          const results = await selectDailyExtremeWindows(
            db,
            'stocks',
            periods.map((period) => ({
              symbol: 'HISTORY',
              period,
              asOf: AS_OF,
              opened: scannerExtremeWindowStart(AS_OF, period)!,
            })),
          );
          for (const result of results) {
            assert.equal(metrics.values[`High.${result.period}`], result.high);
            assert.equal(metrics.values[`Low.${result.period}`], result.low);
          }
          assert.equal(metrics.values['High.All'], allTime!.high);
          assert.equal(metrics.values['Low.All'], allTime!.low);
        },
      );

      await t.test(
        'the current bar is included and later ingested candles cannot change its window',
        async () => {
          const results = await selectDailyExtremeWindows(db, 'stocks', [
            {
              symbol: 'BOUNDARY',
              period: '1D',
              asOf: AS_OF,
              opened: AS_OF - DAY,
            },
          ]);
          assert.deepEqual(results, [
            {
              symbol: 'BOUNDARY',
              period: '1D',
              high: 300,
              low: 10,
              complete: true,
              listedInsideWindow: false,
            },
          ]);
        },
      );

      await t.test(
        'a short history starts inside the window; stale and missing ones stay incomplete',
        async () => {
          const results = await selectDailyExtremeWindows(
            db,
            'stocks',
            ['SHORT', 'STALE', 'MISSING', 'GAP'].map((symbol) => ({
              symbol,
              period: '1D',
              asOf: AS_OF,
              opened: AS_OF - DAY,
            })),
          );
          // SHORT is current but stored only from inside the window: it has no reading and gains
          // none by waiting. STALE and MISSING may still gain one, so they stay incomplete.
          assert.deepEqual(
            results.map(({ symbol, complete, listedInsideWindow }) => ({
              symbol,
              complete,
              listedInsideWindow,
            })),
            [
              { symbol: 'SHORT', complete: false, listedInsideWindow: true },
              { symbol: 'STALE', complete: false, listedInsideWindow: false },
              { symbol: 'MISSING', complete: false, listedInsideWindow: false },
              { symbol: 'GAP', complete: true, listedInsideWindow: false },
            ],
          );
          assert.deepEqual([results[0].high, results[0].low], [null, null]);
          assert.equal(results[3].high, 125);
          assert.equal(results[3].low, 75);
        },
      );

      await t.test(
        'a series starting inside the window that is also stale stays incomplete',
        async () => {
          const results = await selectDailyExtremeWindows(
            db,
            'stocks',
            ['SHORT', 'YOUNG_STALE', 'STALE', 'MISSING'].map((symbol) => ({
              symbol,
              period: '1W',
              asOf: AS_OF,
              opened: AS_OF - 7 * DAY,
            })),
          );
          assert.deepEqual(
            results.map(({ symbol, complete, listedInsideWindow }) => ({
              symbol,
              complete,
              listedInsideWindow,
            })),
            [
              { symbol: 'SHORT', complete: false, listedInsideWindow: true },
              { symbol: 'YOUNG_STALE', complete: false, listedInsideWindow: false },
              { symbol: 'STALE', complete: false, listedInsideWindow: false },
              { symbol: 'MISSING', complete: false, listedInsideWindow: false },
            ],
          );
        },
      );

      await t.test(
        'only a series the lake proves listed inside the window is young; the rest stay incomplete',
        async () => {
          const symbols = [
            'SHORT',
            'VERIFIED',
            'DAY_AFTER',
            'SHALLOW',
            'UNMARKED',
            'STALE_MARK',
            'PRE_1970',
            'TWO_DAYS_AFTER',
          ];
          const results = await selectDailyExtremeWindows(
            db,
            'stocks',
            symbols.map((symbol) => ({ symbol, period: '1D', asOf: AS_OF, opened: AS_OF - DAY })),
          );
          assert.deepEqual(
            Object.fromEntries(
              results.map(({ symbol, complete, listedInsideWindow }) => [
                symbol,
                { complete, listedInsideWindow },
              ]),
            ),
            {
              // Yahoo's first trade, or the walk's verified start, is the first stored candle.
              SHORT: { complete: false, listedInsideWindow: true },
              VERIFIED: { complete: false, listedInsideWindow: true },
              // A claim one day either side still proves it.
              DAY_AFTER: { complete: false, listedInsideWindow: true },
              // Listed long before, never marked, marked stale, before 1970, or two days off.
              SHALLOW: { complete: false, listedInsideWindow: false },
              UNMARKED: { complete: false, listedInsideWindow: false },
              STALE_MARK: { complete: false, listedInsideWindow: false },
              PRE_1970: { complete: false, listedInsideWindow: false },
              TWO_DAYS_AFTER: { complete: false, listedInsideWindow: false },
            },
          );
        },
      );

      await t.test(
        'a weekly or monthly trade a period before the first daily candle keeps the series incomplete',
        async () => {
          const results = await selectDailyExtremeWindows(
            db,
            'stocks',
            PERIOD_BAR_SYMBOLS.map((symbol) => ({
              symbol,
              period: '1D',
              asOf: AS_OF,
              opened: AS_OF - DAY,
            })),
          );
          assert.deepEqual(
            Object.fromEntries(
              results.map(({ symbol, complete, listedInsideWindow }) => [
                symbol,
                { complete, listedInsideWindow },
              ]),
            ),
            {
              // The listing traded before its daily history starts, so it is not that young.
              MONTHS_EARLIER: { complete: false, listedInsideWindow: false },
              WEEK_EARLIER: { complete: false, listedInsideWindow: false },
              // A bar without volume, or one from the first daily candle's own week, proves nothing.
              UNTRADED_MONTHS: { complete: false, listedInsideWindow: true },
              SAME_WEEK: { complete: false, listedInsideWindow: true },
            },
          );
        },
      );

      await t.test(
        'a history-only request never runs the range read, even for a long series',
        async () => {
          let statement = '';
          let parameters: unknown[] = [];
          const capture = {
            query: (sql: string, args: unknown[]) => {
              statement = sql;
              parameters = args;
              return db.query(sql, args);
            },
          } as DbQueryExecutor;
          const request = (symbol: string): DailyExtremeRequest => ({
            symbol,
            period: '52W',
            asOf: AS_OF,
            opened: scannerExtremeWindowStart(AS_OF, '52W')!,
            historyOnly: true,
          });
          const results = await selectDailyExtremeWindows(capture, 'stocks', [
            request('HISTORY'),
            request('SHORT'),
          ]);
          assert.deepEqual(results, [
            {
              symbol: 'HISTORY',
              period: '52W',
              high: null,
              low: null,
              complete: false,
              listedInsideWindow: false,
            },
            {
              symbol: 'SHORT',
              period: '52W',
              high: null,
              low: null,
              complete: false,
              listedInsideWindow: true,
            },
          ]);
          const explained = await db.query(
            `explain (analyze, format json) ${statement}`,
            parameters,
          );
          const loops = planLoops(explained.rows[0]['QUERY PLAN'][0].Plan);
          assert.deepEqual(loops.market_candles, [0], 'the range read never runs');
          assert.deepEqual(loops.history, [2], 'the history probe runs once per window');
          assert.deepEqual(loops.newest, [1], 'the newest candle is read only for SHORT');
          assert.deepEqual(loops.first, [1], 'and its first candle, since it has a marker');
          assert.deepEqual(loops.weekly, [1], 'and only then its first weekly bar before it');
          assert.deepEqual(loops.monthly, [1], 'and its first monthly bar before it');
        },
      );
      await t.test('uncovered windows never execute the candle-range aggregate scan', async () => {
        let statement = '';
        let parameters: unknown[] = [];
        const capture = {
          query: (sql: string, args: unknown[]) => {
            statement = sql;
            parameters = args;
            return db.query(sql, args);
          },
        } as DbQueryExecutor;
        const results = await selectDailyExtremeWindows(capture, 'stocks', [
          {
            symbol: 'SHORT',
            period: '10Y',
            asOf: AS_OF,
            opened: scannerExtremeWindowStart(AS_OF, '10Y')!,
          },
        ]);
        assert.deepEqual(results, [
          {
            symbol: 'SHORT',
            period: '10Y',
            high: null,
            low: null,
            complete: false,
            listedInsideWindow: true,
          },
        ]);
        const explained = await db.query(`explain (analyze, format json) ${statement}`, parameters);
        const loops = planLoops(explained.rows[0]['QUERY PLAN'][0].Plan);
        assert.deepEqual(loops.market_candles, [0], 'Uncovered ranges are never scanned');
        assert.deepEqual(loops.history, [1], 'the history probe runs once');
        assert.deepEqual(loops.newest, [1], 'one newest-candle probe tells current from stale');
        assert.deepEqual(loops.first, [1], 'one first-candle probe checks the marker');
      });
      await t.test('the history probe reads the newest candle at or before the window start', async () => {
        // An `exists` probe walks forward from the series' first candle, whose pages are cold on
        // production; a backward scan with a limit starts at the window's edge instead.
        let statement = '';
        let parameters: unknown[] = [];
        const capture = {
          query: (sql: string, args: unknown[]) => {
            statement = sql;
            parameters = args;
            return db.query(sql, args);
          },
        } as DbQueryExecutor;
        await selectDailyExtremeWindows(capture, 'stocks', [
          { symbol: 'HISTORY', period: '30D', asOf: AS_OF, opened: AS_OF - 30 * DAY },
        ]);
        const explained = await db.query(`explain (format json) ${statement}`, parameters);
        interface PlanNode {
          Alias?: string;
          'Node Type'?: string;
          'Scan Direction'?: string;
          Plans?: PlanNode[];
        }
        const probes: Array<{ parent: PlanNode; probe: PlanNode }> = [];
        const visit = (node: PlanNode): void => {
          for (const child of node.Plans ?? []) {
            if (child.Alias === 'history') probes.push({ parent: node, probe: child });
            visit(child);
          }
        };
        visit(explained.rows[0]['QUERY PLAN'][0].Plan as PlanNode);
        assert.equal(probes.length, 1, 'The plan has one history probe');
        assert.equal(probes[0].parent['Node Type'], 'Limit');
        assert.match(probes[0].probe['Node Type'] ?? '', /^Index (Only )?Scan$/);
        assert.equal(probes[0].probe['Scan Direction'], 'Backward');
      });
      await t.test('the first-candle probe reads one index entry, and not for a deep series', async () => {
        let statement = '';
        let parameters: unknown[] = [];
        const capture = {
          query: (sql: string, args: unknown[]) => {
            statement = sql;
            parameters = args;
            return db.query(sql, args);
          },
        } as DbQueryExecutor;
        await selectDailyExtremeWindows(capture, 'stocks', [
          { symbol: 'HISTORY', period: '30D', asOf: AS_OF, opened: AS_OF - 30 * DAY },
          { symbol: 'UNMARKED', period: '30D', asOf: AS_OF, opened: AS_OF - 30 * DAY },
          { symbol: 'SHALLOW', period: '30D', asOf: AS_OF, opened: AS_OF - 30 * DAY },
          { symbol: 'SHORT', period: '30D', asOf: AS_OF, opened: AS_OF - 30 * DAY },
        ]);
        interface ProbePlan {
          Alias?: string;
          'Node Type'?: string;
          'Scan Direction'?: string;
          'Actual Loops'?: number;
          'Index Cond'?: string;
          'One-Time Filter'?: string;
          Plans?: ProbePlan[];
        }
        const explained = await db.query(`explain (analyze, format json) ${statement}`, parameters);
        const found: Record<string, Array<{ ancestors: ProbePlan[]; probe: ProbePlan }>> = {};
        const visit = (node: ProbePlan, ancestors: ProbePlan[]): void => {
          for (const child of node.Plans ?? []) {
            if (['first', 'marker', 'weekly', 'monthly'].includes(child.Alias ?? '')) {
              (found[child.Alias] ??= []).push({ ancestors: [node, ...ancestors], probe: child });
            }
            visit(child, [node, ...ancestors]);
          }
        };
        visit(explained.rows[0]['QUERY PLAN'][0].Plan as ProbePlan, []);
        // The marker is a primary-key lookup per window, run only where no candle reaches it.
        assert.equal(found.marker?.length, 1, 'The plan has one marker lookup');
        assert.match(found.marker[0].probe['Index Cond'] ?? '', /symbol = /);
        assert.equal(found.marker[0].probe['Actual Loops'], 3, 'for UNMARKED, SHALLOW and SHORT');
        // The first candle: one forward index entry under min()'s limit, behind the window's gate.
        assert.equal(found.first?.length, 1, 'The plan has one first-candle probe');
        const [gate, limit] = found.first[0].ancestors;
        assert.equal(gate['Node Type'], 'Result');
        assert.match(gate['One-Time Filter'] ?? '', /NOT/);
        assert.equal(limit['Node Type'], 'Limit');
        assert.match(found.first[0].probe['Node Type'] ?? '', /^Index (Only )?Scan$/);
        assert.equal(found.first[0].probe['Scan Direction'], 'Forward');
        // HISTORY reaches the window and UNMARKED has no marker. SHALLOW's 1995 listing cannot prove
        // a listing after the opening, so only SHORT's first candle is read.
        assert.equal(found.first[0].probe['Actual Loops'], 1);
        // Its first weekly and monthly bars before that candle: one forward index probe each under
        // min()'s limit, gated on the first candle, so again only SHORT's are read.
        for (const alias of ['weekly', 'monthly']) {
          assert.equal(found[alias]?.length, 1, `The plan has one ${alias} probe`);
          const [periodGate, periodLimit] = found[alias][0].ancestors;
          assert.equal(periodGate['Node Type'], 'Result', alias);
          assert.match(periodGate['One-Time Filter'] ?? '', /IS NOT NULL/, alias);
          assert.equal(periodLimit['Node Type'], 'Limit', alias);
          assert.match(found[alias][0].probe['Node Type'] ?? '', /^Index (Only )?Scan$/, alias);
          assert.equal(found[alias][0].probe['Scan Direction'], 'Forward', alias);
          assert.equal(found[alias][0].probe['Actual Loops'], 1, alias);
        }
      });
    } finally {
      await db.query('rollback');
      await db.end();
    }
  },
);
