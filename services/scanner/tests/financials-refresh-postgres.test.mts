import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import pg from 'pg';

import { FINANCIALS_SCHEMA_VERSION } from '../../../packages/scanner-core/src/financials/document.ts';
import { FINANCIALS_HISTORY_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import {
  claimFinancialsRefresh,
  FINANCIALS_MAX_ATTEMPTS,
  recordFinancialsView,
  selectFinancialsHeartbeat,
  selectFinancialsSymbol,
  writeFinancialsHeartbeat,
} from '../src/financials-db.ts';
import {
  refreshFinancialsBatch,
  type FinancialsRefreshContext,
} from '../src/financials-refresh.ts';
import { FinancialsWorker } from '../src/financials-worker.ts';
import { SecEdgarClient } from '../src/sec-edgar.ts';
import { createServer } from '../src/server.ts';
import { TradingViewRequestError } from '../src/tradingview.ts';

/**
 * The financials worker's pass and `GET /financials` against a real database, with SEC and
 * TradingView answered from the committed fixtures (real payloads captured 2026-10-09). Its own
 * database: `node --test` runs files concurrently, and the storage suite owns another one.
 */
const databaseUrl = process.env.SCANNER_FINANCIALS_WORKER_TEST_DATABASE_URL;
const migrationDirectory = new URL('../../../infra/supabase/migrations/', import.meta.url);
const readMigration = (name: string) => readFile(new URL(name, migrationDirectory), 'utf8');
const readFixtureText = (name: string): string =>
  readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8');

/** 2026-10-09 12:00 UTC, 15:00 in Jerusalem: outside the quiet window. */
const NOON_MS = Date.UTC(2026, 9, 9, 12);
const clock = (): number => NOON_MS;
const CONTACT_USER_AGENT = 'ProCharting tests@example.com';

const APPLE_CIK = '0000320193';
const BERKSHIRE_CIK = '0001067983';
const TSMC_CIK = '0001046179';
const APPLIED_OPTO_CIK = '0001158114';
const SEC_BODIES = new Map<string, string>([
  ['https://www.sec.gov/files/company_tickers_exchange.json', 'sec-company-tickers-exchange.json'],
  [`https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`, 'sec-submissions-aapl.json'],
  [`https://data.sec.gov/submissions/CIK${BERKSHIRE_CIK}.json`, 'sec-submissions-brk.json'],
  [`https://data.sec.gov/submissions/CIK${TSMC_CIK}.json`, 'sec-submissions-tsm.json'],
  [`https://data.sec.gov/submissions/CIK${APPLIED_OPTO_CIK}.json`, 'sec-submissions-aaoi.json'],
  [
    `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`,
    'sec-company-facts-aapl.json',
  ],
  [
    `https://data.sec.gov/api/xbrl/companyfacts/CIK${BERKSHIRE_CIK}.json`,
    'sec-company-facts-brk.json',
  ],
  [`https://data.sec.gov/api/xbrl/companyfacts/CIK${TSMC_CIK}.json`, 'sec-company-facts-tsm.json'],
  [
    `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLIED_OPTO_CIK}.json`,
    'sec-company-facts-aaoi.json',
  ],
]);

/**
 * SEC's endpoints served from fixtures; any other URL is a 404, as SEC answers it. A URL can be
 * answered with another fixture (`bodyOverrides`), an inline body (`textOverrides`) or a status.
 */
const createSecStub = () => {
  const requests: string[] = [];
  const statusOverrides = new Map<string, number>();
  const bodyOverrides = new Map<string, string>();
  const textOverrides = new Map<string, string>();
  const fetchStub = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    requests.push(url);
    const status = statusOverrides.get(url);
    if (status !== undefined) return new Response('', { status });
    const fixture = bodyOverrides.get(url) ?? SEC_BODIES.get(url);
    const text = textOverrides.get(url) ?? (fixture ? readFixtureText(fixture) : undefined);
    return text !== undefined
      ? new Response(text, { headers: { 'content-type': 'application/json' } })
      : new Response('', { status: 404 });
  };
  const createClient = (userAgent: string | undefined, now: () => number = clock) =>
    new SecEdgarClient({
      userAgent,
      spacingMs: 0,
      timeoutMs: 5_000,
      fetch: fetchStub as typeof fetch,
      now,
      warn: () => {},
    });
  return { requests, statusOverrides, bodyOverrides, textOverrides, createClient };
};

/**
 * The rows captured on 2026-10-09. The rows added for Phase 3 stay out: here JPM is the company
 * neither source answers.
 */
const PHASE_3_TICKERS = new Set([
  'NASDAQ:NVDA',
  'NYSE:KO',
  'NYSE:JPM',
  'NASDAQ:GOOGL',
  'NASDAQ:MNST',
]);
const tradingViewRows = Object.fromEntries(
  Object.entries(
    (
      JSON.parse(readFixtureText('tradingview-history.json')) as {
        rows: Record<string, Record<string, unknown>>;
      }
    ).rows,
  ).filter(([ticker]) => !PHASE_3_TICKERS.has(ticker)),
);

/**
 * TradingView's scanner: the fixture rows, in `FINANCIALS_HISTORY_COLUMNS` order. `failure` fails
 * the whole request; a `malformed` ticker comes back as a row too short to read.
 */
const createTradingViewStub = () => {
  const requests: string[][] = [];
  const omitted = new Set<string>();
  const malformed = new Set<string>();
  const state: { failure: Error | null } = { failure: null };
  const fetchHistory = async (tickers: string[]): Promise<Map<string, unknown[]>> => {
    requests.push(tickers);
    if (state.failure !== null) throw state.failure;
    return new Map(
      tickers
        .filter((ticker) => tradingViewRows[ticker] !== undefined && !omitted.has(ticker))
        .map((ticker) => [
          ticker,
          malformed.has(ticker)
            ? [null, null, null]
            : FINANCIALS_HISTORY_COLUMNS.map((column) => tradingViewRows[ticker]?.[column]),
        ]),
    );
  };
  return { requests, omitted, malformed, state, fetchHistory };
};

/** Type, typespecs and market cap from TradingView's scanner on 2026-10-09. */
const DIRECTORY_ROWS: Array<[string, string, string, string[], number | null]> = [
  ['AAPL', 'NASDAQ', 'stock', ['common'], 4_875_331_858_712],
  ['GOOGL', 'NASDAQ', 'stock', ['common'], 4_274_355_393_552],
  ['MSFT', 'NASDAQ', 'stock', ['common'], 3_961_416_982_100],
  ['TSM', 'NYSE', 'dr', [], 2_068_271_109_508],
  ['BRK.A', 'NYSE', 'stock', ['common'], 993_820_192_342],
  ['BRK.B', 'NYSE', 'stock', ['common'], 992_771_190_684],
  ['JPM', 'NYSE', 'stock', ['common'], 883_142_554_283],
  ['AAOI', 'NASDAQ', 'stock', ['common'], 9_501_013_780],
  ['SPY', 'AMEX', 'fund', ['etf'], null],
  ['DAL', 'NYSE', 'stock', ['common'], null],
  ['VIX', 'CBOE', 'index', [], null],
];

