import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startSymbolDirectoryRun, type Db } from '../src/db.ts';
import {
  SYMBOL_DIRECTORY_SOURCE_VERSION,
  refreshSymbolDirectory,
} from '../src/symbol-directory-worker.ts';
import { SYMBOL_DIRECTORY_COLUMNS } from '../src/tradingview.ts';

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

const withStubbedProvider = async (
  run: () => Promise<void>,
  payload: unknown = directoryPayload,
) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(payload), {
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

/** Answers each provider URL with its own payload, and records what the upsert was sent. */
const refreshWithListings = async (listingsResponse: Response) => {
  const upserts: unknown[][] = [];
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('insert into public.symbol_directory_runs')) {
        return { rows: [{ id: 3, started_at: new Date() }], rowCount: 1 };
      }
      if (text.includes('insert into public.symbol_directory')) upserts.push(params);
      return { rows: [], rowCount: 2 };
    },
  } as unknown as Db;
  const at = (column: string) => (SYMBOL_DIRECTORY_COLUMNS as readonly string[]).indexOf(column);
  const directoryRow = (fields: Record<string, unknown>) => {
    const d = new Array<unknown>(SYMBOL_DIRECTORY_COLUMNS.length).fill(null);
    for (const [column, value] of Object.entries(fields)) d[at(column)] = value;
    return { s: 'TEST', d };
  };
  const directory = {
    data: [
      directoryRow({ name: 'TSEM', type: 'stock', exchange: 'NASDAQ', country: 'Israel', isin: 'IL0010823792' }),
      directoryRow({ name: 'CHKP', type: 'stock', exchange: 'NASDAQ', country: 'Israel', isin: 'IL0010824113' }),
    ],
  };
  const realFetch = globalThis.fetch;
  const realWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => void warnings.push(message);
  globalThis.fetch = (async (url: string) =>
    String(url).includes('/global/scan')
      ? listingsResponse
      : new Response(JSON.stringify(directory), { status: 200 })) as typeof globalThis.fetch;
  try {
    const summary = await refreshSymbolDirectory(db, { refreshMs: HOUR_MS, timeoutMs: 1_000, minPruneRows: 99 });
    return { summary, upserts, warnings };
  } finally {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
  }
};

test('a refresh stores each share\'s home exchange from the global listing table', async () => {
  const { summary, upserts } = await refreshWithListings(
    new Response(
      JSON.stringify({
        totalCount: 3,
        data: [
          { s: 'TASE:TSEM', d: ['IL0010823792', 'TASE', 'israel', 'Israel', false] },
          { s: 'TASE:TEVA', d: ['IL0006290147', 'TASE', 'israel', 'Israel', true] },
          { s: 'GETTEX:CHKP', d: ['IL0010824113', 'GETTEX', 'germany', 'Israel', false] },
        ],
      }),
      { status: 200 },
    ),
  );
  assert.equal(summary.status, 'succeeded');
  assert.deepEqual(upserts[0]?.[0], ['TSEM', 'CHKP']);
  assert.deepEqual(upserts[0]?.[11], ['TASE', null], 'Tel Aviv for TSEM; a mirror is not a listing');
  assert.equal(upserts[0]?.[12], true, 'the pass read the table, so it owns both listing columns');
});

test('a failed listings fetch still refreshes the directory and leaves the stored answers alone', async () => {
  const { summary, upserts, warnings } = await refreshWithListings(new Response('busy', { status: 503 }));
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.rowsWritten, 2);
  assert.deepEqual(upserts[0]?.[11], [null, null]);
  assert.equal(upserts[0]?.[12], false, 'the upsert must keep home_exchange and listings_fetched_at');
  assert.match(warnings.join('\n'), /foreign listings fetch failed: The listings provider returned HTTP 503/);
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

test('the upsert overwrites fund returns and typespecs, each in its one stored spelling', async () => {
  // NAV: jsonb text for a fund, SQL NULL for a stock -- the JSON text `null` would store a jsonb
  // null, a second spelling of "no NAV series". Typespecs: one comma-joined string per row, so a
  // depositary receipt with no tokens is '' (split back to '{}'), never NULL.
  const row = (values: Record<string, unknown>) => ({
    s: 'TEST',
    d: SYMBOL_DIRECTORY_COLUMNS.map((column) => values[column] ?? null),
  });
  const payload = {
    data: [
      row({ name: 'AAPL', type: 'stock', typespecs: ['common'], market_cap_basic: 4e12 }),
      row({
        name: 'IBIT',
        description: 'iShares Bitcoin Trust',
        type: 'fund',
        typespecs: ['etf'],
        'nav_total_return.1M': 4.812970220971631,
        'nav_total_return.3M': 40.33271563220495,
        'nav_total_return.YTD': -3.9970968503766606,
        'nav_total_return.1Y': -23.640172175497103,
        'nav_total_return.3Y': -10.792158892972504,
        'nav_total_return.5Y': -10.792158892972504,
      }),
      row({ name: 'TSM', type: 'dr', typespecs: [''] }),
    ],
  };
  let upsertSql = '';
  let upsertParams: unknown[] = [];
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('insert into public.symbol_directory_runs')) {
        return { rows: [{ id: 3, started_at: new Date() }], rowCount: 1 };
      }
      if (text.includes('insert into public.symbol_directory')) {
        upsertSql = text;
        upsertParams = params;
        return { rows: [], rowCount: (params[0] as string[]).length };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Db;

  await withStubbedProvider(async () => {
    const summary = await refreshSymbolDirectory(db, {
      refreshMs: HOUR_MS,
      timeoutMs: 1_000,
      minPruneRows: 10,
    });
    assert.equal(summary.status, 'succeeded');
  }, payload);

  assert.deepEqual(upsertParams[0], ['AAPL', 'IBIT', 'TSM']);
  assert.equal(upsertParams[8], SYMBOL_DIRECTORY_SOURCE_VERSION);
  const navTotalReturn = upsertParams[9] as Array<string | null>;
  assert.equal(navTotalReturn[0], null);
  assert.equal(navTotalReturn[2], null);
  assert.deepEqual(JSON.parse(navTotalReturn[1] ?? 'null'), {
    '1M': 4.812970220971631,
    '3M': 40.33271563220495,
    YTD: -3.9970968503766606,
    '1Y': -23.640172175497103,
    '3Y': -10.792158892972504,
    '5Y': -10.792158892972504,
  });
  assert.deepEqual(upsertParams[10], ['common', 'etf', '']);
  assert.match(upsertSql, /string_to_array\(instrument_typespecs, ','\)/);

  // Both columns belong to this pass and must be rewritten on every run. Without these lines an
  // existing row keeps its first value for good -- in production, every symbol already listed.
  assert.match(upsertSql, /nav_total_return = excluded\.nav_total_return/);
  assert.match(upsertSql, /instrument_typespecs = excluded\.instrument_typespecs/);
  // The 48h classification pass owns these; naming them here would blank them every six hours.
  assert.doesNotMatch(upsertSql, /\b(sector|industry|classification_fetched_at)\b/);
});
