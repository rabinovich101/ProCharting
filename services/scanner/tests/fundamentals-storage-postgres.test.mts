import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  selectFundamentalsFreshness,
  upsertFundamentals,
  type Db,
  type FundamentalsRow,
} from '../src/db.ts';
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
    if (column === 'typespecs') return ['common'];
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
  { skip: !databaseUrl, timeout: 90_000 },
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
      const changeOnlyMigration = await readFile(
        new URL('042_scanner_fundamentals_change_only_writes.sql', migrationDirectory),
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
          await db.query(changeOnlyMigration);
          const rows = createFundamentalsRows(500);
          assert.equal(await upsertFundamentals(db, rows, 'storage-test-v1'), rows.length);
          await db.query(storageMigration);
          await db.query(changeOnlyMigration);
          await assertStorageLayout();
          await db.query(initialMigration);
          await db.query(storageMigration);
          await db.query(changeOnlyMigration);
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
        await db.query(changeOnlyMigration);
        await assertStorageLayout();
      });

      // Every deploy that changes any migration replays this one. `add column if not exists` would
      // wait for the lock a running scan holds, fail at the 5-second timeout and fail the deploy.
      await t.test('a replay of 042 waits for no lock a running scan holds', async () => {
        const reader = new pg.Client({ connectionString: databaseUrl });
        await reader.connect();
        try {
          await reader.query('begin');
          await reader.query('select count(*) from public.scanner_fundamentals');
          await reader.query('select count(*) from public.scanner_fundamentals_runs');
          await db.query(changeOnlyMigration);
        } finally {
          await reader.query('rollback').catch(() => {});
          await reader.end();
        }
        const columns = await db.query<{ column_name: string }>(
          `select column_name from information_schema.columns
            where table_schema = 'public'
              and column_name in ('unconfirmed_since', 'rows_fetched') order by 1`,
        );
        assert.deepEqual(
          columns.rows.map((row) => row.column_name),
          ['rows_fetched', 'unconfirmed_since'],
        );
      });

      // The first application has to take the lock once, while the old release still runs: its
      // leader rewrites the table every minute and its scans read it for seconds at a time. One
      // 5-second attempt behind a reader that holds on for 7 failed the deploy; short retried
      // attempts get in at the first gap.
      await t.test('the first application of 042 waits out a reader longer than one attempt', async () => {
        await db.query(`alter table public.scanner_fundamentals drop column unconfirmed_since;
          alter table public.scanner_fundamentals_runs drop column rows_fetched`);
        const reader = new pg.Client({ connectionString: databaseUrl });
        await reader.connect();
        try {
          await reader.query('begin');
          await reader.query('select count(*) from public.scanner_fundamentals');
          await reader.query('select count(*) from public.scanner_fundamentals_runs');
          const released = new Promise<void>((resolve) => {
            setTimeout(() => {
              void reader.query('rollback').then(() => resolve());
            }, 7_000);
          });
          const migrated = db.query(changeOnlyMigration);
          // A scan arriving mid-retry queues behind one attempt at most, not behind the whole wait.
          await new Promise((resolve) => setTimeout(resolve, 3_000));
          const scan = new pg.Client({ connectionString: databaseUrl });
          await scan.connect();
          try {
            const started = performance.now();
            await scan.query('select count(*) from public.scanner_fundamentals');
            const waited = performance.now() - started;
            assert.ok(waited < 2_500, `a scan waited ${Math.round(waited)} ms behind the migration`);
          } finally {
            await scan.end();
          }
          await migrated;
          await released;
        } finally {
          await reader.query('rollback').catch(() => {});
          await reader.end();
        }
        const columns = await db.query<{ column_name: string }>(
          `select column_name from information_schema.columns
            where table_schema = 'public'
              and column_name in ('unconfirmed_since', 'rows_fetched') order by 1`,
        );
        assert.deepEqual(
          columns.rows.map((row) => row.column_name),
          ['rows_fetched', 'unconfirmed_since'],
        );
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

      // After the HOT check, so its update counts measure upserts alone. The omission mark is the
      // run's `started_at` as Postgres stamped it, read back through the worker's own path.
      await t.test(
        'a complete refresh deletes the symbols it did not return, an incomplete one marks them',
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
              if (column === 'typespecs') return ['common'];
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

          // No run had confirmed DELISTED, so its mark is its own fetch time, not the short run's start.
          const marked = await db.query<{ marked: boolean }>(
            `select unconfirmed_since = fetched_at as marked
               from public.scanner_fundamentals where symbol = 'DELISTED'`,
          );
          assert.equal(marked.rows[0].marked, true, 'the short run marks what it did not return');

          // Same payload, now complete: nothing changed, so nothing is written, and the prune
          // still runs because it is gated on rows returned.
          const complete = await refreshWith({ totalCount: 3, data: providerRows });
          assert.equal(complete.status, 'succeeded');
          assert.equal(complete.rowsFetched, 3);
          assert.equal(complete.rowsWritten, 0);
          assert.equal(complete.rowsRemoved, 1);
          assert.deepEqual(await storedSymbols(), kept.map((row) => row.symbol));
          const versions = await db.query<{ source_version: string }>(
            'select distinct source_version from public.scanner_fundamentals',
          );
          assert.deepEqual(
            versions.rows.map((row) => row.source_version),
            [FUNDAMENTALS_SOURCE_VERSION],
          );

          // An outage, then a short page. The last succeeded run returned every stored symbol three
          // hours ago, the content is four hours old, and an hour ago a run failed. The symbol the
          // short page leaves out was last confirmed three hours ago, and that is its mark.
          const at = async (ago: string): Promise<Date> =>
            (await db.query<{ at: Date }>(`select now() - $1::interval as at`, [ago])).rows[0].at;
          const lastConfirmed = await at('3 hours');
          await db.query('update public.scanner_fundamentals set fetched_at = $1', [await at('4 hours')]);
          await db.query(`update public.scanner_fundamentals_runs set started_at = $1`, [lastConfirmed]);
          await db.query(
            `insert into public.scanner_fundamentals_runs (started_at, status) values ($1, 'failed')`,
            [await at('1 hour')],
          );
          // A short run by code from before 042, a minute ago: it marked nothing, so it confirms
          // nothing about what it left out.
          await db.query(
            `insert into public.scanner_fundamentals_runs (started_at, status, rows_fetched)
             values ($1, 'succeeded', null)`,
            [await at('1 minute')],
          );
          const shortAgain = await refreshWith({ totalCount: 3, data: providerRows.slice(0, 2) });
          assert.equal(shortAgain.rowsRemoved, 0);
          const unconfirmed = async () =>
            (
              await db.query<{ at: Date | null }>(
                'select unconfirmed_since as at from public.scanner_fundamentals where symbol = $1',
                [kept[2].symbol],
              )
            ).rows[0].at?.getTime();
          assert.equal(await unconfirmed(), lastConfirmed.getTime());
          await refreshWith({ totalCount: 3, data: providerRows.slice(0, 2) });
          assert.equal(await unconfirmed(), lastConfirmed.getTime(), 'a later omission keeps the mark');
          await refreshWith({ totalCount: 3, data: providerRows });
          assert.equal(await unconfirmed(), undefined, 'the symbol returning clears it');
        },
      );

      // The bloat this guards against came from rewriting every row every minute. A row lock is a
      // write too: `on conflict do update ... where` skips the update but still sets `xmax` on the
      // conflicting row. So the check is the tuple itself, not the update counter.
      await t.test('an unchanged refresh touches no row, a changed one only its own', async () => {
        await db.query('truncate public.scanner_fundamentals, public.scanner_fundamentals_runs');
        const rows = createFundamentalsRows(50);
        assert.equal(await upsertFundamentals(db, rows, 'storage-test-v1'), rows.length);
        const tuples = async () =>
          Object.fromEntries(
            (
              await db.query<{ symbol: string; tuple: string }>(
                `select symbol, concat_ws('|', ctid, xmin, xmax, fetched_at, unconfirmed_since) as tuple
                   from public.scanner_fundamentals`,
              )
            ).rows.map((row) => [row.symbol, row.tuple]),
          );
        const before = await tuples();

        assert.equal(await upsertFundamentals(db, rows, 'storage-test-v1'), 0);
        assert.deepEqual(await tuples(), before, 'no tuple was rewritten or locked');

        const changed = rows.map((row, index) =>
          index === 3 || index === 7
            ? { ...row, values: { ...row.values, marketCap: row.values.marketCap + 1 } }
            : row,
        );
        assert.equal(await upsertFundamentals(db, changed, 'storage-test-v1'), 2);
        const after = await tuples();
        const moved = Object.keys(after)
          .filter((symbol) => after[symbol] !== before[symbol])
          .sort();
        assert.deepEqual(moved, [rows[3].symbol, rows[7].symbol]);

        // Every compared column counts, not only `values`.
        const renamed = changed.map((row, index) =>
          index === 0 ? { ...row, indexIds: ['NASDAQ:NDX', 'SP:SPX'] } : row,
        );
        assert.equal(await upsertFundamentals(db, renamed, 'storage-test-v1'), 1, 'index order');
        assert.equal(
          await upsertFundamentals(db, renamed, 'storage-test-v2'),
          rows.length,
          'a new source version rewrites every row once',
        );

        // A marked row is written to clear the mark, even with identical content.
        await db.query(
          `update public.scanner_fundamentals set unconfirmed_since = now() where symbol = $1`,
          [rows[5].symbol],
        );
        assert.equal(await upsertFundamentals(db, renamed, 'storage-test-v2'), 1);
        const cleared = await db.query<{ omitted: number }>(
          'select count(*)::int as omitted from public.scanner_fundamentals where unconfirmed_since is not null',
        );
        assert.equal(cleared.rows[0].omitted, 0);
      });

      await t.test('freshness is the newest succeeded run, not the newest content', async () => {
        await db.query('truncate public.scanner_fundamentals, public.scanner_fundamentals_runs');
        await upsertFundamentals(db, createFundamentalsRows(5), 'storage-test-v1');
        // Content unchanged for two days: the refresh has confirmed it every minute without a write.
        await db.query(`update public.scanner_fundamentals set fetched_at = now() - interval '2 days'`);
        await db.query(`insert into public.scanner_fundamentals_runs
            (started_at, finished_at, status, source_version)
          values (now() - interval '2 minutes', now() - interval '2 minutes', 'succeeded', 'v'),
                 (now() - interval '1 minute', now() - interval '1 minute', 'failed', 'v')`);
        const confirmed = await selectFundamentalsFreshness(db);
        assert.equal(confirmed.symbols, 5);
        assert.ok(
          confirmed.ageMs !== null && confirmed.ageMs >= 110_000 && confirmed.ageMs < 600_000,
          `age ${confirmed.ageMs} comes from the succeeded run`,
        );
        assert.equal(confirmed.lastRunStatus, 'failed');

        // With no succeeded run newer than the content, the content's own stamp is the age.
        await db.query(`delete from public.scanner_fundamentals_runs where status = 'succeeded'`);
        const unconfirmed = await selectFundamentalsFreshness(db);
        assert.ok(
          unconfirmed.ageMs !== null && unconfirmed.ageMs > 47 * 3_600_000,
          `age ${unconfirmed.ageMs} falls back to fetched_at`,
        );

        // A run whose upsert committed and which then failed: the content is newer than the newest
        // succeeded run, and it is the content's stamp that counts.
        await db.query(`insert into public.scanner_fundamentals_runs (started_at, status)
          values (now() - interval '2 hours', 'succeeded')`);
        await db.query(`update public.scanner_fundamentals set fetched_at = now() - interval '30 seconds'`);
        const written = await selectFundamentalsFreshness(db);
        assert.ok(
          written.ageMs !== null && written.ageMs < 5 * 60_000,
          `age ${written.ageMs} comes from the newer content`,
        );
      });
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
