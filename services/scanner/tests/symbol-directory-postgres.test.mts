import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  selectSymbolClassification,
  updateSymbolClassification,
  upsertSymbolDirectory,
  type NavTotalReturn,
  type SymbolDirectoryRow,
} from '../src/db.ts';
import { SYMBOL_DIRECTORY_SOURCE_VERSION } from '../src/symbol-directory-worker.ts';
import { loadScannerBaseRows } from '../src/rows.ts';
import {
  SCANNER_ALGO_VERSION,
  matchesScannerFieldFilter,
} from '../../../packages/scanner-core/src/index.ts';

const databaseUrl = process.env.SCANNER_SYMBOL_DIRECTORY_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);

const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

const SOXX_NAV: NavTotalReturn = {
  '1M': 8.95,
  '3M': -3.03,
  YTD: 90.49,
  '1Y': 114.1,
  '3Y': 276.34,
  '5Y': null,
};

const directoryRow = (
  symbol: string,
  instrumentType: string,
  typespecs: string[],
  navTotalReturn: NavTotalReturn | null,
): SymbolDirectoryRow => ({
  symbol,
  name: `${symbol} listing`,
  exchange: 'NASDAQ',
  instrumentType,
  typespecs,
  currency: 'USD',
  country: 'United States',
  iconUrl: null,
  marketCap: 1_000_000,
  navTotalReturn,
  isin: null,
});

/**
 * The directory SQL the scanner unit tests only fake: the 11-array `unnest` upsert, the
 * comma-joined typespecs split by `string_to_array`, the NAV text cast to jsonb, and the widened
 * classification select. Migrations 022 and 027 build the table as production had it before 041;
 * 041 is then applied the way a deploy applies it, over live v1 rows, and replayed, because a new
 * migration changes the phase fingerprint and the whole pre-market-data phase runs again.
 *
 * Run against an empty, disposable database; everything, roles included, is rolled back.
 */
