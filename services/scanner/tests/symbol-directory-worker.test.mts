import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startSymbolDirectoryRun, type Db } from '../src/db.ts';
import {
  SYMBOL_DIRECTORY_SOURCE_VERSION,
  refreshSymbolDirectory,
} from '../src/symbol-directory-worker.ts';

/**
 * How far this process's clock runs ahead of the database's.
 *
 * Machines drift. The prune must survive that, because the failure it causes is not a stale row or
 * a slow refresh -- it is `public.symbol_directory` emptied in a single statement, which takes
 * symbol search down until a later run repopulates it.
 */
const APP_CLOCK_LEAD_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface DirectoryRow {
  fetchedAt: number;
  sourceVersion: string;
}

/**
 * A Postgres stand-in with its own clock, deliberately behind this process's.
 *
 * `now()` is answered from the database clock everywhere the real schema uses it -- the run's
 * `started_at` default and the upsert's `fetched_at` -- and the prune predicate is evaluated
 * exactly as written: `source_version <> $1 or fetched_at < $2`. That is the whole point of the
 * fixture: a cutoff taken from `new Date()` in the worker lands `APP_CLOCK_LEAD_MS` after every row
 * the run has just written, so every one of them satisfies `fetched_at < $2`.
 */
const skewedDb = (seed: Record<string, DirectoryRow>) => {
  const directory = new Map<string, DirectoryRow>(Object.entries(seed));
  let dbClock = Date.now() - APP_CLOCK_LEAD_MS;
  // Statements take time; without this the bug would need an exactly-zero-length upsert to hide.
  const dbNow = () => (dbClock += 25);

  const db = {
    directory,
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('insert into public.symbol_directory_runs')) {
        return { rows: [{ id: 7, started_at: new Date(dbNow()) }], rowCount: 1 };
      }
      if (text.includes('update public.symbol_directory_runs')) {
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('insert into public.symbol_directory')) {
        const symbols = params[0] as string[];
        const sourceVersion = params[8] as string;
        for (const symbol of symbols) {
          directory.set(symbol, { fetchedAt: dbNow(), sourceVersion });
        }
        return { rows: [], rowCount: symbols.length };
      }
      if (text.includes('delete from public.symbol_directory')) {
        const sourceVersion = params[0] as string;
        const fetchedBefore = (params[1] as Date).getTime();
        let removed = 0;
        for (const [symbol, row] of directory) {
          if (row.sourceVersion !== sourceVersion || row.fetchedAt < fetchedBefore) {
            directory.delete(symbol);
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

const directoryPayload = {
  data: [
    { s: 'NASDAQ:AAPL', d: ['AAPL', 'Apple Inc.', 'stock', 'NASDAQ', 'USD', 'US', 'apple', 4e12] },
    { s: 'NASDAQ:MSFT', d: ['MSFT', 'Microsoft', 'stock', 'NASDAQ', 'USD', 'US', 'microsoft', 3e12] },
  ],
};

const withStubbedProvider = async (run: () => Promise<void>) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(directoryPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof globalThis.fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
};

test('the prune cutoff is the database clock, so app-clock skew cannot empty the directory', async () => {
  const db = skewedDb({
    // Delisted upstream: the provider no longer returns it, so the prune must take it.
    DEAD: { fetchedAt: Date.now() - APP_CLOCK_LEAD_MS - 6 * HOUR_MS, sourceVersion: SYMBOL_DIRECTORY_SOURCE_VERSION },
  });

  await withStubbedProvider(async () => {
    const summary = await refreshSymbolDirectory(db, {
      refreshMs: HOUR_MS,
      timeoutMs: 1_000,
      minPruneRows: 1,
    });

    assert.equal(summary.status, 'succeeded');
    assert.equal(summary.rowsWritten, 2);

    // The rows this run just wrote carry a `fetched_at` from the database clock, which trails this
    // process's by `APP_CLOCK_LEAD_MS`. A cutoff of `new Date()` deletes all of them.
    assert.deepEqual(
      [...db.directory.keys()].sort(),
      ['AAPL', 'MSFT'],
      'a freshly written row must never be pruned by the run that wrote it',
    );
    // ...and the prune still has to do its job, or the fix would just be a disabled prune.
    assert.equal(summary.rowsRemoved, 1);
  });
});

test('a run reports the timestamp the database assigned it, not one made up here', async () => {
  const dbStartedAt = new Date(Date.now() - APP_CLOCK_LEAD_MS);
  const statements: string[] = [];
  const db = {
    query: async (text: string) => {
      statements.push(text);
      return { rows: [{ id: 12, started_at: dbStartedAt }], rowCount: 1 };
    },
  } as unknown as Db;

  const run = await startSymbolDirectoryRun(db, SYMBOL_DIRECTORY_SOURCE_VERSION);

  assert.equal(run.id, 12);
  assert.equal(run.startedAt.getTime(), dbStartedAt.getTime());
  assert.match(statements[0] ?? '', /returning id, started_at/);
});
