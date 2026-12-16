import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { prewarmScannerMetrics } from '../src/rows.ts';

const databaseUrl = process.env.SCANNER_PREWARM_TEST_DATABASE_URL;
const migration = (name: string) =>
  readFile(new URL(`../../../infra/supabase/migrations/${name}`, import.meta.url), 'utf8');

/** Owns `scanner_metrics` and is not a superuser, as production's `postgres` role is not. */
const OWNER = 'scanner_prewarm_owner';
const OWNER_PASSWORD = 'scanner-prewarm-owner';

/**
 * The `scanner_metrics` warm-up against real PostgreSQL, connected as the table's owner without
 * superuser, the way the scanner connects in production. Migration 064 creates a schema and an
 * extension, so the database must be empty and dedicated; the suite drops what it creates.
 */
await test(
  'pg_prewarm reads scanner_metrics, its TOAST table and index for a non-superuser owner',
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
      await admin.query(await migration('064_pg_prewarm.sql'));
      await admin.query(`alter table public.scanner_metrics owner to ${OWNER}`);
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
      const sizes = await admin.query<{ heap: number; toast: number; toast_index: number }>(
        `select (pg_relation_size(metrics.oid) / 8192)::int as heap,
                (pg_relation_size(metrics.reltoastrelid) / 8192)::int as toast,
                (select (pg_relation_size(toast_index.indexrelid) / 8192)::int
                   from pg_index as toast_index
                  where toast_index.indrelid = metrics.reltoastrelid) as toast_index
           from pg_class as metrics
          where metrics.oid = 'public.scanner_metrics'::regclass`,
      );
      const { heap, toast, toast_index: toastIndex } = sizes.rows[0];
      assert.ok(toast > heap, `the fixture is toasted: ${toast} TOAST blocks, ${heap} heap blocks`);

      assert.equal(await prewarmScannerMetrics(owner, 60_000), heap + toast + toastIndex);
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

      // Without the extension the warm-up rejects; scan.test.mts covers the cold read after that.
      await admin.query('drop extension pg_prewarm');
      await assert.rejects(prewarmScannerMetrics(owner, 60_000), /pg_prewarm/);
    } finally {
      await owner.end();
      if (ownsSchema) {
        await admin.query('drop table if exists public.scanner_metrics cascade');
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
