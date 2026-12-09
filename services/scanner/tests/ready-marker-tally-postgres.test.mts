import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';

import { SCANNER_ALGO_VERSION } from '../../../packages/scanner-core/src/index.ts';
import { config } from '../src/config.ts';
import { selectDailySessions, selectSnapshotCoverage } from '../src/db.ts';
import { SCANNER_INACTIVE_AFTER_MS, SCANNER_STALLED_SESSION_MIN_ROWS } from '../src/scan.ts';
import {
  READY_MARKER_TALLY_MAX_AGE_MS,
  clearReadyMarkerTallies,
  countReadyMarkers,
  countReadyMarkersBySql,
  readyMarkerTallyForTest,
} from '../src/ready-marker-tally.ts';

const databaseUrl = process.env.SCANNER_READY_MARKER_TEST_DATABASE_URL;

type Recorded = Array<{ text: string; params: unknown[]; rows: Array<Record<string, unknown>> }>;

/** Passes every statement through to the database and keeps what was asked and answered. */
const recording = (db: pg.Client) => {
  const sql: Recorded = [];
  return {
    sql,
    db: {
      query: async (text: string, params: unknown[] = []) => {
        const result = await db.query(text, params);
        sql.push({ text, params, rows: result.rows });
        return result;
      },
    } as never,
  };
};

const counts = (counted: Map<string, { symbols: number; missing: number }>) =>
  Object.fromEntries([...counted].sort(([a], [b]) => a.localeCompare(b)));

/** The identity exactly as `/coverage` hands it over: read by `selectSnapshotCoverage`. */
const identityOf = async (db: pg.Client, interval: string) => {
  const row = (
    await selectSnapshotCoverage(db, 'stocks', SCANNER_ALGO_VERSION, SCANNER_INACTIVE_AFTER_MS)
  ).find(
    (entry) => entry.interval === interval,
  );
  assert.ok(row, `the fixture holds ${interval} rows`);
  return { symbols: row.symbols, newestUpdate: row.newestUpdate };
};

/**
 * The tally against a real PostgreSQL, because its correctness rests on the database's answers:
 * `max(updated_at)::text` coming back into `$4::timestamptz` without losing microseconds, the
 * inclusive delta bound, and the key list `jsonb_object_keys` returns. Each case builds its own
 * fixture in a transaction it rolls back; `updated_at` is written explicitly, because `now()` is
 * the same for every row of one transaction.
 */
