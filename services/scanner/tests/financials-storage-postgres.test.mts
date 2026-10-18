import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_FUND_CONTENT_REVISION,
  type SecStatementsDocument,
  type TradingViewHistoryDocument,
  type TradingViewQuoteDocument,
  type YahooDividendsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewFund } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewFundScan } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import type { Db, DbQueryExecutor } from '../src/db.ts';
import {
  claimFinancialsRefresh,
  completeFinancialsRefresh,
  confirmFinancialsFiler,
  deleteOldFinancialsRuns,
  enqueueEarningsRefresh,
  enqueuePrewarmRefresh,
  enqueueViewedStaleRefresh,
  finishFinancialsRun,
  postponeFinancialsRefresh,
  pruneFinancialsEntities,
  recordFinancialsView,
  releaseFinancialsRefresh,
  selectCommonStockSymbols,
  selectFinancialsDocuments,
  selectFinancialsFiler,
  selectFinancialsHeartbeat,
  selectFinancialsListing,
  selectFinancialsPrices,
  selectFinancialsSymbol,
  selectSecFilerRefreshState,
  startFinancialsRun,
  stampTradingViewChecked,
  updateFinancialsIdentity,
  writeFinancialsDocument,
  writeFinancialsHeartbeat,
  writeSecFilerDocument,
  type FinancialsClaimOptions,
} from '../src/financials-db.ts';
import { answerFinancialsRequest } from '../src/financials-endpoint.ts';
import {
  clearSourceFailures,
  probeFinancialsFundSchema,
  probeFinancialsSourceSchema,
  readSourceRefreshStates,
  recordSourceFailures,
  selectFinancialsSourceReading,
  selectFinancialsSourceStatus,
  selectSourceRunCounts,
  writeFinancialsRunSourceCounts,
  writeFinancialsSourceStatus,
} from '../src/financials-sources-db.ts';
import type { SourceStatusSnapshot } from '../src/financials-sources.ts';

const databaseUrl = process.env.SCANNER_FINANCIALS_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ALPHABET_CIK = '0001652044';
const BERKSHIRE_CIK = '0001067983';

const VIEW_TRIGGER = { viewedWithinMs: 7 * DAY_MS, staleAfterMs: DAY_MS, secEnabled: true };

const ALL_PRIORITIES: FinancialsClaimOptions = {
  limit: 10,
  leaseMs: 10 * 60_000,
  minPriority: 0,
  maxPriority: 3,
};

/** AAPL's fiscal years 2023-2025 as TradingView's scanner reports them (`*_fy_h`, 2026-10-09). */
const aaplTradingViewDocument = (): TradingViewHistoryDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'tradingview',
  ticker: 'NASDAQ:AAPL',
  currency: 'USD',
  annualPeriods: [2023, 2024, 2025],
  quarterlyPeriods: [],
  annual: {
    'total-revenue': [383_285_000_000, 391_035_000_000, 416_161_000_000],
    'net-income': [96_995_000_000, 93_736_000_000, 112_010_000_000],
  },
  quarterly: {},
  earnings: [],
  revenues: [],
  scalars: {},
  earningsReleaseDate: 1_785_443_580_000,
  earningsReleaseNextDate: 1_793_655_000_000,
});

/**
 * AAPL's quote document, cut to two payouts (ex-dates 2026-05-11 and 2026-08-10, $0.26 and $0.27)
 * and one reported year.
 */
const aaplQuoteDocument = (): TradingViewQuoteDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'tradingview-quote',
  contentRevision: 1,
  ticker: 'NASDAQ:AAPL',
  currency: 'USD',
  groups: { earnings: 'ok', reportDates: 'ok', forward: 'none', dividends: 'ok' },
  annualEarnings: [{ period: '2025', actual: 7.46, estimate: 7.38, reported: true }],
  annualRevenues: [],
  reportDates: {
    quarterly: [{ period: '2026-Q3', releasedAt: 1_785_443_580_000 }],
    annual: [],
  },
  nextReport: { releasedAt: null, publicationType: null, annualReleasedAt: null },
  forward: {
    annualPeriods: [],
    quarterlyPeriods: [],
    annual: {},
    quarterly: {},
    ntm: { revenue: null, eps: null, ebitda: null, ebit: null, 'book-value-per-share': null },
  },
  dividends: [
    {
      exDate: '2026-05-11',
      recordDate: '2026-05-11',
      paymentDate: '2026-05-14',
      amount: 0.26,
      frequency: 'Quarterly',
    },
    {
      exDate: '2026-08-10',
      recordDate: '2026-08-10',
      paymentDate: '2026-08-13',
      amount: 0.27,
      frequency: 'Quarterly',
    },
  ],
});

const aaplYahooDocument = (): YahooDividendsDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'yahoo-dividends',
  yahooSymbol: 'AAPL',
  currency: 'USD',
  payouts: [{ exDate: '2026-08-10', amount: 0.27 }],
});

/**
 * Alphabet's total revenue (`us-gaap:Revenues`) for 2024 and 2025, both from its FY2025 10-K
 * (0001652044-26-000018, filed 2026-02-05), read from SEC's companyconcept API.
 */
const alphabetSecDocument = (): SecStatementsDocument => {
  const period = (fiscalYear: number) => ({
    id: `FY${fiscalYear}`,
    fiscalYear,
    fiscalPeriod: 'FY' as const,
    start: `${fiscalYear}-01-01`,
    end: `${fiscalYear}-12-31`,
    form: '10-K',
    accession: '0001652044-26-000018',
    filed: '2026-02-05',
  });
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'sec-statements',
    cik: ALPHABET_CIK,
    entityName: 'Alphabet Inc.',
    currency: 'USD',
    periods: { annual: [period(2024), period(2025)], quarterly: [] },
    statements: {
      income: [
        {
          id: 'total-revenue',
          label: 'Total revenue',
          parentId: null,
          unit: 'currency',
          annual: [350_018_000_000, 402_836_000_000],
          quarterly: [],
          quarterlyDerivation: [],
          trailing: null,
          concepts: ['us-gaap:Revenues'],
        },
      ],
      balance: [],
      'cash-flow': [],
    },
    sharesOutstanding: [],
  };
};

/** Type, typespecs and market cap from TradingView's scanner on 2026-10-09. */
const DIRECTORY_ROWS: Array<[string, string, string, string[], number | null]> = [
  ['AAPL', 'NASDAQ', 'stock', ['common'], 4_875_331_858_712],
  ['GOOG', 'NASDAQ', 'stock', ['common'], 4_275_981_987_980],
  ['GOOGL', 'NASDAQ', 'stock', ['common'], 4_274_355_393_552],
  ['MSFT', 'NASDAQ', 'stock', ['common'], 3_961_416_982_100],
  ['TSM', 'NYSE', 'dr', [], 2_068_271_109_508],
  ['BRK.A', 'NYSE', 'stock', ['common'], 993_820_192_342],
  ['BRK.B', 'NYSE', 'stock', ['common'], 992_771_190_684],
  ['JPM', 'NYSE', 'stock', ['common'], 883_142_554_283],
  ['SOJD', 'NYSE', 'stock', ['preferred'], 99_103_777_402],
  ['AAOI', 'NASDAQ', 'stock', ['common'], 9_501_013_780],
  ['SPY', 'AMEX', 'fund', ['etf'], null],
];

const FINANCIALS_TABLES = [
  'financials_source_failures',
  'financials_source_status',
  'financials_symbols',
  'financials_filers',
  'financials_documents',
  'financials_runs',
  'financials_worker_heartbeat',
];

