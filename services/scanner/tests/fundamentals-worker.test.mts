import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '../src/db.ts';
import { FUNDAMENTALS_SOURCE_VERSION, refreshFundamentals } from '../src/fundamentals-worker.ts';
import { FUNDAMENTAL_COLUMNS } from '../src/tradingview.ts';

/** How far this process's clock runs ahead of the database's; the prune must not depend on it. */
const APP_CLOCK_LEAD_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface StoredFundamentals {
  fetchedAt: number;
  sourceVersion: string;
  values: Record<string, number>;
}

/**
 * A Postgres stand-in with its own clock, behind this process's. `now()` answers the run's
 * `started_at` and the upsert's `fetched_at`, and the prune predicate is evaluated as written:
 * `fetched_at < $1`.
 */
const fakeDb = (seed: Record<string, StoredFundamentals>) => {
  const fundamentals = new Map<string, StoredFundamentals>(Object.entries(seed));
  const runs: Array<{ status: unknown; rowsWritten: unknown }> = [];
  const deletes: unknown[][] = [];
  let dbClock = Date.now() - APP_CLOCK_LEAD_MS;
  const dbNow = () => (dbClock += 25);

  const db = {
    fundamentals,
    runs,
    deletes,
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('insert into public.scanner_fundamentals_runs')) {
        return { rows: [{ id: 9, started_at: new Date(dbNow()) }], rowCount: 1 };
      }
      if (text.includes('update public.scanner_fundamentals_runs')) {
        runs.push({ status: params[1], rowsWritten: params[2] });
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('insert into public.scanner_fundamentals')) {
        const symbols = params[0] as string[];
        const values = params[11] as string[];
        const sourceVersion = params[12] as string;
        const fetchedAt = dbNow();
        symbols.forEach((symbol, index) => {
          fundamentals.set(symbol, {
            fetchedAt,
            sourceVersion,
            values: JSON.parse(values[index] ?? '{}'),
          });
        });
        return { rows: [], rowCount: symbols.length };
      }
      if (text.includes('delete from public.scanner_fundamentals')) {
        deletes.push(params);
        const fetchedBefore = (params[0] as Date).getTime();
        let removed = 0;
        for (const [symbol, row] of fundamentals) {
          if (row.fetchedAt < fetchedBefore) {
            fundamentals.delete(symbol);
            removed += 1;
          }
        }
        return { rows: [], rowCount: removed };
      }
      throw new Error(`Unexpected statement: ${text}`);
    },
  };
  return db as typeof db & Db;
};

const providerRow = (symbol: string, type = 'stock') => ({
  s: `NASDAQ:${symbol}`,
  d: FUNDAMENTAL_COLUMNS.map((column) => {
    if (column === 'name') return symbol;
    if (column === 'type') return type;
    if (column === 'market_cap_basic') return 1e12;
    return null;
  }),
});

const withProvider = async (
  payload: unknown,
  run: () => Promise<void>,
  status = 200,
): Promise<void> => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof globalThis.fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
};

/** The symbol the provider stopped returning, still holding a post-market quote. */
const delisted = (): StoredFundamentals => ({
  fetchedAt: Date.now() - APP_CLOCK_LEAD_MS - DAY_MS,
  sourceVersion: 'tradingview-fundamentals-v1',
  values: { postmarketChangePercent: 12.5 },
});

const OPTIONS = { refreshMs: 60_000, timeoutMs: 1_000, minPruneRows: 1 };

test('a complete refresh deletes the symbols it did not write, and only those', async () => {
  const db = fakeDb({
    GONE: delisted(),
    AAPL: { ...delisted(), values: { marketCap: 1 } },
  });

  await withProvider(
    { totalCount: 2, data: [providerRow('AAPL'), providerRow('MSFT')] },
    async () => {
      const summary = await refreshFundamentals(db, OPTIONS);
      assert.equal(summary.status, 'succeeded');
      assert.equal(summary.rowsWritten, 2);
      assert.equal(summary.rowsRemoved, 1);
    },
  );

  // The cutoff is the run's database start. A cutoff from this process's clock would sit
  // `APP_CLOCK_LEAD_MS` after every row the run just wrote and delete all of them.
  assert.deepEqual([...db.fundamentals.keys()].sort(), ['AAPL', 'MSFT']);
  assert.equal(db.fundamentals.get('AAPL')?.sourceVersion, FUNDAMENTALS_SOURCE_VERSION);
  assert.deepEqual(db.runs, [{ status: 'succeeded', rowsWritten: 2 }]);
});

test('a page short of the provider total updates rows but deletes nothing', async () => {
  const db = fakeDb({ GONE: delisted() });

  // `totalCount` is the full match count whatever `range` asked for, so this is a cut-off page:
  // the third match may well be GONE.
  await withProvider(
    { totalCount: 3, data: [providerRow('AAPL'), providerRow('MSFT')] },
    async () => {
      const summary = await refreshFundamentals(db, OPTIONS);
      assert.equal(summary.status, 'succeeded');
      assert.equal(summary.rowsWritten, 2);
      assert.equal(summary.rowsRemoved, 0);
    },
  );

  assert.deepEqual([...db.fundamentals.keys()].sort(), ['AAPL', 'GONE', 'MSFT']);
  assert.equal(db.deletes.length, 0);
});

test('a payload without a total is unproven and deletes nothing', async () => {
  const db = fakeDb({ GONE: delisted() });

  await withProvider({ data: [providerRow('AAPL')] }, async () => {
    const summary = await refreshFundamentals(db, OPTIONS);
    assert.equal(summary.status, 'succeeded');
    assert.equal(summary.rowsRemoved, 0);
  });

  assert.ok(db.fundamentals.has('GONE'));
  assert.equal(db.deletes.length, 0);
});

test('a complete refresh below the prune floor deletes nothing', async () => {
  const db = fakeDb({ GONE: delisted() });

  // The provider calls two rows the whole universe. Believing it would delete everything else.
  await withProvider(
    { totalCount: 2, data: [providerRow('AAPL'), providerRow('MSFT')] },
    async () => {
      const summary = await refreshFundamentals(db, { ...OPTIONS, minPruneRows: 10 });
      assert.equal(summary.status, 'succeeded');
      assert.equal(summary.rowsRemoved, 0);
    },
  );

  assert.ok(db.fundamentals.has('GONE'));
  assert.equal(db.deletes.length, 0);
});

test('a failed or empty fetch writes nothing and deletes nothing', async () => {
  const cases: Array<{ payload: unknown; status: number; error: RegExp }> = [
    { payload: {}, status: 503, error: /HTTP 503/ },
    // Complete by its own count, but no stocks: the normalizer refuses it before any write.
    { payload: { totalCount: 1, data: [providerRow('SPY', 'fund')] }, status: 200, error: /no stock rows/ },
    { payload: { totalCount: 0, data: [] }, status: 200, error: /no stock rows/ },
  ];

  for (const { payload, status, error } of cases) {
    const db = fakeDb({ GONE: delisted() });
    await withProvider(
      payload,
      async () => {
        const summary = await refreshFundamentals(db, OPTIONS);
        assert.equal(summary.status, 'failed');
        assert.match(summary.error ?? '', error);
        assert.equal(summary.rowsRemoved, 0);
      },
      status,
    );
    assert.deepEqual([...db.fundamentals.keys()], ['GONE']);
    assert.equal(db.deletes.length, 0);
    assert.deepEqual(db.runs, [{ status: 'failed', rowsWritten: 0 }]);
  }
});
