import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import {
  prioritizeGapCandidates,
  refreshSessionCensus,
  selectSessionGapCandidates,
} from '../src/session-coverage.ts';

// Its own disposable database: these tests create the real candle tables and the migration they
// apply commits, so sharing one with another file that does the same races it.
const databaseUrl = process.env.DATA_QUALITY_SESSION_TEST_DATABASE_URL;

const SESSIONS = [1_000, 2_000, 3_000, 4_000, 5_000];

/**
 * Applies a migration the way the deploy runner does.
 *
 * `psql` sends each statement on its own, but one `query` carrying the whole file is an implicit
 * transaction block, and `create index concurrently` refuses to run in one. Splitting keeps the
 * test honest about what production executes instead of quietly dropping the concurrency.
 */
const applyMigration = async (db: pg.Client, sql: string): Promise<void> => {
  // Comments are stripped before splitting: a semicolon inside one is not a statement boundary.
  for (const statement of sql.replace(/--[^\n]*/g, '').split(';')) {
    if (statement.trim() === '') continue;
    await db.query(statement);
  }
};

const fixture = async (db: pg.Client): Promise<void> => {
  await db.query(`
    create table public.market_candles (
      venue text, symbol text, interval text, time bigint,
      open float8, high float8, low float8, close float8, volume float8,
      primary key (venue, symbol, interval, time));
    create table public.market_ingestion_state (
      venue text, symbol text, interval text, oldest_time bigint, newest_time bigint,
      primary key (venue, symbol, interval));
    create table public.data_quality_jobs (
      venue text, symbol text, interval text, mode text,
      next_check_at timestamptz not null default now(), priority_until timestamptz,
      checked_at timestamptz,
      attempts integer not null default 0, primary key (venue, symbol, interval, mode));
  `);
  // Four symbols trade every session. LATE lists on the fourth. HALTED covers every session but
  // has no bar on the third. QUIET traded once, at a time no other symbol shares — and AAPL's
  // coverage deliberately spans that time without a bar there, so if the census mistook one
  // symbol's print for a session, AAPL would be reported missing it.
  await db.query(
    `insert into public.market_candles
     select 'stocks', symbol, '1d', time, 1, 1, 1, 1, 1
     from unnest($1::text[]) symbol, unnest($2::bigint[]) time`,
    [['AAPL', 'MSFT', 'GOOG', 'AMZN', 'META', 'NVDA'], SESSIONS],
  );
  await db.query(`
    insert into public.market_candles values
      ('stocks','LATE','1d',4000,1,1,1,1,1), ('stocks','LATE','1d',5000,1,1,1,1,1),
      ('stocks','HALTED','1d',1000,1,1,1,1,1), ('stocks','HALTED','1d',2000,1,1,1,1,1),
      ('stocks','HALTED','1d',4000,1,1,1,1,1), ('stocks','HALTED','1d',5000,1,1,1,1,1),
      ('stocks','QUIET','1d',777,1,1,1,1,1),
      -- Exactly three symbols: clears the 3-symbol floor but not half of the peak of 8.
      ('stocks','AAPL','1d',888,1,1,1,1,1), ('stocks','MSFT','1d',888,1,1,1,1,1),
      ('stocks','GOOG','1d',888,1,1,1,1,1);
    insert into public.market_ingestion_state values
      ('stocks','AAPL','1d',700,5000), ('stocks','MSFT','1d',1000,5000),
      ('stocks','GOOG','1d',1000,5000), ('stocks','AMZN','1d',1000,5000),
      ('stocks','META','1d',700,5000), ('stocks','NVDA','1d',700,5000),
      ('stocks','LATE','1d',4000,5000), ('stocks','HALTED','1d',1000,5000),
      ('stocks','QUIET','1d',777,777);
    insert into public.data_quality_jobs (venue, symbol, interval, mode, attempts, checked_at) values
      ('stocks','HALTED','1d','tail',0, now() - interval '1 hour'),
      ('stocks','FAILING','1d','tail',4, now() - interval '1 hour'),
      ('stocks','HALTED','1d','history',0, now() - interval '1 hour');
  `);
};

