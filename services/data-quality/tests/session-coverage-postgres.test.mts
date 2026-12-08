import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import {
  CENSUS_INDEX,
  countSessionTimes,
  hasCensusIndex,
  deferUnsuspectedSeries,
  MIN_SESSIONS_TO_DEFER,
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
  // psql splits on statement boundaries; one query carrying the whole file is an implicit
  // transaction block, which some statements refuse to run inside. Comments are stripped first
  // because a semicolon inside one is not a boundary, and dollar-quoted bodies are skipped whole
  // because every semicolon inside a `do $$ ... $$` block belongs to the block.
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  const statements: string[] = [];
  let current = '';
  let tag: string | null = null;
  for (let i = 0; i < withoutComments.length; i += 1) {
    const dollar = tag === null && withoutComments.startsWith('$', i)
      ? /^\$[A-Za-z_]*\$/.exec(withoutComments.slice(i))
      : null;
    if (dollar) {
      tag = dollar[0];
      current += tag;
      i += tag.length - 1;
      continue;
    }
    if (tag !== null && withoutComments.startsWith(tag, i)) {
      current += tag;
      i += tag.length - 1;
      tag = null;
      continue;
    }
    if (tag === null && withoutComments[i] === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += withoutComments[i];
  }
  if (current.trim()) statements.push(current.trim());
  for (const statement of statements) await db.query(statement);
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

      const candidates = await selectSessionGapCandidates(db as never, 'stocks', '1d', {
        since: 800,
      });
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
        'a series whose last bar predates the window is inactive rather than suspect',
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

      const bounded = await selectSessionGapCandidates(db as never, 'stocks', '1d', {
        since: 800,
        limit: 1,
      });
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
        await selectSessionGapCandidates(db as never, 'stocks', '1d', { since: 800 }),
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

test(
  'PostgreSQL suspects a series whose coverage stopped while its venue kept trading',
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
      await db.query(`
        -- STALLED traded through 3000 and then stopped getting data while the venue went on.
        -- Its own coverage no longer spans any recent session, so an interior-gap test alone
        -- could never see it -- which is the failure most worth catching.
        insert into public.market_candles values
          ('stocks','STALLED','1d',1000,1,1,1,1,1), ('stocks','STALLED','1d',2000,1,1,1,1,1),
          ('stocks','STALLED','1d',3000,1,1,1,1,1),
          ('stocks','GONE','1d',1000,1,1,1,1,1);
        insert into public.market_ingestion_state values
          ('stocks','STALLED','1d',1000,3000), ('stocks','GONE','1d',1000,1000);
      `);
      await refreshSessionCensus(db as never, 'stocks', '1d');

      const candidates = await selectSessionGapCandidates(db as never, 'stocks', '1d', {
        since: 1_500,
      });
      const stalled = candidates.find((candidate) => candidate.symbol === 'STALLED');
      assert.ok(stalled, 'a series whose coverage stopped mid-window is suspected');
      assert.equal(stalled?.missing, 2, 'it is missing the two sessions after its coverage ends');
      assert.equal(stalled?.oldestMissing, 4_000);

      // GONE stopped before the window opens, so it is inactive rather than late. Without this
      // bound every delisted symbol would outrank real suspects forever.
      assert.ok(
        !candidates.some((candidate) => candidate.symbol === 'GONE'),
        'a series that stopped before the window is inactive, not behind',
      );
      const narrowed = await selectSessionGapCandidates(db as never, 'stocks', '1d', {
        since: 3_500,
      });
      assert.ok(
        !narrowed.some((candidate) => candidate.symbol === 'STALLED'),
        'and STALLED becomes inactive too once the window moves past its coverage',
      );
    } finally {
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);

test(
  'PostgreSQL defers the provider for unsuspected series without ever letting one go unverified',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const DEFER = 6 * 3_600_000;
    const FLOOR = 86_400_000;
    const jobs = async (): Promise<Record<string, number>> => {
      const rows = await db.query<{ symbol: string; seconds: string }>(
        `select symbol, extract(epoch from next_check_at - now())::text as seconds
         from public.data_quality_jobs where mode = 'tail' order by symbol`,
      );
      return Object.fromEntries(rows.rows.map((row) => [row.symbol, Math.round(Number(row.seconds))]));
    };
    try {
      await db.query(`
        create table public.data_quality_jobs (
          venue text, symbol text, interval text, mode text,
          next_check_at timestamptz not null default now(), priority_until timestamptz,
          checked_at timestamptz, attempts integer not null default 0,
          primary key (venue, symbol, interval, mode));
        insert into public.data_quality_jobs
          (venue, symbol, interval, mode, next_check_at, priority_until, checked_at, attempts) values
          -- healthy and recently audited: the case deferral exists for
          ('stocks','CLEAN','1d','tail', now() + interval '15 minutes', null, now(), 0),
          -- suspected: must keep its ordinary turn
          ('stocks','SUSPECT','1d','tail', now() + interval '15 minutes', null, now(), 0),
          -- never audited: unchecked is not the same as healthy
          ('stocks','UNCHECKED','1d','tail', now() + interval '15 minutes', null, null, 0),
          -- past the verification floor: due for a provider audit however clean it looks
          ('stocks','STALE','1d','tail', now() + interval '15 minutes', null, now() - interval '30 hours', 0),
          -- failing: on its own backoff
          ('stocks','FAILING','1d','tail', now() + interval '15 minutes', null, now(), 3),
          -- a chart is watching it
          ('stocks','CHARTED','1d','tail', now() + interval '15 minutes', now() + interval '2 minutes', now(), 0),
          -- already scheduled beyond the deferral: must not be pulled earlier
          ('stocks','FARFUTURE','1d','tail', now() + interval '20 hours', null, now(), 0),
          -- history is a different lane entirely
          ('stocks','CLEAN','1d','history', now() + interval '15 minutes', null, now(), 0);
      `);

      const deferred = await deferUnsuspectedSeries(
        db as never, 'stocks', '1d', ['SUSPECT'], DEFER, FLOOR,
      );
      assert.equal(deferred, 1, 'only CLEAN is written: FARFUTURE already has a later check');

      const after = await jobs();
      assert.ok(after.CLEAN > 5 * 3_600 && after.CLEAN <= 6 * 3_600, 'a clean series skips the provider for the deferral window');
      assert.ok(after.SUSPECT < 16 * 60, 'a suspect keeps its ordinary turn');
      assert.ok(after.UNCHECKED < 16 * 60, 'a series the audit has never reached is not deferred');
      assert.ok(after.STALE < 16 * 60, 'past the floor it is due regardless of how clean it looks');
      assert.ok(after.FAILING < 16 * 60, 'a failing series stays on its own backoff');
      assert.ok(after.CHARTED < 16 * 60, 'a charted series belongs to the live lane');
      assert.ok(after.FARFUTURE > 19 * 3_600, 'deferral only ever moves a check later');

      const history = await db.query(
        `select extract(epoch from next_check_at - now())::int as seconds
         from public.data_quality_jobs where mode = 'history'`,
      );
      assert.ok(Number(history.rows[0].seconds) < 16 * 60, 'history keeps its own cadence');

      // A deferral is rewritten only when it moves: every rewrite is a new row version and a new
      // index entry, and this runs for every healthy series on every census tick.
      assert.equal(
        await deferUnsuspectedSeries(db as never, 'stocks', '1d', ['SUSPECT'], DEFER, FLOOR),
        0,
        'a second tick right after the first writes nothing',
      );
      await db.query(
        `update public.data_quality_jobs set next_check_at = now() + interval '5 hours 30 minutes'
         where symbol = 'CLEAN' and mode = 'tail'`,
      );
      assert.equal(
        await deferUnsuspectedSeries(db as never, 'stocks', '1d', ['SUSPECT'], DEFER, FLOOR),
        0,
        'a rolling deferral within the slack of its target is left alone',
      );
      await db.query(
        `update public.data_quality_jobs set next_check_at = now() + interval '4 hours 30 minutes'
         where symbol = 'CLEAN' and mode = 'tail'`,
      );
      assert.equal(
        await deferUnsuspectedSeries(db as never, 'stocks', '1d', ['SUSPECT'], DEFER, FLOOR),
        1,
        'a rolling deferral more than the slack behind its target is rewritten',
      );
      const rolled = await db.query<{ off: string }>(
        `select abs(extract(epoch from next_check_at - (now() + interval '6 hours')))::text as off
         from public.data_quality_jobs where symbol = 'CLEAN' and mode = 'tail'`,
      );
      assert.ok(Number(rolled.rows[0].off) < 1, 'the rewrite lands on now + deferMs');

      // Once the floor caps the target, any move at all is written, so the audit comes due
      // exactly at checked_at + floor, as it did before the slack existed.
      await db.query(
        `insert into public.data_quality_jobs
           (venue, symbol, interval, mode, next_check_at, priority_until, checked_at, attempts)
         values ('stocks','CAPPED','1d','tail', now() - interval '19 hours' + interval '23 hours 50 minutes',
                 null, now() - interval '19 hours', 0)`,
      );
      assert.equal(
        await deferUnsuspectedSeries(db as never, 'stocks', '1d', ['SUSPECT'], DEFER, FLOOR),
        1,
        'a capped deferral ten minutes short of the floor is written',
      );
      const atFloor = await db.query<{ exact: boolean }>(
        `select next_check_at = checked_at + interval '24 hours' as exact
         from public.data_quality_jobs where symbol = 'CAPPED' and mode = 'tail'`,
      );
      assert.equal(atFloor.rows[0].exact, true, 'a capped deferral reaches checked_at + floor exactly');

      // The floor is a ceiling on the deferral, not just an eligibility test: a series audited
      // 20 hours ago may only be pushed to 24 hours after that audit, not a further 6.
      await db.query(
        `update public.data_quality_jobs set checked_at = now() - interval '20 hours',
           next_check_at = now() + interval '15 minutes' where symbol = 'CLEAN' and mode = 'tail'`,
      );
      await deferUnsuspectedSeries(db as never, 'stocks', '1d', [], DEFER, FLOOR);
      const capped = (await jobs()).CLEAN;
      assert.ok(
        capped > 3 * 3_600 && capped < 5 * 3_600,
        `deferral is capped at the floor from the last audit, got ${capped}s`,
      );
    } finally {
      await db.query('drop table if exists public.data_quality_jobs cascade');
      await db.end();
    }
  },
);

test(
  'PostgreSQL a census the worker stopped refreshing cannot authorise deferral',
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

      assert.ok(
        (await countSessionTimes(db as never, 'stocks', '1d', { since: 800 })) >=
          MIN_SESSIONS_TO_DEFER,
        'a current census authorises deferral',
      );
      // The worker stops, the window moves on, and every censused time falls out of it. Nothing
      // is suspected — because nothing was looked at — so the count is what has to say no.
      assert.equal(
        await countSessionTimes(db as never, 'stocks', '1d', { since: 6_000 }),
        0,
        'a census that no longer reaches the window authorises nothing',
      );
    } finally {
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);

test(
  'PostgreSQL an interrupted index build must not read as a usable census index',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const migration = await readFile(
      new URL('../../../infra/supabase/migrations/038_market_sessions.sql', import.meta.url),
      'utf8',
    );
    try {
      await fixture(db);
      assert.equal(await hasCensusIndex(db as never), false, 'absent index is not usable');

      // Exactly what a deploy cancelled mid-build leaves behind. Building it for real and then
      // forcing indisvalid false reproduces that catalogue state without racing a real build.
      await db.query(
        `create index ${CENSUS_INDEX} on public.market_candles (venue, interval, time desc)`,
      );
      assert.equal(await hasCensusIndex(db as never), true, 'a completed build is usable');

      await db.query(
        `update pg_index set indisvalid = false
         where indexrelid = (select oid from pg_class where relname = $1)`,
        [CENSUS_INDEX],
      );
      assert.equal(
        await hasCensusIndex(db as never),
        false,
        'an invalid index occupies the name but the planner ignores it, so it is not usable',
      );

      // The migration has to free the name, or `if not exists` skips it on every later deploy and
      // the census never gets its index back.
      await applyMigration(db, migration);
      const left = await db.query('select 1 from pg_class where relname = $1', [CENSUS_INDEX]);
      assert.equal(left.rowCount, 0, 'the migration drops an invalid leftover');

      // A valid index must survive the same migration untouched.
      await db.query(
        `create index ${CENSUS_INDEX} on public.market_candles (venue, interval, time desc)`,
      );
      await applyMigration(db, migration);
      assert.equal(
        await hasCensusIndex(db as never),
        true,
        'a valid index is never dropped by the cleanup',
      );
    } finally {
      await db.query(`drop table if exists public.market_sessions, public.market_candles,
        public.market_ingestion_state, public.data_quality_jobs cascade`);
      await db.end();
    }
  },
);
