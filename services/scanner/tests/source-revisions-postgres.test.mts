import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  deleteStaleSymbolDirectoryRows,
  deleteUnreturnedFundamentalsRows,
  markOmittedFundamentalsRows,
  updateSymbolClassification,
  upsertFundamentals,
  upsertSymbolDirectory,
  type FundamentalsRow,
  type SymbolDirectoryRow,
} from '../src/db.ts';

const databaseUrl = process.env.SCANNER_SOURCE_REVISIONS_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

const fundamentalsRow = (symbol: string, marketCap: number): FundamentalsRow => ({
  symbol,
  name: `${symbol} Inc`,
  market: 'NASDAQ',
  currency: 'USD',
  sector: 'Technology Services',
  industry: 'Packaged Software',
  country: 'United States',
  iconUrl: null,
  indexIds: ['SP:SPX'],
  earningsNextDate: null,
  earningsDate: null,
  values: { marketCap, peRatio: 25.5 },
});

const directoryRow = (symbol: string): SymbolDirectoryRow => ({
  symbol,
  name: `${symbol} Inc`,
  exchange: 'NASDAQ',
  instrumentType: 'stock',
  typespecs: ['common'],
  currency: 'USD',
  country: 'United States',
  iconUrl: null,
  marketCap: 1_000_000,
  navTotalReturn: null,
  isin: null,
});

/**
 * Migration 061's revision rows against the real tables and the writers the scanner runs.
 *
 * The scanner's cache identity reads these two numbers instead of `count(*)` and `max(fetched_at)`
 * over both tables, so each must move on every write that moved those, and on no write that left
 * them alone. Each case runs one writer and checks both revisions.
 *
 * Not one transaction: the writers stamp `now()`, which is constant inside a transaction, so a
 * content update there would leave `fetched_at` where it was. The database must be empty and
 * dedicated; everything the suite creates is dropped at the end.
 */