const FINANCIALS_TABLES = [
  'financials_symbols',
  'financials_filers',
  'financials_documents',
  'financials_runs',
  'financials_worker_heartbeat',
];

const SERVER_OPTIONS = {
  maintainedIntervals: ['1d'],
  fundamentalsStaleMs: 15 * 60_000,
  maxLimit: 500,
  maxRows: 25_000,
  maxInFlight: 2,
  maxBodyBytes: 4_096,
  refineConcurrency: 4,
  refineMaxCandidates: 2_000,
  trendlineMaxSets: 4,
  trendlineSettingsTtlMs: 60_000,
  trendlineSweepRetryMs: 60_000,
  proscriptMaxSets: 8,
  proscriptSettingsTtlMs: 60_000,
  proscriptSweepRetryMs: 60_000,
  trendlineSnapshotMaxBars: 15_100,
  volumeZoneMaxSets: 4,
  volumeZoneSettingsTtlMs: 60_000,
  volumeZoneSweepRetryMs: 60_000,
  symbolDirectoryMaxLimit: 50,
  symbolClassificationMaxSymbols: 50,
};

type Row = Record<string, unknown>;
type StatementRowBody = { id: string; annual: (number | null)[] };

await test(
  'financials worker pass and GET /financials against PostgreSQL',
  { skip: !databaseUrl, timeout: 120_000 },
  async (t) => {
    const db = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    const createdRoles: string[] = [];
    let ownsTables = false;
    const server = createServer(db, { ...SERVER_OPTIONS, healthDb: db });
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
        '044_company_financials.sql',
      ]) {
        await db.query(await readMigration(migration));
      }
      // AAPL's lake closes on the Fridays before its FY2025 and Q3 FY2026 ends (both Saturdays).
      for (const [time, close] of [
        [Date.parse('2025-09-26T13:30:00Z'), 255.46],
        [Date.parse('2026-06-26T13:30:00Z'), 283.78],
      ]) {
        await db.query(
          `insert into public.market_candles
             (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
           values ('stocks', 'AAPL', '1d', $1, $2, $2, $2, $2, 1000, 'alpaca_sip')`,
          [time, close],
        );
      }
      for (const [symbol, exchange, type, typespecs, marketCap] of DIRECTORY_ROWS) {
        await db.query(
          `insert into public.symbol_directory
             (symbol, name, exchange, instrument_type, instrument_typespecs, market_cap,
              source_version)
           values ($1, $1, $2, $3, $4, $5, 'test')`,
          [symbol, exchange, type, typespecs, marketCap],
        );
      }
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const getFinancials = async (symbol: string) => {
        const response = await fetch(`${base}/financials?symbol=${encodeURIComponent(symbol)}`);
        const text = await response.text();
        return { response, text, body: JSON.parse(text) as Record<string, any> };
      };
      const symbolRow = async (symbol: string): Promise<Row> => {
        const result = await db.query(
          `select *, extract(epoch from (next_attempt_at - now()))::float8 as retry_in_seconds
             from public.financials_symbols where symbol = $1`,
          [symbol],
        );
        assert.ok(result.rows[0], `${symbol} is registered`);
        return result.rows[0] as Row;
      };
      const documentRow = async (source: string, entityKey: string): Promise<Row | undefined> =>
        (
          await db.query(
            `select status, content_hash, fetched_at, checked_at, as_of::text as as_of
               from public.financials_documents where source = $1 and entity_key = $2`,
            [source, entityKey],
          )
        ).rows[0] as Row | undefined;
      const filerAccession = async (cik: string): Promise<unknown> =>
        (
          await db.query(
            'select latest_periodic_accession from public.financials_filers where cik = $1',
            [cik],
          )
        ).rows[0]?.latest_periodic_accession;
      const requestRefresh = async (symbol: string, exchange: string): Promise<void> => {
        await recordFinancialsView(db, { symbol, exchange, viewKind: 'company', request: true });
      };
      /** Nothing queued and nothing backing off, so a pass claims only what a subtest raises. */
      const clearRequests = async (): Promise<void> => {
        await db.query(
          `update public.financials_symbols
              set requested_at = null, attempts = 0, next_attempt_at = null, last_error = null`,
        );
      };
      /** Moves every backoff forward as if `interval` passed on the database clock. */
      const passTime = async (interval: string): Promise<void> => {
        await db.query(
          `update public.financials_symbols set next_attempt_at = next_attempt_at - $1::interval
            where next_attempt_at is not null`,
          [interval],
        );
      };

      const sec = createSecStub();
      // One client across passes, as in the worker: it keeps the ticker map for a day.
      const secClient = sec.createClient(CONTACT_USER_AGENT);
      const tradingView = createTradingViewStub();
      const runPass = async (overrides: Partial<FinancialsRefreshContext> = {}) => {
        const claims = await claimFinancialsRefresh(db, {
          limit: 10,
          leaseMs: 10 * 60_000,
          minPriority: 0,
          maxPriority: 3,
        });
        const summary = await refreshFinancialsBatch(
          {
            db,
            sec: secClient,
            fetchHistory: tradingView.fetchHistory,
            signal: new AbortController().signal,
            now: clock,
            beat: async () => {},
            ...overrides,
          },
          claims,
        );
        return { claims, summary };
      };

      await t.test('a malformed or unlisted symbol is answered without a write', async () => {
        for (const symbol of ['aapl', 'BRK-B', 'STOCK:AAPL', '']) {
          const { response, body } = await getFinancials(symbol);
          assert.equal(response.status, 400, symbol);
          assert.match(String(body.error), /directory symbol/);
        }
        assert.equal((await fetch(`${base}/financials`)).status, 400);

        const unlisted = await getFinancials('ZZZZ');
        assert.equal(unlisted.response.status, 200);
        assert.deepEqual(unlisted.body, {
          status: 'unavailable',
          symbol: 'ZZZZ',
          reason: 'not-listed',
        });
        const index = await getFinancials('VIX');
        assert.deepEqual(index.body, {
          status: 'unavailable',
          symbol: 'VIX',
          reason: 'unsupported-instrument',
        });
        const registered = await db.query('select symbol from public.financials_symbols');
        assert.equal(registered.rowCount, 0);
      });

      await t.test('with no worker heartbeat a new symbol is 503 and is still queued', async () => {
        const { response, body } = await getFinancials('AAPL');
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('retry-after'), '30');
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.match(String(body.error), /not being refreshed/);
        const row = await symbolRow('AAPL');
        assert.equal(row.priority, 0);
        assert.ok(row.requested_at instanceof Date, 'the view waits in the queue for the worker');
      });

      await t.test('a live worker answers 202 until the pass stores the documents', async () => {
        await writeFinancialsHeartbeat(db, 'idle');
        for (const symbol of ['AAPL', 'BRK.B', 'BRK.A', 'TSM', 'SPY', 'AAOI', 'JPM']) {
          const { response, body } = await getFinancials(symbol);
          assert.equal(response.status, 202, symbol);
          assert.equal(response.headers.get('retry-after'), '2');
          assert.deepEqual(body, {
            status: 'pending',
            symbol,
            sections: {
              // A fund never waits for SEC statements.
              statements: symbol === 'SPY' ? 'unavailable' : 'pending',
              tradingview: 'pending',
            },
            retryAfterMs: 2_000,
          });
        }
      });

      await t.test('one pass stores SEC statements per filer and history per symbol', async () => {
        const { claims, summary } = await runPass();
        assert.deepEqual(
          claims.map((claim) => claim.symbol),
          ['AAPL', 'BRK.B', 'BRK.A', 'TSM', 'SPY', 'AAOI', 'JPM'],
        );
        assert.deepEqual(summary, {
          completed: 7,
          failed: 0,
          postponed: 0,
          tradingviewRequests: 1,
          tradingviewPause: null,
          firstError: null,
        });
        assert.deepEqual(tradingView.requests, [
          [
            'NASDAQ:AAPL',
            'NYSE:BRK.B',
            'NYSE:BRK.A',
            'NYSE:TSM',
            'AMEX:SPY',
            'NASDAQ:AAOI',
            'NYSE:JPM',
          ],
        ]);
        // One submissions request per filer and companyfacts only for a new filing. BRK.A and
        // BRK.B share one; SPY is a fund and asks SEC nothing; JPM's CIK has no fixture (a 404).
        assert.deepEqual(sec.requests, [
          'https://www.sec.gov/files/company_tickers_exchange.json',
          `https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`,
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`,
          `https://data.sec.gov/submissions/CIK${BERKSHIRE_CIK}.json`,
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${BERKSHIRE_CIK}.json`,
          `https://data.sec.gov/submissions/CIK${TSMC_CIK}.json`,
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${TSMC_CIK}.json`,
          `https://data.sec.gov/submissions/CIK${APPLIED_OPTO_CIK}.json`,
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLIED_OPTO_CIK}.json`,
          'https://data.sec.gov/submissions/CIK0000019617.json',
        ]);

        const identities = await db.query(
          `select symbol, view_kind, cik, multi_class_issuer,
                  identity_checked_at is not null as identity_checked,
                  tradingview_checked_at is not null as tradingview_checked,
                  requested_at, locked_until, attempts
             from public.financials_symbols order by symbol`,
        );
        assert.deepEqual(
          identities.rows.map((row: Row) => [
            row.symbol,
            row.view_kind,
            row.cik,
            row.multi_class_issuer,
            row.identity_checked,
            row.tradingview_checked,
            row.requested_at,
            row.locked_until,
            row.attempts,
          ]),
          [
            ['AAOI', 'company', APPLIED_OPTO_CIK, false, true, true, null, null, 0],
            ['AAPL', 'company', APPLE_CIK, false, true, true, null, null, 0],
            ['BRK.A', 'company', BERKSHIRE_CIK, true, true, true, null, null, 0],
            ['BRK.B', 'company', BERKSHIRE_CIK, true, true, true, null, null, 0],
            ['JPM', 'company', '0000019617', false, true, true, null, null, 0],
            // A fund's view never reads SEC statements, so it gets no CIK.
            ['SPY', 'fund', null, false, true, true, null, null, 0],
            ['TSM', 'company', TSMC_CIK, false, true, true, null, null, 0],
          ],
        );
        // The accession each document was built after (the newest 10-Q in the submissions).
        assert.equal(await filerAccession(APPLE_CIK), '0000320193-26-000020');
        assert.equal(await filerAccession(BERKSHIRE_CIK), '0001193125-26-341032');
        assert.equal(await filerAccession(APPLIED_OPTO_CIK), '0001437749-26-026278');
        assert.equal(await filerAccession(TSMC_CIK), null, 'a 20-F filer has no 10-K/10-Q');

        const documents = await db.query(
          `select source, entity_key, status, as_of::text as as_of from public.financials_documents
            order by source, entity_key`,
        );
        assert.deepEqual(
          documents.rows.map((row: Row) => [row.source, row.entity_key, row.status, row.as_of]),
          [
            ['sec-statements', '0000019617', 'empty', null],
            ['sec-statements', APPLE_CIK, 'ready', '2026-06-27'],
            ['sec-statements', TSMC_CIK, 'empty', null],
            ['sec-statements', BERKSHIRE_CIK, 'ready', '2026-06-30'],
            ['sec-statements', APPLIED_OPTO_CIK, 'ready', '2026-06-30'],
            ['tradingview', 'AAOI', 'ready', '2026-06-30'],
            ['tradingview', 'AAPL', 'ready', '2026-06-30'],
            ['tradingview', 'BRK.A', 'empty', null],
            ['tradingview', 'BRK.B', 'ready', '2026-06-30'],
            ['tradingview', 'JPM', 'empty', null],
            ['tradingview', 'SPY', 'empty', null],
            ['tradingview', 'TSM', 'ready', '2026-06-30'],
          ],
        );
      });

      await t.test('GET /financials splices the stored documents into its answer', async () => {
        const apple = await getFinancials('AAPL');
        assert.equal(apple.response.status, 200);
        assert.equal(apple.response.headers.get('cache-control'), 'private, no-store');
        assert.equal(apple.response.headers.get('content-type'), 'application/json; charset=utf-8');
        const { statements, tradingview, prices, ...envelope } = apple.body;
        assert.deepEqual(envelope, {
          status: 'ready',
          symbol: 'AAPL',
          ticker: 'NASDAQ:AAPL',
          viewKind: 'company',
          cik: APPLE_CIK,
          multiClassIssuer: false,
          statementSource: 'sec',
          sections: { statements: 'ready', tradingview: 'ready', prices: 'ready' },
          refreshing: false,
        });
        // Closes at the SEC document's period ends: none before the first bar, Friday's close for a
        // Saturday end, the newest bar as the settled close.
        assert.equal(prices.symbol, 'AAPL');
        const closeAt = (asOf: string) =>
          (prices.closes as Array<{ asOf: string }>).find((entry) => entry.asOf === asOf);
        assert.deepEqual(closeAt('2025-09-27'), {
          asOf: '2025-09-27',
          date: '2025-09-26',
          close: 255.46,
        });
        assert.deepEqual(closeAt('2026-06-27'), {
          asOf: '2026-06-27',
          date: '2026-06-26',
          close: 283.78,
        });
        assert.equal(closeAt('2024-09-28'), undefined);
        assert.deepEqual(prices.latest, { date: '2026-06-26', close: 283.78 });
        const appleRevenue = (statements.statements.income as StatementRowBody[]).find(
          (row) => row.id === 'total-revenue',
        );
        assert.equal(statements.periods.annual.at(-1).id, 'FY2025');
        assert.equal(appleRevenue?.annual.at(-1), 416_161_000_000);
        assert.equal(statements.periods.quarterly.at(-1).id, '2026-Q3');
        assert.equal(tradingview.ticker, 'NASDAQ:AAPL');
        assert.equal(tradingview.annualPeriods.at(-1), 2025);
        assert.equal(tradingview.annual['total-revenue'].at(-1), 416_161_000_000);

        // AAOI's FY2025 10-K: revenue 455,715,000 and a net loss of 38,228,000.
        const aaoi = (await getFinancials('AAOI')).body;
        const aaoiIncome = aaoi.statements.statements.income as StatementRowBody[];
        assert.equal(aaoi.statementSource, 'sec');
        assert.equal(
          aaoiIncome.find((row) => row.id === 'total-revenue')?.annual.at(-1),
          455_715_000,
        );
        assert.equal(aaoiIncome.find((row) => row.id === 'net-income')?.annual.at(-1), -38_228_000);

        // BRK.A and BRK.B: one filer, one SEC document, and per-share rows SEC does not have.
        const berkshireB = (await getFinancials('BRK.B')).body;
        const berkshireA = (await getFinancials('BRK.A')).body;
        assert.equal(berkshireB.multiClassIssuer, true);
        assert.equal(berkshireA.multiClassIssuer, true);
        assert.equal(berkshireB.ticker, 'NYSE:BRK.B');
        assert.deepEqual(berkshireA.statements, berkshireB.statements);
        assert.equal(berkshireB.statements.cik, BERKSHIRE_CIK);
        const berkshireEps = (berkshireB.statements.statements.income as StatementRowBody[]).find(
          (row) => row.id === 'earnings-per-share-diluted',
        );
        assert.ok(berkshireEps?.annual.every((value) => value === null));
        assert.equal(berkshireB.tradingview.ticker, 'NYSE:BRK.B');
        assert.equal(berkshireA.tradingview, null, 'TradingView answered nothing for NYSE:BRK.A');
        assert.deepEqual(berkshireA.sections, {
          statements: 'ready',
          tradingview: 'unavailable',
          prices: 'ready',
        });

        // TSM files a 20-F: the Statements tab reads TradingView.
        const tsmc = (await getFinancials('TSM')).body;
        assert.equal(tsmc.statementSource, 'tradingview');
        assert.equal(tsmc.statements, null);
        assert.deepEqual(tsmc.sections, {
          statements: 'unavailable',
          tradingview: 'ready',
          prices: 'ready',
        });
        // No SEC periods: the TradingView document's period ends; the lake has no TSM bars here.
        assert.deepEqual(tsmc.prices, { symbol: 'TSM', closes: [], latest: null });
        assert.equal(tsmc.tradingview.ticker, 'NYSE:TSM');

        // An ETF opens the fund view even though neither source has statements for it.
        const { response: spyResponse, body: spy } = await getFinancials('SPY');
        assert.equal(spyResponse.status, 200);
        assert.deepEqual(spy, {
          status: 'ready',
          symbol: 'SPY',
          ticker: 'AMEX:SPY',
          viewKind: 'fund',
          cik: null,
          multiClassIssuer: false,
          statementSource: null,
          sections: {
            statements: 'unavailable',
            tradingview: 'unavailable',
            prices: 'unavailable',
          },
          refreshing: false,
          statements: null,
          tradingview: null,
          prices: null,
        });

        const { response: jpmResponse, body: jpm } = await getFinancials('JPM');
        assert.equal(jpmResponse.status, 200);
        assert.deepEqual(jpm, { status: 'unavailable', symbol: 'JPM', reason: 'no-data' });
      });

      await t.test('a polling client writes nothing until the view stamp is due', async () => {
        const before = await symbolRow('AAPL');
        await getFinancials('AAPL');
        await getFinancials('AAPL');
        const after = await symbolRow('AAPL');
        assert.deepEqual(after.last_viewed_at, before.last_viewed_at);
        assert.equal(after.requested_at, null);
      });

      await t.test(
        'an unchanged filer costs one submissions request and rewrites nothing',
        async () => {
          const secBefore = await documentRow('sec-statements', APPLE_CIK);
          const historyBefore = await documentRow('tradingview', 'AAPL');
          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          const { summary } = await runPass();
          assert.equal(summary.completed, 1);
          assert.deepEqual(sec.requests, [`https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`]);
          const secAfter = await documentRow('sec-statements', APPLE_CIK);
          const historyAfter = await documentRow('tradingview', 'AAPL');
          assert.deepEqual(secAfter?.fetched_at, secBefore?.fetched_at);
          assert.ok((secAfter?.checked_at as Date) > (secBefore?.checked_at as Date));
          assert.equal(historyAfter?.content_hash, historyBefore?.content_hash);
          assert.deepEqual(historyAfter?.fetched_at, historyBefore?.fetched_at);
          assert.ok((historyAfter?.checked_at as Date) > (historyBefore?.checked_at as Date));
        },
      );

      await t.test('TradingView leaving a ticker out keeps the stored history', async () => {
        const before = await documentRow('tradingview', 'AAPL');
        tradingView.omitted.add('NASDAQ:AAPL');
        await requestRefresh('AAPL', 'NASDAQ');
        const { summary } = await runPass();
        tradingView.omitted.clear();
        assert.equal(summary.completed, 1);
        const after = await documentRow('tradingview', 'AAPL');
        assert.equal(after?.status, 'ready');
        assert.equal(after?.content_hash, before?.content_hash);
        assert.ok((after?.checked_at as Date) > (before?.checked_at as Date));
      });

      await t.test('a filer row without its document downloads companyfacts again', async () => {
        await db.query(
          "delete from public.financials_documents where source = 'sec-statements' and entity_key = $1",
          [APPLE_CIK],
        );
        await requestRefresh('AAPL', 'NASDAQ');
        sec.requests.length = 0;
        await runPass();
        assert.deepEqual(sec.requests, [
          `https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`,
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`,
        ]);
        assert.equal((await documentRow('sec-statements', APPLE_CIK))?.status, 'ready');
      });

      await t.test(
        'a ready document below the content revision downloads companyfacts once, then is current',
        async () => {
          const submissions = `https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`;
          const companyFacts = `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`;
          const readRevision = async () =>
            (
              await db.query(
                `select document ->> 'contentRevision' as revision,
                        document ? 'supplementaryRows' as has_rows
                   from public.financials_documents
                  where source = 'sec-statements' and entity_key = $1`,
                [APPLE_CIK],
              )
            ).rows[0] as { revision: string | null; has_rows: boolean };
          assert.deepEqual(await readRevision(), { revision: '3', has_rows: true });
          // A document written by the revision 2 release, with the filer's accession current: the
          // state of every ready document on the revision 3 deploy.
          await db.query(
            `update public.financials_documents
                set document = jsonb_set(document, '{contentRevision}', '2'),
                    content_hash = repeat('0', 64)
              where source = 'sec-statements' and entity_key = $1`,
            [APPLE_CIK],
          );
          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          await runPass();
          assert.deepEqual(sec.requests, [submissions, companyFacts]);
          assert.deepEqual(await readRevision(), { revision: '3', has_rows: true });

          // A document written before revision 2 (its own text, so its own hash).
          const downgrade = `update public.financials_documents
                set document = document - 'contentRevision' - 'supplementaryRows',
                    content_hash = repeat('0', 64)
              where source = 'sec-statements' and entity_key = $1`;
          await db.query(downgrade, [APPLE_CIK]);
          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          await runPass();
          assert.deepEqual(sec.requests, [submissions, companyFacts]);
          assert.deepEqual(await readRevision(), { revision: '3', has_rows: true });

          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          await runPass();
          assert.deepEqual(sec.requests, [submissions], 'up to date: no second download');

          // companyfacts that now give nothing keep the stored ready document, still revision 1.
          await db.query(downgrade, [APPLE_CIK]);
          sec.textOverrides.set(companyFacts, '{"cik": 320193, "facts": {}}');
          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          await runPass();
          sec.textOverrides.clear();
          assert.deepEqual(sec.requests, [submissions, companyFacts]);
          assert.equal((await documentRow('sec-statements', APPLE_CIK))?.status, 'ready');
          assert.deepEqual(await readRevision(), { revision: null, has_rows: false });
          // Restore the current document for the tests after this one.
          await requestRefresh('AAPL', 'NASDAQ');
          await runPass();
          assert.deepEqual(await readRevision(), { revision: '3', has_rows: true });
        },
      );

      await t.test('an empty SEC document is never downloaded again for the revision', async () => {
        // TSM files 20-Fs: its companyfacts gave no statements, stored as `empty`.
        assert.equal((await documentRow('sec-statements', TSMC_CIK))?.status, 'empty');
        await requestRefresh('TSM', 'NYSE');
        sec.requests.length = 0;
        await runPass();
        assert.deepEqual(sec.requests, [`https://data.sec.gov/submissions/CIK${TSMC_CIK}.json`]);
      });

      await t.test(
        'an open SEC circuit hands the claim back without counting an attempt',
        async () => {
          const submissions = `https://data.sec.gov/submissions/CIK${APPLIED_OPTO_CIK}.json`;
          sec.statusOverrides.set(submissions, 403);
          await requestRefresh('AAOI', 'NASDAQ');
          const historyBefore = await documentRow('tradingview', 'AAOI');
          // Its own client: the circuit stays open on the fixed clock.
          const { summary } = await runPass({ sec: sec.createClient(CONTACT_USER_AGENT) });
          sec.statusOverrides.clear();
          assert.deepEqual(
            { completed: summary.completed, failed: summary.failed, postponed: summary.postponed },
            { completed: 0, failed: 0, postponed: 1 },
          );
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.last_error, null);
          assert.ok(row.requested_at instanceof Date, 'the request stays queued');
          assert.equal(row.locked_until, null);
          const retryIn = Number(row.retry_in_seconds);
          assert.ok(retryIn > 14 * 60 && retryIn <= 15 * 60, `retry in ${retryIn}s`);
          // TradingView was refreshed anyway.
          const historyAfter = await documentRow('tradingview', 'AAOI');
          assert.ok((historyAfter?.checked_at as Date) > (historyBefore?.checked_at as Date));
          await db.query(
            "update public.financials_symbols set next_attempt_at = null, requested_at = null where symbol = 'AAOI'",
          );
        },
      );

      await t.test(
        'an SEC error counts an attempt and the view reports the section failed',
        async () => {
          const pending = await getFinancials('MSFT');
          assert.equal(pending.response.status, 202);
          sec.statusOverrides.set('https://data.sec.gov/submissions/CIK0000789019.json', 500);
          // Its own client: the 500 opens the circuit, and this suite's clock never moves.
          const { summary } = await runPass({ sec: sec.createClient(CONTACT_USER_AGENT) });
          sec.statusOverrides.clear();
          assert.equal(summary.failed, 1);
          assert.equal(summary.firstError, 'SEC: SEC returned HTTP 500.');
          const row = await symbolRow('MSFT');
          assert.equal(row.attempts, 1);
          assert.equal(row.last_error, 'SEC: SEC returned HTTP 500.');
          assert.ok(row.requested_at instanceof Date);
          assert.equal(row.cik, '0000789019');

          const { response, body } = await getFinancials('MSFT');
          assert.equal(response.status, 202);
          // TradingView answered nothing for NASDAQ:MSFT in the fixture; SEC backs off 2 minutes.
          assert.deepEqual(body.sections, { statements: 'failed', tradingview: 'unavailable' });
          assert.ok(body.retryAfterMs > 100_000 && body.retryAfterMs <= 120_000, body.retryAfterMs);
          assert.equal(
            response.headers.get('retry-after'),
            String(Math.ceil(body.retryAfterMs / 1_000)),
          );
        },
      );

      await t.test('with SEC disabled a pass completes on TradingView alone', async () => {
        await writeFinancialsHeartbeat(db, 'sec-disabled');
        assert.equal((await getFinancials('DAL')).response.status, 202);
        sec.requests.length = 0;
        const { summary } = await runPass({ sec: sec.createClient(undefined) });
        assert.equal(summary.completed, 1);
        assert.deepEqual(sec.requests, [], 'no request reaches SEC');
        const row = await symbolRow('DAL');
        assert.equal(row.identity_checked_at, null, 'no CIK lookup ran, so none is recorded');
        assert.equal(row.cik, null);
        const { response, body } = await getFinancials('DAL');
        assert.equal(response.status, 200);
        assert.equal(body.statementSource, 'tradingview');
        assert.deepEqual(body.sections, {
          statements: 'unavailable',
          tradingview: 'ready',
          prices: 'ready',
        });
        assert.equal(body.refreshing, false);
        assert.equal(body.tradingview.annual['total-revenue'].at(-1), 63_364_000_000);
        assert.equal((await symbolRow('DAL')).requested_at, null, 'nothing waits for SEC');
        await writeFinancialsHeartbeat(db, 'idle');
      });

      await t.test(
        'a company refreshed while SEC was disabled looks its CIK up once SEC is enabled',
        async () => {
          await writeFinancialsHeartbeat(db, 'idle');
          const { response, body } = await getFinancials('DAL');
          assert.equal(response.status, 200);
          assert.deepEqual(body.sections, {
            statements: 'pending',
            tradingview: 'ready',
            prices: 'ready',
          });
          assert.equal(body.refreshing, true);
          const requested = await symbolRow('DAL');
          assert.equal(requested.priority, 0);
          assert.ok(requested.requested_at instanceof Date, 'the view asks for the lookup');

          await runPass();
          const resolved = await symbolRow('DAL');
          assert.ok(resolved.identity_checked_at instanceof Date);
          assert.equal(resolved.cik, null, 'DAL is not in the ticker map fixture');
          const settled = await getFinancials('DAL');
          assert.deepEqual(settled.body.sections, {
            statements: 'unavailable',
            tradingview: 'ready',
            prices: 'ready',
          });
          assert.equal(settled.body.refreshing, false);
        },
      );

      await t.test(
        'a filing companyfacts does not carry yet is read again on the next refresh',
        async () => {
          await clearRequests();
          const submissionsUrl = `https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`;
          const companyFactsUrl = `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`;
          const storedAccession = '0000320193-26-000020';
          const newAccession = '0000320193-26-000099';
          /** AAPL's submissions with one newer periodic filing on top. */
          const submissionsWith = (accession: string, form: string, filed: string): string => {
            const submissions = JSON.parse(readFixtureText('sec-submissions-aapl.json'));
            const recent = submissions.filings.recent;
            recent.accessionNumber.unshift(accession);
            recent.form.unshift(form);
            recent.filingDate.unshift(filed);
            recent.reportDate.unshift('2026-09-26');
            return JSON.stringify(submissions);
          };
          try {
            // SEC lists the 10-K the day it is filed; companyfacts has not processed it yet.
            sec.textOverrides.set(
              submissionsUrl,
              submissionsWith(newAccession, '10-K', '2026-10-09'),
            );
            for (const refresh of ['on the filing day', 'on the next refresh']) {
              await requestRefresh('AAPL', 'NASDAQ');
              sec.requests.length = 0;
              await runPass();
              assert.deepEqual(sec.requests, [submissionsUrl, companyFactsUrl], refresh);
              assert.equal(await filerAccession(APPLE_CIK), storedAccession, refresh);
            }

            // companyfacts catches up: the newest quarter now cites the new filing.
            sec.textOverrides.set(
              companyFactsUrl,
              readFixtureText('sec-company-facts-aapl.json').replaceAll(
                storedAccession,
                newAccession,
              ),
            );
            await requestRefresh('AAPL', 'NASDAQ');
            await runPass();
            assert.equal(await filerAccession(APPLE_CIK), newAccession);
            await requestRefresh('AAPL', 'NASDAQ');
            sec.requests.length = 0;
            await runPass();
            assert.deepEqual(sec.requests, [submissionsUrl], 'read once it is cited');

            // A filing that never reaches the statements (a 10-K/A adding Part III) is taken as
            // read once it is a week old, so it does not cost a download on every refresh.
            sec.textOverrides.delete(companyFactsUrl);
            sec.textOverrides.set(
              submissionsUrl,
              submissionsWith('0000320193-26-000098', '10-K/A', '2026-10-01'),
            );
            await requestRefresh('AAPL', 'NASDAQ');
            await runPass();
            assert.equal(await filerAccession(APPLE_CIK), '0000320193-26-000098');
          } finally {
            sec.textOverrides.clear();
          }
          // Back to the fixtures for the subtests that follow.
          await requestRefresh('AAPL', 'NASDAQ');
          await runPass();
          assert.equal(await filerAccession(APPLE_CIK), storedAccession);
        },
      );

      await t.test(
        'a TradingView outage hands every claim back without counting attempts',
        async () => {
          await clearRequests();
          await requestRefresh('AAPL', 'NASDAQ');
          await requestRefresh('TSM', 'NYSE');
          const statementsBefore = await documentRow('sec-statements', APPLE_CIK);
          const failure = 'The financials history provider returned HTTP 502.';
          tradingView.state.failure = new TradingViewRequestError(failure, 502, null);
          try {
            // Five failed passes used to be five attempts, and both symbols gave up for a day.
            for (let pass = 1; pass <= 5; pass += 1) {
              const { claims, summary } = await runPass();
              assert.deepEqual(
                claims.map((claim) => claim.symbol),
                ['AAPL', 'TSM'],
                `pass ${pass}`,
              );
              assert.deepEqual(
                { failed: summary.failed, postponed: summary.postponed },
                { failed: 0, postponed: 2 },
              );
              assert.deepEqual(summary.tradingviewPause, {
                delayMs: 120_000,
                error: `TradingView: ${failure}`,
              });
              for (const symbol of ['AAPL', 'TSM']) {
                const row = await symbolRow(symbol);
                assert.equal(row.attempts, 0, symbol);
                assert.equal(row.last_error, null, symbol);
                assert.ok(row.requested_at instanceof Date, symbol);
                const retryIn = Number(row.retry_in_seconds);
                assert.ok(retryIn > 115 && retryIn <= 120, `${symbol} retries in ${retryIn}s`);
              }
              await passTime('2 minutes');
            }
            // SEC statements do not wait for TradingView.
            const statementsAfter = await documentRow('sec-statements', APPLE_CIK);
            assert.ok(
              (statementsAfter?.checked_at as Date) > (statementsBefore?.checked_at as Date),
            );

            // A refusal's Retry-After sets the pause.
            tradingView.state.failure = new TradingViewRequestError('refused', 429, '30');
            const { summary } = await runPass();
            assert.equal(summary.tradingviewPause?.delayMs, 30_000);
            assert.ok(Number((await symbolRow('AAPL')).retry_in_seconds) <= 30);
          } finally {
            tradingView.state.failure = null;
          }
          await passTime('2 minutes');
          const { summary } = await runPass();
          assert.equal(summary.completed, 2);
          assert.equal(summary.tradingviewPause, null);
          for (const symbol of ['AAPL', 'TSM']) {
            const row = await symbolRow(symbol);
            assert.equal(row.requested_at, null, symbol);
            assert.equal(row.attempts, 0, symbol);
          }
        },
      );

      await t.test('a TradingView row that cannot be read fails its own symbol only', async () => {
        await clearRequests();
        await requestRefresh('AAPL', 'NASDAQ');
        await requestRefresh('AAOI', 'NASDAQ');
        tradingView.malformed.add('NASDAQ:AAPL');
        try {
          const { summary } = await runPass();
          assert.deepEqual(
            { completed: summary.completed, failed: summary.failed },
            { completed: 1, failed: 1 },
          );
          assert.equal(summary.tradingviewPause, null);
          assert.match(String(summary.firstError), /TradingView values for NASDAQ:AAPL, got 3/);
        } finally {
          tradingView.malformed.clear();
        }
        assert.equal((await symbolRow('AAOI')).requested_at, null, 'AAOI was refreshed');
        const apple = await symbolRow('AAPL');
        assert.equal(apple.attempts, 1);
        assert.match(String(apple.last_error), /NASDAQ:AAPL/);
        await clearRequests();
      });

      await t.test(
        'an SEC outage charges only the request that hit it, and nobody gives up in 30 minutes',
        async () => {
          await clearRequests();
          await requestRefresh('AAPL', 'NASDAQ');
          await requestRefresh('AAOI', 'NASDAQ');
          let minute = 0;
          const outageClock = (): number => NOON_MS + minute * 60_000;
          // Its own client, on a clock that moves with the simulated minutes.
          const outageClient = sec.createClient(CONTACT_USER_AGENT, outageClock);
          const submissionsUrls = [APPLE_CIK, APPLIED_OPTO_CIK].map(
            (cik) => `https://data.sec.gov/submissions/CIK${cik}.json`,
          );
          for (const url of submissionsUrls) sec.statusOverrides.set(url, 502);
          sec.requests.length = 0;
          try {
            for (minute = 0; minute <= 30; minute += 1) {
              if (minute > 0) await passTime('1 minute');
              await runPass({ sec: outageClient, now: outageClock });
            }
          } finally {
            sec.statusOverrides.clear();
          }
          const failedRequests = sec.requests.filter((url) => submissionsUrls.includes(url)).length;
          const rows = (
            await db.query(
              `select symbol, attempts, requested_at is not null as requested, last_error
                 from public.financials_symbols where symbol in ('AAPL', 'AAOI')`,
            )
          ).rows as Row[];
          for (const row of rows) {
            assert.ok(Number(row.attempts) < FINANCIALS_MAX_ATTEMPTS, `${row.symbol} gave up`);
            assert.equal(row.requested, true, `${row.symbol} is still queued`);
          }
          // One request reached SEC per 5-minute pause, and only that one was charged.
          assert.equal(failedRequests, 7);
          assert.equal(
            rows.reduce((total, row) => total + Number(row.attempts), 0),
            failedRequests,
          );

          // SEC recovers: both complete and their attempts are cleared.
          minute = 40;
          await passTime('10 minutes');
          const { summary } = await runPass({ sec: outageClient, now: outageClock });
          assert.equal(summary.completed, 2);
          for (const symbol of ['AAPL', 'AAOI']) {
            const row = await symbolRow(symbol);
            assert.equal(row.requested_at, null, symbol);
            assert.equal(row.attempts, 0, symbol);
          }
        },
      );

      await t.test('an unreadable SEC ticker map hands the claims back uncounted', async () => {
        await clearRequests();
        await requestRefresh('AAPL', 'NASDAQ');
        await requestRefresh('AAOI', 'NASDAQ');
        sec.statusOverrides.set('https://www.sec.gov/files/company_tickers_exchange.json', 502);
        try {
          // A new client has no earlier map to fall back on.
          const { summary } = await runPass({ sec: sec.createClient(CONTACT_USER_AGENT) });
          assert.deepEqual(
            { completed: summary.completed, failed: summary.failed, postponed: summary.postponed },
            { completed: 0, failed: 0, postponed: 2 },
          );
        } finally {
          sec.statusOverrides.clear();
        }
        // The map is one file for every symbol: neither is charged for it.
        for (const symbol of ['AAPL', 'AAOI']) {
          const row = await symbolRow(symbol);
          assert.equal(row.attempts, 0, symbol);
          assert.equal(row.last_error, null, symbol);
          assert.ok(row.requested_at instanceof Date, symbol);
          const retryIn = Number(row.retry_in_seconds);
          assert.ok(retryIn > 295 && retryIn <= 300, `${symbol} retries in ${retryIn}s`);
        }
        await clearRequests();
      });

      await t.test("a database error in the statements part is not labelled as SEC's", async () => {
        await clearRequests();
        // Existing rows are left alone; the worker's update of AAPL's filer row is refused.
        await db.query(
          `alter table public.financials_filers add constraint financials_filers_test_block
             check (latest_periodic_accession <> '0000320193-26-000020') not valid`,
        );
        try {
          await db.query(
            "delete from public.financials_documents where source = 'sec-statements' and entity_key = $1",
            [APPLE_CIK],
          );
          await requestRefresh('AAPL', 'NASDAQ');
          const { summary } = await runPass();
          assert.equal(summary.failed, 1);
          const row = await symbolRow('AAPL');
          assert.equal(row.attempts, 1);
          assert.match(String(row.last_error), /financials_filers_test_block/);
          assert.doesNotMatch(String(row.last_error), /^SEC:/);
        } finally {
          await db.query(
            'alter table public.financials_filers drop constraint financials_filers_test_block',
          );
        }
        // The document was stored before the refused accession, so the next pass only confirms.
        await clearRequests();
        await requestRefresh('AAPL', 'NASDAQ');
        sec.requests.length = 0;
        await runPass();
        assert.deepEqual(sec.requests, [`https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`]);
        assert.equal(await filerAccession(APPLE_CIK), '0000320193-26-000020');
      });

      await t.test(
        'a document in another schema version reads as missing and is rebuilt',
        async () => {
          await writeFinancialsHeartbeat(db, 'idle');
          await db.query(
            `update public.financials_documents set schema_version = $2
            where (source = 'sec-statements' and entity_key = $1)
               or (source = 'tradingview' and entity_key = 'AAPL')`,
            [APPLE_CIK, FINANCIALS_SCHEMA_VERSION - 1],
          );
          // The app accepts only the current version, so such a document is never served.
          const { response, body } = await getFinancials('AAPL');
          assert.equal(response.status, 202);
          assert.deepEqual(body.sections, { statements: 'pending', tradingview: 'pending' });
          const row = await symbolRow('AAPL');
          assert.equal(row.priority, 0);
          assert.ok(row.requested_at instanceof Date, 'the view asks the worker for a rebuild');

          // The newest filing is unchanged, but the stored document is in another version.
          sec.requests.length = 0;
          await runPass();
          assert.deepEqual(sec.requests, [
            `https://data.sec.gov/submissions/CIK${APPLE_CIK}.json`,
            `https://data.sec.gov/api/xbrl/companyfacts/CIK${APPLE_CIK}.json`,
          ]);
          const rebuilt = await getFinancials('AAPL');
          assert.equal(rebuilt.response.status, 200);
          assert.equal(rebuilt.body.statements.schemaVersion, FINANCIALS_SCHEMA_VERSION);
          assert.equal(rebuilt.body.tradingview.schemaVersion, FINANCIALS_SCHEMA_VERSION);
        },
      );

      await t.test("a multi-class filer's SEC document has no per-share figures", async () => {
        // BRK's 2008-2013 facts: Class A EPS and weighted shares, one 10-K a million times off.
        const companyFacts = `https://data.sec.gov/api/xbrl/companyfacts/CIK${BERKSHIRE_CIK}.json`;
        const rebuildBerkshire = async () => {
          await db.query(
            "delete from public.financials_documents where source = 'sec-statements' and entity_key = $1",
            [BERKSHIRE_CIK],
          );
          await requestRefresh('BRK.B', 'NYSE');
          await runPass();
        };
        sec.bodyOverrides.set(companyFacts, 'sec-company-facts-brk-2008-2013.json');
        await rebuildBerkshire();
        sec.bodyOverrides.clear();
        const { body } = await getFinancials('BRK.B');
        assert.equal(body.multiClassIssuer, true);
        const income = body.statements.statements.income as Array<
          StatementRowBody & { quarterly: (number | null)[] }
        >;
        for (const id of ['earnings-per-share-basic', 'average-basic-shares-outstanding']) {
          const row = income.find((candidate) => candidate.id === id);
          assert.ok(row, id);
          assert.ok(
            [...row.annual, ...row.quarterly].every((value) => value === null),
            id,
          );
        }
        assert.deepEqual(body.statements.sharesOutstanding, []);
        const netIncome = income.find((row) => row.id === 'net-income');
        assert.equal(netIncome?.annual.at(-1), 19_476_000_000);
        await rebuildBerkshire();
      });

      await t.test('a stop hands every claim back untouched', async () => {
        await requestRefresh('AAPL', 'NASDAQ');
        await requestRefresh('BRK.B', 'NYSE');
        const stopped = new AbortController();
        stopped.abort(new Error('Financials worker is stopped.'));
        sec.requests.length = 0;
        tradingView.requests.length = 0;
        const { summary } = await runPass({ signal: stopped.signal });
        assert.deepEqual(
          { completed: summary.completed, failed: summary.failed, postponed: summary.postponed },
          { completed: 0, failed: 0, postponed: 2 },
        );
        assert.deepEqual(sec.requests, []);
        for (const symbol of ['AAPL', 'BRK.B']) {
          const row = await symbolRow(symbol);
          assert.equal(row.attempts, 0);
          assert.equal(row.locked_until, null);
          assert.ok(row.requested_at instanceof Date);
          assert.ok(Number(row.retry_in_seconds) <= 0, 'claimable again at once');
        }
        await db.query(
          "update public.financials_symbols set requested_at = null where symbol in ('AAPL', 'BRK.B')",
        );
      });

      await t.test('a stale document makes the next view request a refresh', async () => {
        await db.query(
          `update public.financials_documents set checked_at = now() - interval '25 hours'
            where source = 'tradingview' and entity_key = 'AAPL'`,
        );
        const { response, body } = await getFinancials('AAPL');
        assert.equal(response.status, 200);
        assert.equal(body.refreshing, true, 'the stored answer is served while it refreshes');
        const state = await selectFinancialsSymbol(db, 'AAPL');
        assert.equal(state?.priority, 0);
        assert.notEqual(state?.requestedAt, null);
      });

      await t.test('the worker loop serves a new view end to end', async () => {
        // Nothing else due: no request, no stale document, no failed symbol for a trigger to raise.
        await db.query('update public.financials_symbols set requested_at = null');
        await db.query("delete from public.financials_symbols where symbol = 'MSFT'");
        await db.query('update public.financials_documents set checked_at = now()');
        await db.query('truncate public.financials_runs');
        const startedAt = Date.now();
        const worker = new FinancialsWorker(
          db,
          { batchSize: 10, idlePollMs: 50, prewarmCount: 1, tradingviewTimeoutMs: 5_000 },
          {
            sec: sec.createClient(CONTACT_USER_AGENT),
            fetchHistory: (tickers) => tradingView.fetchHistory(tickers),
            now: () => NOON_MS + (Date.now() - startedAt),
            wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))),
          },
        );
        await db.query(
          "update public.financials_worker_heartbeat set beat_at = now() - interval '1 hour'",
        );
        worker.start();
        try {
          let answer = await getFinancials('FRO');
          assert.equal(answer.body.reason, 'not-listed', 'FRO is not in this directory');
          await db.query(
            `insert into public.symbol_directory
               (symbol, name, exchange, instrument_type, instrument_typespecs, source_version)
             values ('FRO', 'FRO', 'NYSE', 'stock', '{common}', 'test')`,
          );
          const deadline = Date.now() + 10_000;
          answer = await getFinancials('FRO');
          while (answer.response.status !== 200 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            answer = await getFinancials('FRO');
          }
          assert.equal(answer.response.status, 200);
          assert.equal(answer.body.statementSource, 'tradingview');
          assert.equal(answer.body.tradingview.ticker, 'NYSE:FRO');
          const heartbeat = await selectFinancialsHeartbeat(db);
          assert.ok(heartbeat && heartbeat.ageMs < 5_000, 'the loop beats');
        } finally {
          await worker.stop();
        }
        const runs = await db.query(
          `select status, symbols_processed, tradingview_requests, finished_at is not null as finished
             from public.financials_runs`,
        );
        assert.deepEqual(runs.rows, [
          { status: 'succeeded', symbols_processed: 1, tradingview_requests: 1, finished: true },
        ]);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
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
