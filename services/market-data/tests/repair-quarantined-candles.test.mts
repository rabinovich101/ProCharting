import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

import type { Db } from '../src/db.ts';
import {
  countUnresolvedQuarantinedKeys,
  exactRepairWindowEnd,
  listUnresolvedQuarantinedKeys,
  parseRepairArgs,
  repairQuarantinedCandles,
  restoreQuarantinedCandle,
  type QuarantineRepairDependencies,
  type QuarantinedCandleKey,
} from '../src/repair-quarantined-candles.ts';
import type { StockProviderMode } from '../src/upstream/stocks.ts';
import type { SourcedCandle } from '../src/types.ts';

const HOUR = 60 * 60 * 1000;
const key: QuarantinedCandleKey = {
  venue: 'stocks',
  symbol: 'AAPL',
  interval: '1h',
  time: Date.UTC(2026, 7, 7, 14),
};

const candle = (time: number, overrides: Partial<SourcedCandle> = {}): SourcedCandle => ({
  time,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 0,
  sourceProvider: 'yahoo',
  ...overrides,
});

interface DependencyCalls {
  fetchWindows: Array<{ start: number; end: number }>;
  restored: Array<{ candle: SourcedCandle; provider: StockProviderMode }>;
  unresolved: string[];
}

const dependencies = (
  calls: DependencyCalls,
  candles: SourcedCandle[],
): QuarantineRepairDependencies => ({
  fetch: async (_key, start, end) => {
    calls.fetchWindows.push({ start, end });
    return {
      candles,
      provider: 'yahoo',
      coverageStart: start,
      coverageEnd: end,
    };
  },
  restore: async (_key, exactCandle, provider) => {
    calls.restored.push({ candle: exactCandle, provider });
    return true;
  },
  markUnresolved: async (_key, _provider, error) => {
    calls.unresolved.push(error);
  },
  sleep: async () => {},
});

const emptyCalls = (): DependencyCalls => ({ fetchWindows: [], restored: [], unresolved: [] });

test('repair uses one exact interval window and restores only the exact valid provider bar', async () => {
  const calls = emptyCalls();
  const exact = candle(key.time);
  const summary = await repairQuarantinedCandles(
    [key],
    dependencies(calls, [candle(key.time - HOUR), exact, candle(key.time + HOUR)]),
    0,
  );

  assert.deepEqual(calls.fetchWindows, [{ start: key.time, end: key.time + HOUR }]);
  assert.deepEqual(calls.restored, [{ candle: exact, provider: 'yahoo' }]);
  assert.deepEqual(calls.unresolved, []);
  assert.deepEqual(summary, { processed: 1, repaired: 1, unresolved: 0, skipped: 0 });
});

test('repair preserves whole-row SIP provenance through the restore boundary', async () => {
  const calls = emptyCalls();
  const exact = candle(key.time, { sourceProvider: 'alpaca_sip', volume: 450_028 });

  const summary = await repairQuarantinedCandles([key], dependencies(calls, [exact]), 0);

  assert.deepEqual(calls.restored, [{ candle: exact, provider: 'alpaca' }]);
  assert.deepEqual(summary, { processed: 1, repaired: 1, unresolved: 0, skipped: 0 });
});

test('missing exact provider bars remain unresolved gaps', async () => {
  const calls = emptyCalls();
  const summary = await repairQuarantinedCandles(
    [key],
    dependencies(calls, [candle(key.time - HOUR), candle(key.time + HOUR)]),
    0,
  );

  assert.deepEqual(calls.restored, []);
  assert.match(calls.unresolved[0]!, /no candle at the exact quarantined timestamp/);
  assert.deepEqual(summary, { processed: 1, repaired: 0, unresolved: 1, skipped: 0 });
});

test('an invalid exact provider bar is recorded but never restored', async () => {
  const calls = emptyCalls();
  const summary = await repairQuarantinedCandles(
    [key],
    dependencies(calls, [candle(key.time, { high: 98 })]),
    0,
  );

  assert.deepEqual(calls.restored, []);
  assert.match(calls.unresolved[0]!, /invalid exact candle: high must be/);
  assert.deepEqual(summary, { processed: 1, repaired: 0, unresolved: 1, skipped: 0 });
});

test('provider failures are recorded and leave the serving-table gap untouched', async () => {
  const calls = emptyCalls();
  const deps = dependencies(calls, []);
  deps.fetch = async () => {
    throw new Error('provider unavailable');
  };

  const summary = await repairQuarantinedCandles([key], deps, 0);

  assert.deepEqual(calls.restored, []);
  assert.deepEqual(calls.unresolved, ['provider unavailable']);
  assert.deepEqual(summary, { processed: 1, repaired: 0, unresolved: 1, skipped: 0 });
});