await test(
  'source revisions move with every write the scanner identity saw, and with no other',
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    let ownsSchema = false;
    try {
      const existing = await db.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      ownsSchema = true;
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) await db.query(`create role ${role}`);
      }
      for (const migration of [
        '020_scanner_fundamentals.sql',
        '039_scanner_fundamentals_storage.sql',
        '042_scanner_fundamentals_change_only_writes.sql',
        '022_symbol_directory.sql',
        '027_symbol_directory_classification.sql',
        '041_symbol_directory_fund_details.sql',
        '065_symbol_directory_home_listing.sql',
        '061_scanner_source_revisions.sql',
      ]) {
        await db.query(await readMigration(migration));
      }

      const revisions = async () => {
        const result = await db.query<{ source: string; revision: string }>(
          'select source, revision::text from public.scanner_source_revisions order by source',
        );
        return Object.fromEntries(result.rows.map((row) => [row.source, Number(row.revision)]));
      };
      /** Runs `write` and returns how far each revision moved. */
      const moved = async (write: () => Promise<unknown>) => {
        const before = await revisions();
        await write();
        const after = await revisions();
        return {
          fundamentals: (after.scanner_fundamentals ?? 0) - (before.scanner_fundamentals ?? 0),
          directory: (after.symbol_directory ?? 0) - (before.symbol_directory ?? 0),
        };
      };

      await t.test('the migration seeds both rows at zero', async () => {
        assert.deepEqual(await revisions(), { scanner_fundamentals: 0, symbol_directory: 0 });
      });

      await t.test('an insert moves the fundamentals revision by one', async () => {
        const delta = await moved(() =>
          upsertFundamentals(
            db,
            [fundamentalsRow('AAPL', 3e12), fundamentalsRow('MSFT', 2e12), fundamentalsRow('NVDA', 1e12)],
            'revision-test',
          ),
        );
        assert.deepEqual(delta, { fundamentals: 1, directory: 0 });
      });

      await t.test('a refresh that writes no row moves nothing', async () => {
        let written = -1;
        const delta = await moved(async () => {
          written = await upsertFundamentals(
            db,
            [fundamentalsRow('AAPL', 3e12), fundamentalsRow('MSFT', 2e12), fundamentalsRow('NVDA', 1e12)],
            'revision-test',
          );
        });
        assert.equal(written, 0);
        assert.deepEqual(delta, { fundamentals: 0, directory: 0 });
      });

      await t.test('a content update moves the fundamentals revision by one', async () => {
        const delta = await moved(() =>
          upsertFundamentals(db, [fundamentalsRow('AAPL', 3.1e12)], 'revision-test'),
        );
        assert.deepEqual(delta, { fundamentals: 1, directory: 0 });
      });

      await t.test('an upsert that inserts and updates fires both triggers', async () => {
        const delta = await moved(() =>
          upsertFundamentals(
            db,
            [fundamentalsRow('AAPL', 3.2e12), fundamentalsRow('AMZN', 1.9e12)],
            'revision-test',
          ),
        );
        assert.deepEqual(delta, { fundamentals: 2, directory: 0 });
      });

      await t.test('an omission mark moves nothing', async () => {
        let marked = -1;
        const delta = await moved(async () => {
          marked = await markOmittedFundamentalsRows(db, ['AAPL', 'MSFT', 'AMZN']);
        });
        assert.equal(marked, 1, 'NVDA is marked');
        assert.deepEqual(delta, { fundamentals: 0, directory: 0 });
      });

      await t.test('a prune moves the fundamentals revision by one', async () => {
        let deleted = -1;
        const delta = await moved(async () => {
          deleted = await deleteUnreturnedFundamentalsRows(db, ['AAPL', 'MSFT', 'AMZN']);
        });
        assert.equal(deleted, 1);
        assert.deepEqual(delta, { fundamentals: 1, directory: 0 });
      });

      await t.test('a prune that deletes nothing moves nothing', async () => {
        const delta = await moved(() => deleteUnreturnedFundamentalsRows(db, ['AAPL', 'MSFT', 'AMZN']));
        assert.deepEqual(delta, { fundamentals: 0, directory: 0 });
      });

      await t.test('a rolled-back write moves nothing', async () => {
        const delta = await moved(async () => {
          await db.query('begin');
          try {
            await upsertFundamentals(db, [fundamentalsRow('TSLA', 1e12)], 'revision-test');
          } finally {
            await db.query('rollback');
          }
        });
        assert.deepEqual(delta, { fundamentals: 0, directory: 0 });
      });

      await t.test('a directory refresh moves the directory revision by one', async () => {
        const inserted = await moved(() =>
          upsertSymbolDirectory(db, ['AAPL', 'MSFT'].map(directoryRow), 'revision-test'),
        );
        assert.deepEqual(inserted, { fundamentals: 0, directory: 1 }, 'into an empty table');
        const refreshed = await moved(() =>
          upsertSymbolDirectory(db, ['AAPL', 'MSFT'].map(directoryRow), 'revision-test'),
        );
        assert.deepEqual(refreshed, { fundamentals: 0, directory: 1 }, 'over the same rows');
      });

      await t.test('a classification update moves nothing', async () => {
        let updated = -1;
        const delta = await moved(async () => {
          updated = await updateSymbolClassification(db, [
            { symbol: 'AAPL', sector: 'Electronic Technology', industry: 'Telecommunications Equipment' },
          ]);
        });
        assert.equal(updated, 1);
        assert.deepEqual(delta, { fundamentals: 0, directory: 0 });
      });

      await t.test('a directory prune moves the directory revision by one', async () => {
        await upsertSymbolDirectory(db, [directoryRow('OLD')], 'revision-test-old');
        let deleted = -1;
        const delta = await moved(async () => {
          deleted = await deleteStaleSymbolDirectoryRows(db, 'revision-test', new Date(0));
        });
        assert.equal(deleted, 1);
        assert.deepEqual(delta, { fundamentals: 0, directory: 1 });
        const none = await moved(() => deleteStaleSymbolDirectoryRows(db, 'revision-test', new Date(0)));
        assert.deepEqual(none, { fundamentals: 0, directory: 0 }, 'a prune that deletes nothing');
      });

      await t.test('a write recreates a revision row deleted by hand', async () => {
        await db.query("delete from public.scanner_source_revisions where source = 'scanner_fundamentals'");
        assert.equal((await revisions()).scanner_fundamentals, undefined);
        await upsertFundamentals(db, [fundamentalsRow('AAPL', 3.3e12)], 'revision-test');
        assert.equal((await revisions()).scanner_fundamentals, 1);
      });

      await t.test('applying the migration again adds no trigger and keeps the revisions', async () => {
        const before = await revisions();
        await db.query(await readMigration('061_scanner_source_revisions.sql'));
        assert.deepEqual(await revisions(), before);
        const triggers = await db.query<{ table_name: string; name: string }>(
          `select tgrelid::regclass::text as table_name, tgname as name
             from pg_catalog.pg_trigger
            where not tgisinternal and tgname like '%\\_revision\\_%'
            order by 1, 2`,
        );
        assert.deepEqual(triggers.rows, [
          { table_name: 'scanner_fundamentals', name: 'scanner_fundamentals_revision_delete' },
          { table_name: 'scanner_fundamentals', name: 'scanner_fundamentals_revision_insert' },
          { table_name: 'scanner_fundamentals', name: 'scanner_fundamentals_revision_update' },
          { table_name: 'symbol_directory', name: 'symbol_directory_revision_delete' },
          { table_name: 'symbol_directory', name: 'symbol_directory_revision_insert' },
          { table_name: 'symbol_directory', name: 'symbol_directory_revision_update' },
        ]);
        const delta = await moved(() =>
          upsertFundamentals(db, [fundamentalsRow('AAPL', 3.4e12)], 'revision-test'),
        );
        assert.deepEqual(delta, { fundamentals: 1, directory: 0 }, 'one bump, not two');
      });
    } finally {
      if (ownsSchema) {
        await db.query(`do $$
          declare item record;
          begin
            for item in select tablename from pg_tables where schemaname = 'public' loop
              execute format('drop table if exists public.%I cascade', item.tablename);
            end loop;
            for item in select oid::regprocedure as signature from pg_proc
                         where pronamespace = 'public'::regnamespace loop
              execute format('drop function if exists %s cascade', item.signature);
            end loop;
          end $$`);
      }
      await db.end();
    }
  },
);
