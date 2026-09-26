import assert from 'node:assert/strict';
import { test } from 'node:test';

import pg from 'pg';

import {
  BREADTH_MAX_BARS,
  BreadthValidationError,
  aggregateBreadthCandles,
  breadthLookbackSessions,
  parseBreadthRequest,
  readBreadthPayload,
  selectBreadthSessions,
  selectCoveredSessions,
  type BreadthRequest,
  type BreadthSession,
} from '../src/breadth.ts';
import type { DbQueryExecutor } from '../src/db.ts';
import type { CandleTuple } from '../src/types.ts';

const DAY_MS = 86_400_000;
// 2026-01-05 is a Monday; 14:30 UTC is the 09:30 New York open under EST.
const FIRST_SESSION = Date.UTC(2026, 0, 5, 14, 30);

const request = (overrides: Partial<BreadthRequest> = {}): BreadthRequest => ({
  symbols: ['AAPL', 'MSFT'],
  period: 50,
  interval: '1d',
  limit: 300,
  endTime: 1_790_000_000_000,
  ...overrides,
});

const session = (time: number, counted: number, aboveClose = 0): BreadthSession => ({
  time,
  counted,
  aboveOpen: aboveClose,
  aboveHigh: aboveClose,
  aboveLow: aboveClose,
  aboveClose,
});

test('parseBreadthRequest accepts a valid body and dedupes symbols', () => {
  const parsed = parseBreadthRequest({
    symbols: ['aapl', ' MSFT ', 'AAPL', 'BRK-B'],
    period: 200,
    interval: '1w',
    limit: 10,
    endTime: 1_790_000_000_000,
  });
  assert.deepEqual(parsed.symbols, ['AAPL', 'MSFT', 'BRK-B']);
  assert.equal(parsed.period, 200);
  assert.equal(parsed.interval, '1w');
});

test('parseBreadthRequest rejects what the SQL cannot answer', () => {
  const invalid: unknown[] = [
    null,
    [],
    { ...request(), extra: true },
    { ...request(), period: 30 },
    { ...request(), interval: '1h' },
    { ...request(), symbols: [] },
    { ...request(), symbols: ['AAPL;DROP'] },
    { ...request(), symbols: [42] },
    { ...request(), limit: 0 },
    { ...request(), limit: BREADTH_MAX_BARS + 1 },
    { ...request(), endTime: 12 },
  ];
  for (const body of invalid) {
    assert.throws(() => parseBreadthRequest(body), BreadthValidationError, JSON.stringify(body));
  }
});

test('breadthLookbackSessions covers the average, the extra sessions and one spare bucket', () => {
  assert.equal(breadthLookbackSessions(request({ period: 50, limit: 300 })), 300 + 20 + 49);
  assert.equal(
    breadthLookbackSessions(request({ period: 20, interval: '1w', limit: 100 })),
    101 * 5 + 20 + 19,
  );
  // Monthly bars are capped at the ten-year lookback.
  assert.equal(
    breadthLookbackSessions(request({ period: 200, interval: '1M', limit: 1_000 })),
    2_600 + 20 + 199,
  );
});

test('selectCoveredSessions drops a thinly covered newest session and early history', () => {
  const sessions = [
    session(1, 40), // below half of the 100 requested constituents
    session(2, 96),
    session(3, 97),
    session(4, 97),
    session(5, 92), // under 95% of 97
    session(6, 93), // 93 >= 0.95 * 97
    session(7, 30), // the forming session, stored for only 30 constituents
  ];
  assert.deepEqual(
    selectCoveredSessions(sessions, 100).map(({ time }) => time),
    [2, 3, 4, 6],
  );
});

test('selectCoveredSessions only looks back twenty sessions for its reference', () => {
  const sessions = [
    session(0, 100),
    ...Array.from({ length: 20 }, (_, index) => session(index + 1, 80)),
    session(21, 80),
  ];
  const kept = selectCoveredSessions(sessions, 100).map(({ time }) => time);
  assert.equal(kept.includes(1), false);
  assert.equal(kept.includes(21), true);
});

