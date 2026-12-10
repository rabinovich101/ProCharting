import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '../src/db.ts';
import { FUNDAMENTALS_SOURCE_VERSION, refreshFundamentals } from '../src/fundamentals-worker.ts';
import { FUNDAMENTAL_COLUMNS } from '../src/tradingview.ts';

/** How far this process's clock runs ahead of the database's; the omission mark must not use it. */
const APP_CLOCK_LEAD_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface StoredFundamentals {
  fetchedAt: number;
  sourceVersion: string;
  values: Record<string, number>;
  unconfirmedSince?: number | null;
}

/**
 * A Postgres stand-in with its own clock, behind this process's. `now()` answers the run's
 * `started_at` and the upsert's `fetched_at`. The upsert writes only new, changed or omitted rows,
 * the prune deletes the symbols outside `$1`, and the mark stamps `greatest(fetched_at, newest
 * succeeded run start)` on the unmarked ones outside `$1` -- each as the statement is written.
 */
const fakeDb = (seed: Record<string, StoredFundamentals>) => {
  const fundamentals = new Map<string, StoredFundamentals>(Object.entries(seed));
  const runs: Array<{ status: unknown; rowsWritten: unknown; rowsFetched: unknown }> = [];
  const deletes: unknown[][] = [];
  const startedAt: number[] = [];
  let dbClock = Date.now() - APP_CLOCK_LEAD_MS;
  const dbNow = () => (dbClock += 25);

  const db = {
    fundamentals,
    runs,
    deletes,
    startedAt,
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('insert into public.scanner_fundamentals_runs')) {
        startedAt.push(dbNow());
        return { rows: [{ id: 9, started_at: new Date(startedAt.at(-1)!) }], rowCount: 1 };
      }
      if (text.includes('update public.scanner_fundamentals_runs')) {
        runs.push({ status: params[1], rowsWritten: params[2], rowsFetched: params[4] });
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('insert into public.scanner_fundamentals')) {
        const symbols = params[0] as string[];
        const values = params[11] as string[];
        const sourceVersion = params[12] as string;
        const fetchedAt = dbNow();
        let written = 0;
        symbols.forEach((symbol, index) => {
          const incoming = JSON.parse(values[index] ?? '{}') as Record<string, number>;
          const stored = fundamentals.get(symbol);
          const unchanged =
            stored !== undefined &&
            !stored.unconfirmedSince &&
            stored.sourceVersion === sourceVersion &&
            JSON.stringify(stored.values) === JSON.stringify(incoming);
          if (unchanged) return;
          fundamentals.set(symbol, { fetchedAt, sourceVersion, values: incoming, unconfirmedSince: null });
          written += 1;
        });
        return { rows: [], rowCount: written };
      }
      if (text.includes('delete from public.scanner_fundamentals')) {
        deletes.push(params);
        const returned = new Set(params[0] as string[]);
        let removed = 0;
        for (const symbol of fundamentals.keys()) {
          if (!returned.has(symbol)) {
            fundamentals.delete(symbol);
            removed += 1;
          }
        }
        return { rows: [], rowCount: removed };
      }
      if (text.includes('update public.scanner_fundamentals as stored')) {
        const returned = new Set(params[0] as string[]);
        // `greatest(fetched_at, newest succeeded started_at)`: the run being marked has not finished,
        // so `runs` holds only earlier ones, each at the index of its start.
        const succeeded = runs.flatMap((run, index) =>
          run.status === 'succeeded' && run.rowsFetched !== null ? [startedAt[index]] : [],
        );
        const lastSucceeded = succeeded.length > 0 ? Math.max(...succeeded) : -Infinity;
        let marked = 0;
        for (const [symbol, row] of fundamentals) {
          if (row.unconfirmedSince || returned.has(symbol)) continue;
          row.unconfirmedSince = Math.max(row.fetchedAt, lastSucceeded);
          marked += 1;
        }
        return { rows: [], rowCount: marked };
      }
      throw new Error(`Unexpected statement: ${text}`);
    },
  };
  return db as typeof db & Db;
};

