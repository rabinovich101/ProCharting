import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { upsertFundamentals, type Db, type FundamentalsRow } from '../src/db.ts';
import { FUNDAMENTALS_SOURCE_VERSION, refreshFundamentals } from '../src/fundamentals-worker.ts';
import { FUNDAMENTAL_COLUMNS, normalizeFundamentalsPayload } from '../src/tradingview.ts';

const databaseUrl = process.env.SCANNER_FUNDAMENTALS_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);

/**
 * Every numeric prop the 60s refresh stores, at full float width, so the HOT-update check below
 * measures the row the production writer rewrites. Built through the normalizer, so widening
 * `FUNDAMENTAL_COLUMNS` widens this fixture with it.
 */
const productionWidthValues = (index: number): Record<string, number> => {
  const fields = FUNDAMENTAL_COLUMNS.map((column, position) => {
    if (column === 'name') return 'WIDTH';
    if (column === 'type') return 'stock';
    return (position + 1) * 1_234.567_890_123_4 + index / 7;
  });
  const [row] = normalizeFundamentalsPayload({ data: [{ s: 'NASDAQ:WIDTH', d: fields }] });
  assert.ok(row);
  return row.values;
};

const createFundamentalsRows = (count: number): FundamentalsRow[] =>
  Array.from({ length: count }, (_, index) => ({
    symbol: `STORAGE${String(index).padStart(4, '0')}`,
    name: `Storage Test Company ${index}`,
    market: index % 2 ? 'NASDAQ' : 'NYSE',
    currency: 'USD',
    sector: 'Technology Services',
    industry: 'Packaged Software',
    country: 'United States',
    iconUrl: `https://example.com/logos/storage-${index}.svg`,
    indexIds: ['SP:SPX', 'NASDAQ:NDX'],
    earningsNextDate: 1_790_000_000_000,
    earningsDate: 1_782_000_000_000,
    values: {
      ...productionWidthValues(index),
      marketCap: 1_000_000_000 + index * 12_345,
      peRatio: 25.125,
      revenueGrowth: 10.2,
      earningsGrowth: 7.21,
      dividendYield: 1.23,
      returnOnEquity: 12.6,
      debtToEquity: 0.8,
      priceToSales: 7.3,
      premarketVolume: 100_000 + index,
      premarketChange: 0.001 * index,
    },
  }));

