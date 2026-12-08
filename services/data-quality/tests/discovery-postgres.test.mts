import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { discoverAuditJobs, INCOMPLETE_INSTRUMENTS_SQL } from '../src/db.ts';

// Its own disposable database: the migrations it applies commit, so sharing one with another file
// that does the same races it.
const databaseUrl = process.env.DATA_QUALITY_DISCOVERY_TEST_DATABASE_URL;

const INTERVALS = ['1m', '5m', '1h', '1d', '1w'];
const CATALOGUE = ['1d', '1w'];

const migration = (name: string): Promise<string> =>
  readFile(new URL(`../../../infra/supabase/migrations/${name}`, import.meta.url), 'utf8');

/** Deterministic random numbers from a logged seed (mulberry32). */
const randomFrom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const dropFixture = (db: pg.Pool) =>
  db.query(`drop table if exists data_quality_events, data_quality_issues, data_quality_jobs,
    data_quality_leases, data_quality_github_issues, market_series_revisions, market_candles,
    market_fetch_windows, market_ingestion_state, scanner_metrics, symbol_directory,
    scanner_fundamentals cascade`);

/**
 * 30 instruments across stocks, indices and stocks_extended, plus one venue the jobs CHECK does not
 * admit. Stocks come from the directory or fundamentals, indices from the snapshot or the series
 * tables; some hold intraday series in `market_series_revisions`, some in `market_ingestion_state`
 * only. E06-E10 are extended-hours instruments whose only series are daily.
 */
const seedFixture = async (db: pg.Pool): Promise<void> => {
  await db.query(`do $$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
    end $$`);
  await db.query(`
    create table market_candles (venue text, symbol text, interval text, time bigint,
      primary key (venue, symbol, interval, time));
    create table market_fetch_windows (venue text, symbol text, interval text,
      claim_bucket_start bigint);
    create table market_ingestion_state (venue text, symbol text, interval text,
      primary key (venue, symbol, interval));
    create table scanner_metrics (venue text, symbol text, interval text,
      primary key (venue, symbol, interval));
    create table symbol_directory (symbol text primary key);
    create table scanner_fundamentals (symbol text primary key);`);
  await db.query(await migration('037_data_quality.sql'));
  await db.query(await migration('050_data_quality_extended_hours_venue.sql'));
  await db.query(`
    insert into symbol_directory select 'S' || lpad(n::text, 2, '0') from generate_series(1, 8) n;
    insert into scanner_fundamentals select 'S' || lpad(n::text, 2, '0') from generate_series(7, 12) n;
    insert into scanner_metrics values
      ('indices','I01','1d'), ('indices','I02','1d'), ('indices','I03','1w'),
      ('stocks_extended','E06','1d'), ('stocks_extended','E07','1w');
    insert into market_series_revisions (venue, symbol, interval) values
      ('stocks','S01','1h'), ('stocks','S02','5m'), ('stocks','S02','1h'),
      ('indices','I04','1d'), ('indices','I05','1h'),
      ('stocks_extended','E01','1h'), ('stocks_extended','E02','5m'),
      ('stocks_extended','E08','1d'), ('stocks_extended','E09','1M');
    insert into market_ingestion_state values
      ('stocks','S03','1h'), ('indices','I06','1m'), ('indices','I07','1d'), ('indices','I08','5m'),
      ('stocks_extended','E03','1m'), ('stocks_extended','E04','1h'), ('stocks_extended','E05','5m'),
      ('stocks_extended','E10','1d'), ('crypto','BTCUSDT','1h');`);
};

const probe = async (db: pg.Pool): Promise<string[]> =>
  (
    await db.query<{ venue: string; symbol: string }>(INCOMPLETE_INSTRUMENTS_SQL, [
      INTERVALS,
      CATALOGUE,
    ])
  ).rows.map((row) => `${row.venue}:${row.symbol}`);

const jobKeys = async (db: pg.Pool): Promise<Set<string>> =>
  new Set(
    (
      await db.query<{ key: string }>(
        `select venue || ':' || symbol || ':' || interval || ':' || mode as key
           from data_quality_jobs`,
      )
    ).rows.map((row) => row.key),
  );

const instrumentOf = (key: string): string => key.split(':').slice(0, 2).join(':');

const probePass = (db: pg.Pool) => discoverAuditJobs(db, INTERVALS, CATALOGUE);
const fullPass = (db: pg.Pool) =>
  discoverAuditJobs(db, INTERVALS, CATALOGUE, undefined, undefined, true);

const EXTENDED_DAILY_ONLY = ['E06', 'E07', 'E08', 'E09', 'E10'].map(
  (symbol) => `stocks_extended:${symbol}`,
);