const providerRow = (symbol: string, type = 'stock', typespecs = ['common']) => ({
  s: `NASDAQ:${symbol}`,
  d: FUNDAMENTAL_COLUMNS.map((column) => {
    if (column === 'name') return symbol;
    if (column === 'type') return type;
    if (column === 'typespecs') return typespecs;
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

test('a complete refresh deletes the symbols it did not return, and only those', async () => {
  const db = fakeDb({
    GONE: delisted(),
    AAPL: { ...delisted(), values: { marketCap: 1 } },
  });

  await withProvider(
    { totalCount: 2, data: [providerRow('AAPL'), providerRow('MSFT')] },
    async () => {
      const summary = await refreshFundamentals(db, OPTIONS);
      assert.equal(summary.status, 'succeeded');
      assert.equal(summary.rowsFetched, 2);
      assert.equal(summary.rowsWritten, 2);
      assert.equal(summary.rowsRemoved, 1);
    },
  );

  assert.deepEqual([...db.fundamentals.keys()].sort(), ['AAPL', 'MSFT']);
  assert.equal(db.fundamentals.get('AAPL')?.sourceVersion, FUNDAMENTALS_SOURCE_VERSION);
  assert.deepEqual(db.runs, [{ status: 'succeeded', rowsWritten: 2, rowsFetched: 2 }]);
});

test('an unchanged refresh writes nothing and still prunes', async () => {
  const db = fakeDb({ GONE: delisted() });
  const payload = { totalCount: 2, data: [providerRow('AAPL'), providerRow('MSFT')] };
  await withProvider({ totalCount: 3, data: payload.data }, async () => {
    await refreshFundamentals(db, OPTIONS);
  });
  const stamps = [...db.fundamentals.values()].map((row) => row.fetchedAt);

  // The provider now says these two are the universe, with the same content. Nothing is written,
  // and a prune gated on rows written would wrongly keep GONE.
  await withProvider(payload, async () => {
    const summary = await refreshFundamentals(db, OPTIONS);
    assert.equal(summary.status, 'succeeded');
    assert.equal(summary.rowsFetched, 2);
    assert.equal(summary.rowsRemoved, 1);
  });

  assert.deepEqual([...db.fundamentals.keys()].sort(), ['AAPL', 'MSFT']);
  assert.deepEqual(
    db.runs.map((run) => run.rowsWritten),
    [2, 0],
  );
  assert.deepEqual(
    [...db.fundamentals.values()].map((row) => row.fetchedAt),
    stamps.slice(1),
    'unchanged rows keep the stamp of the fetch that wrote their content',
  );
});

test('a page short of the provider total updates rows, deletes nothing and marks the rest', async () => {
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
  // No earlier run confirmed GONE, so it is as old as its content: a day, not this run's start.
  const seeded = delisted().fetchedAt;
  assert.ok(Math.abs(db.fundamentals.get('GONE')!.unconfirmedSince! - seeded) < 1_000);
  assert.equal(db.fundamentals.get('AAPL')?.unconfirmedSince, null);
  const firstMark = db.fundamentals.get('GONE')?.unconfirmedSince;

  const shortPage = { totalCount: 4, data: [providerRow('AAPL'), providerRow('MSFT')] };
  await withProvider(shortPage, async () => {
    await refreshFundamentals(db, OPTIONS);
  });
  assert.equal(
    db.fundamentals.get('GONE')?.unconfirmedSince,
    firstMark,
    'a second omission keeps the first mark',
  );

  // GONE comes back with new content (run 2), comes back unchanged (run 3), the provider fails
  // (run 4), and the next short page leaves GONE out (run 5). GONE was last confirmed by run 3,
  // and that is its mark: not run 5, which did not return it, and not run 4, which failed.
  const everything = {
    totalCount: 3,
    data: [providerRow('AAPL'), providerRow('MSFT'), providerRow('GONE')],
  };
  await withProvider(everything, async () => {
    await refreshFundamentals(db, OPTIONS);
  });
  assert.equal(db.fundamentals.get('GONE')?.unconfirmedSince, null);
  await withProvider(everything, async () => {
    const summary = await refreshFundamentals(db, OPTIONS);
    assert.equal(summary.rowsWritten, 0);
  });
  await withProvider({}, async () => {
    assert.equal((await refreshFundamentals(db, OPTIONS)).status, 'failed');
  }, 503);
  await withProvider(shortPage, async () => {
    await refreshFundamentals(db, OPTIONS);
  });
  assert.equal(db.fundamentals.get('GONE')?.unconfirmedSince, db.startedAt[3]);

  // GONE comes back unchanged. Clearing the mark takes a write of its own.
  await withProvider(everything, async () => {
    const summary = await refreshFundamentals(db, OPTIONS);
    assert.equal(summary.rowsWritten, 1, 'only the marked row is written');
  });
  assert.equal(db.fundamentals.get('GONE')?.unconfirmedSince, null);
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
  assert.ok(db.fundamentals.get('GONE')?.unconfirmedSince, 'and marks what it did not return');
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
  // A collapsed provider must not leave the other ~11k rows counted as confirmed by this run.
  assert.ok(db.fundamentals.get('GONE')?.unconfirmedSince, 'and marks what it did not return');
});

test('a failed or empty fetch writes nothing and deletes nothing', async () => {
  const cases: Array<{ payload: unknown; status: number; error: RegExp }> = [
    { payload: {}, status: 503, error: /HTTP 503/ },
    // Complete by its own count, but no stocks: the normalizer refuses it before any write.
    { payload: { totalCount: 1, data: [providerRow('SPY', 'fund', ['etf'])] }, status: 200, error: /no stock rows/ },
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
    assert.equal(db.fundamentals.get('GONE')?.unconfirmedSince, undefined, 'a failed fetch marks nothing');
    assert.deepEqual(db.runs, [{ status: 'failed', rowsWritten: 0, rowsFetched: null }]);
  }
});