await test(
  'fundamentals storage supports repeated refreshes without rebuilding secondary indexes',
  { skip: !databaseUrl, timeout: 30_000 },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    const createdRoles: string[] = [];
    let ownsTables = false;
    await db.connect();
    try {
      const existing = await db.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      const initialMigration = await readFile(
        new URL('020_scanner_fundamentals.sql', migrationDirectory),
        'utf8',
      );
      const storageMigration = await readFile(
        new URL('039_scanner_fundamentals_storage.sql', migrationDirectory),
        'utf8',
      );
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) {
          await db.query(`create role ${role}`);
          createdRoles.push(role);
        }
      }

      const assertStorageLayout = async (): Promise<void> => {
        const layout = await db.query<{
          reloptions: string[] | null;
        }>(`select reloptions from pg_class
          where oid = 'public.scanner_fundamentals'::regclass`);
        assert.ok(layout.rows[0].reloptions?.includes('fillfactor=50'));
        const indexes = await db.query<{ indexname: string }>(`select indexname from pg_indexes
          where schemaname = 'public' and tablename = 'scanner_fundamentals'
          order by indexname`);
        assert.deepEqual(
          indexes.rows.map((row) => row.indexname),
          ['scanner_fundamentals_pk'],
        );
      };

      ownsTables = true;
      await t.test(
        'an existing packed table is upgraded and replay does not restore indexes',
        async () => {
          await db.query(initialMigration);
          await db.query(`alter table public.scanner_fundamentals set (fillfactor=100);
          create index scanner_fundamentals_market_cap_idx
            on public.scanner_fundamentals (market_cap desc nulls last);
          create index scanner_fundamentals_sector_idx
            on public.scanner_fundamentals (sector) where sector is not null;
          create index scanner_fundamentals_industry_idx
            on public.scanner_fundamentals (industry) where industry is not null;
          create index scanner_fundamentals_index_ids_idx
            on public.scanner_fundamentals using gin (index_ids)`);
          const rows = createFundamentalsRows(500);
          assert.equal(await upsertFundamentals(db, rows, 'storage-test-v1'), rows.length);
          await db.query(storageMigration);
          await assertStorageLayout();
          await db.query(initialMigration);
          await db.query(storageMigration);
          await assertStorageLayout();
          const symbols = await db.query<{ total: number }>(
            'select count(*)::int as total from public.scanner_fundamentals',
          );
          assert.equal(symbols.rows[0].total, rows.length);
        },
      );

      await t.test('a fresh installation has the same storage layout', async () => {
        await db.query('drop table public.scanner_fundamentals, public.scanner_fundamentals_runs');
        await db.query(initialMigration);
        await assertStorageLayout();
      });

      await t.test(
        'full refreshes reuse heap space and preserve symbol-specific freshness',
        async () => {
          const rows = createFundamentalsRows(500);
          const omitted = { ...rows[0], symbol: 'OMITTED' };
          await upsertFundamentals(db, [...rows, omitted], 'storage-test-v1');
          await db.query(`update public.scanner_fundamentals set fetched_at = '2000-01-01';
          alter table public.scanner_fundamentals set (autovacuum_enabled=false)`);
          // Repack the fixture after changing fillfactor, as the existing-table rollout does.
          await db.query('vacuum full public.scanner_fundamentals');
          await db.query('select pg_stat_force_next_flush()');
          await db.query(
            "select pg_stat_reset_single_table_counters('public.scanner_fundamentals'::regclass)",
          );
          // A refresh fits on its rows' pages only once the generation the previous refresh
          // replaced is removed, which vacuum and reads do in the minute between production
          // refreshes. The test's own reads cannot be relied on to prune it: their snapshots count
          // any older write transaction still open on the server as running, including a concurrent
          // suite's fixture in another database. VACUUM's horizon counts only this database, so run
          // it before each refresh, and retry while a snapshot here (an autovacuum worker passing
          // through) keeps tuples pinned.
          const reclaimReplacedGeneration = async (): Promise<void> => {
            let report = '';
            const collectReport = (notice: { message?: string }): void => {
              report += `${notice.message}\n`;
            };
            db.on('notice', collectReport);
            try {
              for (let attempt = 1; ; attempt++) {
                report = '';
                await db.query('vacuum (verbose) public.scanner_fundamentals');
                const notYetRemovable = report.match(/(\d+) are dead but not yet removable/)?.[1];
                assert.ok(
                  notYetRemovable,
                  `VACUUM VERBOSE reported no unremovable count: ${report}`,
                );
                if (notYetRemovable === '0') return;
                assert.ok(
                  attempt < 20,
                  `${notYetRemovable} dead tuples stayed pinned by a snapshot in this database`,
                );
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
            } finally {
              db.off('notice', collectReport);
            }
          };
          const rounds = 5;
          for (let round = 1; round <= rounds; round++) {
            await reclaimReplacedGeneration();
            const previousRefresh = await db.query<{ fetched_at: string }>(
              'select max(fetched_at)::text as fetched_at from public.scanner_fundamentals',
            );
            const refreshedRows = rows.map((row) => ({
              ...row,
              values: {
                ...row.values,
                marketCap: row.values.marketCap + round * 1_000,
                premarketVolume: row.values.premarketVolume + round * 100,
              },
            }));
            assert.equal(
              await upsertFundamentals(db, refreshedRows, 'storage-test-v2'),
              rows.length,
            );
            const refreshedSymbols = await db.query<{ total: number }>(
              `select count(*)::int as total from public.scanner_fundamentals
              where fetched_at > $1::timestamptz`,
              [previousRefresh.rows[0].fetched_at],
            );
            assert.equal(refreshedSymbols.rows[0].total, rows.length);
          }
          await db.query('select pg_stat_force_next_flush()');
          await db.query('select pg_stat_clear_snapshot()');
          const statistics = await db.query<{
            n_tup_upd: string;
            n_tup_hot_upd: string;
          }>(`select n_tup_upd, n_tup_hot_upd
          from pg_stat_user_tables where relid = 'public.scanner_fundamentals'::regclass`);
          const updates = Number(statistics.rows[0].n_tup_upd);
          const hotUpdates = Number(statistics.rows[0].n_tup_hot_upd);
          assert.equal(updates, rows.length * rounds);
          assert.ok(
            hotUpdates / updates > 0.9,
            `${hotUpdates}/${updates} updates reused heap pages`,
          );

          const refreshed = await db.query<{ total: number }>(`select count(*)::int as total
          from public.scanner_fundamentals where fetched_at > '2000-01-01'`);
          assert.equal(refreshed.rows[0].total, rows.length);
          const omittedResult = await db.query<{
            unchanged: boolean;
            source_version: string;
          }>(`select fetched_at = '2000-01-01'::timestamptz as unchanged,
          source_version from public.scanner_fundamentals where symbol = 'OMITTED'`);
          assert.equal(omittedResult.rows[0].unchanged, true);
          assert.equal(omittedResult.rows[0].source_version, 'storage-test-v1');
          const numericResult = await db.query<{
            values: Record<string, number>;
            market_cap: number;
            pe_ratio: number;
            source_version: string;
          }>(
            `select values, market_cap, pe_ratio, source_version
          from public.scanner_fundamentals where symbol = $1`,
            [rows[0].symbol],
          );
          assert.equal(
            numericResult.rows[0].values.marketCap,
            rows[0].values.marketCap + rounds * 1_000,
          );
          assert.equal(numericResult.rows[0].market_cap, rows[0].values.marketCap + rounds * 1_000);
          assert.equal(numericResult.rows[0].pe_ratio, rows[0].values.peRatio);
          assert.equal(numericResult.rows[0].source_version, 'storage-test-v2');

          await upsertFundamentals(db, [{ ...rows[0], indexIds: ['DJ:DJI'] }], 'storage-test-v3');
          const membership = await db.query<{ index_ids: string[] }>(
            'select index_ids from public.scanner_fundamentals where symbol = $1',
            [rows[0].symbol],
          );
          assert.deepEqual(membership.rows[0].index_ids, ['DJ:DJI']);
        },
      );

      // After the HOT check, so its update counts measure upserts alone. The cutoff is the run's
      // `started_at` as Postgres stamped it and `fetched_at` is the upsert's `now()`, so this is
      // the one place both sides of the prune predicate come from the real clock.
      await t.test(
        'a complete refresh deletes the symbols it did not rewrite, an incomplete one none',
        async () => {
          await db.query('truncate public.scanner_fundamentals, public.scanner_fundamentals_runs');
          const kept = createFundamentalsRows(3);
          const gone = {
            ...kept[0],
            symbol: 'DELISTED',
            values: { ...kept[0].values, postmarketChangePercent: 12.5 },
          };
          await upsertFundamentals(db, [...kept, gone], 'storage-test-v1');

          const providerRows = kept.map((row) => ({
            s: `NASDAQ:${row.symbol}`,
            d: FUNDAMENTAL_COLUMNS.map((column) => {
              if (column === 'name') return row.symbol;
              if (column === 'type') return 'stock';
              if (column === 'market_cap_basic') return row.values.marketCap;
              return null;
            }),
          }));
          const realFetch = globalThis.fetch;
          const refreshWith = async (payload: unknown) => {
            globalThis.fetch = (async () => Response.json(payload)) as typeof globalThis.fetch;
            try {
              return await refreshFundamentals(db as unknown as Db, {
                refreshMs: 60_000,
                timeoutMs: 5_000,
                minPruneRows: 1,
              });
            } finally {
              globalThis.fetch = realFetch;
            }
          };
          const storedSymbols = async (): Promise<string[]> =>
            (
              await db.query<{ symbol: string }>(
                'select symbol from public.scanner_fundamentals order by symbol',
              )
            ).rows.map((row) => row.symbol);

          const short = await refreshWith({ totalCount: 4, data: providerRows });
          assert.equal(short.status, 'succeeded');
          assert.equal(short.rowsRemoved, 0);
          assert.deepEqual(await storedSymbols(), ['DELISTED', ...kept.map((row) => row.symbol)]);

          const complete = await refreshWith({ totalCount: 3, data: providerRows });
          assert.equal(complete.status, 'succeeded');
          assert.equal(complete.rowsWritten, 3);
          assert.equal(complete.rowsRemoved, 1);
          assert.deepEqual(await storedSymbols(), kept.map((row) => row.symbol));
          const versions = await db.query<{ source_version: string }>(
            'select distinct source_version from public.scanner_fundamentals',
          );
          assert.deepEqual(
            versions.rows.map((row) => row.source_version),
            [FUNDAMENTALS_SOURCE_VERSION],
          );
        },
      );
    } finally {
      await db.query('rollback').catch(() => {});
      if (ownsTables) {
        await db.query(
          'drop table if exists public.scanner_fundamentals, public.scanner_fundamentals_runs',
        );
      }
      for (const role of createdRoles) await db.query(`drop role ${role}`);
      await db.end();
    }
  },
);