test(
  'PostgreSQL censuses session bar times and suspects only gaps inside a series own coverage',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const migration = await readFile(
      new URL('../../../infra/supabase/migrations/038_market_sessions.sql', import.meta.url),
      'utf8',
    );
    try {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      await fixture(db);
      await applyMigration(db, migration);

      const recorded = await refreshSessionCensus(db as never, 'stocks', '1d');
      assert.equal(recorded, 7, 'every distinct bar time inside the window is censused');
      const census = await db.query<{ at: string; symbols: number }>(
        'select time::text as at, symbols from public.market_sessions order by time',
      );
      assert.deepEqual(
        census.rows.map((row) => [Number(row.at), row.symbols]),
        [
          [777, 1],
          [888, 3],
          [1_000, 7],
          [2_000, 7],
          [3_000, 6],
          [4_000, 8],
          [5_000, 8],
        ],
        'the census counts distinct symbols per time and asserts nothing about which are sessions',
      );

      const candidates = await selectSessionGapCandidates(db as never, 'stocks', '1d');
      assert.deepEqual(
        candidates,
        [{ symbol: 'HALTED', missing: 1, oldestMissing: 3_000 }],
        'only the series absent from a session its own coverage spans is suspected',
      );

      // The guarantees that keep this from inventing gaps, stated as their own assertions.
      assert.ok(
        !candidates.some((candidate) => candidate.symbol === 'LATE'),
        'a late listing is absent before it existed, which is not a gap',
      );
      assert.ok(
        !candidates.some((candidate) => candidate.symbol === 'AAPL'),
        'a time only one symbol holds is not a session the rest of the venue is missing',
      );
      // AAPL's coverage also spans 888, which three symbols share: enough for the floor of three,
      // short of half the peak of eight. Dropping either leg of the threshold admits it.
      assert.ok(
        !candidates.some((candidate) => candidate.oldestMissing === 888),
        'a time a few symbols share is not yet a session the venue traded',
      );
      assert.ok(
        !candidates.some((candidate) => candidate.symbol === 'QUIET'),
        'a series is only ever measured against the window it actually covers',
      );

      const promoted = await prioritizeGapCandidates(
        db as never,
        'stocks',
        '1d',
        candidates.map((candidate) => candidate.symbol),
        900_000,
        900_000,
      );
      assert.equal(promoted, 1, 'only the tail job of a suspect series is promoted');
      const jobs = await db.query<{ symbol: string; mode: string; promoted: boolean }>(
        `select symbol, mode, priority_until is not null as promoted
         from public.data_quality_jobs order by symbol, mode`,
      );
      assert.deepEqual(
        jobs.rows.map((row) => [row.symbol, row.mode, row.promoted]),
        [
          ['FAILING', 'tail', false],
          ['HALTED', 'history', false],
          ['HALTED', 'tail', true],
        ],
        'history keeps its own cadence and a backing-off series is not dragged into the fast lane',
      );

      // The audit now runs, agrees with the provider that no bar exists, and succeeds — which
      // resets attempts. Without a checked-since guard the next census tick would re-promote the
      // same series, turning the 15-minute recheck floor into the 5-minute census cadence forever.
      await db.query(
        `update public.data_quality_jobs set checked_at = now(), attempts = 0,
           priority_until = null, next_check_at = now() + interval '15 minutes'
         where symbol = 'HALTED' and mode = 'tail'`,
      );
      assert.equal(
        await prioritizeGapCandidates(db as never, 'stocks', '1d', ['HALTED'], 900_000, 900_000),
        0,
        'a series the audit just cleared is not re-promoted before its ordinary turn',
      );
    } finally {
      // The migration commits, so the fixture outlives a rollback and has to be dropped.
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);

test(
  'PostgreSQL census refresh is repeatable and a filled gap stops being suspected',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const migration = await readFile(
      new URL('../../../infra/supabase/migrations/038_market_sessions.sql', import.meta.url),
      'utf8',
    );
    try {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      await fixture(db);
      await applyMigration(db, migration);
      await refreshSessionCensus(db as never, 'stocks', '1d');
      await applyMigration(db, migration);
      await refreshSessionCensus(db as never, 'stocks', '1d');
      assert.equal(
        Number((await db.query('select count(*)::text as count from public.market_sessions')).rows[0].count),
        7,
        'a repeated census updates rather than duplicating, and the migration replays',
      );

      const bounded = await selectSessionGapCandidates(db as never, 'stocks', '1d', { limit: 1 });
      assert.deepEqual(
        bounded.map((candidate) => candidate.symbol),
        ['HALTED'],
        'the candidate pass is bounded by its limit while a candidate still exists',
      );

      // A suspicion older than the lane it promotes into cannot be acted on, so it is not raised.
      assert.deepEqual(
        await selectSessionGapCandidates(db as never, 'stocks', '1d', { since: 3_001 }),
        [],
        'nothing before the suspect window is suspected',
      );

      // Repairing the hole is what a real audit would do; the suspicion must then clear on its own.
      await db.query(
        "insert into public.market_candles values ('stocks','HALTED','1d',3000,1,1,1,1,1)",
      );
      await refreshSessionCensus(db as never, 'stocks', '1d');
      assert.deepEqual(
        await selectSessionGapCandidates(db as never, 'stocks', '1d'),
        [],
        'a filled gap leaves nothing to suspect',
      );
    } finally {
      // The migration commits, so the fixture outlives a rollback and has to be dropped.
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);

test(
  'PostgreSQL the symbol floor still holds on a venue too small for the peak fraction to bite',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const migration = await readFile(
      new URL('../../../infra/supabase/migrations/038_market_sessions.sql', import.meta.url),
      'utf8',
    );
    try {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      await fixture(db);
      await applyMigration(db, migration);

      // `indices` carries a handful of symbols, so half the peak is below the absolute floor and
      // the floor is the only thing left deciding what counts as a session. Four symbols trade
      // every session; two of them also print at 1500, which is not a session.
      await db.query(
        `insert into public.market_candles
         select 'indices', symbol, '1d', time, 1, 1, 1, 1, 1
         from unnest($1::text[]) symbol, unnest($2::bigint[]) time`,
        [['SPX', 'NDX', 'DJI', 'RUT'], SESSIONS],
      );
      await db.query(`
        insert into public.market_candles values
          ('indices','SPX','1d',1500,1,1,1,1,1), ('indices','NDX','1d',1500,1,1,1,1,1);
        insert into public.market_ingestion_state values
          ('indices','SPX','1d',1000,5000), ('indices','NDX','1d',1000,5000),
          ('indices','DJI','1d',1000,5000), ('indices','RUT','1d',1000,5000);
      `);
      await refreshSessionCensus(db as never, 'indices', '1d');
      const peak = await db.query<{ symbols: number }>(
        "select max(symbols) as symbols from public.market_sessions where venue = 'indices'",
      );
      assert.equal(peak.rows[0].symbols, 4, 'half the peak is 2, below the floor of 3');

      assert.deepEqual(
        await selectSessionGapCandidates(db as never, 'indices', '1d'),
        [],
        'a time two of four symbols share is not a session DJI and RUT are missing',
      );
    } finally {
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);