await test(
  'symbol directory v2 columns round-trip through PostgreSQL',
  { skip: !databaseUrl, timeout: 30_000 },
  async (t) => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) await db.query(`create role ${role}`);
      }
      await db.query(await readMigration('022_symbol_directory.sql'));
      await db.query(await readMigration('027_symbol_directory_classification.sql'));
      const fundDetailsMigration = await readMigration('041_symbol_directory_fund_details.sql');

      await t.test('041 over a v1 row leaves both new columns NULL, and replays', async () => {
        // The v1 writer's statement: no typespecs, no NAV.
        await db.query(
          `insert into public.symbol_directory
             (symbol, name, exchange, instrument_type, currency, source_version)
           values ('OLDETF', 'Old ETF', 'NYSE Arca', 'fund', 'USD', 'tradingview-directory-v1')`,
        );
        await updateSymbolClassification(db, [
          { symbol: 'OLDETF', sector: 'Miscellaneous', industry: 'Investment Trusts/Mutual Funds' },
        ]);
        await db.query(fundDetailsMigration);
        await db.query(fundDetailsMigration);

        const [row] = await selectSymbolClassification(db, ['OLDETF']);
        assert.equal(row.instrumentType, 'fund');
        // NULL, not `[]`: the app must fall back to Yahoo rather than read the ETF as a non-ETF.
        assert.equal(row.typespecs, null);
        assert.equal(row.navTotalReturn, null);
        assert.equal(row.sector, 'Miscellaneous');
      });

      const listingOf = async (symbol: string) =>
        (
          await db.query<{ home_exchange: string | null; checked: boolean }>(
            `select home_exchange, listings_fetched_at is not null as checked
               from public.symbol_directory where symbol = $1`,
            [symbol],
          )
        ).rows[0];

      await t.test('065 over a stored row leaves both listing columns NULL, and replays', async () => {
        const homeListingMigration = await readMigration('065_symbol_directory_home_listing.sql');
        await db.query(homeListingMigration);
        await db.query(homeListingMigration);
        assert.deepEqual(await listingOf('OLDETF'), { home_exchange: null, checked: false });
      });

      await t.test('the v2 upsert stores typespecs and NAV with one spelling each', async () => {
        const written = await upsertSymbolDirectory(
          db,
          [
            directoryRow('SOXX', 'fund', ['etf'], SOXX_NAV),
            directoryRow('ADRX', 'dr', [], null),
            directoryRow('AAPL', 'stock', ['common'], null),
            directoryRow('FUNDETF', 'stock', ['fund', 'etf'], null),
            directoryRow('OLDETF', 'fund', ['etf'], SOXX_NAV),
          ],
          SYMBOL_DIRECTORY_SOURCE_VERSION,
        );
        assert.equal(written, 5);

        const stored = await db.query<{
          symbol: string;
          typespecs: string[] | null;
          typespecs_is_null: boolean;
          nav_is_sql_null: boolean;
          nav_type: string | null;
          five_year_type: string | null;
          source_version: string;
        }>(
          `select symbol,
                  instrument_typespecs as typespecs,
                  instrument_typespecs is null as typespecs_is_null,
                  nav_total_return is null as nav_is_sql_null,
                  jsonb_typeof(nav_total_return) as nav_type,
                  jsonb_typeof(nav_total_return -> '5Y') as five_year_type,
                  source_version
             from public.symbol_directory
            order by symbol`,
        );
        const bySymbol = new Map(stored.rows.map((row) => [row.symbol, row]));

        // A row with no tokens is '{}', so NULL keeps meaning "no v2 pass wrote this row".
        assert.deepEqual(bySymbol.get('ADRX')?.typespecs, []);
        assert.equal(bySymbol.get('ADRX')?.typespecs_is_null, false);
        assert.deepEqual(bySymbol.get('FUNDETF')?.typespecs, ['fund', 'etf']);
        assert.deepEqual(bySymbol.get('SOXX')?.typespecs, ['etf']);
        assert.deepEqual(bySymbol.get('OLDETF')?.typespecs, ['etf']);

        // No NAV series is SQL NULL, never a jsonb `null` that `is null` would miss.
        for (const symbol of ['ADRX', 'AAPL', 'FUNDETF']) {
          assert.equal(bySymbol.get(symbol)?.nav_is_sql_null, true, symbol);
          assert.equal(bySymbol.get(symbol)?.nav_type, null, symbol);
        }
        assert.equal(bySymbol.get('SOXX')?.nav_type, 'object');
        // A blank period inside a series is a JSON null inside the object.
        assert.equal(bySymbol.get('SOXX')?.five_year_type, 'null');
        for (const row of stored.rows) {
          assert.equal(row.source_version, SYMBOL_DIRECTORY_SOURCE_VERSION);
        }
      });

      await t.test('the select returns every listed row, classified or not', async () => {
        const rows = await selectSymbolClassification(db, [
          'SOXX',
          'ADRX',
          'AAPL',
          'FUNDETF',
          'OLDETF',
          'NOTLISTED',
        ]);
        const bySymbol = new Map(rows.map((row) => [row.symbol, row]));

        assert.equal(rows.length, 5);
        assert.equal(bySymbol.has('NOTLISTED'), false);
        assert.deepEqual(bySymbol.get('SOXX'), {
          symbol: 'SOXX',
          instrumentType: 'fund',
          typespecs: ['etf'],
          sector: null,
          industry: null,
          classificationFetchedAt: null,
          navTotalReturn: SOXX_NAV,
        });
        assert.deepEqual(bySymbol.get('ADRX')?.typespecs, []);
        assert.equal(bySymbol.get('ADRX')?.navTotalReturn, null);
        assert.deepEqual(bySymbol.get('FUNDETF')?.typespecs, ['fund', 'etf']);
        // The upsert's explicit column list leaves the classification pass's columns alone.
        assert.equal(bySymbol.get('OLDETF')?.sector, 'Miscellaneous');
        assert.equal(typeof bySymbol.get('OLDETF')?.classificationFetchedAt, 'string');
        assert.deepEqual(bySymbol.get('OLDETF')?.navTotalReturn, SOXX_NAV);
      });

      await t.test(
        'a later pass overwrites NAV and typespecs instead of keeping them',
        async () => {
          await upsertSymbolDirectory(
            db,
            [directoryRow('SOXX', 'fund', [], null)],
            SYMBOL_DIRECTORY_SOURCE_VERSION,
          );
          const [row] = await selectSymbolClassification(db, ['SOXX']);
          assert.deepEqual(row.typespecs, []);
          assert.equal(row.navTotalReturn, null);
          const raw = await db.query<{ nav_is_sql_null: boolean }>(
            `select nav_total_return is null as nav_is_sql_null
             from public.symbol_directory where symbol = 'SOXX'`,
          );
          assert.equal(raw.rows[0].nav_is_sql_null, true);
        },
      );

      await t.test('only a pass that read the listing table writes the listing columns', async () => {
        assert.deepEqual(await listingOf('AAPL'), { home_exchange: null, checked: false });

        // A pass whose listings fetch failed: an existing row keeps NULL, and so does a new one.
        const rows = [
          directoryRow('AAPL', 'stock', ['common'], null),
          directoryRow('TSEM', 'stock', ['common'], null),
        ];
        await upsertSymbolDirectory(db, rows, SYMBOL_DIRECTORY_SOURCE_VERSION, null);
        assert.deepEqual(await listingOf('AAPL'), { home_exchange: null, checked: false });
        assert.deepEqual(await listingOf('TSEM'), { home_exchange: null, checked: false });

        await upsertSymbolDirectory(db, rows, SYMBOL_DIRECTORY_SOURCE_VERSION, new Map([['TSEM', 'TASE']]));
        assert.deepEqual(await listingOf('TSEM'), { home_exchange: 'TASE', checked: true });
        assert.deepEqual(
          await listingOf('AAPL'),
          { home_exchange: null, checked: true },
          'checked and found none: a US listing only',
        );

        // The next pass cannot read the table: both answers stay, and a new row starts unchecked.
        await upsertSymbolDirectory(
          db,
          [...rows, directoryRow('NVMI', 'stock', ['common'], null)],
          SYMBOL_DIRECTORY_SOURCE_VERSION,
          null,
        );
        assert.deepEqual(await listingOf('TSEM'), { home_exchange: 'TASE', checked: true });
        assert.deepEqual(await listingOf('AAPL'), { home_exchange: null, checked: true });
        assert.deepEqual(await listingOf('NVMI'), { home_exchange: null, checked: false });

        // A share that left its home exchange is cleared by the pass that saw it gone.
        await upsertSymbolDirectory(db, rows, SYMBOL_DIRECTORY_SOURCE_VERSION, new Map());
        assert.deepEqual(await listingOf('TSEM'), { home_exchange: null, checked: true });
        await upsertSymbolDirectory(db, rows, SYMBOL_DIRECTORY_SOURCE_VERSION, new Map([['TSEM', 'TASE']]));
      });

      // Fundamentals cover stocks only, so funds, depositary receipts and pruned stocks used to reach
      // the scanner with `market: ''`, which matches no market condition. The directory knows the
      // exchange of every fund and receipt it lists.
      await t.test('a scanner row without fundamentals takes its market from the directory', async () => {
        await db.query(await readMigration('019_scanner_metrics.sql'));
        await db.query(await readMigration('020_scanner_fundamentals.sql'));
        // The base-row read counts pending series; the real queue migration needs the candle lake.
        await db.query(
          'create table public.scanner_refresh_queue (venue text, symbol text, interval text)',
        );
        await db.query(
          `insert into public.symbol_directory (symbol, name, exchange, instrument_type, currency, source_version)
           values ('MKTA', 'Listed on two', 'NYSE', 'stock', 'USD', 'test'),
                  ('SPYX', 'An ETF', 'AMEX', 'fund', 'USD', 'test'),
                  ('BLANK', 'No exchange upstream', 'NYSE', 'stock', 'USD', 'test')`,
        );
        await db.query(
          `insert into public.scanner_fundamentals (symbol, market, source_version)
           values ('MKTA', 'NASDAQ', 'test'), ('BLANK', '', 'test')`,
        );
        await db.query(
          `insert into public.scanner_metrics
             (venue, symbol, interval, as_of, algo_version, candle_revision, bars, open, high, low, close, volume)
           select venue, symbol, '1d', 1, $1, 1, 1, 1, 1, 1, 1, 1
             from (values ('stocks', 'MKTA'), ('stocks', 'SPYX'), ('stocks', 'BLANK'),
                          ('stocks', 'GONE'), ('indices', 'SPYX')) as listed(venue, symbol)`,
          [SCANNER_ALGO_VERSION],
        );

        const marketsOf = async (venue: 'stocks' | 'indices', since?: string) =>
          Object.fromEntries(
            (await loadScannerBaseRows(db, venue, SCANNER_ALGO_VERSION, since)).rows.map((row) => [
              row.symbol,
              row.market,
            ]),
          );
        const expected = { MKTA: 'NASDAQ', SPYX: 'AMEX', BLANK: 'NYSE', GONE: '' };
        assert.deepEqual(await marketsOf('stocks'), expected, 'fundamentals first, then the directory');
        assert.deepEqual(
          await marketsOf('stocks', '1970-01-01T00:00:00Z'),
          expected,
          'a delta read projects the same market as a full one',
        );
        assert.deepEqual(await marketsOf('indices'), { SPYX: '' }, 'only stock rows read the directory');

        const notOtc = { field: 'market', operator: 'isNot', value: 'OTC' } as const;
        const matching = (await loadScannerBaseRows(db, 'stocks', SCANNER_ALGO_VERSION)).rows
          .filter((row) => matchesScannerFieldFilter(row, notOtc))
          .map((row) => row.symbol)
          .sort();
        assert.deepEqual(matching, ['BLANK', 'MKTA', 'SPYX'], 'an unknown market still matches nothing');
      });

      await t.test('a scanner row reads its listing type from the directory', async () => {
        await db.query(
          `insert into public.scanner_metrics
             (venue, symbol, interval, as_of, algo_version, candle_revision, bars, open, high, low, close, volume)
           select 'stocks', symbol, '1d', 1, $1, 1, 1, 1, 1, 1, 1, 1
             from unnest(array['TSEM', 'AAPL', 'ADRX', 'NVMI', 'SOXX']) as listed(symbol)`,
          [SCANNER_ALGO_VERSION],
        );
        const rows = (await loadScannerBaseRows(db, 'stocks', SCANNER_ALGO_VERSION)).rows;
        const listingTypes = Object.fromEntries(rows.map((row) => [row.symbol, row.listingType]));
        assert.equal(listingTypes.TSEM, 'Dual-listed');
        assert.equal(listingTypes.AAPL, 'US listing only');
        assert.equal(listingTypes.ADRX, 'Depositary receipt', 'a receipt needs no listing pass');
        assert.equal(listingTypes.NVMI, undefined, 'a share no listing pass has checked');
        assert.equal(listingTypes.SOXX, undefined, 'a fund has no listing type');
        assert.equal(listingTypes.GONE, undefined, 'a row the directory does not hold');

        const dualOrReceipt = {
          field: 'listingType',
          operator: 'is',
          value: '',
          values: ['Dual-listed', 'Depositary receipt'],
        } as const;
        assert.deepEqual(
          rows.filter((row) => matchesScannerFieldFilter(row, dualOrReceipt)).map((row) => row.symbol).sort(),
          ['ADRX', 'TSEM'],
        );
      });
    } finally {
      await db.query('rollback').catch(() => {});
      await db.end();
    }
  },
);