test('selectCoveredSessions needs every name below 20 and tolerates one at 20 and 30', () => {
  const trailing = (requested: number, newest: number) =>
    selectCoveredSessions([session(1, requested), session(2, newest)], requested).map(
      ({ time }) => time,
    );
  // Dow Utilities: 15 names, so the newest session waits for the 15th tail.
  assert.deepEqual(trailing(15, 14), [1]);
  assert.deepEqual(trailing(15, 15), [1, 2]);
  // Dow Transports: 19 of 20 is exactly 95%.
  assert.deepEqual(trailing(20, 19), [1, 2]);
  assert.deepEqual(trailing(20, 18), [1]);
  // Dow Industrials: 29 of 30 clears 95%, 28 does not.
  assert.deepEqual(trailing(30, 29), [1, 2]);
  assert.deepEqual(trailing(30, 28), [1]);
  // The floor: fewer than half of 15 requested names never stands for the index.
  assert.deepEqual(selectCoveredSessions([session(1, 7)], 15), []);
  assert.deepEqual(selectCoveredSessions([session(1, 8)], 15), [session(1, 8)]);
});

test('aggregateBreadthCandles rolls daily bars into weeks and months', () => {
  const daily: CandleTuple[] = [
    [FIRST_SESSION, 50, 60, 40, 55, 0],
    [FIRST_SESSION + DAY_MS, 55, 70, 50, 65, 0],
    [FIRST_SESSION + 4 * DAY_MS, 65, 66, 30, 35, 0],
    [FIRST_SESSION + 7 * DAY_MS, 35, 45, 33, 44, 0],
    [FIRST_SESSION + 28 * DAY_MS, 44, 48, 41, 47, 0],
  ];
  assert.deepEqual(aggregateBreadthCandles(daily, '1w'), [
    [FIRST_SESSION, 50, 70, 30, 35, 0],
    [FIRST_SESSION + 7 * DAY_MS, 35, 45, 33, 44, 0],
    [FIRST_SESSION + 28 * DAY_MS, 44, 48, 41, 47, 0],
  ]);
  assert.deepEqual(aggregateBreadthCandles(daily, '1M'), [
    [FIRST_SESSION, 50, 70, 30, 44, 0],
    [FIRST_SESSION + 28 * DAY_MS, 44, 48, 41, 47, 0],
  ]);
});

const fakeDb = (rows: BreadthSession[]): DbQueryExecutor =>
  ({
    query: async () => ({
      rows: rows.map((row) => ({
        time: String(row.time),
        counted: row.counted,
        above_open: row.aboveOpen,
        above_high: row.aboveHigh,
        above_low: row.aboveLow,
        above_close: row.aboveClose,
      })),
    }),
  }) as unknown as DbQueryExecutor;

test('readBreadthPayload answers percentages rounded to two decimals', async () => {
  const payload = await readBreadthPayload(
    fakeDb([
      { time: FIRST_SESSION, counted: 3, aboveOpen: 1, aboveHigh: 3, aboveLow: 0, aboveClose: 2 },
    ]),
    request({ symbols: ['A', 'B', 'C'] }),
  );
  assert.deepEqual(payload, {
    candles: [[FIRST_SESSION, 33.33, 100, 0, 66.67, 0]],
    requested: 3,
    counted: 3,
  });
});

test('readBreadthPayload drops the cut-short oldest week and keeps the newest limit', async () => {
  const rows = Array.from({ length: 15 }, (_, index) =>
    session(FIRST_SESSION + (index + 2) * DAY_MS, 2, index % 3),
  );
  const payload = await readBreadthPayload(
    fakeDb(rows),
    request({ symbols: ['A', 'B'], interval: '1w', limit: 1 }),
  );
  // Sessions start on a Wednesday, so that first week is dropped; the limit keeps the last one.
  assert.equal(payload.candles.length, 1);
  assert.equal(payload.candles[0]![0], FIRST_SESSION + 14 * DAY_MS);
});

// ---------------------------------------------------------------------------------------------
// The SQL, against a real database. The reference below applies the textbook definition --
// compare each price with an SMA that includes it -- so it also proves the prior-mean identity.

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const seededRandom = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

