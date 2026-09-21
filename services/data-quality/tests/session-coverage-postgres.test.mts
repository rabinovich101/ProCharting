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
    [['AAPL', 'MSFT', 'GOOG', 'AMZN'], SESSIONS],
  );
  await db.query(`
    insert into public.market_candles values
      ('stocks','LATE','1d',4000,1,1,1,1,1), ('stocks','LATE','1d',5000,1,1,1,1,1),
      ('stocks','HALTED','1d',1000,1,1,1,1,1), ('stocks','HALTED','1d',2000,1,1,1,1,1),
      ('stocks','HALTED','1d',4000,1,1,1,1,1), ('stocks','HALTED','1d',5000,1,1,1,1,1),
      ('stocks','QUIET','1d',777,1,1,1,1,1);
    insert into public.market_ingestion_state values
      ('stocks','AAPL','1d',700,5000), ('stocks','MSFT','1d',1000,5000),
      ('stocks','GOOG','1d',1000,5000), ('stocks','AMZN','1d',1000,5000),
      ('stocks','LATE','1d',4000,5000), ('stocks','HALTED','1d',1000,5000),
      ('stocks','QUIET','1d',777,777);
    insert into public.data_quality_jobs (venue, symbol, interval, mode, attempts) values
      ('stocks','HALTED','1d','tail',0), ('stocks','FAILING','1d','tail',4),
      ('stocks','HALTED','1d','history',0);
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
      await db.query(migration);

      const recorded = await refreshSessionCensus(db as never, 'stocks', '1d');
      assert.equal(recorded, 6, 'every distinct bar time inside the window is censused');
      const census = await db.query<{ at: string; symbols: number }>(
        'select time::text as at, symbols from public.market_sessions order by time',
      );
      assert.deepEqual(
        census.rows.map((row) => [Number(row.at), row.symbols]),
        [
          [777, 1],
          [1_000, 5],
          [2_000, 5],
          [3_000, 4],
          [4_000, 6],
          [5_000, 6],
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
      await db.query(migration);
      await refreshSessionCensus(db as never, 'stocks', '1d');
      await db.query(migration);
      await refreshSessionCensus(db as never, 'stocks', '1d');
      assert.equal(
        Number((await db.query('select count(*)::text as count from public.market_sessions')).rows[0].count),
        6,
        'a repeated census updates rather than duplicating, and the migration replays',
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

      const bounded = await selectSessionGapCandidates(db as never, 'stocks', '1d', { limit: 1 });
      assert.ok(bounded.length <= 1, 'the candidate pass is bounded by its limit');
    } finally {
      // The migration commits, so the fixture outlives a rollback and has to be dropped.
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);
