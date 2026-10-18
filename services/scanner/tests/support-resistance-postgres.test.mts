import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

import type { Candle } from '../../../packages/scanner-core/src/indicators.ts';
import {
  SNR_TIMEFRAMES,
  aggregateSupportResistanceCandles,
  calculateSupportResistanceSnapshot,
} from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';
import { selectSupportResistanceCandleTails } from '../src/db.ts';

const databaseUrl = process.env.SCANNER_SNR_TEST_DATABASE_URL;
const DAY = 86_400_000;
const candle = (time: number, seed: number): Candle => ({
  time,
  open: 100 + seed,
  high: 150 + seed,
  low: 50 + seed,
  close: 120 + seed,
  volume: 1_000 + seed,
});

/** Use an empty disposable database; fixture DDL and rows are always rolled back. */
test(
  'PostgreSQL SNR source windows match the shared daily-origin oracle',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query("select to_regclass('public.market_candles') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(`create table public.market_candles (
      venue text not null, symbol text not null, interval text not null,
      time bigint not null, open double precision not null, high double precision not null,
      low double precision not null, close double precision not null, volume double precision not null,
      primary key (venue, symbol, interval, time)
    )`);
      // Stock daily reads also read the session bar table (migration 047); empty here.
      await db.query(`create table public.scanner_session_bars (
      symbol text primary key, time bigint not null, previous_time bigint not null,
      open double precision not null,
      high double precision not null, low double precision not null,
      close double precision not null, volume double precision not null
    )`);
      const history = Array.from({ length: 1_200 }, (_, index) => {
        const time = Date.parse('2022-12-15T13:30:00Z') + index * DAY;
        return candle(time, (index * 37) % 43);
      }).filter((bar) => ![0, 6].includes(new Date(bar.time).getUTCDay()));
      const fixtures: Record<string, Candle[]> = {
        HISTORY: history,
        SESSION: [
          '2024-02-29T14:30:00Z',
          '2025-12-31T14:30:00Z',
          '2026-01-02T14:30:00Z',
          '2026-01-05T14:30:00Z',
          '2026-03-06T14:30:00Z',
          '2026-03-09T13:30:00Z',
        ].map((date, index) => candle(Date.parse(date), index)),
        SPARSE: ['2020-01-06T14:30:00Z', '2026-05-04T13:30:00Z'].map((date, index) =>
          candle(Date.parse(date), index),
        ),
        YOUNG: [candle(Date.parse('2026-01-06T14:30:00Z'), 1)],
        EDGE: ['2026-03-01T12:00:00Z', '2026-03-02T00:00:00Z', '2026-03-09T00:00:00Z'].map(
          (date, index) => candle(Date.parse(date), index),
        ),
        EMPTY: [],
      };
      const records = Object.entries(fixtures)
        .flatMap(([symbol, bars]) => bars.map((bar) => ({ symbol, ...bar })))
        .reverse();
      await db.query(
        `insert into public.market_candles
       select 'stocks', symbol, '1d', time, open, high, low, close, volume
       from unnest($1::text[], $2::bigint[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
       as fixture(symbol, time, open, high, low, close, volume)`,
        [
          records.map((bar) => bar.symbol),
          records.map((bar) => bar.time),
          records.map((bar) => bar.open),
          records.map((bar) => bar.high),
          records.map((bar) => bar.low),
          records.map((bar) => bar.close),
          records.map((bar) => bar.volume),
        ],
      );

      for (const timezone of ['UTC', 'America/New_York', 'Pacific/Apia']) {
        await db.query("select set_config('TimeZone', $1, true)", [timezone]);
        for (const timeframe of SNR_TIMEFRAMES) {
          for (const limit of [1, 2, 5, 64, 4_096]) {
            const result = await selectSupportResistanceCandleTails(
              db,
              'stocks',
              Object.keys(fixtures),
              timeframe,
              limit,
            );
            assert.equal(result.length, Object.keys(fixtures).length);
            for (const entry of result) {
              const daily = fixtures[entry.symbol];
              const full = aggregateSupportResistanceCandles(daily, timeframe);
              const latest = full.at(-1);
              let expected = full.slice(-limit);
              let complete = full.length < limit;
              if (timeframe !== '1D') {
                const date = new Date(latest?.time ?? 0);
                const start =
                  timeframe === '1W'
                    ? (latest?.time ?? 0) - (limit - 1) * 7 * DAY
                    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - limit + 1, 1);
                expected = full.filter((bar) => bar.time >= start);
                complete = daily.length > 0 && daily.every((bar) => bar.time >= start);
              }
              const context = `${timezone}/${timeframe}/${limit}/${entry.symbol}`;
              assert.deepEqual(entry.candles, expected, `${context}: OHLCV`);
              assert.equal(entry.complete, complete, `${context}: history origin`);
              for (const period of [1, 2, 34]) {
                const reference = calculateSupportResistanceSnapshot(
                  daily,
                  timeframe,
                  period,
                  true,
                );
                const actual = calculateSupportResistanceSnapshot(
                  entry.candles,
                  timeframe,
                  period,
                  entry.complete,
                );
                for (const side of ['resistance', 'support'] as const) {
                  if (actual[side] !== null)
                    assert.equal(actual[side], reference[side], `${context}/${period}/${side}`);
                }
              }
            }
          }
        }
      }
    } finally {
      await db.query('rollback');
      await db.end();
    }
  },
);
