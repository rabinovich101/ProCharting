import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { prewarmBaseRowRelations } from '../src/rows.ts';

const databaseUrl = process.env.SCANNER_PREWARM_TEST_DATABASE_URL;
const migration = (name: string) =>
  readFile(new URL(`../../../infra/supabase/migrations/${name}`, import.meta.url), 'utf8');

/** Owns the base-row tables and is not a superuser, as production's `postgres` role is not. */
const OWNER = 'scanner_prewarm_owner';
const OWNER_PASSWORD = 'scanner-prewarm-owner';
const BASE_ROW_TABLES = ['scanner_metrics', 'scanner_fundamentals', 'symbol_directory'] as const;

/** Main-fork blocks of a table, its TOAST table, the TOAST index and the table's own indexes. */
const relationBlocks = async (client: pg.Client, table: string): Promise<number> => {
  const result = await client.query<{ heap: number; toast: number; indexes: number }>(
    `select (pg_relation_size(tables.oid) / 8192)::int as heap,
            (coalesce(pg_relation_size(nullif(tables.reltoastrelid, 0)), 0) / 8192)::int as toast,
            (select coalesce(sum(pg_relation_size(table_index.indexrelid) / 8192), 0)::int
               from pg_index as table_index
              where table_index.indrelid in (tables.oid, tables.reltoastrelid)) as indexes
       from pg_class as tables
      where tables.oid = $1::regclass`,
    [`public.${table}`],
  );
  const { heap, toast, indexes } = result.rows[0];
  return heap + toast + indexes;
};

/**
 * The base-row warm-up against real PostgreSQL, connected as the tables' owner without superuser,
 * the way the scanner connects in production. Migration 064 creates a schema and an extension, so
 * the database must be empty and dedicated; the suite drops what it creates.
 */
await test(
  'pg_prewarm reads the base-row tables, their TOAST tables and indexes for a non-superuser owner',
  { skip: !databaseUrl, timeout: 60_000 },
  async () => {
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    const ownerUrl = new URL(databaseUrl!);
    ownerUrl.username = OWNER;
    ownerUrl.password = OWNER_PASSWORD;
    // One connection, so the statements below run on the session the warm-up used.
    const owner = new pg.Pool({ connectionString: ownerUrl.href, max: 1 });
    let ownsSchema = false;
    try {
      const existing = await admin.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      ownsSchema = true;
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await admin.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) await admin.query(`create role ${role}`);
      }
      await admin.query(`drop role if exists ${OWNER}`);
      await admin.query(`create role ${OWNER} login password '${OWNER_PASSWORD}'`);
      await admin.query(await migration('019_scanner_metrics.sql'));
      await admin.query(await migration('020_scanner_fundamentals.sql'));
      await admin.query(await migration('022_symbol_directory.sql'));
      await admin.query(await migration('064_pg_prewarm.sql'));
      for (const table of BASE_ROW_TABLES) {
        await admin.query(`alter table public.${table} owner to ${OWNER}`);
      }
      // Supabase grants `postgres` this on `extensions`; a stock PostgreSQL grants it to no one.
      await admin.query(`grant usage on schema extensions to ${OWNER}`);
      // Incompressible JSONB, so every row's values are stored in the TOAST table, as in production.
      await admin.query(
        `insert into public.scanner_metrics
           (venue, symbol, interval, as_of, algo_version, candle_revision, bars,
            open, high, low, close, volume, values)
         select 'stocks', 'S' || n, '1d', 1, 'scanner-v14', 1, 1, 1, 1, 1, 1, 1,
                (select jsonb_object_agg('k' || k, md5(n || ':' || k))
                   from generate_series(1, 200) as k)
           from generate_series(1, 300) as n`,
      );
      await admin.query(
        `insert into public.scanner_fundamentals (symbol, name, source_version, values)
         select 'S' || n, 'Company ' || n, 'test', jsonb_build_object('marketCap', n)
           from generate_series(1, 2000) as n`,
      );
      await admin.query(
        `insert into public.symbol_directory (symbol, name, source_version)
         select 'S' || n, 'Company ' || n, 'test' from generate_series(1, 2000) as n`,
      );
      const metricsSizes = await admin.query<{ heap: number; toast: number }>(
        `select (pg_relation_size(metrics.oid) / 8192)::int as heap,
                (pg_relation_size(metrics.reltoastrelid) / 8192)::int as toast
           from pg_class as metrics
          where metrics.oid = 'public.scanner_metrics'::regclass`,
      );
      const { heap, toast } = metricsSizes.rows[0];
      assert.ok(toast > heap, `the fixture is toasted: ${toast} TOAST blocks, ${heap} heap blocks`);

      const perTable = await Promise.all(BASE_ROW_TABLES.map((table) => relationBlocks(admin, table)));
      assert.ok(perTable.every((blocks) => blocks > 0), `every table holds blocks: ${perTable}`);
      assert.equal(
        await prewarmBaseRowRelations(owner, 60_000),
        perTable.reduce((sum, blocks) => sum + blocks, 0),
      );
      // The warm-up ignores a refused `prefetch` pass, so check here that this build runs it.
      const prefetched = await owner.query<{ blocks: string }>(
        `select extensions.pg_prewarm(metrics.reltoastrelid::regclass, 'prefetch') as blocks
           from pg_class as metrics
          where metrics.oid = 'public.scanner_metrics'::regclass`,
      );
      assert.equal(Number(prefetched.rows[0].blocks), toast);

      // `set local` in a pass's implicit transaction ends with it, also when the pass fails.
      await assert.rejects(
        owner.query('set local statement_timeout = 50; select pg_sleep(1)'),
        (error: { code?: string }) => error.code === '57014',
      );
      const timeout = await owner.query<{ statement_timeout: string }>('show statement_timeout');
      assert.equal(timeout.rows[0].statement_timeout, '0');

      // A table the warm-up names that is gone fails it rather than dropping out unnoticed.
      await admin.query('alter table public.symbol_directory rename to symbol_directory_moved');
      await assert.rejects(prewarmBaseRowRelations(owner, 60_000), /symbol_directory/);
      await admin.query('alter table public.symbol_directory_moved rename to symbol_directory');

      // Without the extension the warm-up rejects; scan.test.mts covers the cold read after that.
      await admin.query('drop extension pg_prewarm');
      await assert.rejects(prewarmBaseRowRelations(owner, 60_000), /pg_prewarm/);
    } finally {
      await owner.end();
      if (ownsSchema) {
        for (const table of [
          'scanner_metrics',
          'scanner_fundamentals',
          'scanner_fundamentals_runs',
          'symbol_directory',
          'symbol_directory_moved',
          'symbol_directory_runs',
        ]) {
          await admin.query(`drop table if exists public.${table} cascade`);
        }
        await admin.query('drop extension if exists pg_prewarm');
        await admin.query('drop schema if exists extensions cascade');
        const ownerRole = await admin.query('select 1 from pg_roles where rolname = $1', [OWNER]);
        if (ownerRole.rowCount) {
          await admin.query(`drop owned by ${OWNER}`);
          await admin.query(`drop role ${OWNER}`);
        }
      }
      await admin.end();
    }
  },
);
