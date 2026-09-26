import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import pg from 'pg';

import {
  BREADTH_ALGORITHM,
  BREADTH_MAX_BARS,
  BREADTH_PERIODS,
  BREADTH_UNIVERSES,
  BreadthValidationError,
  addBreadthSessionCounts,
  aggregateBreadthCandles,
  breadthLookbackSessions,
  breadthStoredAlgorithm,
  buildBreadthPayload,
  classifyBreadthMembership,
  isBreadthUniverseId,
  parseBreadthRequest,
  readBreadthPayload,
  readStoredBreadth,
  recordBreadthMembership,
  selectBreadthSessionCounts,
  selectBreadthSessions,
  selectCoveredSessions,
  storedSessionLimit,
  toBreadthMembership,
  type BreadthPeriod,
  type BreadthPeriodSession,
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
  universe: null,
  ...overrides,
});

/** The JSON body for `request(overrides)`; a universe travels in the query string. */
const requestBody = (overrides: Partial<BreadthRequest> = {}): Record<string, unknown> => {
  const { symbols, period, interval, limit, endTime } = request(overrides);
  return { symbols, period, interval, limit, endTime };
};

const session = (time: number, counted: number, aboveClose = 0): BreadthSession => ({
  time,
  counted,
  aboveOpen: aboveClose,
  aboveHigh: aboveClose,
  aboveLow: aboveClose,
  aboveClose,
});

test('parseBreadthRequest accepts a valid body and dedupes symbols', () => {
  const parsed = parseBreadthRequest(
    {
      symbols: ['aapl', ' MSFT ', 'AAPL', 'BRK-B'],
      period: 200,
      interval: '1w',
      limit: 10,
      endTime: 1_790_000_000_000,
    },
    null,
  );
  assert.deepEqual(parsed.symbols, ['AAPL', 'MSFT', 'BRK-B']);
  assert.equal(parsed.period, 200);
  assert.equal(parsed.interval, '1w');
});

test('parseBreadthRequest rejects what the SQL cannot answer', () => {
  const invalid: unknown[] = [
    null,
    [],
    { ...requestBody(), extra: true },
    { ...requestBody(), period: 30 },
    { ...requestBody(), interval: '1h' },
    { ...requestBody(), symbols: [] },
    { ...requestBody(), symbols: ['AAPL;DROP'] },
    { ...requestBody(), symbols: [42] },
    { ...requestBody(), limit: 0 },
    { ...requestBody(), limit: BREADTH_MAX_BARS + 1 },
    { ...requestBody(), endTime: 12 },
  ];
  for (const body of invalid) {
    assert.throws(
      () => parseBreadthRequest(body, null),
      BreadthValidationError,
      JSON.stringify(body),
    );
  }
});

test('parseBreadthRequest lets a universe request omit symbols or carry up to 8,000', () => {
  const omitted = parseBreadthRequest(
    { period: 50, interval: '1d', limit: 300, endTime: 1_790_000_000_000 },
    'sp500',
  );
  assert.deepEqual(omitted.symbols, []);
  assert.equal(omitted.universe, 'sp500');
  assert.deepEqual(parseBreadthRequest(requestBody({ symbols: [] }), 'djia').symbols, []);

  const allStocks = Array.from({ length: 8_000 }, (_, index) => `S${index}`);
  assert.equal(
    parseBreadthRequest(requestBody({ symbols: allStocks }), 'us-stocks').symbols.length,
    8_000,
  );
  assert.throws(
    () => parseBreadthRequest(requestBody({ symbols: [...allStocks, 'EXTRA'] }), 'us-stocks'),
    BreadthValidationError,
  );
  // Without a universe the live read's limits still apply.
  assert.equal(
    parseBreadthRequest(requestBody({ symbols: allStocks.slice(0, 3_000) }), null).symbols.length,
    3_000,
  );
  assert.throws(
    () => parseBreadthRequest(requestBody({ symbols: allStocks.slice(0, 3_001) }), null),
    BreadthValidationError,
  );
  assert.throws(
    () =>
      parseBreadthRequest(
        { period: 50, interval: '1d', limit: 300, endTime: 1_790_000_000_000 },
        null,
      ),
    BreadthValidationError,
  );
  assert.throws(
    () => parseBreadthRequest({ ...requestBody(), universe: 'sp500' }, null),
    BreadthValidationError,
    'the universe is not a body field',
  );
});