const randomWalk = (sessions: number, seed: number): Bar[] => {
  const random = seededRandom(seed);
  const bars: Bar[] = [];
  let close = 100;
  for (let index = 0; index < sessions; index += 1) {
    const open = close * (1 + (random() - 0.5) * 0.04);
    close = open * (1 + (random() - 0.5) * 0.06);
    bars.push({
      time: FIRST_SESSION + index * DAY_MS,
      open,
      high: Math.max(open, close) * (1 + random() * 0.02),
      low: Math.min(open, close) * (1 - random() * 0.02),
      close,
    });
  }
  return bars;
};

const referenceSessions = (series: Map<string, Bar[]>, period: number): BreadthSession[] => {
  const byTime = new Map<number, BreadthSession>();
  for (const bars of series.values()) {
    bars.forEach((bar, index) => {
      if (index < period - 1) return;
      const priorSum = bars
        .slice(index - period + 1, index)
        .reduce((sum, { close }) => sum + close, 0);
      const above = (price: number) => (price > (priorSum + price) / period ? 1 : 0);
      const entry = byTime.get(bar.time) ?? session(bar.time, 0);
      entry.counted += 1;
      entry.aboveOpen += above(bar.open);
      entry.aboveHigh += above(bar.high);
      entry.aboveLow += above(bar.low);
      entry.aboveClose += above(bar.close);
      byTime.set(bar.time, entry);
    });
  }
  return [...byTime.values()].sort((left, right) => left.time - right.time);
};

const databaseUrl = process.env.BREADTH_TEST_DATABASE_URL;
test(
  'the breadth SQL matches the SMA definition on stored daily candles',
  { skip: !databaseUrl },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`create table if not exists public.market_candles (
      venue text not null, symbol text not null, interval text not null, time bigint not null,
      open float8 not null, high float8 not null, low float8 not null, close float8 not null,
      volume float8 not null default 0, primary key (venue, symbol, interval, time))`);
      await client.query(`delete from public.market_candles where symbol like 'BREADTHT%'`);

      const series = new Map<string, Bar[]>([
        ['BREADTHTA', randomWalk(120, 1)],
        ['BREADTHTB', randomWalk(120, 2)],
        ['BREADTHTC', randomWalk(120, 3)],
        // Listed later, so it has no full average in the first sessions.
        ['BREADTHTD', randomWalk(120, 4).slice(30)],
      ]);
      for (const [symbol, bars] of series) {
        for (const bar of bars) {
          await client.query(
            `insert into public.market_candles (venue, symbol, interval, time, open, high, low, close)
           values ('stocks', $1, '1d', $2, $3, $4, $5, $6)`,
            [symbol, bar.time, bar.open, bar.high, bar.low, bar.close],
          );
        }
      }
      // Rows the read must ignore: another interval, another venue, and a session past endTime.
      await client.query(
        `insert into public.market_candles (venue, symbol, interval, time, open, high, low, close)
       values ('stocks', 'BREADTHTA', '1w', $1, 1, 1, 1, 1),
              ('indices', 'BREADTHTA', '1d', $2, 1, 1, 1, 1)`,
        [FIRST_SESSION, FIRST_SESSION + 200 * DAY_MS],
      );

      const db: DbQueryExecutor = {
        query: client.query.bind(client),
      } as unknown as DbQueryExecutor;
      const endTime = FIRST_SESSION + 119 * DAY_MS;
      const actual = await selectBreadthSessions(
        db,
        request({ symbols: [...series.keys()], period: 20, limit: 1_000, endTime }),
      );
      assert.deepEqual(actual, referenceSessions(series, 20));
      assert.ok(actual.some(({ counted }) => counted === 3));
      assert.ok(actual.some(({ counted }) => counted === 4));

      // A bounded read only reaches back as far as the lookback it asks for.
      const recent = await selectBreadthSessions(
        db,
        request({ symbols: [...series.keys()], period: 20, limit: 10, endTime }),
      );
      assert.deepEqual(recent.slice(-10), referenceSessions(series, 20).slice(-10));
      assert.equal(recent.length, 10 + 20);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  },
);