test(
  'PostgreSQL discovery probe returns exactly the instruments a full pass adds jobs for',
  { skip: !databaseUrl },
  async (t) => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/discovery_test$/,
      'This test requires the disposable discovery_test database.',
    );
    const db = new pg.Pool({ connectionString: databaseUrl });
    try {
      await dropFixture(db);
      await seedFixture(db);

      // Case 4 before any job exists: every admitted instrument is incomplete except the
      // extended-hours ones with only daily candidates, and the venue the CHECK rejects.
      const unseeded = await probe(db);
      assert.equal(unseeded.length, 25);
      for (const instrument of EXTENDED_DAILY_ONLY) assert.ok(!unseeded.includes(instrument));
      assert.ok(unseeded.includes('stocks_extended:E01'));
      assert.ok(!unseeded.includes('crypto:BTCUSDT'));

      // 1. After a full pass nothing is incomplete, and a probe pass adds nothing.
      assert.ok((await fullPass(db)) > 0);
      assert.deepEqual(await probe(db), []);
      assert.equal(await probePass(db), 0);
      // Case 4 after it: the daily-only extended-hours instruments hold no job and stay out.
      assert.equal(
        (
          await db.query(`select count(*)::int as n from data_quality_jobs
             where venue = 'stocks_extended' and symbol between 'E06' and 'E10'`)
        ).rows[0].n,
        0,
      );

      // 2. A deleted history job: the probe returns exactly its instrument; the pass re-adds it.
      await db.query(`delete from data_quality_jobs
        where (venue, symbol, interval, mode) = ('stocks', 'S05', '1d', 'history')`);
      assert.deepEqual(await probe(db), ['stocks:S05']);
      assert.equal(await probePass(db), 1);
      assert.deepEqual(await probe(db), []);

      // 3. A new intraday series: the probe returns it; the pass adds its tail and history jobs.
      await db.query(`insert into market_series_revisions (venue, symbol, interval)
        values ('indices', 'I03', '5m')`);
      assert.deepEqual(await probe(db), ['indices:I03']);
      assert.equal(await probePass(db), 2);
      assert.deepEqual(await probe(db), []);

      // 5. Randomised equivalence: after deleting jobs and adding series, the probe's result is
      // the set of instruments the full pass then adds rows for.
      const seed = Number(process.env.DISCOVERY_PROBE_SEED ?? Date.now() % 4_294_967_296);
      t.diagnostic(`DISCOVERY_PROBE_SEED=${seed}`);
      const random = randomFrom(seed);
      const instruments = [
        ...Array.from({ length: 12 }, (_, index) => `stocks:S${String(index + 1).padStart(2, '0')}`),
        ...Array.from({ length: 8 }, (_, index) => `indices:I${String(index + 1).padStart(2, '0')}`),
        ...Array.from({ length: 10 }, (_, index) => `stocks_extended:E${String(index + 1).padStart(2, '0')}`),
      ];
      for (const fraction of [1 / 3, 1 / 20, 1 / 3, 1 / 50]) {
        const held = [...(await jobKeys(db))];
        const deleted = held.filter(() => random() < fraction);
        if (deleted.length === 0) deleted.push(held[Math.floor(random() * held.length)]);
        await db.query(
          `delete from data_quality_jobs
            where venue || ':' || symbol || ':' || interval || ':' || mode = any($1::text[])`,
          [deleted],
        );
        for (let added = 0; added < 2; added += 1) {
          const [venue, symbol] = instruments[Math.floor(random() * instruments.length)].split(':');
          const interval = [...INTERVALS, '1M'][Math.floor(random() * (INTERVALS.length + 1))];
          const table = random() < 0.5 ? 'market_series_revisions' : 'market_ingestion_state';
          await db.query(
            `insert into ${table} (venue, symbol, interval) values ($1, $2, $3)
             on conflict do nothing`,
            [venue, symbol, interval],
          );
        }
        const incomplete = await probe(db);
        const before = await jobKeys(db);
        await fullPass(db);
        const after = await jobKeys(db);
        const addedInstruments = [
          ...new Set([...after].filter((key) => !before.has(key)).map(instrumentOf)),
        ].sort();
        assert.deepEqual(
          [...incomplete].sort(),
          addedInstruments,
          `seed ${seed}, fraction ${fraction}: ${deleted.length} jobs deleted`,
        );
        assert.deepEqual(await probe(db), [], `seed ${seed}: a full pass completes every series`);
      }
    } finally {
      await dropFixture(db);
      await db.end();
    }
  },
);