test('the universe allowlist holds the app ids, and only us-stocks has a history rule', () => {
  assert.deepEqual(Object.keys(BREADTH_UNIVERSES), [
    'sp500',
    'sp400',
    'sp600',
    'nasdaq100',
    'sp100',
    'djia',
    'djta',
    'djua',
    'djca',
    'russell1000',
    'russell2000',
    'russell3000',
    'us-stocks',
  ]);
  for (const [universe, rules] of Object.entries(BREADTH_UNIVERSES)) {
    assert.equal(isBreadthUniverseId(universe), true);
    assert.deepEqual(
      rules,
      universe === 'us-stocks'
        ? { minPriorRows: 125, rebuildWindow: 'night' }
        : { minPriorRows: 0, rebuildWindow: 'any' },
      universe,
    );
  }
  for (const unknown of ['sp1500', 'SP500', 'toString', '__proto__', '']) {
    assert.equal(isBreadthUniverseId(unknown), false, unknown);
  }
  assert.equal(breadthStoredAlgorithm('us-stocks'), `${BREADTH_ALGORITHM}:min125`);
  assert.equal(breadthStoredAlgorithm('sp500'), `${BREADTH_ALGORITHM}:min0`);
});

test('selectBreadthSessionCounts refuses a history rule a tail pass could not reproduce', async () => {
  let queries = 0;
  const db = {
    query: async () => {
      queries += 1;
      return { rows: [] };
    },
  } as unknown as DbQueryExecutor;
  await assert.rejects(selectBreadthSessionCounts(db, ['AAPL'], 0, 200), RangeError);
  await assert.rejects(selectBreadthSessionCounts(db, ['AAPL'], 0, -1), RangeError);
  await assert.rejects(selectBreadthSessionCounts(db, ['AAPL'], 0.5, 0), RangeError);
  assert.equal(queries, 0);
  for (const { minPriorRows } of Object.values(BREADTH_UNIVERSES)) {
    await selectBreadthSessionCounts(db, ['AAPL'], Number.MIN_SAFE_INTEGER, minPriorRows);
  }
  assert.equal(queries, Object.keys(BREADTH_UNIVERSES).length);
  assert.deepEqual(await selectBreadthSessionCounts(db, [], 0, 0), []);
  assert.equal(queries, Object.keys(BREADTH_UNIVERSES).length, 'no members, no query');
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

test('storedSessionLimit reads the sessions the bars span, one spare bucket and the extras', () => {
  assert.equal(storedSessionLimit(request({ limit: 300 })), 300 + 20);
  assert.equal(storedSessionLimit(request({ interval: '1w', limit: 100 })), 101 * 5 + 20);
  assert.equal(storedSessionLimit(request({ interval: '1M', limit: 1_000 })), 2_600 + 20);
  // The live read takes the same sessions plus each average's own N - 1 closes.
  for (const period of BREADTH_PERIODS) {
    for (const interval of ['1d', '1w', '1M'] as const) {
      const bars = request({ period, interval, limit: 7 });
      assert.equal(breadthLookbackSessions(bars), storedSessionLimit(bars) + period - 1);
    }
  }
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

const fakeDb = (rows: BreadthSession[], period: BreadthPeriod = 50): DbQueryExecutor =>
  ({
    query: async () => ({
      rows: rows.map((row) => ({
        time: String(row.time),
        [`counted_${period}`]: row.counted,
        [`above_open_${period}`]: row.aboveOpen,
        [`above_high_${period}`]: row.aboveHigh,
        [`above_low_${period}`]: row.aboveLow,
        [`above_close_${period}`]: row.aboveClose,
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

interface StoredRowOverrides {
  memberCount?: number;
  built?: boolean;
  symbolsHash?: string;
  pendingHash?: string | null;
}

/** Rows as `readStoredBreadth`'s statement returns them: the universe row once per session. */
const storedDb = (
  sessions: readonly BreadthSession[],
  overrides: StoredRowOverrides = {},
  queries: unknown[][] = [],
): DbQueryExecutor =>
  ({
    query: async (_text: string, values: unknown[]) => {
      queries.push(values);
      const universeRow = {
        member_count: overrides.memberCount ?? 4,
        built: overrides.built ?? true,
        symbols_hash: overrides.symbolsHash ?? 'built-hash',
        pending_hash: overrides.pendingHash ?? null,
      };
      const empty = {
        time: null,
        counted: null,
        above_open: null,
        above_high: null,
        above_low: null,
        above_close: null,
      };
      if (!universeRow.built || sessions.length === 0) {
        return { rows: [{ ...universeRow, ...empty }] };
      }
      return {
        rows: sessions.map((row) => ({
          ...universeRow,
          time: String(row.time),
          counted: row.counted,
          above_open: row.aboveOpen,
          above_high: row.aboveHigh,
          above_low: row.aboveLow,
          above_close: row.aboveClose,
        })),
      };
    },
  }) as unknown as DbQueryExecutor;

test('buildBreadthPayload answers the same for the live and the stored read', async () => {
  const random = seededRandom(5);
  const sessions = Array.from({ length: 80 }, (_, index): BreadthSession => {
    // The newest session is the forming one, stored for only two of the four constituents.
    const counted = index === 79 ? 2 : 4;
    const above = () => Math.floor(random() * (counted + 1));
    return {
      time: FIRST_SESSION + index * DAY_MS,
      counted,
      aboveOpen: above(),
      aboveHigh: above(),
      aboveLow: above(),
      aboveClose: above(),
    };
  });
  for (const interval of ['1d', '1w', '1M'] as const) {
    for (const limit of [1, 5, 1_000]) {
      const breadth = request({ symbols: ['A', 'B', 'C', 'D'], interval, limit });
      const live = await readBreadthPayload(fakeDb(sessions), breadth);
      const stored = await readStoredBreadth(storedDb(sessions), 'djia', {
        ...breadth,
        symbols: [],
        universe: 'djia',
      });
      assert.ok(stored);
      assert.deepEqual(
        buildBreadthPayload(stored.sessions, stored.memberCount, breadth),
        live,
        `${interval} x ${limit}`,
      );
      assert.equal(live.requested, 4);
      assert.equal(live.counted, 4, 'the forming session is withheld');
    }
  }
});

test('readStoredBreadth reads one universe row and its sessions, oldest first', async () => {
  const queries: unknown[][] = [];
  const sessions = [session(FIRST_SESSION, 3, 1), session(FIRST_SESSION + DAY_MS, 3, 2)];
  const breadth = request({ period: 200, interval: '1w', limit: 10, universe: 'sp500' });
  assert.deepEqual(
    await readStoredBreadth(storedDb(sessions, { memberCount: 3 }, queries), 'sp500', breadth),
    {
      memberCount: 3,
      built: true,
      symbolsHash: 'built-hash',
      pendingHash: null,
      sessions,
    },
  );
  assert.deepEqual(queries[0], ['sp500', 200, breadth.endTime, 11 * 5 + 20, 0.5]);

  const unbuilt = await readStoredBreadth(
    storedDb(sessions, { built: false, pendingHash: 'pending-hash' }),
    'sp500',
    breadth,
  );
  assert.deepEqual(unbuilt, {
    memberCount: 4,
    built: false,
    symbolsHash: 'built-hash',
    pendingHash: 'pending-hash',
    sessions: [],
  });
  const absent = { query: async () => ({ rows: [] }) } as unknown as DbQueryExecutor;
  assert.equal(await readStoredBreadth(absent, 'sp500', breadth), null);
});

test('addBreadthSessionCounts sums member chunks into the single-pass counts', () => {
  const random = seededRandom(9);
  // Each member either qualifies for a period at a session, with a flag per price, or does not.
  const members = Array.from({ length: 10 }, () =>
    [5, 50, 200].flatMap((period) =>
      Array.from({ length: 30 }, (_, index): BreadthPeriodSession[] =>
        random() < 0.2
          ? []
          : [
              {
                period: period as BreadthPeriod,
                time: FIRST_SESSION + index * DAY_MS,
                counted: 1,
                aboveOpen: random() < 0.5 ? 1 : 0,
                aboveHigh: random() < 0.5 ? 1 : 0,
                aboveLow: random() < 0.5 ? 1 : 0,
                aboveClose: random() < 0.5 ? 1 : 0,
              },
            ],
      ).flat(),
    ),
  );
  const tally = (chunks: ReadonlyArray<readonly BreadthPeriodSession[]>) => {
    const totals = new Map<string, BreadthPeriodSession>();
    for (const counts of chunks) addBreadthSessionCounts(totals, counts);
    return [...totals.values()].sort(
      (left, right) => left.period - right.period || left.time - right.time,
    );
  };
  const singlePass = tally([members.flat()]);
  assert.ok(singlePass.some(({ counted }) => counted > 5));
  assert.deepEqual(
    tally([members.slice(0, 3).flat(), members.slice(3, 7).flat(), members.slice(7).flat()]),
    singlePass,
  );
  assert.deepEqual(tally(members), singlePass);
});

test('toBreadthMembership sorts and dedupes before hashing', () => {
  assert.deepEqual(toBreadthMembership(['MSFT', 'BRK-B', 'AAPL', 'MSFT']), {
    symbols: ['AAPL', 'BRK-B', 'MSFT'],
    hash: createHash('sha256').update('AAPL,BRK-B,MSFT').digest('hex'),
  });
  assert.equal(toBreadthMembership(['B', 'A']).hash, toBreadthMembership(['A', 'B']).hash);
});

const dowNames = Array.from({ length: 30 }, (_, index) => `DOW${index}`);

test('classifyBreadthMembership registers, skips, queues, reverts and refuses a shrunken list', () => {
  const built = toBreadthMembership(dowNames);
  const stored = { memberCount: 30, symbolsHash: built.hash, pendingHash: null };
  const changed = toBreadthMembership([...dowNames.slice(1), 'NEW']);
  assert.equal(classifyBreadthMembership(null, built), 'registered');
  assert.equal(classifyBreadthMembership(stored, built), 'unchanged');
  assert.equal(classifyBreadthMembership(stored, changed), 'pending');

  const queued = { ...stored, pendingHash: changed.hash };
  assert.equal(classifyBreadthMembership(queued, changed), 'unchanged');
  assert.equal(classifyBreadthMembership(queued, built), 'reverted');

  // 27 of 30 is exactly 90%; one fewer is a truncated screen.
  assert.equal(
    classifyBreadthMembership(stored, toBreadthMembership(dowNames.slice(3))),
    'pending',
  );
  assert.equal(
    classifyBreadthMembership(stored, toBreadthMembership(dowNames.slice(4))),
    'shrink-ignored',
  );
});

test('recordBreadthMembership writes only a list that changes the row', async () => {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      queries.push({ text, values });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as DbQueryExecutor;
  const built = toBreadthMembership(dowNames);
  const stored = { memberCount: 30, symbolsHash: built.hash, pendingHash: null };

  assert.equal(
    await recordBreadthMembership(db, 'djia', [...dowNames].reverse(), null),
    'registered',
  );
  assert.equal(queries.length, 1);
  assert.match(queries[0]!.text, /insert into public\.market_breadth_universes/);
  assert.match(queries[0]!.text, /on conflict \(universe\) do update/);
  assert.deepEqual(queries[0]!.values, ['djia', built.symbols, built.hash, 30, 0.9]);

  assert.equal(await recordBreadthMembership(db, 'djia', dowNames, stored), 'unchanged');
  assert.equal(queries.length, 1);

  assert.equal(
    await recordBreadthMembership(db, 'djia', [...dowNames.slice(1), 'NEW'], stored),
    'pending',
  );
  assert.equal(queries.length, 2);

  const originalWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => warnings.push(message);
  try {
    assert.equal(
      await recordBreadthMembership(db, 'djia', dowNames.slice(10), stored),
      'shrink-ignored',
    );
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(queries.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /djia/);
  assert.match(warnings[0]!, /\b20\b/);
  assert.match(warnings[0]!, /\b30\b/);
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

const referenceSessions = (
  series: Map<string, Bar[]>,
  period: number,
  minPriorRows = 0,
): BreadthSession[] => {
  const byTime = new Map<number, BreadthSession>();
  for (const bars of series.values()) {
    bars.forEach((bar, index) => {
      if (index < Math.max(period - 1, minPriorRows)) return;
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

const withBreadthCandles = async (
  run: (client: pg.Client, db: DbQueryExecutor) => Promise<void>,
): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('begin');
    await client.query(`create table if not exists public.market_candles (
      venue text not null, symbol text not null, interval text not null, time bigint not null,
      open float8 not null, high float8 not null, low float8 not null, close float8 not null,
      volume float8 not null default 0, primary key (venue, symbol, interval, time))`);
    await client.query(`delete from public.market_candles where symbol like 'BREADTHT%'`);
    await run(client, { query: client.query.bind(client) } as unknown as DbQueryExecutor);
  } finally {
    await client.query('rollback');
    await client.end();
  }
};

const insertBars = (client: pg.Client, symbol: string, bars: readonly Bar[]) =>
  client.query(
    `insert into public.market_candles (venue, symbol, interval, time, open, high, low, close)
     select 'stocks', $1, '1d', bar.time, bar.open, bar.high, bar.low, bar.close
       from unnest($2::bigint[], $3::float8[], $4::float8[], $5::float8[], $6::float8[])
         as bar(time, open, high, low, close)`,
    [
      symbol,
      bars.map(({ time }) => time),
      bars.map(({ open }) => open),
      bars.map(({ high }) => high),
      bars.map(({ low }) => low),
      bars.map(({ close }) => close),
    ],
  );

const withPeriod = (period: BreadthPeriod, sessions: readonly BreadthSession[]) =>
  sessions.map((entry): BreadthPeriodSession => ({ period, ...entry }));

test(
  'the range kernel matches the SMA definition for every period, from any start and in chunks',
  { skip: !databaseUrl },
  async () => {
    await withBreadthCandles(async (client, db) => {
      const series = new Map<string, Bar[]>([
        ['BREADTHTA', randomWalk(260, 11)],
        ['BREADTHTB', randomWalk(260, 12)],
        // Listed later: no 200-day average at all, and 125 prior rows only from session 225.
        ['BREADTHTC', randomWalk(260, 13).slice(100)],
        ['BREADTHTD', randomWalk(260, 14).slice(40)],
      ]);
      for (const [symbol, bars] of series) await insertBars(client, symbol, bars);
      const symbols = [...series.keys()];
      const newest = FIRST_SESSION + 259 * DAY_MS;

      for (const minPriorRows of [0, 125]) {
        const full = await selectBreadthSessionCounts(
          db,
          symbols,
          Number.MIN_SAFE_INTEGER,
          minPriorRows,
        );
        for (const period of BREADTH_PERIODS) {
          assert.deepEqual(
            full.filter((entry) => entry.period === period),
            withPeriod(period, referenceSessions(series, period, minPriorRows)),
            `period ${period}, min ${minPriorRows}`,
          );
        }
        assert.ok(full.some((entry) => entry.period === 200));

        // A tail pass reads at most 199 closes before its first session, and still agrees.
        for (const firstSession of [1, 150, 230, 259]) {
          const fromTime = FIRST_SESSION + firstSession * DAY_MS;
          assert.deepEqual(
            await selectBreadthSessionCounts(db, symbols, fromTime, minPriorRows),
            full.filter((entry) => entry.time >= fromTime),
            `from session ${firstSession}, min ${minPriorRows}`,
          );
        }

        const totals = new Map<string, BreadthPeriodSession>();
        for (const chunk of [symbols.slice(0, 1), symbols.slice(1, 3), symbols.slice(3)]) {
          addBreadthSessionCounts(
            totals,
            await selectBreadthSessionCounts(db, chunk, Number.MIN_SAFE_INTEGER, minPriorRows),
          );
        }
        assert.deepEqual(
          [...totals.values()].sort(
            (left, right) => left.period - right.period || left.time - right.time,
          ),
          full,
        );
      }

      // The live read runs the same kernel: with the whole history in its lookback it matches.
      const full = await selectBreadthSessionCounts(db, symbols, Number.MIN_SAFE_INTEGER, 0);
      for (const period of BREADTH_PERIODS) {
        const live = await selectBreadthSessions(
          db,
          request({ symbols, period, limit: 1_000, endTime: newest }),
        );
        assert.deepEqual(
          withPeriod(period, live),
          full.filter((entry) => entry.period === period),
        );
      }
    });
  },
);

test(
  'the live read answers an exact tie the same from every lookback',
  { skip: !databaseUrl },
  async () => {
    // The four closes before the last session sum to exactly 4 x 10.25, so its open and close
    // sit on the 5-day average: neither is above it. The filler rows make the read start at a
    // different row for each limit.
    const closes = [...Array.from({ length: 40 }, () => 0.1), 1.86, 10.1, 10.2, 10.3, 10.4];
    const bars: Bar[] = closes.map((close, index) => ({
      time: FIRST_SESSION + index * DAY_MS,
      open: close,
      high: close,
      low: close,
      close,
    }));
    const tieTime = FIRST_SESSION + closes.length * DAY_MS;
    bars.push({ time: tieTime, open: 10.25, high: 10.5, low: 10, close: 10.25 });
    const limits = Array.from({ length: bars.length - 24 }, (_, index) => index + 1);

    // A float8 running sum, the kernel's earlier form, puts the tie on either side of the
    // average depending on where the read starts.
    const float8Above = limits.map((limit) => {
      const read = bars.slice(-breadthLookbackSessions(request({ period: 5, limit })));
      let runningSum = 0;
      const sums = read.map(({ close }) => (runningSum += close));
      const newest = sums.length - 1;
      return 10.25 > (sums[newest - 1]! - sums[newest - 5]!) / 4;
    });
    assert.deepEqual(new Set(float8Above), new Set([true, false]));

    await withBreadthCandles(async (client, db) => {
      await insertBars(client, 'BREADTHTIE', bars);
      for (const limit of limits) {
        const sessions = await selectBreadthSessions(
          db,
          request({ symbols: ['BREADTHTIE'], period: 5, limit, endTime: tieTime }),
        );
        assert.deepEqual(
          sessions.at(-1),
          { time: tieTime, counted: 1, aboveOpen: 0, aboveHigh: 1, aboveLow: 0, aboveClose: 0 },
          `limit ${limit}`,
        );
      }
    });
  },
);

test(
  'a price on its prior mean is not above it at any period',
  { skip: !databaseUrl },
  async () => {
    // A halted or pegged member: every price equals the mean of the closes before it. The float8
    // product price x (N - 1) rounds away from that value unless N - 1 is a power of two.
    assert.notEqual(25.35 * 19, 481.65);
    assert.notEqual(1.07 * 19, 20.33);
    const flat = (price: number): Bar[] =>
      Array.from({ length: 260 }, (_, index) => ({
        time: FIRST_SESSION + index * DAY_MS,
        open: price,
        high: price,
        low: price,
        close: price,
      }));
    const series = new Map([
      ['BREADTHTFA', flat(1.07)],
      ['BREADTHTFB', flat(25.35)],
    ]);
    const symbols = [...series.keys()];
    const newest = FIRST_SESSION + 259 * DAY_MS;
    const aboveAny = (entry: BreadthSession) =>
      entry.aboveOpen + entry.aboveHigh + entry.aboveLow + entry.aboveClose > 0;

    await withBreadthCandles(async (client, db) => {
      for (const [symbol, bars] of series) await insertBars(client, symbol, bars);
      const range = await selectBreadthSessionCounts(db, symbols, Number.MIN_SAFE_INTEGER, 0);
      for (const period of BREADTH_PERIODS) {
        const live = await selectBreadthSessions(
          db,
          request({ symbols, period, limit: 30, endTime: newest }),
        );
        // The 30 bars and the 20 reference sessions before them.
        assert.equal(live.length, 50, `live, period ${period}`);
        assert.equal(live.at(-1)!.time, newest);
        assert.ok(
          live.every((entry) => entry.counted === 2 && !aboveAny(entry)),
          `live, period ${period}`,
        );
        const stored = range.filter((entry) => entry.period === period);
        assert.equal(stored.length, 260 - (period - 1), `range, period ${period}`);
        assert.ok(
          stored.every((entry) => entry.counted === 2 && !aboveAny(entry)),
          `range, period ${period}`,
        );
      }
    });
  },
);
