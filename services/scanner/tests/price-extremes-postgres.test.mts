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
  selectCandleExtremes,
  selectDailyExtremeWindows,
  type DailyExtremeRequest,
  type DbQueryExecutor,
} from '../src/db.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';

const DAY = 86_400_000;
const AS_OF = Date.UTC(2026, 8, 4, 13, 30);
const databaseUrl = process.env.SCANNER_EXTREMES_TEST_DATABASE_URL;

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
      primary key (venue, symbol, interval, time)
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
        { symbol: 'GAP', time: AS_OF - 10 * DAY, high: 500, low: 5 },
        { symbol: 'GAP', time: AS_OF, high: 125, low: 75 },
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
          const allTime = (await selectCandleExtremes(db, 'stocks', ['HISTORY'], '1d')).get(
            'HISTORY',
          );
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
            { symbol: 'BOUNDARY', period: '1D', high: 300, low: 10, complete: true },
          ]);
        },
      );

      await t.test(
        'unavailable and short histories stay incomplete while market closures do not',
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
          assert.deepEqual(
            results.map(({ symbol, complete }) => ({ symbol, complete })),
            [
              { symbol: 'SHORT', complete: false },
              { symbol: 'STALE', complete: false },
              { symbol: 'MISSING', complete: false },
              { symbol: 'GAP', complete: true },
            ],
          );
          assert.equal(results[3].high, 125);
          assert.equal(results[3].low, 75);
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
          },
        ]);
        const explained = await db.query(`explain (analyze, format json) ${statement}`, parameters);
        interface PlanNode {
          Alias?: string;
          'Actual Loops'?: number;
          Plans?: PlanNode[];
        }
        const plan = explained.rows[0]['QUERY PLAN'][0].Plan as PlanNode;
        const flatten = (node: PlanNode): PlanNode[] => [
          node,
          ...(node.Plans ?? []).flatMap(flatten),
        ];
        const rangeScans = flatten(plan).filter((node) => node.Alias === 'market_candles');
        assert.ok(rangeScans.length > 0, 'The plan contains the candle-range scan');
        assert.ok(
          rangeScans.every((node) => node['Actual Loops'] === 0),
          'Uncovered ranges are never scanned',
        );
      });
    } finally {
      await db.query('rollback');
      await db.end();
    }
  },
);