const withSnapshot = (
  name: string,
  run: (db: pg.Client, t: TestContext) => Promise<void>,
): void => {
  test(name, { skip: !databaseUrl }, async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const saved = {
      enabled: config.readyMarkerTallyEnabled,
      shadowEvery: config.readyMarkerTallyShadowEvery,
    };
    config.readyMarkerTallyEnabled = true;
    config.readyMarkerTallyShadowEvery = 0;
    clearReadyMarkerTallies();
    try {
      await db.query('begin');
      const existing = await db.query("select to_regclass('public.scanner_metrics') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(`create table public.scanner_metrics (
        venue text not null, symbol text not null, interval text not null,
        as_of bigint not null default 1,
        values jsonb not null default '{}'::jsonb,
        algo_version text not null default '${SCANNER_ALGO_VERSION}',
        updated_at timestamptz not null,
        primary key (venue, symbol, interval)
      )`);
      await db.query(`insert into public.scanner_metrics (venue, symbol, interval, values, updated_at)
        values ('stocks', 'AAPL', '1d', '{"M1": 1, "M2": 1}', '2026-12-08 10:00:00.000001+00'),
               ('stocks', 'MSFT', '1d', '{"M1": 1}', '2026-12-08 10:00:00.000002+00'),
               ('stocks', 'NVDA', '1d', '{}', '2026-12-08 10:00:00.000003+00'),
               ('stocks', 'TSLA', '1d', '{"M2": 1, "X": 1}', '2026-12-08 10:00:00.000004+00'),
               ('stocks', 'AAPL', '1w', '{"M1": 1}', '2026-12-08 10:00:00.000009+00'),
               ('indices', 'SPX', '1d', '{"M1": 1}', '2026-12-08 10:00:00.000009+00')`);
      await run(db, t);
    } finally {
      await db.query('rollback').catch(() => {});
      await db.end();
      config.readyMarkerTallyEnabled = saved.enabled;
      config.readyMarkerTallyShadowEvery = saved.shadowEvery;
      clearReadyMarkerTallies();
    }
  });
};

withSnapshot('1. a full read answers what the count statement answers', async (db) => {
  const identity = await identityOf(db, '1d');
  const tally = await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M2', 'M1', 'M1', 'M3'], identity);
  const bySql = await countReadyMarkersBySql(db, 'trendline', 'stocks', '1d', ['M1', 'M2', 'M3']);
  assert.deepEqual(counts(tally), counts(bySql));
  assert.deepEqual(counts(tally), {
    M1: { symbols: 4, missing: 2 },
    M2: { symbols: 4, missing: 2 },
    M3: { symbols: 4, missing: 4 },
  });
  // Zones keep their own statement, which reads the daily rows only.
  assert.deepEqual(
    counts(await countReadyMarkersBySql(db, 'volume-zone', 'stocks', '1d', ['M1', 'M2', 'M3'])),
    counts(bySql),
  );
});

withSnapshot('2. an unchanged snapshot is answered without a statement', async (db) => {
  const identity = await identityOf(db, '1d');
  const first = await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  const recorded = recording(db);
  const second = await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.deepEqual(recorded.sql.map((entry) => entry.text), []);
  assert.deepEqual(counts(second), counts(first));
});

withSnapshot('3. a row that gains the marker is read alone, from the stamp read before', async (db) => {
  const before = await identityOf(db, '1d');
  assert.equal(
    (await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], before)).get('M1')?.missing,
    2,
  );
  await db.query(`update public.scanner_metrics
      set values = '{"M1": 1}', updated_at = '2026-12-08 10:00:01.000005+00'
    where venue = 'stocks' and symbol = 'NVDA' and interval = '1d'`);
  const after = await identityOf(db, '1d');
  assert.notEqual(after.newestUpdate, before.newestUpdate);

  const recorded = recording(db);
  const counted = await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], after);
  assert.equal(recorded.sql.length, 1, 'one delta statement');
  const [delta] = recorded.sql;
  assert.match(delta.text, /metrics\.updated_at >= \$4::timestamptz/);
  assert.equal(delta.params[3], before.newestUpdate, 'the delta starts at the stamp read before the rows');
  // Inclusive: the row written at the stamp itself is read again, with the one written after it.
  assert.deepEqual(delta.rows.map((row) => row.symbol).sort(), ['NVDA', 'TSLA']);
  assert.deepEqual(counts(counted), {
    M1: { symbols: 4, missing: 1 },
    M2: { symbols: 4, missing: 2 },
  });

  const again = recording(db);
  await countReadyMarkers(again.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], after);
  assert.equal(again.sql.length, 0, 'the merged tally was stored at the new stamp');
});

withSnapshot('4a. a deleted row forces a full read', async (db) => {
  await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], await identityOf(db, '1d'));
  await db.query("delete from public.scanner_metrics where symbol = 'MSFT' and interval = '1d'");
  const recorded = recording(db);
  const counted = await countReadyMarkers(
    recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], await identityOf(db, '1d'),
  );
  assert.equal(recorded.sql.length, 1);
  assert.match(recorded.sql[0].text, /jsonb_object_keys/);
  assert.doesNotMatch(recorded.sql[0].text, /updated_at/, 'a full read, not a delta');
  assert.deepEqual(counts(counted), {
    M1: { symbols: 3, missing: 2 },
    M2: { symbols: 3, missing: 1 },
  });
});

withSnapshot('4b. a delete hidden by an insert forces a full read', async (db) => {
  await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], await identityOf(db, '1d'));
  await db.query("delete from public.scanner_metrics where symbol = 'MSFT' and interval = '1d'");
  await db.query(`insert into public.scanner_metrics (venue, symbol, interval, values, updated_at)
    values ('stocks', 'AMZN', '1d', '{"M1": 1}', '2026-12-08 10:00:02+00')`);
  const identity = await identityOf(db, '1d');
  assert.equal(identity.symbols, 4, 'the row count alone cannot see the delete');
  const recorded = recording(db);
  const counted = await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.deepEqual(
    recorded.sql.map((entry) => /updated_at/.test(entry.text) ? 'delta' : 'full'),
    ['delta', 'full'],
    'the merged tally holds five symbols against four rows, so it is not stored',
  );
  assert.deepEqual(counts(counted), {
    M1: { symbols: 4, missing: 2 },
    M2: { symbols: 4, missing: 2 },
  });
});

withSnapshot('5. a changed set of markers forces a full read', async (db) => {
  const identity = await identityOf(db, '1d');
  await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1'], identity);
  const recorded = recording(db);
  const counted = await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.equal(recorded.sql.length, 1);
  assert.match(recorded.sql[0].text, /jsonb_object_keys/);
  assert.doesNotMatch(recorded.sql[0].text, /updated_at/);
  assert.deepEqual(recorded.sql[0].params[2], ['M1', 'M2']);
  assert.deepEqual(counts(counted), {
    M1: { symbols: 4, missing: 2 },
    M2: { symbols: 4, missing: 2 },
  });
});

withSnapshot('6. a tally past its maximum age is read again in full', async (db, t) => {
  const identity = await identityOf(db, '1d');
  await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  const countedAt = Date.now();
  t.mock.method(Date, 'now', () => countedAt + READY_MARKER_TALLY_MAX_AGE_MS);
  const recorded = recording(db);
  await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.equal(recorded.sql.length, 1);
  assert.match(recorded.sql[0].text, /jsonb_object_keys/);
  assert.doesNotMatch(recorded.sql[0].text, /updated_at/);
});

withSnapshot('7. a shadow mismatch is logged, answered by SQL, and drops the tally', async (db, t) => {
  config.readyMarkerTallyShadowEvery = 1;
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (message: unknown) => {
    warnings.push(String(message));
  });
  const identity = await identityOf(db, '1d');
  await countReadyMarkers(db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.deepEqual(warnings, [], 'a correct tally agrees with the statement');

  const held = readyMarkerTallyForTest('trendline', 'stocks', '1d');
  assert.ok(held);
  held.set('NVDA', ['M1']);
  const recorded = recording(db);
  const answered = await countReadyMarkers(recorded.db, 'trendline', 'stocks', '1d', ['M1', 'M2'], identity);
  assert.equal(recorded.sql.length, 1, 'the tally needed no read; the shadow ran the count statement');
  assert.match(recorded.sql[0].text, /count\(\*\) filter \(where not \(metrics\.values \? wanted\.ready_column\)\)/);
  assert.deepEqual(answered.get('M1'), { symbols: 4, missing: 2 }, 'the SQL answer is returned');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^\[scanner\] ready-marker tally mismatch/);
  assert.match(warnings[0], /"missing":1/, 'the tally answer is logged');
  assert.match(warnings[0], /"missing":2/, 'the SQL answer is logged');
  assert.equal(readyMarkerTallyForTest('trendline', 'stocks', '1d'), undefined, 'the tally is dropped');
});

withSnapshot('the flag off runs the count statement on every call and keeps nothing', async (db) => {
  config.readyMarkerTallyEnabled = false;
  const identity = await identityOf(db, '1d');
  const recorded = recording(db);
  await countReadyMarkers(recorded.db, 'volume-zone', 'stocks', '1d', ['M1'], identity);
  const counted = await countReadyMarkers(recorded.db, 'volume-zone', 'stocks', '1d', ['M1'], identity);
  assert.equal(recorded.sql.length, 2);
  for (const { text } of recorded.sql) assert.match(text, /unnest\(\$2::text\[\]\) as wanted\(ready_column\)/);
  assert.deepEqual(counts(counted), { M1: { symbols: 4, missing: 2 } });
  assert.equal(readyMarkerTallyForTest('volume-zone', 'stocks', '1d'), undefined);
});

/** `count` rows of one venue/interval at one `as_of`, under symbols `<prefix>0..`. */
const insertGroup = async (
  db: pg.Client,
  group: { venue?: string; interval?: string; prefix: string; asOf: number; count: number; algoVersion?: string },
): Promise<void> => {
  await db.query(
    `insert into public.scanner_metrics (venue, symbol, interval, as_of, algo_version, updated_at)
     select $1, $2 || n, $3, $4, $5, '2026-12-08 10:00:00+00' from generate_series(0, $6 - 1) as n`,
    [
      group.venue ?? 'stocks',
      group.prefix,
      group.interval ?? '1d',
      group.asOf,
      group.algoVersion ?? SCANNER_ALGO_VERSION,
      group.count,
    ],
  );
};

const SESSION_AS_OF = Date.UTC(2026, 11, 8, 14, 30);

withSnapshot('coverage counts a row inactive only once it trails the session by more than the window', async (db) => {
  await db.query('delete from public.scanner_metrics');
  await insertGroup(db, { prefix: 'NOW', asOf: SESSION_AS_OF, count: 5 });
  await insertGroup(db, { prefix: 'EDGE', asOf: SESSION_AS_OF - SCANNER_INACTIVE_AFTER_MS, count: 1 });
  await insertGroup(db, { prefix: 'GONE', asOf: SESSION_AS_OF - SCANNER_INACTIVE_AFTER_MS - 1, count: 1 });
  // Only an old algo version: no current row gives the interval an `as_of`, so nothing is inactive.
  await insertGroup(db, { interval: '1w', prefix: 'OLD', asOf: 1, count: 3, algoVersion: 'retired-version' });
  const coverage = await selectSnapshotCoverage(db, 'stocks', SCANNER_ALGO_VERSION, SCANNER_INACTIVE_AFTER_MS);
  const byInterval = Object.fromEntries(coverage.map((row) => [row.interval, row]));
  assert.equal(byInterval['1d'].asOf, SESSION_AS_OF);
  assert.equal(byInterval['1d'].symbols, 7);
  assert.equal(byInterval['1d'].atAsOf, 5);
  assert.equal(byInterval['1d'].inactive, 1, 'exactly the window is still active; 1 ms past it is not');
  assert.equal(byInterval['1w'].asOf, null);
  assert.equal(byInterval['1w'].inactive, 0);
});

withSnapshot('daily sessions are the three newest 1d as_of values enough rows share, newest first', async (db) => {
  const day = 86_400_000;
  await db.query('delete from public.scanner_metrics');
  const min = SCANNER_STALLED_SESSION_MIN_ROWS;
  await insertGroup(db, { prefix: 'A', asOf: SESSION_AS_OF - 4 * day, count: min });
  await insertGroup(db, { prefix: 'B', asOf: SESSION_AS_OF - 3 * day, count: min });
  await insertGroup(db, { prefix: 'C', asOf: SESSION_AS_OF - 2 * day, count: min - 1 });
  await insertGroup(db, { prefix: 'D', asOf: SESSION_AS_OF - day, count: min });
  // Every algo version counts: the collector reports old versions on their own.
  await insertGroup(db, { prefix: 'E', asOf: SESSION_AS_OF, count: min + 50, algoVersion: 'retired-version' });
  // Neither another venue nor another interval adds to a session.
  await insertGroup(db, { venue: 'indices', prefix: 'F', asOf: SESSION_AS_OF - 2 * day, count: min });
  await insertGroup(db, { interval: '1w', prefix: 'G', asOf: SESSION_AS_OF - 2 * day, count: min });
  assert.equal(min, 100);
  assert.deepEqual(await selectDailySessions(db, 'stocks', min), [
    { asOf: SESSION_AS_OF, symbols: 150 },
    { asOf: SESSION_AS_OF - day, symbols: 100 },
    { asOf: SESSION_AS_OF - 3 * day, symbols: 100 },
  ]);
  assert.deepEqual(await selectDailySessions(db, 'indices', min), [
    { asOf: SESSION_AS_OF - 2 * day, symbols: 100 },
  ]);
});

withSnapshot('daily sessions are empty without daily rows', async (db) => {
  await db.query("delete from public.scanner_metrics where interval = '1d'");
  await insertGroup(db, { interval: '1w', prefix: 'W', asOf: SESSION_AS_OF, count: SCANNER_STALLED_SESSION_MIN_ROWS });
  assert.deepEqual(await selectDailySessions(db, 'stocks', SCANNER_STALLED_SESSION_MIN_ROWS), []);
});