test('the database restore boundary independently rejects non-exact or invalid bars', async () => {
  const db = {
    connect: async () => {
      throw new Error('database should not be reached');
    },
  };

  await assert.rejects(
    restoreQuarantinedCandle(db as never, key, candle(key.time + HOUR), 'yahoo'),
    /Refusing to restore non-exact candle time/,
  );
  await assert.rejects(
    restoreQuarantinedCandle(db as never, key, candle(key.time, { low: 103 }), 'yahoo'),
    /Refusing to restore invalid candle/,
  );
});

test('database restoration commits the candle and quarantine marker in one transaction', async () => {
  const queries: string[] = [];
  const releases: boolean[] = [];
  const client = {
    query: async (text: string) => {
      queries.push(text.trim());
      if (/^select 1\s+from public\.market_candles_quarantine/s.test(text.trim())) {
        return { rowCount: 1, rows: [{}] };
      }
      return { rowCount: 1, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: (discard: boolean) => releases.push(discard),
  };
  const db = { connect: async () => client };

  assert.equal(await restoreQuarantinedCandle(db as never, key, candle(key.time), 'yahoo'), true);
  assert.equal(queries[0], 'begin');
  assert.match(queries[1]!, /for update$/);
  assert.match(queries[2]!, /^insert into public\.market_candles/);
  assert.match(queries[3]!, /^update public\.market_candles_quarantine/);
  assert.equal(queries[4], 'commit');
  assert.deepEqual(releases, [false]);
});

test('database restoration discards a client whose rollback fails', async () => {
  const releases: boolean[] = [];
  const client = {
    query: async (text: string) => {
      const query = text.trim();
      if (query === 'begin') return { rowCount: null, rows: [] };
      if (/^select 1\s+from public\.market_candles_quarantine/s.test(query)) {
        return { rowCount: 1, rows: [{}] };
      }
      if (query === 'rollback') throw new Error('connection lost');
      throw new Error('insert failed');
    },
    on: () => {},
    off: () => {},
    release: (discard: boolean) => releases.push(discard),
  };
  const db = { connect: async () => client };

  await assert.rejects(
    restoreQuarantinedCandle(db as never, key, candle(key.time), 'yahoo'),
    /insert failed/,
  );
  assert.deepEqual(releases, [true]);
});

test('repair CLI arguments are bounded integers', () => {
  assert.deepEqual(parseRepairArgs([]), { limit: 1_000, sleepMs: 250 });
  assert.deepEqual(parseRepairArgs(['--limit=25', '--sleep-ms=0']), {
    limit: 25,
    sleepMs: 0,
  });
  assert.throws(() => parseRepairArgs(['--limit=0']), /integer >= 1/);
  assert.throws(() => parseRepairArgs(['--unknown=1']), /Unknown or malformed option/);
});

test('monthly repair windows use the existing safe provider-window sizing', () => {
  const monthly = { ...key, interval: '1M' as const };
  assert.equal(exactRepairWindowEnd(monthly), monthly.time + 31 * 24 * HOUR);
});

const databaseUrl = process.env.BREADTH_TEST_DATABASE_URL;
test('bars a clean-up script took out are not asked for again and hold up no other row', { skip: !databaseUrl }, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`create temporary table market_candles_quarantine (
      venue text, symbol text, interval text, time bigint, quarantine_reason text,
      quarantined_at timestamptz, repaired_at timestamptz)`);
    const rows: [string, string, string | null][] = [
      ['CLEANED', 'off the regular grid, source legacy', null],
      ['SHORTDAY', 'after an early close, source yahoo', null],
      ['REPAIRED', 'high and low must envelope open and close', '2026-08-12'],
      ['BROKEN', 'OHLC values must be greater than zero; high and low must envelope open and close', null],
      ['SPLIT', 'left behind by a split of its session', null],
    ];
    for (const [index, [symbol, reason, repairedAt]] of rows.entries()) {
      await client.query(
        `insert into pg_temp.market_candles_quarantine
         values ('stocks', $1, '1h', $2, $3, timestamptz '2026-08-11' + $4 * interval '1 day', $5)`,
        [symbol, key.time, reason, index, repairedAt],
      );
    }
    const db = {
      query: (text: string, values?: unknown[]) =>
        client.query(text.replaceAll('public.', 'pg_temp.'), values),
    } as unknown as Db;

    // The two clean-up rows are the oldest: a run of one row used to take the first of them every time.
    assert.deepEqual(await listUnresolvedQuarantinedKeys(db, 1), [{ ...key, symbol: 'BROKEN' }]);
    assert.deepEqual(
      (await listUnresolvedQuarantinedKeys(db, 10)).map(({ symbol }) => symbol),
      ['BROKEN', 'SPLIT'],
    );
    assert.equal(await countUnresolvedQuarantinedKeys(db), 2);
  } finally {
    await client.end();
  }
});