await test(
  'financials storage against PostgreSQL',
  { skip: !databaseUrl, timeout: 120_000 },
  async (t) => {
    const db = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    const createdRoles: string[] = [];
    let ownsTables = false;
    try {
      const existing = await db.query<{ total: number }>(
        "select count(*)::int as total from information_schema.tables where table_schema = 'public'",
      );
      assert.equal(existing.rows[0].total, 0, 'Use an empty, dedicated disposable database');
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const existingRole = await db.query('select 1 from pg_roles where rolname = $1', [role]);
        if (existingRole.rowCount === 0) {
          await db.query(`create role ${role}`);
          createdRoles.push(role);
        }
      }
      ownsTables = true;
      for (const migration of [
        '006_market_data_candles.sql',
        '017_market_candle_provenance.sql',
        '020_scanner_fundamentals.sql',
        '022_symbol_directory.sql',
        '041_symbol_directory_fund_details.sql',
      ]) {
        await db.query(await readMigration(migration));
      }
      const financialsMigration = await readMigration('044_company_financials.sql');
      const quoteSourcesMigration = await readMigration('045_financials_quote_sources.sql');
      const fundSourcesMigration = await readMigration('046_financials_fund_sources.sql');

      const reset = async (): Promise<void> => {
        await db.query(
          `truncate ${FINANCIALS_TABLES.map((name) => `public.${name}`).join(', ')},
             public.symbol_directory, public.scanner_fundamentals`,
        );
        for (const [symbol, exchange, type, typespecs, marketCap] of DIRECTORY_ROWS) {
          await db.query(
            `insert into public.symbol_directory
               (symbol, name, exchange, instrument_type, instrument_typespecs, market_cap,
                source_version)
             values ($1, $1, $2, $3, $4, $5, 'test')`,
            [symbol, exchange, type, typespecs, marketCap],
          );
        }
      };
      const symbolState = async (symbol: string) => {
        const state = await selectFinancialsSymbol(db, symbol);
        assert.ok(state, `${symbol} is registered`);
        return state;
      };
      /** Seconds from the database's now() to a column of one row. */
      const secondsFromNow = async (symbol: string, column: string): Promise<number> => {
        const result = await db.query<{ seconds: number }>(
          `select extract(epoch from (${column} - now()))::float8 as seconds
             from public.financials_symbols where symbol = $1`,
          [symbol],
        );
        return result.rows[0].seconds;
      };

      await t.test('migrations 044 and 045 apply twice', async () => {
        await db.query(financialsMigration);
        await db.query(financialsMigration);
        assert.equal(await probeFinancialsSourceSchema(db), false, 'before 045');
        await db.query(quoteSourcesMigration);
        const readSourceCheck = async () =>
          (
            await db.query<{ oid: number; definition: string }>(
              `select oid, pg_get_constraintdef(oid) as definition from pg_constraint
                where conrelid = 'public.financials_documents'::regclass
                  and conname = 'financials_documents_source'`,
            )
          ).rows[0];
        const widened = await readSourceCheck();
        assert.equal(
          widened.definition,
          "CHECK ((source = ANY (ARRAY['sec-statements'::text, 'tradingview'::text, " +
            "'tradingview-quote'::text, 'yahoo-dividends'::text])))",
        );
        await db.query(quoteSourcesMigration);
        assert.deepEqual(await readSourceCheck(), widened, 'a replay keeps the check it added');
        assert.equal(await probeFinancialsSourceSchema(db), true);
        const tables = await db.query<{ name: string; reloptions: string[] | null }>(
          `select relname as name, reloptions from pg_class
            where relnamespace = 'public'::regnamespace and relname = any($1::text[])
            order by relname`,
          [FINANCIALS_TABLES],
        );
        assert.deepEqual(
          tables.rows.map((row) => row.name),
          [...FINANCIALS_TABLES].sort(),
        );
        assert.deepEqual(tables.rows.find((row) => row.name === 'financials_symbols')?.reloptions, [
          'fillfactor=70',
        ]);
      });

      await t.test('migration 046 applies twice and widens the three source checks', async () => {
        assert.equal(await probeFinancialsFundSchema(db), false, 'before 046');
        await db.query(fundSourcesMigration);
        const readChecks = async () =>
          (
            await db.query<{ name: string; definition: string }>(
              `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
                where conname in ('financials_documents_source', 'financials_source_status_source',
                                  'financials_source_failures_source')
                order by conname`,
            )
          ).rows;
        const widened = await readChecks();
        assert.deepEqual(
          widened.map((check) => check.name),
          [
            'financials_documents_source',
            'financials_source_failures_source',
            'financials_source_status_source',
          ],
        );
        for (const check of widened) {
          assert.ok(check.definition.includes("'tradingview-fund'::text"), check.name);
          assert.ok(check.definition.includes("'tradingview-fund-series'::text"), check.name);
        }
        await db.query(fundSourcesMigration);
        assert.deepEqual(await readChecks(), widened, 'a replay keeps the checks it widened');
        assert.equal(await probeFinancialsFundSchema(db), true);
        assert.equal(await probeFinancialsSourceSchema(db), true, '045 still holds');
      });

      await t.test('a view registers a symbol with a priority-0 request', async () => {
        await reset();
        assert.equal(await selectFinancialsSymbol(db, 'AAPL'), null);
        assert.equal(
          await recordFinancialsView(db, {
            symbol: 'AAPL',
            exchange: 'NASDAQ',
            viewKind: 'company',
            request: true,
          }),
          true,
        );
        const state = await symbolState('AAPL');
        assert.equal(state.priority, 0);
        assert.match(state.requestedAt ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
        assert.ok(state.lastViewedAt instanceof Date);
        assert.equal(state.viewStampDue, false);
        assert.equal(state.acceptsRequest, true);
        assert.equal(state.leased, false);
        assert.equal(state.viewKind, 'company');
        assert.equal(state.exchange, 'NASDAQ');
      });

      await t.test('the view stamp moves at most once an hour and keeps the request', async () => {
        const before = await symbolState('AAPL');
        const view = { symbol: 'AAPL', exchange: 'NASDAQ', viewKind: 'company' as const };
        // A client polling every 2 s while the worker fetches: nothing to write.
        assert.equal(await recordFinancialsView(db, { ...view, request: true }), false);
        assert.equal(await recordFinancialsView(db, { ...view, request: false }), false);

        await db.query(
          `update public.financials_symbols set last_viewed_at = now() - interval '59 minutes'
            where symbol = 'AAPL'`,
        );
        assert.equal((await symbolState('AAPL')).viewStampDue, false);
        assert.equal(await recordFinancialsView(db, { ...view, request: false }), false);

        await db.query(
          `update public.financials_symbols set last_viewed_at = now() - interval '61 minutes'
            where symbol = 'AAPL'`,
        );
        assert.equal((await symbolState('AAPL')).viewStampDue, true);
        assert.equal(await recordFinancialsView(db, { ...view, request: true }), true);
        const after = await symbolState('AAPL');
        assert.ok(Math.abs(await secondsFromNow('AAPL', 'last_viewed_at')) < 5);
        assert.equal(
          after.requestedAt,
          before.requestedAt,
          'a pending request keeps its generation',
        );
        assert.equal(after.priority, 0);
      });

      await t.test(
        'a view of a prewarm row lowers its priority without a new generation',
        async () => {
          await reset();
          assert.equal(await enqueuePrewarmRefresh(db, { count: 1, secEnabled: true }), 1);
          const prewarmed = await symbolState('AAPL');
          assert.equal(prewarmed.priority, 3);
          assert.equal(prewarmed.lastViewedAt, null, 'prewarming is not a view');
          assert.equal(prewarmed.viewStampDue, true);
          assert.equal(
            await recordFinancialsView(db, {
              symbol: 'AAPL',
              exchange: 'NASDAQ',
              viewKind: 'company',
              request: true,
            }),
            true,
          );
          const viewed = await symbolState('AAPL');
          assert.equal(viewed.priority, 0);
          assert.equal(viewed.requestedAt, prewarmed.requestedAt);
          assert.ok(viewed.lastViewedAt instanceof Date);
        },
      );

      await t.test(
        'claims skip rows another transaction holds, then honour the lease',
        async () => {
          await reset();
          await db.query(
            `insert into public.financials_symbols (symbol, requested_at, priority)
           values ('AAPL', now() - interval '4 minutes', 0),
                  ('MSFT', now() - interval '3 minutes', 0),
                  ('GOOGL', now() - interval '2 minutes', 1),
                  ('JPM', now() - interval '1 minute', 2)`,
          );
          const holder = await db.connect();
          try {
            await holder.query('begin');
            const held = await claimFinancialsRefresh(holder, { ...ALL_PRIORITIES, limit: 2 });
            assert.deepEqual(
              held.map((claim) => claim.symbol),
              ['AAPL', 'MSFT'],
            );
            // The holder's row locks are still open. A second worker must step over them, not wait.
            let timer: NodeJS.Timeout | undefined;
            const blocked = new Promise<never>((resolve, reject) => {
              timer = setTimeout(() => reject(new Error('the claim waited on a held row')), 5_000);
            });
            const other = await Promise.race([claimFinancialsRefresh(db, ALL_PRIORITIES), blocked]);
            clearTimeout(timer);
            assert.deepEqual(
              other.map((claim) => claim.symbol),
              ['GOOGL', 'JPM'],
            );
            await holder.query('commit');
          } finally {
            holder.release();
          }
          assert.deepEqual(await claimFinancialsRefresh(db, ALL_PRIORITIES), [], 'all leased');
          assert.equal((await symbolState('AAPL')).leased, true);
          assert.equal((await symbolState('AAPL')).attempts, 0, 'a claim is not an attempt');
          const leaseSeconds = await secondsFromNow('AAPL', 'locked_until');
          assert.ok(leaseSeconds > 595 && leaseSeconds <= 600, `lease ${leaseSeconds}s`);

          await db.query(
            `update public.financials_symbols set locked_until = now() - interval '1 second'
            where symbol = 'MSFT'`,
          );
          assert.deepEqual(
            (await claimFinancialsRefresh(db, ALL_PRIORITIES)).map((claim) => claim.symbol),
            ['MSFT'],
            'an expired lease is claimable again',
          );
        },
      );

      await t.test('claims follow priority, then age, within the asked range', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols
             (symbol, requested_at, priority, next_attempt_at, cik, multi_class_issuer)
           values ('AAPL', now() - interval '1 minute', 0, null, '0000320193', false),
                  ('BRK.B', now() - interval '9 minutes', 0, null, '${BERKSHIRE_CIK}', true),
                  ('GOOGL', now() - interval '20 minutes', 1, null, null, false),
                  ('JPM', now() - interval '30 minutes', 2, null, null, false),
                  ('TSM', now() - interval '40 minutes', 3, null, null, false),
                  ('MSFT', now() - interval '50 minutes', 0, now() + interval '1 minute', null, false),
                  ('AAOI', null, 0, null, null, false)`,
        );
        const urgent = await claimFinancialsRefresh(db, {
          ...ALL_PRIORITIES,
          minPriority: 0,
          maxPriority: 2,
        });
        assert.deepEqual(
          urgent.map((claim) => [claim.symbol, claim.priority]),
          [
            ['BRK.B', 0],
            ['AAPL', 0],
            ['GOOGL', 1],
            ['JPM', 2],
          ],
          'MSFT is backing off, TSM is prewarm and AAOI is not requested',
        );
        const berkshire = urgent[0];
        assert.equal(berkshire.cik, BERKSHIRE_CIK);
        assert.equal(berkshire.multiClassIssuer, true);
        assert.equal(berkshire.viewKind, 'company');
        assert.deepEqual(
          (await claimFinancialsRefresh(db, { ...ALL_PRIORITIES, minPriority: 3 })).map(
            (claim) => claim.symbol,
          ),
          ['TSM'],
        );
      });

      await t.test('a completion clears only the generation it claimed', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol, requested_at, priority, attempts, last_error)
           values ('AAPL', now() - interval '2 minutes', 0, 2, 'SEC returned HTTP 500.'),
                  ('MSFT', now() - interval '1 minute', 0, 0, null)`,
        );
        const claims = await claimFinancialsRefresh(db, ALL_PRIORITIES);
        assert.equal(claims.length, 2);
        // A new request arrives for MSFT while it is held: a newer generation.
        await db.query(
          `update public.financials_symbols set requested_at = clock_timestamp()
            where symbol = 'MSFT'`,
        );
        await completeFinancialsRefresh(db, claims);

        const apple = await symbolState('AAPL');
        assert.equal(apple.requestedAt, null);
        assert.equal(apple.leased, false);
        assert.equal(apple.attempts, 0);
        assert.equal(apple.lastError, null);
        const microsoft = await symbolState('MSFT');
        assert.notEqual(microsoft.requestedAt, null, 'the newer request survives');
        assert.equal(microsoft.leased, false);
        assert.deepEqual(
          (await claimFinancialsRefresh(db, ALL_PRIORITIES)).map((claim) => claim.symbol),
          ['MSFT'],
          'and is served by the next pass',
        );
      });

      await t.test('failures back off, and the fifth drops the request for a day', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol, requested_at, priority)
           values ('AAOI', now(), 0)`,
        );
        const [first] = await claimFinancialsRefresh(db, ALL_PRIORITIES);
        await releaseFinancialsRefresh(db, [first], 'TradingView returned HTTP 502.');
        let state = await symbolState('AAOI');
        assert.equal(state.attempts, 1);
        assert.equal(state.lastError, 'TradingView returned HTTP 502.');
        assert.equal(state.requestedAt, first.requestedAt, 'still requested');
        assert.equal(state.leased, false);
        const retrySeconds = await secondsFromNow('AAOI', 'next_attempt_at');
        assert.ok(retrySeconds > 115 && retrySeconds <= 120, `retry in ${retrySeconds}s`);
        assert.deepEqual(await claimFinancialsRefresh(db, ALL_PRIORITIES), [], 'backing off');

        await db.query(
          `update public.financials_symbols set attempts = 4, next_attempt_at = null
            where symbol = 'AAOI'`,
        );
        const [fifth] = await claimFinancialsRefresh(db, ALL_PRIORITIES);
        assert.equal(fifth.attempts, 4);
        await releaseFinancialsRefresh(db, [fifth], 'SEC returned HTTP 500.');
        state = await symbolState('AAOI');
        assert.equal(state.attempts, 5);
        assert.equal(state.requestedAt, null, 'the request is dropped');
        assert.equal(state.acceptsRequest, false);
        const giveUpSeconds = await secondsFromNow('AAOI', 'next_attempt_at');
        assert.ok(giveUpSeconds > DAY_MS / 1_000 - 5 && giveUpSeconds <= DAY_MS / 1_000);

        // A demand inside the day is ignored, though the view itself is still stamped.
        await db.query(
          `update public.financials_symbols set last_viewed_at = now() - interval '2 hours'
            where symbol = 'AAOI'`,
        );
        const view = {
          symbol: 'AAOI',
          exchange: 'NASDAQ',
          viewKind: 'company' as const,
          request: true,
        };
        assert.equal(await recordFinancialsView(db, view), true);
        state = await symbolState('AAOI');
        assert.equal(state.requestedAt, null);
        assert.equal(state.viewStampDue, false);
        assert.equal(await recordFinancialsView(db, view), false, 'nothing left to write');
        assert.equal(await enqueueViewedStaleRefresh(db, VIEW_TRIGGER), 0);

        // After the day, the next demand starts over.
        await db.query(
          `update public.financials_symbols set next_attempt_at = now() - interval '1 second'
            where symbol = 'AAOI'`,
        );
        assert.equal((await symbolState('AAOI')).acceptsRequest, true);
        assert.equal(await recordFinancialsView(db, view), true);
        state = await symbolState('AAOI');
        assert.notEqual(state.requestedAt, null);
        assert.equal(state.attempts, 0);
        assert.equal(state.nextAttemptAt, null);
        assert.equal(state.priority, 0);
      });

      await t.test('a postponed claim is retried later without counting an attempt', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol, requested_at, priority, attempts)
           values ('TSM', now(), 0, 1)`,
        );
        const claims = await claimFinancialsRefresh(db, ALL_PRIORITIES);
        await postponeFinancialsRefresh(
          db,
          claims.map((claim) => claim.symbol),
          30_000,
        );
        const state = await symbolState('TSM');
        assert.equal(state.attempts, 1);
        assert.equal(state.leased, false);
        assert.notEqual(state.requestedAt, null);
        const seconds = await secondsFromNow('TSM', 'next_attempt_at');
        assert.ok(seconds > 25 && seconds <= 30, `postponed ${seconds}s`);
      });

      await t.test('identity and the TradingView stamp are stored', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol, requested_at, priority)
           values ('BRK.B', now(), 0), ('TSM', now(), 0)`,
        );
        await updateFinancialsIdentity(db, [
          {
            symbol: 'BRK.B',
            exchange: 'NYSE',
            viewKind: 'company',
            cik: BERKSHIRE_CIK,
            multiClassIssuer: true,
            checked: true,
          },
          {
            symbol: 'TSM',
            exchange: 'NYSE',
            viewKind: 'company',
            cik: null,
            multiClassIssuer: false,
            checked: true,
          },
        ]);
        await stampTradingViewChecked(db, ['BRK.B']);
        const berkshire = await symbolState('BRK.B');
        assert.equal(berkshire.cik, BERKSHIRE_CIK);
        assert.equal(berkshire.multiClassIssuer, true);
        assert.equal(berkshire.exchange, 'NYSE');
        assert.ok(berkshire.identityCheckedAt instanceof Date);
        assert.ok(berkshire.tradingviewCheckedAt instanceof Date);
        const taiwan = await symbolState('TSM');
        assert.equal(taiwan.cik, null);
        assert.ok(taiwan.identityCheckedAt instanceof Date, 'checked: SEC lists no filer');
        assert.equal(taiwan.tradingviewCheckedAt, null);

        // A company refreshed while SEC is disabled: its CIK was not looked up, so the stored
        // identity stays (unchecked for a new row) instead of reading as "no SEC filer".
        await db.query(
          `insert into public.financials_symbols (symbol, requested_at, priority)
           values ('AAOI', now(), 0)`,
        );
        const unchecked = (symbol: string, exchange: string) => ({
          symbol,
          exchange,
          viewKind: 'company' as const,
          cik: null,
          multiClassIssuer: false,
          checked: false,
        });
        await updateFinancialsIdentity(db, [
          unchecked('AAOI', 'NASDAQ'),
          unchecked('BRK.B', 'NYSE ARCA'),
        ]);
        const appliedOptoelectronics = await symbolState('AAOI');
        assert.equal(appliedOptoelectronics.identityCheckedAt, null);
        assert.equal(appliedOptoelectronics.exchange, 'NASDAQ');
        const kept = await symbolState('BRK.B');
        assert.equal(kept.cik, BERKSHIRE_CIK);
        assert.equal(kept.multiClassIssuer, true);
        assert.deepEqual(kept.identityCheckedAt, berkshire.identityCheckedAt);
        assert.equal(kept.exchange, 'NYSE ARCA', 'the directory fields are still updated');
      });

      await t.test('an unchanged document only confirms; a changed one is rewritten', async () => {
        await reset();
        const document = aaplTradingViewDocument();
        const write = {
          source: 'tradingview' as const,
          entityKey: 'AAPL',
          document,
          asOf: '2025-09-27',
        };
        assert.equal(await writeFinancialsDocument(db, write), 'written');
        const readStored = async () =>
          (
            await db.query<{
              content_hash: string;
              fetched_at: Date;
              checked_at: Date;
              status: string;
              document: unknown;
              as_of: string | null;
            }>(
              `select content_hash, fetched_at, checked_at, status, document, as_of::text as as_of
                 from public.financials_documents
                where entity_kind = 'symbol' and entity_key = 'AAPL' and source = 'tradingview'`,
            )
          ).rows[0];
        const first = await readStored();
        assert.equal(
          first.content_hash,
          createHash('sha256').update(JSON.stringify(document)).digest('hex'),
        );
        assert.deepEqual(first.document, document);
        assert.equal(first.as_of, '2025-09-27');

        // The same content, built again as a new object: nothing is rewritten. The pauses keep
        // successive now() readings apart at the millisecond precision a Date carries.
        await delay(5);
        assert.equal(
          await writeFinancialsDocument(db, { ...write, document: aaplTradingViewDocument() }),
          'unchanged',
        );
        const confirmed = await readStored();
        assert.equal(confirmed.content_hash, first.content_hash);
        assert.equal(confirmed.fetched_at.getTime(), first.fetched_at.getTime());
        assert.ok(confirmed.checked_at.getTime() > first.checked_at.getTime());

        const restated = aaplTradingViewDocument();
        restated.annual['net-income'] = [96_995_000_000, 93_736_000_000, 112_011_000_000];
        await delay(5);
        assert.equal(
          await writeFinancialsDocument(db, { ...write, document: restated }),
          'written',
        );
        const rewritten = await readStored();
        assert.notEqual(rewritten.content_hash, first.content_hash);
        assert.ok(rewritten.fetched_at.getTime() > first.fetched_at.getTime());

        // The source answered with nothing: a settled `empty`, confirmed the same way.
        assert.equal(
          await writeFinancialsDocument(db, { ...write, document: null, asOf: null }),
          'written',
        );
        assert.deepEqual(
          { ...(await readStored()), fetched_at: null, checked_at: null },
          {
            content_hash: null,
            fetched_at: null,
            checked_at: null,
            status: 'empty',
            document: null,
            as_of: null,
          },
        );
        assert.equal(
          await writeFinancialsDocument(db, { ...write, document: null, asOf: null }),
          'unchanged',
        );

        await assert.rejects(
          writeFinancialsDocument(db, { ...write, source: 'sec-statements' }),
          /cannot be stored as sec-statements/,
        );
      });

      await t.test('the documents are read back as text for splicing', async () => {
        await reset();
        const tradingview = aaplTradingViewDocument();
        const statements = alphabetSecDocument();
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'GOOGL',
          document: { ...tradingview, ticker: 'NASDAQ:GOOGL' },
          asOf: '2025-12-31',
        });
        await writeFinancialsDocument(db, {
          source: 'sec-statements',
          entityKey: ALPHABET_CIK,
          document: statements,
          asOf: '2025-12-31',
        });
        const stored = await selectFinancialsDocuments(
          db,
          { cik: ALPHABET_CIK, symbol: 'GOOGL' },
          DAY_MS,
        );
        assert.ok(stored.secStatements && stored.tradingview);
        assert.deepEqual(JSON.parse(stored.secStatements.documentText ?? ''), statements);
        assert.equal(
          (JSON.parse(stored.tradingview.documentText ?? '') as TradingViewHistoryDocument).ticker,
          'NASDAQ:GOOGL',
        );
        assert.equal(stored.secStatements.status, 'ready');
        assert.equal(stored.secStatements.asOf, '2025-12-31');
        assert.equal(stored.secStatements.stale, false);
        assert.equal(stored.secStatements.hasAnnualHistory, true);
        assert.equal(stored.tradingview.hasAnnualHistory, true);

        await db.query(
          `update public.financials_documents set checked_at = now() - interval '25 hours'
            where entity_kind = 'symbol'`,
        );
        const aged = await selectFinancialsDocuments(db, { cik: null, symbol: 'GOOGL' }, DAY_MS);
        assert.equal(aged.secStatements, null, 'no CIK, no SEC document');
        assert.equal(aged.tradingview?.stale, true);

        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'SPY',
          document: { ...tradingview, ticker: 'AMEX:SPY', annualPeriods: [], annual: {} },
          asOf: null,
        });
        const fund = await selectFinancialsDocuments(db, { cik: null, symbol: 'SPY' }, DAY_MS);
        assert.equal(fund.tradingview?.hasAnnualHistory, false);
        assert.equal(fund.tradingview?.isFundScan, false, 'a company scan document is not a fund\'s');

        // Phase 6: the fund scan document is told apart, and the fund document is read beside it.
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'SPY',
          document: normalizeTradingViewFundScan('AMEX:SPY', null),
          asOf: null,
        });
        const fundDocument = normalizeTradingViewFund('AMEX:SPY', {
          legal_structure: 'open-ended-fund',
          issuer: 'Example Advisors',
        }).document;
        await writeFinancialsDocument(db, {
          source: 'tradingview-fund',
          entityKey: 'SPY',
          document: fundDocument,
          asOf: null,
        });
        const withFund = await selectFinancialsDocuments(db, { cik: null, symbol: 'SPY' }, DAY_MS);
        assert.equal(withFund.tradingview?.isFundScan, true);
        assert.equal(withFund.fund?.status, 'ready');
        assert.equal(withFund.fund?.contentRevision, TRADINGVIEW_FUND_CONTENT_REVISION);
        assert.deepEqual(JSON.parse(withFund.fund?.documentText ?? ''), fundDocument);
        assert.equal(withFund.fundSeries, null);
        assert.deepEqual(
          await selectFinancialsDocuments(db, { cik: null, symbol: 'NOPE' }, DAY_MS),
          {
            secStatements: null,
            tradingview: null,
            quote: null,
            yahooDividends: null,
            fund: null,
            fundSeries: null,
          },
        );
      });

      await t.test(
        'an SEC document is stored before its accession, through plain queries',
        async () => {
          await reset();
          assert.equal(await selectFinancialsFiler(db, ALPHABET_CIK), null);
          // Only `query`: a leased client would bypass the background pool's admission limit.
          const queryOnly: DbQueryExecutor = { query: db.query.bind(db) as Db['query'] };
          assert.equal(
            await writeSecFilerDocument(queryOnly, {
              cik: ALPHABET_CIK,
              latestPeriodicAccession: '0001652044-26-000071',
              document: alphabetSecDocument(),
              asOf: '2025-12-31',
            }),
            'written',
          );
          const filer = await selectFinancialsFiler(db, ALPHABET_CIK);
          assert.equal(filer?.latestPeriodicAccession, '0001652044-26-000071');

          // The filer write fails after the document write succeeded: the document stays and the
          // accession does not move, so the next pass downloads companyfacts and confirms it.
          await db.query(
            `alter table public.financials_filers add constraint financials_filers_test_block
             check (latest_periodic_accession <> 'blocked')`,
          );
          try {
            const changed = alphabetSecDocument();
            changed.entityName = 'Alphabet Inc. (restated)';
            await assert.rejects(
              writeSecFilerDocument(db, {
                cik: ALPHABET_CIK,
                latestPeriodicAccession: 'blocked',
                document: changed,
                asOf: '2025-12-31',
              }),
              /financials_filers_test_block/,
            );
          } finally {
            await db.query(
              'alter table public.financials_filers drop constraint financials_filers_test_block',
            );
          }
          const stored = await selectFinancialsDocuments(
            db,
            { cik: ALPHABET_CIK, symbol: 'GOOGL' },
            DAY_MS,
          );
          assert.equal(
            (JSON.parse(stored.secStatements?.documentText ?? '') as SecStatementsDocument)
              .entityName,
            'Alphabet Inc. (restated)',
          );
          assert.equal(
            (await selectFinancialsFiler(db, ALPHABET_CIK))?.latestPeriodicAccession,
            '0001652044-26-000071',
          );

          // A 20-F filer: no periodic accession and no us-gaap statements.
          await writeSecFilerDocument(db, {
            cik: '0001046179',
            latestPeriodicAccession: null,
            document: null,
            asOf: null,
          });
          const taiwan = await selectFinancialsFiler(db, '0001046179');
          assert.ok(taiwan, 'a fetched filer has a row');
          assert.equal(taiwan.latestPeriodicAccession, null);

          await db.query(
            `update public.financials_filers set checked_at = now() - interval '1 day';
           update public.financials_documents set checked_at = now() - interval '1 day'`,
          );
          await confirmFinancialsFiler(db, ALPHABET_CIK);
          const confirmed = await db.query<{
            filer_fresh: boolean;
            document_fresh: boolean;
            other_fresh: boolean;
          }>(
            `select
             (select checked_at > now() - interval '1 minute' from public.financials_filers
               where cik = $1) as filer_fresh,
             (select checked_at > now() - interval '1 minute' from public.financials_documents
               where entity_kind = 'cik' and entity_key = $1) as document_fresh,
             (select checked_at > now() - interval '1 minute' from public.financials_documents
               where entity_kind = 'cik' and entity_key = '0001046179') as other_fresh`,
            [ALPHABET_CIK],
          );
          assert.deepEqual(confirmed.rows[0], {
            filer_fresh: true,
            document_fresh: true,
            other_fresh: false,
          });
        },
      );

      await t.test('the heartbeat is one row whose age is read on the database clock', async () => {
        await reset();
        assert.equal(await selectFinancialsHeartbeat(db), null, 'never enabled');
        await writeFinancialsHeartbeat(db, 'idle');
        await writeFinancialsHeartbeat(db, 'quiet-window');
        const beat = await selectFinancialsHeartbeat(db);
        assert.equal(beat?.state, 'quiet-window');
        assert.ok(beat && beat.ageMs >= 0 && beat.ageMs < 5_000);
        await db.query(
          `update public.financials_worker_heartbeat set beat_at = now() - interval '3 minutes'`,
        );
        const stale = await selectFinancialsHeartbeat(db);
        assert.ok(stale && Math.abs(stale.ageMs - 180_000) < 5_000, `age ${stale?.ageMs}`);
        const rows = await db.query('select * from public.financials_worker_heartbeat');
        assert.equal(rows.rowCount, 1);
      });

      await t.test('runs are recorded and pruned after 30 days', async () => {
        await reset();
        const run = await startFinancialsRun(db);
        await finishFinancialsRun(db, run.id, {
          status: 'succeeded',
          symbolsProcessed: 7,
          secRequests: 9,
          tradingviewRequests: 1,
        });
        await db.query(
          `insert into public.financials_runs (started_at, finished_at, status)
           values (now() - interval '31 days', now() - interval '31 days', 'failed')`,
        );
        assert.equal(await deleteOldFinancialsRuns(db, 30 * DAY_MS), 1);
        const kept = await db.query(
          'select status, symbols_processed, sec_requests, tradingview_requests, error from public.financials_runs',
        );
        assert.deepEqual(kept.rows, [
          {
            status: 'succeeded',
            symbols_processed: 7,
            sec_requests: 9,
            tradingview_requests: 1,
            error: null,
          },
        ]);
      });

      await t.test(
        'the earnings trigger requests symbols that reported since the last check',
        async () => {
          await reset();
          // Stocks read their latest release from the fundamentals snapshot (epoch ms).
          await db.query(
            `insert into public.scanner_fundamentals (symbol, earnings_date, source_version)
           values ('AAPL', (extract(epoch from now() - interval '1 day') * 1000)::bigint, 't'),
                  ('MSFT', (extract(epoch from now() - interval '1 day') * 1000)::bigint, 't'),
                  ('JPM', (extract(epoch from now() - interval '1 day') * 1000)::bigint, 't'),
                  ('GOOGL', (extract(epoch from now() + interval '1 day') * 1000)::bigint, 't'),
                  ('GONE', (extract(epoch from now() - interval '1 day') * 1000)::bigint, 't')`,
          );
          await db.query(
            `insert into public.financials_symbols
             (symbol, tradingview_checked_at, requested_at, priority)
           values ('AAPL', now() - interval '2 days', null, 2),
                  ('MSFT', now() - interval '1 hour', null, 2),
                  ('JPM', null, null, 2),
                  ('GOOGL', now() - interval '2 days', null, 2),
                  ('TSM', now() - interval '2 days', null, 2),
                  ('BRK.B', now() - interval '2 days', now(), 0),
                  ('GONE', now() - interval '2 days', null, 2),
                  ('OLDDR', now() - interval '2 days', null, 2)`,
          );
          // TSM is a depositary receipt: its stored TradingView document announced the release.
          // GONE (a stock) and OLDDR (a receipt) left the directory: a pass would fetch nothing
          // for them and leave them due, so the trigger would raise them every cycle.
          for (const symbol of ['TSM', 'OLDDR']) {
            await writeFinancialsDocument(db, {
              source: 'tradingview',
              entityKey: symbol,
              document: {
                ...aaplTradingViewDocument(),
                ticker: `NYSE:${symbol}`,
                earningsReleaseNextDate: Date.now() - DAY_MS,
              },
              asOf: null,
            });
          }
          assert.equal(await enqueueEarningsRefresh(db), 2);
          assert.equal((await symbolState('AAPL')).priority, 1);
          assert.notEqual((await symbolState('AAPL')).requestedAt, null);
          assert.equal((await symbolState('TSM')).priority, 1);
          assert.equal((await symbolState('MSFT')).requestedAt, null, 'checked after it reported');
          assert.equal((await symbolState('JPM')).requestedAt, null, 'never checked');
          assert.equal((await symbolState('GOOGL')).requestedAt, null, 'not reported yet');
          assert.equal((await symbolState('BRK.B')).priority, 0, 'a more urgent request stays');
          assert.equal((await symbolState('GONE')).requestedAt, null, 'no longer listed');
          assert.equal((await symbolState('OLDDR')).requestedAt, null, 'no longer listed');
          assert.equal(await enqueueEarningsRefresh(db), 0, 'already requested');
        },
      );

      await t.test(
        'the earnings trigger asks a receipt again while its document announces a passed date',
        async () => {
          await reset();
          // Receipts outside scanner_fundamentals, each checked after (or before) its announced
          // release. The document a check stored still announces the passed date until
          // TradingView publishes the release.
          const receipts: Array<[string, string, string]> = [
            // [symbol, announced release relative to now, last check relative to now]
            ['ASML', '-1 hour', '-40 minutes'],
            ['NVO', '-1 hour', '-10 minutes'],
            ['SONY', '-3 days', '-1 hour'],
            ['TM', '+80 days', '-40 minutes'],
            ['TSM', '-1 hour', '-2 hours'],
          ];
          for (const [symbol, announced, checked] of receipts) {
            if (symbol !== 'TSM') {
              await db.query(
                `insert into public.symbol_directory
                   (symbol, name, exchange, instrument_type, instrument_typespecs, source_version)
                 values ($1, $1, 'NYSE', 'dr', '{}', 'test')`,
                [symbol],
              );
            }
            await db.query(
              `insert into public.financials_symbols (symbol, tradingview_checked_at, priority)
               values ($1, now() + $2::interval, 2)`,
              [symbol, checked],
            );
            const announcedMs = Number(
              (
                await db.query('select extract(epoch from now() + $1::interval) * 1000 as ms', [
                  announced,
                ])
              ).rows[0].ms,
            );
            await writeFinancialsDocument(db, {
              source: 'tradingview',
              entityKey: symbol,
              document: {
                ...aaplTradingViewDocument(),
                ticker: `NYSE:${symbol}`,
                earningsReleaseNextDate: announcedMs,
              },
              asOf: null,
            });
          }
          assert.equal(await enqueueEarningsRefresh(db), 2);
          assert.equal(
            (await symbolState('ASML')).priority,
            1,
            'still announced, checked 40 min ago',
          );
          assert.equal((await symbolState('TSM')).priority, 1, 'first check after the date');
          assert.equal((await symbolState('NVO')).requestedAt, null, 'checked 10 minutes ago');
          assert.equal((await symbolState('SONY')).requestedAt, null, 'announced over 2 days ago');
          assert.equal((await symbolState('TM')).requestedAt, null, 'the document rolled');

          // A pass checks ASML again and TradingView still announces the passed date.
          await db.query(
            `update public.financials_symbols
                set requested_at = null, priority = 2, tradingview_checked_at = now()
              where symbol = 'ASML'`,
          );
          assert.equal(await enqueueEarningsRefresh(db), 0, 'checked moments ago');
          await db.query(
            `update public.financials_symbols
                set tradingview_checked_at = now() - interval '31 minutes'
              where symbol = 'ASML'`,
          );
          assert.equal(await enqueueEarningsRefresh(db), 1, '30 minutes later');
        },
      );

      await t.test(
        'the view trigger requests recently viewed symbols with old documents',
        async () => {
          await reset();
          await db.query(
            `insert into public.financials_symbols (symbol, cik, last_viewed_at, identity_checked_at)
           values ('AAPL', '0000320193', now() - interval '1 day', now()),
                  ('GOOGL', '${ALPHABET_CIK}', now() - interval '2 days', now()),
                  ('MSFT', null, now() - interval '8 days', now()),
                  ('JPM', null, now() - interval '3 days', now()),
                  ('TSM', null, '-infinity', now())`,
          );
          const fresh = aaplTradingViewDocument();
          for (const symbol of ['AAPL', 'GOOGL', 'MSFT', 'JPM']) {
            await writeFinancialsDocument(db, {
              source: 'tradingview',
              entityKey: symbol,
              document: fresh,
              asOf: null,
            });
          }
          await writeFinancialsDocument(db, {
            source: 'sec-statements',
            entityKey: ALPHABET_CIK,
            document: alphabetSecDocument(),
            asOf: '2025-12-31',
          });
          await db.query(
            `update public.financials_documents set checked_at = now() - interval '25 hours'
            where entity_key in ('MSFT', 'JPM', '${ALPHABET_CIK}')`,
          );
          const requested = await enqueueViewedStaleRefresh(db, VIEW_TRIGGER);
          // AAPL: its SEC document was never stored. GOOGL: the shared SEC document is old.
          // JPM: its TradingView document is old. MSFT was last viewed 8 days ago; TSM never.
          assert.equal(requested, 3);
          for (const symbol of ['AAPL', 'GOOGL', 'JPM']) {
            assert.equal((await symbolState(symbol)).priority, 2, symbol);
          }
          assert.equal((await symbolState('MSFT')).requestedAt, null);
          assert.equal((await symbolState('TSM')).requestedAt, null);
        },
      );

      await t.test(
        'the view trigger and prewarm treat a document in another schema version as missing',
        async () => {
          await reset();
          await db.query(
            `insert into public.financials_symbols (symbol, last_viewed_at, identity_checked_at)
             values ('AAPL', now() - interval '1 day', now())`,
          );
          for (const symbol of ['AAPL', 'GOOG']) {
            await writeFinancialsDocument(db, {
              source: 'tradingview',
              entityKey: symbol,
              document: aaplTradingViewDocument(),
              asOf: null,
            });
          }
          const options = VIEW_TRIGGER;
          assert.equal(await enqueueViewedStaleRefresh(db, options), 0, 'fresh and current');
          await db.query('update public.financials_documents set schema_version = $1', [
            FINANCIALS_SCHEMA_VERSION - 1,
          ]);
          assert.equal(await enqueueViewedStaleRefresh(db, options), 1);
          assert.equal((await symbolState('AAPL')).priority, 2);
          // GOOG's history is checked within the day but in the old version: prewarm takes it.
          await db.query('update public.financials_symbols set requested_at = null');
          assert.equal(await enqueuePrewarmRefresh(db, { count: 5, secEnabled: true }), 5);
        },
      );

      await t.test('prewarm requests the largest stocks that have no document', async () => {
        await reset();
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'GOOG',
          document: aaplTradingViewDocument(),
          asOf: null,
        });
        // The five largest by market cap, funds and preferreds excluded, are AAPL, GOOG, GOOGL,
        // MSFT and TSM; GOOG already has a document.
        assert.equal(await enqueuePrewarmRefresh(db, { count: 0, secEnabled: true }), 0, 'off');
        assert.equal(await enqueuePrewarmRefresh(db, { count: 5, secEnabled: true }), 4);
        const rows = await db.query<{ symbol: string; priority: number; never_viewed: boolean }>(
          `select symbol, priority, last_viewed_at = '-infinity' as never_viewed
             from public.financials_symbols order by symbol`,
        );
        assert.deepEqual(
          rows.rows.map((row) => [row.symbol, row.priority, row.never_viewed]),
          [
            ['AAPL', 3, true],
            ['GOOGL', 3, true],
            ['MSFT', 3, true],
            ['TSM', 3, true],
          ],
        );
        assert.equal(
          await enqueuePrewarmRefresh(db, { count: 5, secEnabled: true }),
          0,
          'already requested',
        );
        assert.equal(
          await enqueueViewedStaleRefresh(db, VIEW_TRIGGER),
          0,
          'a prewarmed row is not a viewed row',
        );
        // With the whole directory in range, the fund (SPY) and the preferred (SOJD) stay out.
        await enqueuePrewarmRefresh(db, { count: 100, secEnabled: true });
        const all = await db.query<{ symbol: string }>(
          'select symbol from public.financials_symbols order by symbol',
        );
        assert.deepEqual(
          all.rows.map((row) => row.symbol),
          ['AAOI', 'AAPL', 'BRK.A', 'BRK.B', 'GOOGL', 'JPM', 'MSFT', 'TSM'],
        );
      });

      await t.test(
        'the view trigger and prewarm raise only what a refresh can make fresh',
        async () => {
          await reset();
          // AAPL: SEC document a day old. GOOG: refreshed while SEC was disabled, CIK never looked
          // up. GONE: left the directory. MSFT: listed as something with no financials view.
          await db.query(
            `insert into public.financials_symbols
               (symbol, view_kind, cik, last_viewed_at, identity_checked_at)
             values ('AAPL', 'company', '0000320193', now() - interval '1 day', now()),
                    ('GOOG', 'company', null, now() - interval '1 day', null),
                    ('GONE', 'company', null, now() - interval '1 day', now()),
                    ('MSFT', 'none', null, now() - interval '1 day', now())`,
          );
          for (const symbol of ['AAPL', 'GOOG', 'GONE', 'MSFT']) {
            await writeFinancialsDocument(db, {
              source: 'tradingview',
              entityKey: symbol,
              document: aaplTradingViewDocument(),
              asOf: null,
            });
          }
          await writeFinancialsDocument(db, {
            source: 'sec-statements',
            entityKey: '0000320193',
            document: null,
            asOf: null,
          });
          await db.query(
            `update public.financials_documents set checked_at = now() - interval '25 hours'
              where entity_key in ('0000320193', 'GONE', 'MSFT')`,
          );
          const secDisabled = { ...VIEW_TRIGGER, secEnabled: false };
          // With SEC disabled no pass can refresh the SEC document or look a CIK up, and GONE and
          // MSFT are skipped by every pass: raising any of them would repeat every cycle.
          assert.equal(await enqueueViewedStaleRefresh(db, secDisabled), 0);
          assert.equal(await enqueueViewedStaleRefresh(db, VIEW_TRIGGER), 2);
          for (const symbol of ['AAPL', 'GOOG']) {
            assert.equal((await symbolState(symbol)).priority, 2, symbol);
          }
          for (const symbol of ['GONE', 'MSFT']) {
            assert.equal((await symbolState(symbol)).requestedAt, null, symbol);
          }

          // Prewarm (AAPL, GOOG, GOOGL, MSFT and TSM) takes a company whose CIK was never looked up
          // once SEC is enabled, even though its TradingView document is stored.
          await db.query('update public.financials_symbols set requested_at = null');
          assert.equal(await enqueuePrewarmRefresh(db, { count: 5, secEnabled: false }), 2);
          assert.equal((await symbolState('GOOG')).requestedAt, null);
          await db.query('update public.financials_symbols set requested_at = null');
          assert.equal(await enqueuePrewarmRefresh(db, { count: 5, secEnabled: true }), 3);
          assert.equal((await symbolState('GOOG')).priority, 3);
          assert.equal((await symbolState('AAPL')).requestedAt, null, 'its CIK is known');
        },
      );

      await t.test('the prune keeps a shared SEC document while any class is kept', async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol, cik, last_viewed_at, locked_until)
           values ('GOOG', '${ALPHABET_CIK}', now() - interval '100 days', null),
                  ('GOOGL', '${ALPHABET_CIK}', now() - interval '1 day', null),
                  ('BRK.A', '${BERKSHIRE_CIK}', '-infinity', null),
                  ('BRK.B', '${BERKSHIRE_CIK}', now() - interval '91 days', null),
                  ('AAOI', '0001158114', now() - interval '200 days', now() + interval '5 minutes')`,
        );
        for (const symbol of ['GOOG', 'GOOGL', 'BRK.A', 'BRK.B', 'AAOI']) {
          await writeFinancialsDocument(db, {
            source: 'tradingview',
            entityKey: symbol,
            document: aaplTradingViewDocument(),
            asOf: null,
          });
        }
        for (const cik of [ALPHABET_CIK, BERKSHIRE_CIK]) {
          await writeSecFilerDocument(db, {
            cik,
            latestPeriodicAccession: `${cik}-26-000001`,
            document: { ...alphabetSecDocument(), cik },
            asOf: '2025-12-31',
          });
        }
        const keys = async (table: string, column: string): Promise<string[]> =>
          (
            await db.query<{ key: string }>(
              `select ${column} as key from public.${table} order by 1`,
            )
          ).rows.map((row) => row.key);

        // The 7 largest listings include GOOG, BRK.A and BRK.B, so nothing unviewed goes; the
        // leased AAOI row stays until its lease ends.
        assert.deepEqual(
          await pruneFinancialsEntities(db, { unviewedForMs: 90 * DAY_MS, prewarmCount: 7 }),
          { symbols: 0, documents: 0, filers: 0 },
        );

        // With AAPL alone prewarmed, GOOG goes but Alphabet's SEC document stays for GOOGL, while
        // Berkshire's goes with both of its classes.
        assert.deepEqual(
          await pruneFinancialsEntities(db, { unviewedForMs: 90 * DAY_MS, prewarmCount: 1 }),
          { symbols: 3, documents: 4, filers: 1 },
        );
        assert.deepEqual(await keys('financials_symbols', 'symbol'), ['AAOI', 'GOOGL']);
        assert.deepEqual(await keys('financials_documents', `entity_kind || ':' || entity_key`), [
          `cik:${ALPHABET_CIK}`,
          'symbol:AAOI',
          'symbol:GOOGL',
        ]);
        assert.deepEqual(await keys('financials_filers', 'cik'), [ALPHABET_CIK]);

        // The last Alphabet class unviewed for 90 days: the shared document and filer go too.
        await db.query(
          `update public.financials_symbols set last_viewed_at = now() - interval '91 days',
                  locked_until = null`,
        );
        assert.deepEqual(
          await pruneFinancialsEntities(db, { unviewedForMs: 90 * DAY_MS, prewarmCount: 1 }),
          { symbols: 2, documents: 3, filers: 1 },
        );
        assert.deepEqual(await keys('financials_documents', 'entity_key'), []);
        assert.deepEqual(await keys('financials_filers', 'cik'), []);
      });

      await t.test('an SEC document reads its distinct period ends; others read none', async () => {
        await reset();
        const statements = alphabetSecDocument();
        const quarter = (id: string, end: string) => ({
          ...statements.periods.annual[1],
          id,
          fiscalPeriod: id.endsWith('Q4') ? ('Q4' as const) : ('Q1' as const),
          start: end,
          end,
        });
        // The Q4 end repeats the fiscal year's: read once.
        const withQuarters: SecStatementsDocument = {
          ...statements,
          periods: {
            annual: statements.periods.annual,
            quarterly: [quarter('2025-Q4', '2025-12-31'), quarter('2026-Q1', '2026-03-31')],
          },
          statements: {
            ...statements.statements,
            income: statements.statements.income.map((row) => ({
              ...row,
              quarterly: [null, null],
              quarterlyDerivation: [null, null],
            })),
          },
        };
        await writeFinancialsDocument(db, {
          source: 'sec-statements',
          entityKey: ALPHABET_CIK,
          document: withQuarters,
          asOf: '2026-03-31',
        });
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'GOOGL',
          document: { ...aaplTradingViewDocument(), ticker: 'NASDAQ:GOOGL' },
          asOf: '2025-12-31',
        });
        const stored = await selectFinancialsDocuments(
          db,
          { cik: ALPHABET_CIK, symbol: 'GOOGL' },
          DAY_MS,
        );
        assert.deepEqual(stored.secStatements?.periodEnds, [
          '2024-12-31',
          '2025-12-31',
          '2026-03-31',
        ]);
        assert.equal(stored.tradingview?.periodEnds, null);

        await writeFinancialsDocument(db, {
          source: 'sec-statements',
          entityKey: ALPHABET_CIK,
          document: null,
          asOf: null,
        });
        const empty = await selectFinancialsDocuments(
          db,
          { cik: ALPHABET_CIK, symbol: 'GOOGL' },
          DAY_MS,
        );
        assert.equal(empty.secStatements?.status, 'empty');
        assert.equal(empty.secStatements?.periodEnds, null);
      });

      await t.test('the refresh state reads a ready document content revision only', async () => {
        await reset();
        assert.equal(
          (await selectSecFilerRefreshState(db, ALPHABET_CIK)).documentContentRevision,
          null,
        );
        await writeSecFilerDocument(db, {
          cik: ALPHABET_CIK,
          latestPeriodicAccession: '0001652044-26-000018',
          document: alphabetSecDocument(),
          asOf: '2025-12-31',
        });
        // Written before revision 2: no `contentRevision` key.
        assert.equal(
          (await selectSecFilerRefreshState(db, ALPHABET_CIK)).documentContentRevision,
          1,
        );
        await writeSecFilerDocument(db, {
          cik: ALPHABET_CIK,
          latestPeriodicAccession: '0001652044-26-000018',
          document: { ...alphabetSecDocument(), contentRevision: 2 },
          asOf: '2025-12-31',
        });
        const current = await selectSecFilerRefreshState(db, ALPHABET_CIK);
        assert.equal(current.documentContentRevision, 2);
        assert.equal(current.documentStatus, 'ready');
        await writeSecFilerDocument(db, {
          cik: ALPHABET_CIK,
          latestPeriodicAccession: null,
          document: null,
          asOf: null,
        });
        const empty = await selectSecFilerRefreshState(db, ALPHABET_CIK);
        assert.equal(empty.documentStatus, 'empty');
        assert.equal(empty.documentContentRevision, null);
      });

      /** A 1d key at the New York session open: 13:30Z under EDT, 14:30Z under EST. */
      const dailyKey = (date: string, winter = false) =>
        Date.parse(`${date}T${winter ? '14' : '13'}:30:00Z`);
      const seedCandles = async (
        rows: Array<
          [symbol: string, interval: string, time: number, close: number, source: string]
        >,
      ) => {
        await db.query('truncate public.market_candles');
        for (const [symbol, interval, time, close, source] of rows) {
          await db.query(
            `insert into public.market_candles
               (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
             values ('stocks', $1, $2, $3, $4, $4, $4, $4, 1000, $5)`,
            [symbol, interval, time, close, source],
          );
        }
      };

      await t.test(
        'the prices read: the last bar on or before each end, and the tail',
        async () => {
          // Seeded bars; AAPL 2024-09-27 is its real lake close (227.79).
          await seedCandles([
            ['AAPL', '1d', dailyKey('2020-07-27'), 95.48, 'alpaca_sip'],
            ['AAPL', '1d', dailyKey('2024-07-03'), 221.55, 'alpaca_sip'],
            ['AAPL', '1d', dailyKey('2024-09-26'), 227.52, 'alpaca_sip'],
            ['AAPL', '1d', dailyKey('2024-09-27'), 227.79, 'alpaca_sip'],
            ['AAPL', '1d', dailyKey('2026-10-08'), 340.42, 'yahoo'],
            ['AAPL', '1d', dailyKey('2026-10-09'), 336.64, 'alpaca_sip'],
            // Other intervals and series never answer for the daily AAPL read.
            ['AAPL', '1w', dailyKey('2026-10-05'), 999, 'yahoo'],
            ['BRK-B', '1d', dailyKey('2026-10-08'), 1, 'yahoo'],
            ['BRK.B', '1d', dailyKey('2026-10-08'), 511.05, 'yahoo'],
          ]);
          const rows = await selectFinancialsPrices(db, {
            symbol: 'AAPL',
            ends: [
              // Before the first bar: no entry.
              '2010-01-02',
              // Independence Day 2024, a Thursday: the session before.
              '2024-07-04',
              // AAPL's FY2024 ended on a Saturday: Friday's close.
              '2024-09-28',
              // Today: period probes stop before today's bar.
              '2026-10-09',
            ],
            todayStartMs: Date.UTC(2026, 9, 9),
            tomorrowStartMs: Date.UTC(2026, 9, 10),
          });
          assert.deepEqual(rows.closes, [
            { asOf: '2024-07-04', date: '2024-07-03', close: 221.55 },
            { asOf: '2024-09-28', date: '2024-09-27', close: 227.79 },
            { asOf: '2026-10-09', date: '2026-10-08', close: 340.42 },
          ]);
          assert.deepEqual(rows.latestCandidates, [
            { date: '2026-10-09', close: 336.64, sourceProvider: 'alpaca_sip' },
            { date: '2026-10-08', close: 340.42, sourceProvider: 'yahoo' },
          ]);

          // Latest only, as for a company with no period ends; the dot-form series only.
          const berkshire = await selectFinancialsPrices(db, {
            symbol: 'BRK.B',
            ends: [],
            todayStartMs: Date.UTC(2026, 9, 9),
            tomorrowStartMs: Date.UTC(2026, 9, 10),
          });
          assert.deepEqual(berkshire, {
            closes: [],
            latestCandidates: [{ date: '2026-10-08', close: 511.05, sourceProvider: 'yahoo' }],
          });
          // A winter key keeps its New York date.
          await seedCandles([['KO', '1d', dailyKey('2026-01-02', true), 70.1, 'alpaca_sip']]);
          const winter = await selectFinancialsPrices(db, {
            symbol: 'KO',
            ends: ['2026-01-02'],
            todayStartMs: Date.UTC(2026, 9, 9),
            tomorrowStartMs: Date.UTC(2026, 9, 10),
          });
          assert.deepEqual(winter.closes, [
            { asOf: '2026-01-02', date: '2026-01-02', close: 70.1 },
          ]);
        },
      );

      await t.test(
        'a prices read that runs out of time answers pending and the view still commits',
        async () => {
          await reset();
          await seedCandles([['AAPL', '1d', dailyKey('2026-10-08'), 340.42, 'alpaca_sip']]);
          await writeFinancialsDocument(db, {
            source: 'tradingview',
            entityKey: 'AAPL',
            document: aaplTradingViewDocument(),
            asOf: '2025-12-31',
          });
          // A fixed clock (Friday 2026-10-09, 18:00 New York): the whole 1.5 s budget, every run.
          const fridayEvening = () => Date.UTC(2026, 9, 9, 22);
          // Another session holds the lake table: the read waits until its budget cancels it.
          const blocker = await db.connect();
          try {
            await blocker.query('begin');
            await blocker.query('lock table public.market_candles in access exclusive mode');
            const answer = await answerFinancialsRequest(db, 'AAPL', new AbortController().signal, {
              pricesEnabled: true,
              now: fridayEvening,
            });
            assert.equal(answer.status, 200);
            const body = JSON.parse(answer.body);
            assert.equal(body.sections.prices, 'pending');
            assert.equal(body.prices, null);
          } finally {
            await blocker.query('rollback');
            blocker.release();
          }
          // The view and its priority-0 request were written before the read, and committed.
          const state = await symbolState('AAPL');
          assert.equal(state.priority, 0);
          assert.ok(state.lastViewedAt instanceof Date);

          const settled = await answerFinancialsRequest(db, 'AAPL', new AbortController().signal, {
            pricesEnabled: true,
            now: fridayEvening,
          });
          const body = JSON.parse(settled.body);
          assert.equal(body.sections.prices, 'ready');
          assert.deepEqual(body.prices.closes, []);
          assert.equal(body.prices.latest.close, 340.42);
        },
      );

      await t.test("the four sources keep four slots, with the rules' columns", async () => {
        await reset();
        const scan: TradingViewHistoryDocument = {
          ...aaplTradingViewDocument(),
          earnings: [{ period: '2026-Q3', actual: 1.85, estimate: 1.73, reported: true }],
          scalars: { dividend_amount_recent: 0.27, dividend_ex_date_recent: 1_786_363_140_000 },
        };
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'AAPL',
          document: scan,
          asOf: null,
        });
        await writeFinancialsDocument(db, {
          source: 'tradingview-quote',
          entityKey: 'AAPL',
          document: aaplQuoteDocument(),
          asOf: '2026-07-30',
        });
        await writeFinancialsDocument(db, {
          source: 'yahoo-dividends',
          entityKey: 'AAPL',
          document: aaplYahooDocument(),
          asOf: '2026-08-10',
        });
        await writeFinancialsDocument(db, {
          source: 'sec-statements',
          entityKey: ALPHABET_CIK,
          document: alphabetSecDocument(),
          asOf: '2025-12-31',
        });
        const stored = await selectFinancialsDocuments(
          db,
          { cik: ALPHABET_CIK, symbol: 'AAPL' },
          DAY_MS,
        );
        assert.equal(JSON.parse(stored.tradingview?.documentText ?? '').source, 'tradingview');
        assert.deepEqual(JSON.parse(stored.quote?.documentText ?? ''), aaplQuoteDocument());
        assert.deepEqual(
          JSON.parse(stored.yahooDividends?.documentText ?? ''),
          aaplYahooDocument(),
        );
        assert.equal(JSON.parse(stored.secStatements?.documentText ?? '').source, 'sec-statements');
        const derived = (document: typeof stored.quote) => ({
          contentRevision: document?.contentRevision,
          quoteDividendsGroup: document?.quoteDividendsGroup,
          quoteNewestExDate: document?.quoteNewestExDate,
          scanPaysDividends: document?.scanPaysDividends,
          scanHasQuarterlyEstimates: document?.scanHasQuarterlyEstimates,
          scanRecentExDateMs: document?.scanRecentExDateMs,
          scanLatestReleaseAtMs: document?.scanLatestReleaseAtMs,
        });
        const none = {
          contentRevision: null,
          quoteDividendsGroup: null,
          quoteNewestExDate: null,
          scanPaysDividends: false,
          scanHasQuarterlyEstimates: false,
          scanRecentExDateMs: null,
          scanLatestReleaseAtMs: null,
        };
        assert.deepEqual(derived(stored.quote), {
          ...none,
          contentRevision: 1,
          quoteDividendsGroup: 'ok',
          quoteNewestExDate: '2026-08-10',
        });
        assert.deepEqual(derived(stored.tradingview), {
          ...none,
          scanPaysDividends: true,
          scanHasQuarterlyEstimates: true,
          scanRecentExDateMs: 1_786_363_140_000,
          scanLatestReleaseAtMs: 1_785_443_580_000,
        });
        assert.deepEqual(derived(stored.yahooDividends), none);
        assert.deepEqual(derived(stored.secStatements), none);

        // A quote document written before contentRevision existed reads as revision 1; an empty one
        // reads no revision; one in another schema version reads as missing.
        await db.query(
          `update public.financials_documents set document = document - 'contentRevision'
            where source = 'tradingview-quote'`,
        );
        assert.equal(
          (await selectFinancialsDocuments(db, { cik: null, symbol: 'AAPL' }, DAY_MS)).quote
            ?.contentRevision,
          1,
        );
        await writeFinancialsDocument(db, {
          source: 'tradingview-quote',
          entityKey: 'AAPL',
          document: null,
          asOf: null,
        });
        const empty = (await selectFinancialsDocuments(db, { cik: null, symbol: 'AAPL' }, DAY_MS))
          .quote;
        assert.equal(empty?.status, 'empty');
        assert.deepEqual(derived(empty), none);
        await db.query(
          `update public.financials_documents set schema_version = $1
            where source = 'yahoo-dividends'`,
          [FINANCIALS_SCHEMA_VERSION - 1],
        );
        assert.equal(
          (await selectFinancialsDocuments(db, { cik: null, symbol: 'AAPL' }, DAY_MS))
            .yahooDividends,
          null,
        );
      });

      await t.test("the worker reads each symbol's sources and backoff in one query", async () => {
        await reset();
        await db.query(
          `insert into public.financials_symbols (symbol) values ('AAPL'), ('MSFT'), ('TSM')`,
        );
        await writeFinancialsDocument(db, {
          source: 'tradingview',
          entityKey: 'AAPL',
          document: { ...aaplTradingViewDocument(), scalars: { dividend_amount_upcoming: 0.27 } },
          asOf: null,
        });
        await writeFinancialsDocument(db, {
          source: 'tradingview-quote',
          entityKey: 'AAPL',
          document: aaplQuoteDocument(),
          asOf: '2026-07-30',
        });
        await writeFinancialsDocument(db, {
          source: 'yahoo-dividends',
          entityKey: 'AAPL',
          document: aaplYahooDocument(),
          asOf: '2026-08-10',
        });
        // Yahoo confirmed 23.5 hours ago: stale for the worker (23 h), fresh for a view (24 h).
        await db.query(
          `update public.financials_documents set checked_at = now() - interval '23.5 hours'
            where source = 'yahoo-dividends'`,
        );
        await recordSourceFailures(db, 'yahoo-dividends', new Map([['AAPL', 'yahoo: HTTP 500']]));
        await recordSourceFailures(db, 'tradingview-quote', new Map([['MSFT', 'quote: silent']]));
        const states = await readSourceRefreshStates(db, ['AAPL', 'MSFT', 'TSM', 'AAPL'], {
          quote: DAY_MS,
          yahoo: 23 * HOUR_MS,
        });
        assert.deepEqual([...states.keys()].sort(), ['AAPL', 'MSFT', 'TSM']);
        const apple = states.get('AAPL');
        assert.ok(apple && Math.abs(apple.nowMs - Date.now()) < 60_000, 'the database clock');
        assert.equal(apple.scan?.status, 'ready');
        assert.equal(apple.scan?.scanPaysDividends, true);
        assert.equal(apple.scan?.scanHasQuarterlyEstimates, false);
        assert.equal(apple.scan?.scanLatestReleaseAtMs, 1_785_443_580_000);
        assert.equal(apple.quote?.status, 'ready');
        assert.equal(apple.quote?.stale, false);
        assert.ok(apple.quote?.checkedAt instanceof Date);
        assert.equal(apple.quote?.contentRevision, 1);
        assert.equal(apple.quote?.quoteDividendsGroup, 'ok');
        assert.equal(apple.quote?.quoteNewestExDate, '2026-08-10');
        assert.deepEqual(apple.quoteGroups, aaplQuoteDocument().groups);
        assert.equal(apple.yahoo?.stale, true);
        assert.equal(apple.yahooBackingOff, true);
        assert.equal(apple.quoteBackingOff, false);
        const microsoft = states.get('MSFT');
        assert.deepEqual(
          { scan: microsoft?.scan, quote: microsoft?.quote, yahoo: microsoft?.yahoo },
          { scan: null, quote: null, yahoo: null },
        );
        assert.equal(microsoft?.quoteBackingOff, true);
        // A failure row whose retry time passed no longer backs off.
        await db.query(
          `update public.financials_source_failures set next_attempt_at = now() - interval '1 second'`,
        );
        const later = await readSourceRefreshStates(db, ['AAPL', 'MSFT'], {
          quote: DAY_MS,
          yahoo: DAY_MS,
        });
        assert.equal(later.get('AAPL')?.yahooBackingOff, false);
        assert.equal(later.get('AAPL')?.yahoo?.stale, false, 'fresh for 24 hours');
        assert.equal(later.get('MSFT')?.quoteBackingOff, false);
        assert.equal((await readSourceRefreshStates(db, [], { quote: 1, yahoo: 1 })).size, 0);
      });

      await t.test('a failing source backs off 30 minutes, doubling to a day', async () => {
        await reset();
        await db.query(`insert into public.financials_symbols (symbol) values ('AAPL'), ('KO')`);
        const read = async () =>
          (
            await db.query<{
              source: string;
              attempts: number;
              retry_minutes: number;
              error: string;
            }>(
              `select source, attempts, last_error as error,
                      round(extract(epoch from (next_attempt_at - now())) / 60)::int as retry_minutes
                 from public.financials_source_failures where symbol = 'AAPL' order by source`,
            )
          ).rows;
        const schedule: number[] = [];
        for (let failure = 1; failure <= 8; failure += 1) {
          await recordSourceFailures(
            db,
            'tradingview-quote',
            new Map([['AAPL', `quote: failure ${failure}`]]),
          );
          const [row] = await read();
          assert.equal(row.attempts, failure);
          assert.equal(row.error, `quote: failure ${failure}`);
          schedule.push(row.retry_minutes);
        }
        assert.deepEqual(schedule, [30, 60, 120, 240, 480, 960, 1440, 1440]);
        // Each source keeps its own count.
        await recordSourceFailures(
          db,
          'yahoo-dividends',
          new Map([['AAPL', 'yahoo: x'.repeat(200)]]),
        );
        const rows = await read();
        assert.deepEqual(
          rows.map((row) => [row.source, row.attempts, row.retry_minutes, row.error.length]),
          [
            ['tradingview-quote', 8, 1440, 'quote: failure 8'.length],
            ['yahoo-dividends', 1, 30, 500],
          ],
        );
        // A served symbol's row goes; the other source's stays.
        await clearSourceFailures(db, 'tradingview-quote', ['AAPL', 'KO']);
        assert.deepEqual(
          (await read()).map((row) => row.source),
          ['yahoo-dividends'],
        );
        await recordSourceFailures(db, 'yahoo-dividends', new Map());
        await clearSourceFailures(db, 'yahoo-dividends', []);
        await assert.rejects(
          db.query(
            `insert into public.financials_source_failures
               (symbol, source, attempts, next_attempt_at, last_error)
             values ('KO', 'tradingview', 1, now(), 'x')`,
          ),
          /financials_source_failures_source/,
        );
      });

      await t.test(
        'a pruned symbol takes its failure rows and source documents along',
        async () => {
          await reset();
          await db.query(
            `insert into public.financials_symbols (symbol, last_viewed_at)
           values ('AAOI', now() - interval '100 days'), ('JPM', now())`,
          );
          for (const symbol of ['AAOI', 'JPM']) {
            await writeFinancialsDocument(db, {
              source: 'tradingview-quote',
              entityKey: symbol,
              document: { ...aaplQuoteDocument(), ticker: symbol },
              asOf: null,
            });
            await writeFinancialsDocument(db, {
              source: 'yahoo-dividends',
              entityKey: symbol,
              document: null,
              asOf: null,
            });
            await recordSourceFailures(db, 'tradingview-quote', new Map([[symbol, 'quote: x']]));
          }
          assert.deepEqual(
            await pruneFinancialsEntities(db, { unviewedForMs: 90 * DAY_MS, prewarmCount: 0 }),
            { symbols: 1, documents: 2, filers: 0 },
          );
          const left = await db.query<{ symbol: string }>(
            `select symbol from public.financials_source_failures
           union all select entity_key from public.financials_documents order by 1`,
          );
          assert.deepEqual(
            left.rows.map((row) => row.symbol),
            ['JPM', 'JPM', 'JPM'],
          );
        },
      );

      await t.test('status rows cross between clocks as offsets from now', async () => {
        await reset();
        // The worker's clock is two days behind the database's, as in the refresh suite.
        const workerNow = Date.now() - 2 * DAY_MS;
        const snapshot = (overrides: Partial<SourceStatusSnapshot>): SourceStatusSnapshot => ({
          source: 'tradingview-quote',
          state: 'enabled',
          reason: null,
          pausedUntil: null,
          failures: 0,
          lastSuccessAt: null,
          lastFailureAt: null,
          lastError: null,
          contentRevision: 1,
          ...overrides,
        });
        await writeFinancialsSourceStatus(
          db,
          [
            snapshot({
              state: 'paused',
              reason: 'refused',
              pausedUntil: workerNow + 30 * 60_000,
              failures: 2,
              lastSuccessAt: workerNow - HOUR_MS,
              lastFailureAt: workerNow - 60_000,
              lastError: 'x'.repeat(600),
            }),
            snapshot({ source: 'yahoo-dividends', state: 'disabled' }),
          ],
          workerNow,
        );
        const rows = await db.query<Record<string, unknown>>(
          `select source, state, reason, failures, length(last_error) as error_length,
                  round(extract(epoch from (paused_until - now())) / 60)::int as paused_minutes,
                  round(extract(epoch from (now() - last_success_at)) / 60)::int as success_minutes,
                  round(extract(epoch from (now() - last_failure_at)) / 60)::int as failure_minutes,
                  extract(epoch from (now() - beat_at)) < 5 as beat_now
             from public.financials_source_status order by source`,
        );
        assert.deepEqual(rows.rows, [
          {
            source: 'tradingview-quote',
            state: 'paused',
            reason: 'refused',
            failures: 2,
            error_length: 500,
            paused_minutes: 30,
            success_minutes: 60,
            failure_minutes: 1,
            beat_now: true,
          },
          {
            source: 'yahoo-dividends',
            state: 'disabled',
            reason: null,
            failures: 0,
            error_length: null,
            paused_minutes: null,
            success_minutes: null,
            failure_minutes: null,
            beat_now: true,
          },
        ]);

        // Read back onto another clock: the same offsets.
        const readerNow = 1_000_000_000_000;
        const [quote, yahoo] = await selectFinancialsSourceStatus(db, readerNow);
        assert.equal(quote.source, 'tradingview-quote');
        assert.ok(Math.abs((quote.pausedUntil ?? 0) - (readerNow + 30 * 60_000)) < 5_000);
        assert.ok(Math.abs((quote.lastSuccessAt ?? 0) - (readerNow - HOUR_MS)) < 5_000);
        assert.deepEqual(
          { ...quote, pausedUntil: null, lastSuccessAt: null, lastFailureAt: null },
          snapshot({ state: 'paused', reason: 'refused', failures: 2, lastError: 'x'.repeat(500) }),
        );
        assert.deepEqual(yahoo, snapshot({ source: 'yahoo-dividends', state: 'disabled' }));

        // The endpoint's read: the live pause and this symbol's backoff, on the database clock.
        await db.query(`insert into public.financials_symbols (symbol) values ('AAPL')`);
        await recordSourceFailures(db, 'yahoo-dividends', new Map([['AAPL', 'yahoo: x']]));
        const reading = await selectFinancialsSourceReading(db, 'AAPL');
        assert.ok(Math.abs(reading.nowMs - Date.now()) < 60_000);
        assert.deepEqual(
          { ...reading.quote, ageMs: 0 },
          { state: 'paused', paused: true, contentRevision: 1, ageMs: 0, backingOff: false },
        );
        assert.ok((reading.quote?.ageMs ?? -1) >= 0 && (reading.quote?.ageMs ?? 0) < 5_000);
        assert.equal(reading.yahoo?.backingOff, true);
        assert.equal(reading.yahoo?.paused, false);
        assert.equal((await selectFinancialsSourceReading(db, 'MSFT')).yahoo?.backingOff, false);

        // An expired pause still reads `paused` with `paused: false`: the gate is open again.
        await db.query(
          `update public.financials_source_status set paused_until = now() - interval '1 second'
            where source = 'tradingview-quote'`,
        );
        assert.equal((await selectFinancialsSourceReading(db, 'AAPL')).quote?.paused, false);

        // A paused row without its end is refused.
        await assert.rejects(
          db.query(
            `update public.financials_source_status set paused_until = null
              where source = 'tradingview-quote'`,
          ),
          /financials_source_status_paused/,
        );
        await db.query('truncate public.financials_source_status');
        const nothing = await selectFinancialsSourceReading(db, 'AAPL');
        assert.deepEqual(
          { quote: nothing.quote, yahoo: nothing.yahoo },
          { quote: null, yahoo: null },
        );
        assert.ok(Number.isFinite(nothing.nowMs), 'the clock without a row');
      });

      await t.test('the last hour of runs refills the budgets', async () => {
        await reset();
        const counted = await startFinancialsRun(db);
        await writeFinancialsRunSourceCounts(db, counted.id, {
          quoteSessions: 1,
          quoteSymbols: 9,
          yahooRequests: 2,
        });
        const quiet = await startFinancialsRun(db);
        await db.query(
          `insert into public.financials_runs (started_at, quote_sessions, quote_symbols)
           values (now() - interval '61 minutes', 1, 3), (now() - interval '20 minutes', 1, 4)`,
        );
        const workerNow = 1_000_000_000_000;
        const runs = await selectSourceRunCounts(db, workerNow);
        assert.deepEqual(
          runs.map((run) => [run.quoteSessions, run.quoteSymbols, run.yahooRequests]),
          [
            [1, 4, 0],
            [1, 9, 2],
          ],
        );
        assert.ok(Math.abs(runs[0].startedAtMs - (workerNow - 20 * 60_000)) < 5_000);
        assert.ok(Math.abs(runs[1].startedAtMs - workerNow) < 5_000);
        const defaults = await db.query(
          'select quote_sessions, quote_symbols, yahoo_requests from public.financials_runs where id = $1',
          [quiet.id],
        );
        assert.deepEqual(defaults.rows, [
          { quote_sessions: 0, quote_symbols: 0, yahoo_requests: 0 },
        ]);
      });

      await t.test('directory reads give the view kind and the common share classes', async () => {
        await reset();
        assert.deepEqual(await selectFinancialsListing(db, 'SPY'), {
          symbol: 'SPY',
          exchange: 'AMEX',
          instrumentType: 'fund',
          typespecs: ['etf'],
          viewKind: 'fund',
        });
        assert.equal((await selectFinancialsListing(db, 'TSM'))?.viewKind, 'company');
        assert.equal(await selectFinancialsListing(db, 'NOPE'), null);
        // A fund no directory pass has typed yet (NULL typespecs) is neither a fund nor a company.
        await db.query(
          `insert into public.symbol_directory
             (symbol, name, exchange, instrument_type, source_version)
           values ('NEWF', 'NEWF', 'AMEX', 'fund', 'test')`,
        );
        assert.deepEqual(await selectFinancialsListing(db, 'NEWF'), {
          symbol: 'NEWF',
          exchange: 'AMEX',
          instrumentType: 'fund',
          typespecs: null,
          viewKind: 'untyped',
        });
        assert.deepEqual(
          [
            ...(await selectCommonStockSymbols(db, [
              'BRK.B',
              'BRK.A',
              'SOJD',
              'SPY',
              'TSM',
              'NOPE',
            ])),
          ].sort(),
          ['BRK.A', 'BRK.B', 'TSM'],
        );
        assert.deepEqual(await selectCommonStockSymbols(db, []), new Set());
      });
    } finally {
      if (ownsTables) {
        await db.query(
          `drop table if exists ${FINANCIALS_TABLES.map((name) => `public.${name}`).join(', ')},
             public.symbol_directory, public.symbol_directory_runs,
             public.scanner_fundamentals, public.scanner_fundamentals_runs,
             public.market_candles, public.market_fetch_windows, public.market_ingestion_state`,
        );
      }
      for (const role of createdRoles) await db.query(`drop role if exists ${role}`);
      await db.end();
    }
  },
);
