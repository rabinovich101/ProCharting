import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import pg from 'pg';

import {
  FINANCIALS_SCHEMA_VERSION,
  SEC_STATEMENTS_CONTENT_REVISION,
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  type QuoteGroupStatus,
  type SecStatementsDocument,
  type TradingViewQuoteDocument,
  type TradingViewQuoteGroup,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewQuote } from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { normalizeYahooDividends } from '../../../packages/scanner-core/src/financials/normalize-yahoo-dividends.ts';
import { FINANCIALS_HISTORY_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import { FUND_SCAN_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import { normalizeTradingViewFund } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewFundScan } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import {
  claimFinancialsRefresh,
  enqueueEarningsRefresh,
  enqueueViewedStaleRefresh,
  FINANCIALS_MAX_ATTEMPTS,
  recordFinancialsView,
  selectFinancialsHeartbeat,
  selectFinancialsListing,
  selectFinancialsSymbol,
  writeFinancialsDocument,
  writeFinancialsHeartbeat,
} from '../src/financials-db.ts';
import {
  FINANCIALS_DOCUMENT_STALE_MS,
  refreshFinancialsBatch,
  type FinancialsRefreshContext,
} from '../src/financials-refresh.ts';
import {
  buildSourceRefreshState,
  isFundDue,
  isQuoteDue,
  QuoteUnavailableError,
  YahooUnavailableError,
  type FinancialsSymbolDescriptionClient,
  type FundSeriesSymbolAnswer,
  type NormalizeTradingViewQuote,
  type NormalizeYahooDividends,
  type QuotePauseReason,
  type QuoteSymbolAnswer,
  type SourceRunCounts,
  type SourceStatusSnapshot,
  type YahooPauseReason,
} from '../src/financials-sources.ts';
import {
  enqueueFinancialsFundViewedRefresh,
  enqueueFinancialsQuoteViewedRefresh,
  readSourceRefreshStates,
  selectFinancialsSourceStatus,
  selectSourceRunCounts,
  writeFinancialsSourceStatus,
} from '../src/financials-sources-db.ts';
import { FinancialsWorker } from '../src/financials-worker.ts';
import { SecEdgarClient } from '../src/sec-edgar.ts';
import { createServer } from '../src/server.ts';
import { TradingViewRequestError } from '../src/tradingview.ts';
import {
  TradingViewQuoteClient,
  type QuoteSocketEvent,
  type QuoteSocketFactory,
} from '../src/tradingview-quote.ts';
import { decodeQuoteFrames, encodeQuoteFrame } from '../src/tradingview-quote-frames.ts';
import { YAHOO_CHART_BASE, YahooDividendsClient } from '../src/yahoo-dividends.ts';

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
  return {
    requests,
    statusOverrides,
    bodyOverrides,
    textOverrides,
    createClient,
    fetch: fetchStub,
  };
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

/** The funds' scan rows captured 2026-10-17 (`FUND_SCAN_COLUMNS`). */
const fundScanRows = (
  JSON.parse(readFixtureText('tradingview-fund-scan.json')) as {
    rows: Record<string, Record<string, unknown>>;
  }
).rows;

/**
 * TradingView's scanner: the fixture rows, in `FINANCIALS_HISTORY_COLUMNS` order, or a fund's in
 * `FUND_SCAN_COLUMNS` order when the request asks for those (`fundRequests`). `failure` fails the
 * whole request; a `malformed` ticker comes back as a row too short to read.
 */
const createTradingViewStub = () => {
  const requests: string[][] = [];
  const fundRequests: string[][] = [];
  const omitted = new Set<string>();
  const malformed = new Set<string>();
  const state: { failure: Error | null } = { failure: null };
  const fetchHistory = async (
    tickers: string[],
    options?: { columns?: readonly string[] },
  ): Promise<Map<string, unknown[]>> => {
    if (options?.columns === FUND_SCAN_COLUMNS) {
      fundRequests.push(tickers);
      if (state.failure !== null) throw state.failure;
      return new Map(
        tickers
          .filter((ticker) => fundScanRows[ticker] !== undefined && !omitted.has(ticker))
          .map((ticker) => [ticker, FUND_SCAN_COLUMNS.map((column) => fundScanRows[ticker][column])]),
      );
    }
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
  const fetchFundScan = (tickers: string[]) => fetchHistory(tickers, { columns: FUND_SCAN_COLUMNS });
  return { requests, fundRequests, omitted, malformed, state, fetchHistory, fetchFundScan };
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
  'financials_source_failures',
  'financials_source_status',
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

// ---------------------------------------------------------------------------------------------
// Quote and Yahoo source doubles (Phase 4)
// ---------------------------------------------------------------------------------------------

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * The sources' clock: pauses, budgets and the quote spacing wait run on it, never on the wall
 * clock. A wait runs every hook that falls inside it, in time order, at its own instant.
 */
const createSourceClock = (startMs: number) => {
  const hooks: Array<{ atMs: number; run: () => Promise<void> }> = [];
  const time = {
    nowMs: startMs,
    now: (): number => time.nowMs,
    wait: async (ms: number): Promise<void> => {
      const until = time.nowMs + Math.max(0, ms);
      for (;;) {
        const next = hooks
          .filter((hook) => hook.atMs <= until)
          .sort((left, right) => left.atMs - right.atMs)[0];
        if (next === undefined) break;
        hooks.splice(hooks.indexOf(next), 1);
        time.nowMs = Math.max(time.nowMs, next.atMs);
        await next.run();
      }
      time.nowMs = Math.max(time.nowMs, until);
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    at: (atMs: number, run: () => Promise<void>): void => {
      hooks.push({ atMs, run });
    },
  };
  return time;
};
type SourceClock = ReturnType<typeof createSourceClock>;

/** The quote client's contract (F.1) on the source clock, with the decision's constants. */
const QUOTE_SPACING_MS = 30_000;
const QUOTE_SESSIONS_PER_HOUR = 60;
const QUOTE_SYMBOLS_PER_HOUR = 600;

type QuoteBehaviour = 'answer' | 'refused' | 'timeout' | 'hang';

/** What the normalizer double turns an `ok` answer into. */
interface QuoteContent {
  groups?: Partial<Record<TradingViewQuoteGroup, QuoteGroupStatus>>;
  exDates?: string[];
  throws?: string;
}

const createQuoteClientDouble = (time: SourceClock, enabled = true) => {
  const opens: Array<{ atMs: number; symbols: number }> = [];
  const state = {
    behaviour: 'answer' as QuoteBehaviour,
    content: new Map<string, QuoteContent>(),
    pausedUntil: Number.NEGATIVE_INFINITY,
    reason: null as QuotePauseReason | null,
    failures: 0,
    lastSuccessAt: null as number | null,
    lastFailureAt: null as number | null,
    lastError: null as string | null,
    lastOpenAt: Number.NEGATIVE_INFINITY,
    sessions: [] as Array<{ atMs: number; tickers: string[] }>,
    onHang: (): void => {},
  };
  const recent = (nowMs: number) => opens.filter((open) => open.atMs > nowMs - HOUR_MS);
  const budgetSpent = (nowMs: number, symbols = 0): boolean => {
    const hour = recent(nowMs);
    return (
      hour.length >= QUOTE_SESSIONS_PER_HOUR ||
      hour.reduce((total, open) => total + open.symbols, 0) + symbols > QUOTE_SYMBOLS_PER_HOUR
    );
  };
  const budgetEndsAt = (nowMs: number): number =>
    Math.min(...recent(nowMs).map((open) => open.atMs)) + HOUR_MS;
  const fail = (
    reason: QuotePauseReason,
    baseMs: number,
    message: string,
    chargedTickers: readonly string[] = [],
  ): never => {
    const nowMs = time.now();
    state.failures += 1;
    state.pausedUntil = nowMs + Math.min(baseMs * 2 ** (state.failures - 1), 6 * HOUR_MS);
    state.reason = reason;
    state.lastFailureAt = nowMs;
    state.lastError = message;
    throw new QuoteUnavailableError(reason, state.pausedUntil, message, chargedTickers);
  };
  const client = {
    enabled,
    sessionsSent: 0,
    symbolsSent: 0,
    state,
    isAvailable: (nowMs: number): boolean =>
      enabled && nowMs >= state.pausedUntil && !budgetSpent(nowMs),
    fetchQuotes: async (
      tickers: readonly string[],
      signal: AbortSignal,
      beat: () => Promise<void>,
    ): Promise<Map<string, QuoteSymbolAnswer>> => {
      await beat();
      // Spacing is a wait, never a skip.
      await time.wait(state.lastOpenAt + QUOTE_SPACING_MS - time.now());
      await beat();
      signal.throwIfAborted();
      const nowMs = time.now();
      if (budgetSpent(nowMs, tickers.length)) {
        throw new QuoteUnavailableError('budget', budgetEndsAt(nowMs), 'TradingView quote budget');
      }
      state.lastOpenAt = nowMs;
      client.sessionsSent += 1;
      client.symbolsSent += tickers.length;
      opens.push({ atMs: nowMs, symbols: tickers.length });
      state.sessions.push({ atMs: nowMs, tickers: [...tickers] });
      if (state.behaviour === 'refused') {
        return fail('refused', 30 * MINUTE_MS, 'TradingView quote socket refused');
      }
      if (state.behaviour === 'timeout') {
        return fail('timeout', 5 * MINUTE_MS, 'TradingView quote timeout', tickers);
      }
      if (state.behaviour === 'hang') {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          state.onHang();
        });
      }
      state.failures = 0;
      state.lastSuccessAt = nowMs;
      return new Map(
        tickers.map((ticker) => [
          ticker,
          { kind: 'ok' as const, values: { ...(state.content.get(ticker) ?? {}) } },
        ]),
      );
    },
    reportProtocolFailure: (message: string): void => {
      const nowMs = time.now();
      state.pausedUntil = nowMs + 6 * HOUR_MS;
      state.reason = 'protocol';
      state.lastFailureAt = nowMs;
      state.lastError = message;
    },
    snapshot: (nowMs: number): SourceStatusSnapshot => {
      const paused = nowMs < state.pausedUntil;
      const spent = !paused && budgetSpent(nowMs);
      return {
        source: 'tradingview-quote',
        state: !enabled ? 'disabled' : paused || spent ? 'paused' : 'enabled',
        reason: !enabled ? null : paused ? state.reason : spent ? 'budget' : null,
        pausedUntil: !enabled
          ? null
          : paused
            ? state.pausedUntil
            : spent
              ? budgetEndsAt(nowMs)
              : null,
        failures: state.failures,
        lastSuccessAt: state.lastSuccessAt,
        lastFailureAt: state.lastFailureAt,
        lastError: state.lastError,
        contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
      };
    },
    restore: (
      status: SourceStatusSnapshot | null,
      runs: readonly SourceRunCounts[],
      nowMs: number,
    ): void => {
      if (status?.pausedUntil != null && status.pausedUntil > nowMs && status.reason !== 'budget') {
        state.pausedUntil = status.pausedUntil;
        state.reason = status.reason as QuotePauseReason;
        state.failures = status.failures;
        state.lastSuccessAt = status.lastSuccessAt;
        state.lastFailureAt = status.lastFailureAt;
        state.lastError = status.lastError;
      }
      for (const run of runs) {
        for (let session = 0; session < run.quoteSessions; session += 1) {
          opens.push({ atMs: run.startedAtMs, symbols: session === 0 ? run.quoteSymbols : 0 });
        }
      }
    },
  };
  return client;
};
type QuoteClientDouble = ReturnType<typeof createQuoteClientDouble>;

type YahooBehaviour = 'answer' | 'server-error' | 'rate-limited' | 'missing';

const createYahooClientDouble = (time: SourceClock, enabled = true) => {
  const requests: Array<{ atMs: number; symbol: string }> = [];
  const state = {
    behaviour: new Map<string, YahooBehaviour>(),
    payouts: new Map<string, Array<{ exDate: string; amount: number }>>(),
    pausedUntil: Number.NEGATIVE_INFINITY,
    reason: null as YahooPauseReason | null,
    failures: 0,
    lastSuccessAt: null as number | null,
    lastFailureAt: null as number | null,
    lastError: null as string | null,
    requests,
  };
  const pause = (reason: YahooPauseReason, baseMs: number, message: string): void => {
    const nowMs = time.now();
    state.failures += 1;
    state.pausedUntil = nowMs + Math.min(baseMs * 2 ** (state.failures - 1), 6 * HOUR_MS);
    state.reason = reason;
    state.lastFailureAt = nowMs;
    state.lastError = message;
  };
  const client = {
    enabled,
    requestsSent: 0,
    state,
    isAvailable: (nowMs: number): boolean =>
      enabled &&
      nowMs >= state.pausedUntil &&
      requests.filter((request) => request.atMs > nowMs - HOUR_MS).length < 60,
    fetchDividends: async (symbol: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      const nowMs = time.now();
      if (!client.isAvailable(nowMs)) {
        throw new YahooUnavailableError(state.reason ?? 'budget', state.pausedUntil, 'Yahoo gate');
      }
      client.requestsSent += 1;
      requests.push({ atMs: nowMs, symbol });
      const behaviour = state.behaviour.get(symbol) ?? 'answer';
      if (behaviour === 'server-error') {
        pause('server-error', 5 * MINUTE_MS, 'Yahoo returned HTTP 502.');
        throw new Error('Yahoo returned HTTP 502.');
      }
      if (behaviour === 'rate-limited') {
        pause('rate-limited', 30 * MINUTE_MS, 'Yahoo returned HTTP 429.');
        throw new YahooUnavailableError(
          'rate-limited',
          state.pausedUntil,
          'Yahoo returned HTTP 429.',
        );
      }
      if (behaviour === 'missing') return null;
      state.failures = 0;
      state.lastSuccessAt = nowMs;
      return {
        yahooSymbol: symbol.replace('.', '-'),
        body: { payouts: state.payouts.get(symbol) ?? [{ exDate: '2026-08-10', amount: 0.27 }] },
      };
    },
    snapshot: (nowMs: number): SourceStatusSnapshot => {
      const paused = enabled && nowMs < state.pausedUntil;
      return {
        source: 'yahoo-dividends',
        state: !enabled ? 'disabled' : paused ? 'paused' : 'enabled',
        reason: paused ? state.reason : null,
        pausedUntil: paused ? state.pausedUntil : null,
        failures: state.failures,
        lastSuccessAt: state.lastSuccessAt,
        lastFailureAt: state.lastFailureAt,
        lastError: state.lastError,
        contentRevision: 1,
      };
    },
    restore: (): void => {},
  };
  return client;
};
type YahooClientDouble = ReturnType<typeof createYahooClientDouble>;

/**
 * A quote document at the current revision with the asked groups, dividends from `exDates`
 * (amount 0.27 each), and both blocks `ok`.
 */
const buildQuoteDocument = (
  ticker: string,
  groups: Record<TradingViewQuoteGroup, QuoteGroupStatus>,
  exDates: readonly string[],
): TradingViewQuoteDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'tradingview-quote',
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  ticker,
  currency: 'USD',
  groups,
  annualEarnings:
    groups.earnings === 'ok'
      ? [{ period: '2025', actual: 7.46, estimate: 7.38, reported: true }]
      : [],
  annualRevenues: [],
  reportDates: {
    quarterly:
      groups.reportDates === 'ok' ? [{ period: '2026-Q3', releasedAt: Date.UTC(2026, 6, 30) }] : [],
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
  dividends:
    groups.dividends === 'ok'
      ? exDates.map((exDate) => ({
          exDate,
          recordDate: exDate,
          paymentDate: null,
          amount: 0.27,
          frequency: 'Quarterly',
        }))
      : [],
  profile: {
    status: 'ok',
    ceo: 'Jane Doe',
    founded: 1976,
    website: 'https://www.example.com/',
    about: 'A test company.',
  },
  segments: {
    bySource: {
      status: 'ok',
      periods: ['2024', '2025'],
      series: [{ label: 'Products', values: [290_000_000_000, 300_000_000_000] }],
    },
    byCountry: {
      status: 'ok',
      periods: ['2024', '2025'],
      series: [{ label: 'United States', values: [140_000_000_000, 150_000_000_000] }],
    },
  },
});

/** Stands in for `normalizeTradingViewQuote`: reads the double's `QuoteContent`. */
const normalizeQuoteDouble: NormalizeTradingViewQuote = (ticker, values) => {
  const content = values as QuoteContent;
  if (content.throws !== undefined) throw new Error(content.throws);
  const groups: Record<TradingViewQuoteGroup, QuoteGroupStatus> = {
    earnings: 'ok',
    reportDates: 'ok',
    forward: 'none',
    dividends: (content.exDates?.length ?? 0) > 0 ? 'ok' : 'none',
    ...content.groups,
  };
  const answered = Object.values(groups).some((status) => status === 'ok');
  return {
    document: answered ? buildQuoteDocument(ticker, groups, content.exDates ?? []) : null,
    groups,
  };
};

/** Stands in for `normalizeYahooDividends`: the double's body is the payouts. */
const normalizeYahooDouble: NormalizeYahooDividends = (body, options) => {
  const payouts = (body as { payouts: Array<{ exDate: string; amount: number }> }).payouts;
  if (payouts.length === 0) return null;
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'yahoo-dividends',
    yahooSymbol: options.yahooSymbol,
    currency: 'USD',
    payouts,
  };
};

const disabledStatus = (source: 'tradingview-quote' | 'yahoo-dividends'): SourceStatusSnapshot => ({
  source,
  state: 'disabled',
  reason: null,
  pausedUntil: null,
  failures: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastError: null,
  contentRevision: source === 'tradingview-quote' ? TRADINGVIEW_QUOTE_CONTENT_REVISION : 1,
});

// ---------------------------------------------------------------------------------------------
// TradingView's quote socket as captured, for S1's real client
// ---------------------------------------------------------------------------------------------

/** The live quote session of 2026-10-11 (`provenance` in the file). */
const quoteCapture = JSON.parse(readFixtureText('tradingview-quote-frames.json')) as {
  timeline: { dir: 'in' | 'out'; text: string }[];
};
const readCapturedPayloads = (dir: 'in' | 'out'): string[] =>
  quoteCapture.timeline
    .filter((entry) => entry.dir === dir)
    .flatMap((entry) => decodeQuoteFrames(entry.text).frames);
const capturedSessionId = (JSON.parse(readCapturedPayloads('out')[1]) as { p: [string] }).p[0];
const [capturedGreeting, ...capturedAnswers] = readCapturedPayloads('in');
const capturedFramesByTicker = new Map<string, string[]>();
for (const payload of capturedAnswers) {
  const message = JSON.parse(payload) as { p: [string, { n: string } | string] };
  const ticker = typeof message.p[1] === 'string' ? message.p[1] : message.p[1].n;
  capturedFramesByTicker.set(ticker, [...(capturedFramesByTicker.get(ticker) ?? []), payload]);
}

/**
 * - `answer`: opens, greets, and answers every added ticker with the frames captured for it,
 *   under the asking session's id; a ticker the capture lacks gets nothing.
 * - `refuse`: fails and closes (1006) before it opens, as a 403 or 429 handshake shows.
 * - `mute`: opens and greets, then answers nothing.
 */
type CapturedTradingViewMode = 'answer' | 'refuse' | 'mute';

/** A socket factory standing in for TradingView. Records each socket and when it opened. */
const createCapturedQuoteSockets = (now: () => number) => {
  const state = {
    mode: 'answer' as CapturedTradingViewMode,
    /** Runs when a `quote_add_symbols` arrives, before any answer. */
    onAdd: (): void => {},
    sockets: [] as Array<{
      atMs: number;
      headers: Readonly<Record<string, string>>;
      asked: string[];
    }>,
  };
  const factory: QuoteSocketFactory = (_url, headers) => {
    const mode = state.mode;
    const listeners = new Map<string, Array<(event: QuoteSocketEvent) => void>>();
    const emit = (type: string, event: QuoteSocketEvent = {}): void => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    };
    const socket = { atMs: now(), headers, asked: [] as string[] };
    state.sockets.push(socket);
    setImmediate(() => {
      if (mode === 'refuse') {
        emit('error');
        emit('close', { code: 1006 });
        return;
      }
      emit('open');
      emit('message', { data: encodeQuoteFrame(capturedGreeting) });
    });
    return {
      addEventListener: (type, listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      close: () => {},
      send: (data) => {
        for (const payload of decodeQuoteFrames(data).frames) {
          if (payload.startsWith('~h~')) continue;
          const message = JSON.parse(payload) as { m: string; p: string[] };
          if (message.m !== 'quote_add_symbols') continue;
          const [sessionId, ...tickers] = message.p;
          socket.asked.push(...tickers);
          state.onAdd();
          if (mode === 'mute') continue;
          const frames = tickers.flatMap(
            (ticker) =>
              capturedFramesByTicker
                .get(ticker)
                ?.map((frame) => frame.replaceAll(capturedSessionId, sessionId)) ?? [],
          );
          if (frames.length === 0) continue;
          setImmediate(() => emit('message', { data: frames.map(encodeQuoteFrame).join('') }));
        }
      },
    };
  };
  return { state, factory };
};

const yahooAppleBody = (
  JSON.parse(readFixtureText('yahoo-dividends-aapl.json')) as { body: unknown }
).body;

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
        '045_financials_quote_sources.sql',
        '046_financials_fund_sources.sql',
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
            fetchFundScan: tradingView.fetchFundScan,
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
          // The companies' request and the funds', each with its own columns.
          tradingviewRequests: 2,
          tradingviewPause: null,
          firstError: null,
          quoteSessions: 0,
          quoteSymbols: 0,
          yahooRequests: 0,
          fundSessions: 0,
          fundSymbols: 0,
          fundSeriesSessions: 0,
          fundSeriesSymbols: 0,
          sourceFailures: 0,
          firstSourceError: null,
        });
        assert.deepEqual(tradingView.requests, [
          ['NASDAQ:AAPL', 'NYSE:BRK.B', 'NYSE:BRK.A', 'NYSE:TSM', 'NASDAQ:AAOI', 'NYSE:JPM'],
        ]);
        assert.deepEqual(tradingView.fundRequests, [['AMEX:SPY']]);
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
            // A fund's scan document: ready with every figure TradingView sent.
            ['tradingview', 'SPY', 'ready', null],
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
        // No worker has written a quote or Yahoo status row: both read `unavailable`.
        assert.deepEqual(envelope, {
          status: 'ready',
          symbol: 'AAPL',
          ticker: 'NASDAQ:AAPL',
          viewKind: 'company',
          cik: APPLE_CIK,
          multiClassIssuer: false,
          statementSource: 'sec',
          sections: {
            statements: 'ready',
            tradingview: 'ready',
            prices: 'ready',
            quote: 'unavailable',
            yahooDividends: 'unavailable',
          },
          refreshing: false,
          quote: null,
          yahooDividends: null,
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
          quote: 'unavailable',
          yahooDividends: 'unavailable',
        });

        // TSM files a 20-F: the Statements tab reads TradingView.
        const tsmc = (await getFinancials('TSM')).body;
        assert.equal(tsmc.statementSource, 'tradingview');
        assert.equal(tsmc.statements, null);
        assert.deepEqual(tsmc.sections, {
          statements: 'unavailable',
          tradingview: 'ready',
          prices: 'ready',
          quote: 'unavailable',
          yahooDividends: 'unavailable',
        });
        // No SEC periods: the TradingView document's period ends; the lake has no TSM bars here.
        assert.deepEqual(tsmc.prices, { symbol: 'TSM', closes: [], latest: null });
        assert.equal(tsmc.tradingview.ticker, 'NYSE:TSM');

        // An ETF opens the fund view on its scan document; no worker has written a fund status
        // row, so the fund and series sections read `unavailable`.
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
            tradingview: 'ready',
            prices: 'unavailable',
            quote: 'unavailable',
            yahooDividends: 'unavailable',
            fund: 'unavailable',
            fundSeries: 'unavailable',
          },
          refreshing: false,
          statements: null,
          tradingview: null,
          prices: null,
          quote: null,
          yahooDividends: null,
          fundScan: normalizeTradingViewFundScan(
            'AMEX:SPY',
            FUND_SCAN_COLUMNS.map((column) => fundScanRows['AMEX:SPY'][column]),
          ),
          fund: null,
          fundSeries: null,
        });
        assert.equal(spy.fundScan.keyStats.expenseRatio, 0.0945);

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
        'a fund the directory has not typed yet is pending, fetches nothing, then opens as a fund',
        async () => {
          // `fund` with NULL typespecs: no directory pass has written them, so an ETF cannot be
          // told from a closed-end fund yet.
          await db.query(
            `insert into public.symbol_directory
               (symbol, name, exchange, instrument_type, source_version)
             values ('NEWF', 'NEWF', 'AMEX', 'fund', 'test')`,
          );
          try {
            const { response, body } = await getFinancials('NEWF');
            assert.equal(response.status, 202);
            assert.equal(response.headers.get('retry-after'), '600');
            assert.deepEqual(body, {
              status: 'pending',
              symbol: 'NEWF',
              sections: { statements: 'pending', tradingview: 'pending' },
              retryAfterMs: 600_000,
            });
            assert.equal(await selectFinancialsSymbol(db, 'NEWF'), null, 'no row, no request');

            // A row registered as a company before the typespecs were read, with a request.
            await db.query(
              `insert into public.financials_symbols
                 (symbol, exchange, view_kind, cik, identity_checked_at, last_viewed_at,
                  requested_at, priority)
               values ('NEWF', 'AMEX', 'company', '0009999999', now(), now(), now(), 0)`,
            );
            const tradingViewBefore = tradingView.requests.length + tradingView.fundRequests.length;
            const secBefore = sec.requests.length;
            const { claims, summary } = await runPass();
            assert.deepEqual(
              claims.map((claim) => claim.symbol),
              ['NEWF'],
            );
            assert.equal(summary.completed, 1);
            assert.equal(
              tradingView.requests.length + tradingView.fundRequests.length,
              tradingViewBefore,
              'no scan request',
            );
            assert.equal(sec.requests.length, secBefore, 'no SEC request');
            const parked = await symbolRow('NEWF');
            assert.equal(parked.view_kind, 'none');
            assert.equal(parked.cik, null);
            assert.equal(parked.requested_at, null);
            assert.equal(parked.next_attempt_at, null);
            assert.equal(parked.attempts, 0);
            assert.equal(await documentRow('tradingview', 'NEWF'), undefined);
            assert.equal(await documentRow('sec-statements', '0009999999'), undefined);
            // Viewed today with no document: as `none` no trigger raises it again.
            assert.equal(
              await enqueueViewedStaleRefresh(db, {
                viewedWithinMs: 7 * 24 * HOUR_MS,
                staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
                secEnabled: true,
              }),
              0,
            );

            // The directory writes the typespecs: the next view asks for the fund's documents.
            await db.query(
              `update public.symbol_directory set instrument_typespecs = '{etf}'
                where symbol = 'NEWF'`,
            );
            await writeFinancialsHeartbeat(db, 'idle');
            const typed = await getFinancials('NEWF');
            assert.equal(typed.response.status, 202);
            assert.deepEqual(typed.body.sections, {
              statements: 'unavailable',
              tradingview: 'pending',
            });
            assert.deepEqual(
              (await runPass()).claims.map((claim) => claim.symbol),
              ['NEWF'],
            );
            assert.deepEqual(tradingView.fundRequests.at(-1), ['AMEX:NEWF']);
            assert.equal(sec.requests.length, secBefore, 'a fund asks SEC nothing');
            const fund = await symbolRow('NEWF');
            assert.equal(fund.view_kind, 'fund');
            assert.equal(fund.requested_at, null);
            // TradingView's scan leaves NEWF out: a scan document with every figure null.
            const opened = await getFinancials('NEWF');
            assert.equal(opened.response.status, 200);
            assert.equal(opened.body.viewKind, 'fund');
            assert.equal(opened.body.fundScan.keyStats.aum, null);
          } finally {
            await db.query("delete from public.financials_symbols where symbol = 'NEWF'");
            await db.query("delete from public.financials_documents where entity_key = 'NEWF'");
            await db.query("delete from public.symbol_directory where symbol = 'NEWF'");
          }
        },
      );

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
          const currentRevision = String(SEC_STATEMENTS_CONTENT_REVISION);
          assert.deepEqual(await readRevision(), { revision: currentRevision, has_rows: true });
          // A document written by the previous release, with the filer's accession current: the
          // state of every ready document on the deploy that bumps the content revision.
          await db.query(
            `update public.financials_documents
                set document = jsonb_set(document, '{contentRevision}', $2::jsonb),
                    content_hash = repeat('0', 64)
              where source = 'sec-statements' and entity_key = $1`,
            [APPLE_CIK, String(SEC_STATEMENTS_CONTENT_REVISION - 1)],
          );
          await requestRefresh('AAPL', 'NASDAQ');
          sec.requests.length = 0;
          await runPass();
          assert.deepEqual(sec.requests, [submissions, companyFacts]);
          assert.deepEqual(await readRevision(), { revision: currentRevision, has_rows: true });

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
          assert.deepEqual(await readRevision(), { revision: currentRevision, has_rows: true });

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
          assert.deepEqual(await readRevision(), { revision: currentRevision, has_rows: true });
        },
      );

      await t.test(
        "a successor filer reads its predecessor's companyfacts, and an uncounted quarter its 10-Q instance once, after a failed request at the next rebuild",
        async () => {
          const holdingsCik = '0002115436';
          const tickerMapUrl = 'https://www.sec.gov/files/company_tickers_exchange.json';
          const submissions = `https://data.sec.gov/submissions/CIK${holdingsCik}.json`;
          const companyFacts = `https://data.sec.gov/api/xbrl/companyfacts/CIK${holdingsCik}.json`;
          const predecessorFacts = 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000034088.json';
          const instance =
            'https://www.sec.gov/Archives/edgar/data/2115436/000003408826000093/xom-20260630_htm.xml';
          const tickerMap = JSON.parse(readFixtureText('sec-company-tickers-exchange.json')) as {
            data: unknown[][];
          };
          tickerMap.data.push([2115436, 'ExxonMobil Holdings Corp', 'XOM', 'NYSE']);
          sec.textOverrides.set(tickerMapUrl, JSON.stringify(tickerMap));
          sec.bodyOverrides.set(submissions, 'sec-submissions-xom-holdings.json');
          sec.bodyOverrides.set(companyFacts, 'sec-company-facts-xom-holdings.json');
          sec.bodyOverrides.set(predecessorFacts, 'sec-company-facts-xom-corp-2023-2026.json');
          // The trimmed fixture keeps no balance-sheet count, so 2026-Q2 asks the 10-Q's equity
          // statement. Constructed: XOM's real instance tags 4,112M without a dimension.
          sec.textOverrides.set(
            instance,
            '<xbrl><context id="c-1"><entity><segment><xbrldi:explicitMember dimension="us-gaap:StatementEquityComponentsAxis">us-gaap:CommonStockMember</xbrldi:explicitMember></segment></entity><period><instant>2026-06-30</instant></period></context>' +
              '<us-gaap:CommonStockSharesOutstanding contextRef="c-1" unitRef="shares">4112000000</us-gaap:CommonStockSharesOutstanding></xbrl>',
          );
          await db.query(
            `insert into public.symbol_directory
               (symbol, name, exchange, instrument_type, instrument_typespecs, source_version)
             values ('XOM', 'XOM', 'NYSE', 'stock', '{common}', 'test')`,
          );
          // A client of its own reads the map with XOM in it.
          const holdingsSec = { sec: sec.createClient(CONTACT_USER_AGENT) };
          const readStored = async () =>
            (
              await db.query(
                `select document from public.financials_documents
                  where source = 'sec-statements' and entity_key = $1`,
                [holdingsCik],
              )
            ).rows[0]?.document as SecStatementsDocument | undefined;
          try {
            // A failed instance request (HTTP 400 opens no circuit) keeps the document and
            // completes the claim; the 10-Q is not recorded as read.
            sec.statusOverrides.set(instance, 400);
            await requestRefresh('XOM', 'NYSE');
            sec.requests.length = 0;
            const { summary } = await runPass(holdingsSec);
            sec.statusOverrides.clear();
            assert.deepEqual(sec.requests, [
              tickerMapUrl,
              submissions,
              companyFacts,
              predecessorFacts,
              instance,
            ]);
            assert.deepEqual(
              [summary.completed, summary.failed, summary.sourceFailures],
              [1, 0, 1],
            );
            assert.match(
              summary.firstSourceError ?? '',
              /^SEC 10-Q instance 0000034088-26-000093:/,
            );
            const withoutCounts = await readStored();
            assert.deepEqual(
              withoutCounts?.periods.annual.map((period) => period.id),
              ['FY2023', 'FY2024', 'FY2025'],
            );
            assert.equal(withoutCounts?.instanceShareCounts, undefined);

            // Its next 10-Q rebuilds the document and reads the instance.
            await db.query(
              `update public.financials_filers set latest_periodic_accession = 'earlier'
                where cik = $1`,
              [holdingsCik],
            );
            await requestRefresh('XOM', 'NYSE');
            sec.requests.length = 0;
            await runPass(holdingsSec);
            assert.deepEqual(sec.requests, [submissions, companyFacts, predecessorFacts, instance]);
            const stored = await readStored();
            assert.ok(stored);
            assert.deepEqual(
              stored.periods.annual.map((period) => period.id),
              ['FY2023', 'FY2024', 'FY2025'],
            );
            assert.deepEqual(stored.instanceShareCounts, [
              {
                accession: '0000034088-26-000093',
                filed: '2026-08-03',
                counts: [{ end: '2026-06-30', value: 4_112_000_000 }],
              },
            ]);
            assert.equal(
              stored.supplementaryRows?.['common-shares-outstanding']?.quarterly.at(-1),
              4_112_000_000,
            );

            // Up to date: one submissions request.
            await requestRefresh('XOM', 'NYSE');
            sec.requests.length = 0;
            await runPass(holdingsSec);
            assert.deepEqual(sec.requests, [submissions]);

            // A new 10-Q rebuilds from both bodies; the instance already read is not read again.
            await db.query(
              `update public.financials_filers set latest_periodic_accession = 'earlier'
                where cik = $1`,
              [holdingsCik],
            );
            await requestRefresh('XOM', 'NYSE');
            sec.requests.length = 0;
            await runPass(holdingsSec);
            assert.deepEqual(sec.requests, [submissions, companyFacts, predecessorFacts]);
            assert.deepEqual((await readStored())?.instanceShareCounts, stored.instanceShareCounts);
          } finally {
            sec.textOverrides.clear();
            sec.bodyOverrides.clear();
            await db.query(
              `delete from public.financials_documents
                where (entity_kind = 'cik' and entity_key = $1)
                   or (entity_kind = 'symbol' and entity_key = 'XOM')`,
              [holdingsCik],
            );
            await db.query('delete from public.financials_filers where cik = $1', [holdingsCik]);
            await db.query("delete from public.financials_symbols where symbol = 'XOM'");
            await db.query("delete from public.symbol_directory where symbol = 'XOM'");
          }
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
          quote: 'unavailable',
          yahooDividends: 'unavailable',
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
            quote: 'unavailable',
            yahooDividends: 'unavailable',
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
            quote: 'unavailable',
            yahooDividends: 'unavailable',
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
            fetchHistory: (tickers, options) => tradingView.fetchHistory(tickers, options),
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

      // -------------------------------------------------------------------------------------
      // Quote and Yahoo sources (Phase 4). The two clients are doubles of their F.1 contract on
      // their own clock; the pass, the storage and GET /financials are the real ones.
      // -------------------------------------------------------------------------------------

      const statementErrors: unknown[] = [];
      const createSources = (
        options: { quote?: boolean; yahoo?: boolean; startMs?: number } = {},
      ) => {
        const time = createSourceClock(options.startMs ?? NOON_MS);
        const quote: QuoteClientDouble | null =
          options.quote === false ? null : createQuoteClientDouble(time);
        const yahoo: YahooClientDouble | null =
          options.yahoo === false ? null : createYahooClientDouble(time);
        /** The worker's heartbeat: the status rows, on the sources' clock. */
        const publish = async (): Promise<void> => {
          await writeFinancialsHeartbeat(db, 'working');
          await writeFinancialsSourceStatus(
            db,
            [
              quote?.snapshot(time.now()) ?? disabledStatus('tradingview-quote'),
              yahoo?.snapshot(time.now()) ?? disabledStatus('yahoo-dividends'),
            ],
            time.now(),
          );
        };
        const sourcesContext = {
          quote,
          yahoo,
          normalizeQuote: normalizeQuoteDouble,
          normalizeYahoo: normalizeYahooDouble,
          onStatementError: (error: unknown) => statementErrors.push(error),
        };
        const pass = (overrides: Partial<FinancialsRefreshContext> = {}) =>
          runPass({ now: time.now, beat: publish, sources: sourcesContext, ...overrides });
        return { time, quote, yahoo, publish, pass, sourcesContext };
      };
      /** Nothing requested, every stored document fresh, no quote or Yahoo state at all. */
      const resetSources = async (): Promise<void> => {
        await clearRequests();
        await db.query('delete from public.financials_source_failures');
        await db.query('truncate public.financials_source_status');
        await db.query(
          `delete from public.financials_documents
            where source in ('tradingview-quote', 'yahoo-dividends')`,
        );
        await db.query('update public.financials_documents set checked_at = now()');
        await writeFinancialsHeartbeat(db, 'idle');
        statementErrors.length = 0;
      };
      const failureRow = async (source: string, symbol: string): Promise<Row | undefined> =>
        (
          await db.query(
            `select attempts, last_error,
                    round(extract(epoch from (next_attempt_at - now())) / 60)::int as retry_minutes
               from public.financials_source_failures where source = $1 and symbol = $2`,
            [source, symbol],
          )
        ).rows[0] as Row | undefined;
      const sourceStatusRow = async (source: string): Promise<Row | undefined> =>
        (
          await db.query(
            `select state, reason, failures,
                    round(extract(epoch from (paused_until - now())) / 60)::int as paused_minutes
               from public.financials_source_status where source = $1`,
            [source],
          )
        ).rows[0] as Row | undefined;
      const sourceDocument = async (source: string, symbol: string): Promise<Row | undefined> =>
        (
          await db.query(
            `select status, content_hash, fetched_at, checked_at, document
               from public.financials_documents where source = $1 and entity_key = $2`,
            [source, symbol],
          )
        ).rows[0] as Row | undefined;
      const dbNowMs = async (): Promise<number> =>
        Number(
          (await db.query('select extract(epoch from now()) * 1000 as now_ms')).rows[0].now_ms,
        );
      const AAPL_PAYOUTS = ['2026-05-11', '2026-08-10'];

      await t.test(
        'T-R1: a pass writes the scan, quote and SEC documents and completes',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            const { body } = await getFinancials(symbol);
            assert.equal(body.sections.quote, 'pending', symbol);
            assert.equal(body.refreshing, true, symbol);
          }
          const secBefore = await documentRow('sec-statements', APPLE_CIK);
          const historyBefore = await documentRow('tradingview', 'AAPL');
          const { claims, summary } = await sources.pass();
          assert.deepEqual(
            claims.map((claim) => claim.symbol),
            ['AAPL', 'AAOI', 'BRK.B'],
          );
          assert.deepEqual(summary, {
            completed: 3,
            failed: 0,
            postponed: 0,
            tradingviewRequests: 1,
            tradingviewPause: null,
            firstError: null,
            quoteSessions: 1,
            quoteSymbols: 3,
            yahooRequests: 0,
            fundSessions: 0,
            fundSymbols: 0,
            fundSeriesSessions: 0,
            fundSeriesSymbols: 0,
            sourceFailures: 0,
            firstSourceError: null,
          });
          assert.deepEqual(
            sources.quote?.state.sessions.map((session) => session.tickers),
            [['NASDAQ:AAPL', 'NASDAQ:AAOI', 'NYSE:BRK.B']],
          );
          assert.ok(
            ((await documentRow('sec-statements', APPLE_CIK))?.checked_at as Date) >
              (secBefore?.checked_at as Date),
          );
          assert.ok(
            ((await documentRow('tradingview', 'AAPL'))?.checked_at as Date) >
              (historyBefore?.checked_at as Date),
          );
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            assert.equal((await sourceDocument('tradingview-quote', symbol))?.status, 'ready');
            const row = await symbolRow(symbol);
            assert.equal(row.requested_at, null, symbol);
            assert.equal(row.attempts, 0, symbol);
          }
          assert.equal(statementErrors.length, 0);

          const apple = (await getFinancials('AAPL')).body;
          assert.deepEqual(apple.sections, {
            statements: 'ready',
            tradingview: 'ready',
            prices: 'ready',
            quote: 'ready',
            // AAPL's payouts reach the scan's latest ex-date: Yahoo is not asked and not sent.
            yahooDividends: 'unavailable',
          });
          assert.equal(apple.refreshing, false);
          assert.equal(apple.quote.ticker, 'NASDAQ:AAPL');
          assert.deepEqual(
            apple.quote.dividends.map((payout: { exDate: string }) => payout.exDate),
            AAPL_PAYOUTS,
          );
          assert.equal(apple.yahooDividends, null);
        },
      );

      await t.test(
        'T-R18: a prewarm claim refreshes the scan document without a socket; the first view fetches the quote',
        async () => {
          await resetSources();
          const sources = createSources();
          await sources.publish();
          await db.query(
            "update public.financials_symbols set requested_at = now(), priority = 3 where symbol = 'AAOI'",
          );
          const prewarm = await sources.pass();
          assert.deepEqual(
            prewarm.claims.map((claim) => [claim.symbol, claim.priority]),
            [['AAOI', 3]],
          );
          assert.equal(prewarm.summary.completed, 1);
          assert.equal(prewarm.summary.quoteSessions, 0);
          assert.equal(prewarm.summary.yahooRequests, 0);
          assert.deepEqual(sources.quote?.state.sessions, []);
          assert.equal(await sourceDocument('tradingview-quote', 'AAOI'), undefined);

          const { body } = await getFinancials('AAOI');
          assert.equal(body.sections.quote, 'pending');
          assert.equal(body.refreshing, true);
          const viewed = await sources.pass();
          assert.deepEqual(
            viewed.claims.map((claim) => [claim.symbol, claim.priority]),
            [['AAOI', 0]],
          );
          assert.equal(viewed.summary.quoteSessions, 1);
          assert.equal((await sourceDocument('tradingview-quote', 'AAOI'))?.status, 'ready');
        },
      );

      await t.test(
        'T-R2: a refused socket pauses the quote source and leaves the claim alone',
        async () => {
          await resetSources();
          const sources = createSources();
          if (sources.quote) sources.quote.state.behaviour = 'refused';
          await sources.publish();
          await getFinancials('AAOI');
          const { summary } = await sources.pass();
          assert.deepEqual(
            {
              completed: summary.completed,
              failed: summary.failed,
              postponed: summary.postponed,
              quoteSessions: summary.quoteSessions,
              sourceFailures: summary.sourceFailures,
              tradingviewPause: summary.tradingviewPause,
            },
            {
              completed: 1,
              failed: 0,
              postponed: 0,
              quoteSessions: 1,
              sourceFailures: 0,
              tradingviewPause: null,
            },
          );
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.last_error, null);
          assert.equal(row.requested_at, null);
          // The step's own beat published the pause before the pass ended.
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'refused',
            failures: 1,
            paused_minutes: 30,
          });
          assert.equal(await failureRow('tradingview-quote', 'AAOI'), undefined, 'nobody charged');
          const { body } = await getFinancials('AAOI');
          assert.equal(body.sections.quote, 'unavailable');
          assert.equal(body.refreshing, false);
          assert.equal((await symbolRow('AAOI')).requested_at, null, 'the view raised nothing');
        },
      );

      await t.test('T-R3: views during a refused pause cost one scan request in all', async () => {
        await resetSources();
        const sources = createSources();
        if (sources.quote) sources.quote.state.behaviour = 'refused';
        await sources.publish();
        tradingView.requests.length = 0;
        for (let pass = 1; pass <= 5; pass += 1) {
          await getFinancials('AAOI');
          await sources.pass();
        }
        assert.equal(tradingView.requests.length, 1);
        assert.equal(sources.quote?.state.sessions.length, 1);
        assert.equal(sources.quote?.state.failures, 1, 'the circuit was not reopened');
        const row = await symbolRow('AAOI');
        assert.equal(row.attempts, 0);
        assert.equal(row.requested_at, null);
      });

      await t.test(
        'T-R4: a normalizer failure backs the symbol off and never touches the claim',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAOI', {
            throws: 'Dividend arrays for NASDAQ:AAOI have 3, 3, 2, 3 and 3 entries.',
          });
          await sources.publish();
          await getFinancials('AAOI');
          const { summary } = await sources.pass();
          assert.equal(summary.completed, 1);
          assert.equal(summary.sourceFailures, 1);
          assert.match(String(summary.firstSourceError), /^quote: Dividend arrays/);
          assert.deepEqual(await failureRow('tradingview-quote', 'AAOI'), {
            attempts: 1,
            last_error: 'quote: Dividend arrays for NASDAQ:AAOI have 3, 3, 2, 3 and 3 entries.',
            retry_minutes: 30,
          });
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.last_error, null);
          const { body } = await getFinancials('AAOI');
          assert.deepEqual(
            [body.sections.statements, body.sections.tradingview, body.sections.quote],
            ['ready', 'ready', 'failed'],
          );
          assert.equal(body.refreshing, false);
          assert.equal((await symbolRow('AAOI')).requested_at, null, 'no raise while it backs off');
        },
      );

      await t.test(
        'T-R5: a session that lost the fields everywhere pauses 6 hours and writes nothing',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) await getFinancials(symbol);
          await sources.pass();
          await db.query(
            `update public.financials_documents set checked_at = now() - interval '25 hours'
              where source = 'tradingview-quote'`,
          );
          const before = await Promise.all(
            ['AAPL', 'AAOI', 'BRK.B'].map((symbol) => sourceDocument('tradingview-quote', symbol)),
          );
          // TradingView stops honouring the field list: no earnings, no dividends, for everyone.
          for (const ticker of ['NASDAQ:AAPL', 'NASDAQ:AAOI', 'NYSE:BRK.B']) {
            sources.quote?.state.content.set(ticker, {
              groups: { earnings: 'absent', dividends: 'absent' },
            });
          }
          sources.time.nowMs += QUOTE_SPACING_MS;
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            assert.equal((await getFinancials(symbol)).body.refreshing, true, symbol);
          }
          const { summary } = await sources.pass();
          assert.equal(summary.quoteSessions, 1);
          assert.equal(summary.sourceFailures, 0, 'nobody is charged');
          assert.equal(sources.quote?.state.reason, 'protocol');
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'protocol',
            failures: 0,
            paused_minutes: 360,
          });
          const after = await Promise.all(
            ['AAPL', 'AAOI', 'BRK.B'].map((symbol) => sourceDocument('tradingview-quote', symbol)),
          );
          assert.deepEqual(after, before, 'the ready documents are untouched');
          const failures = await db.query('select 1 from public.financials_source_failures');
          assert.equal(failures.rowCount, 0);
          // The stale documents are still served, and asked for again only after the pause.
          const { body } = await getFinancials('AAOI');
          assert.equal(body.sections.quote, 'ready');
          assert.equal(body.refreshing, false);
        },
      );

      await t.test(
        'T-R6: with the quote switched off, a payer gets Yahoo once and then rests',
        async () => {
          await resetSources();
          const sources = createSources({ quote: false });
          await sources.publish();
          const first = (await getFinancials('AAPL')).body;
          assert.equal(first.sections.quote, 'unavailable');
          assert.equal(first.sections.yahooDividends, 'pending');
          assert.equal(first.refreshing, true);
          const { summary } = await sources.pass();
          assert.equal(summary.yahooRequests, 1);
          assert.equal(summary.quoteSessions, 0);
          assert.deepEqual(
            sources.yahoo?.state.requests.map((request) => request.symbol),
            ['AAPL'],
          );
          assert.equal((await documentRow('yahoo-dividends', 'AAPL'))?.as_of, '2026-08-10');
          const second = (await getFinancials('AAPL')).body;
          assert.equal(second.sections.yahooDividends, 'ready');
          assert.deepEqual(second.yahooDividends.payouts, [{ exDate: '2026-08-10', amount: 0.27 }]);
          assert.equal(second.refreshing, false);
          assert.equal((await symbolRow('AAPL')).requested_at, null);
          assert.equal((await sourceStatusRow('tradingview-quote'))?.state, 'disabled');
        },
      );

      await t.test(
        'T-R7: on earnings day the pass refreshes the quote; a release in the future does not',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          await getFinancials('AAPL');
          await sources.pass();
          const apple = tradingViewRows['NASDAQ:AAPL'];
          const fixtureRelease = apple.earnings_release_date;
          const releasedAtS = Math.floor((await dbNowMs()) / 1_000) - 3_600;
          try {
            // AAPL reported an hour ago: the scan knows, the quote was confirmed two hours ago.
            apple.earnings_release_date = releasedAtS;
            await db.query(
              `update public.financials_documents
                  set document = jsonb_set(jsonb_set(document, '{earningsReleaseNextDate}', $1::jsonb),
                                           '{earningsReleaseDate}', $1::jsonb)
                where source = 'tradingview' and entity_key = 'AAPL'`,
              [JSON.stringify(releasedAtS * 1_000)],
            );
            await db.query(
              `update public.financials_documents set checked_at = now() - interval '2 hours'
                where source = 'tradingview-quote' and entity_key = 'AAPL'`,
            );
            await db.query(
              `update public.financials_symbols set tradingview_checked_at = now() - interval '2 hours'
                where symbol = 'AAPL'`,
            );
            assert.equal(await enqueueEarningsRefresh(db), 1);
            assert.equal((await symbolRow('AAPL')).priority, 1);
            const { body } = await getFinancials('AAPL');
            assert.equal(body.sections.quote, 'ready');
            assert.equal(body.refreshing, true);
            assert.equal((await symbolRow('AAPL')).priority, 0, 'the view lowered it');
            sources.time.nowMs += QUOTE_SPACING_MS;
            const { summary } = await sources.pass();
            assert.equal(summary.quoteSessions, 1, 'reported since its last check');
            const after = (await getFinancials('AAPL')).body;
            assert.equal(after.tradingview.earningsReleaseDate, releasedAtS * 1_000);
            assert.equal(after.refreshing, false);

            // A release dated tomorrow never makes the quote due.
            const tomorrowMs = (await dbNowMs()) + 24 * HOUR_MS;
            await db.query(
              `update public.financials_documents
                  set document = jsonb_set(document, '{earningsReleaseDate}', $1::jsonb)
                where source = 'tradingview' and entity_key = 'AAPL'`,
              [JSON.stringify(tomorrowMs)],
            );
            await db.query(
              `update public.financials_documents set checked_at = now() - interval '2 hours'
                where source = 'tradingview-quote' and entity_key = 'AAPL'`,
            );
            const future = (await getFinancials('AAPL')).body;
            assert.equal(future.refreshing, false);
            assert.equal((await symbolRow('AAPL')).requested_at, null);
          } finally {
            apple.earnings_release_date = fixtureRelease;
          }
          // The fixture's scan document again, for what follows.
          await requestRefresh('AAPL', 'NASDAQ');
          sources.time.nowMs += QUOTE_SPACING_MS;
          await sources.pass();
        },
      );

      await t.test(
        'T-R7b: a receipt checked before its release shows is asked again until it shows',
        async () => {
          await resetSources();
          const sources = createSources();
          await sources.publish();
          await getFinancials('TSM');
          await sources.pass();
          assert.equal((await sourceDocument('tradingview-quote', 'TSM'))?.status, 'ready');
          const tsm = tradingViewRows['NYSE:TSM'];
          const fixtureRelease = tsm.earnings_release_date;
          const fixtureNext = tsm.earnings_release_next_date;
          const announcedAtS = Math.floor((await dbNowMs()) / 1_000) - 3_600;
          const storedScanDates = async () => {
            const document = (await sourceDocument('tradingview', 'TSM'))?.document as
              | { earningsReleaseDate: number; earningsReleaseNextDate: number }
              | undefined;
            return [document?.earningsReleaseDate, document?.earningsReleaseNextDate];
          };
          const setStoredScanDates = (releaseS: unknown, nextS: number) =>
            db.query(
              `update public.financials_documents
                  set document = jsonb_set(jsonb_set(document, '{earningsReleaseDate}', $1::jsonb),
                                           '{earningsReleaseNextDate}', $2::jsonb)
                where source = 'tradingview' and entity_key = 'TSM'`,
              [JSON.stringify(Number(releaseS) * 1_000), JSON.stringify(nextS * 1_000)],
            );
          try {
            // The release was announced for an hour ago; TradingView still shows the last one.
            tsm.earnings_release_next_date = announcedAtS;
            await setStoredScanDates(fixtureRelease, announcedAtS);
            await db.query(
              `update public.financials_symbols
                  set tradingview_checked_at = now() - interval '2 hours'
                where symbol = 'TSM'`,
            );
            await db.query(
              `update public.financials_documents set checked_at = now() - interval '2 hours'
                where source = 'tradingview-quote' and entity_key = 'TSM'`,
            );
            assert.equal(await enqueueEarningsRefresh(db), 1, 'the announced date has passed');
            sources.time.nowMs += QUOTE_SPACING_MS;
            const early = await sources.pass();
            assert.equal(early.summary.quoteSessions, 0, 'nothing published yet');
            assert.deepEqual(await storedScanDates(), [
              Number(fixtureRelease) * 1_000,
              announcedAtS * 1_000,
            ]);
            assert.equal(await enqueueEarningsRefresh(db), 0, 'checked moments ago');

            // TradingView publishes. The trigger cycle 31 minutes after that check, still after the
            // announced date, asks again.
            tsm.earnings_release_date = announcedAtS;
            tsm.earnings_release_next_date = announcedAtS + 90 * 24 * 3_600;
            await db.query(
              `update public.financials_symbols
                  set tradingview_checked_at = now() - interval '31 minutes'
                where symbol = 'TSM'`,
            );
            assert.equal(await enqueueEarningsRefresh(db), 1, 'still announced: asked again');
            assert.equal((await symbolRow('TSM')).priority, 1);
            sources.time.nowMs += QUOTE_SPACING_MS;
            const published = await sources.pass();
            assert.equal(
              published.summary.quoteSessions,
              1,
              'reported since the quote was confirmed',
            );
            assert.deepEqual(await storedScanDates(), [
              announcedAtS * 1_000,
              (announcedAtS + 90 * 24 * 3_600) * 1_000,
            ]);

            // The document rolled: no more requests, however long ago the check was.
            await db.query(
              `update public.financials_symbols
                  set tradingview_checked_at = now() - interval '31 minutes'
                where symbol = 'TSM'`,
            );
            assert.equal(await enqueueEarningsRefresh(db), 0, 'published');
          } finally {
            tsm.earnings_release_date = fixtureRelease;
            tsm.earnings_release_next_date = fixtureNext;
          }
          // The fixture's scan document again, for what follows.
          await requestRefresh('TSM', 'NYSE');
          sources.time.nowMs += QUOTE_SPACING_MS;
          await sources.pass();
        },
      );

      await t.test(
        'T-R8: a stop mid-session records nothing and hands the claim back',
        async () => {
          await resetSources();
          const sources = createSources();
          const stopped = new AbortController();
          if (sources.quote) {
            sources.quote.state.behaviour = 'hang';
            sources.quote.state.onHang = () =>
              stopped.abort(new Error('Financials worker is stopped.'));
          }
          await sources.publish();
          await getFinancials('AAOI');
          const { summary } = await sources.pass({ signal: stopped.signal });
          assert.deepEqual(
            { completed: summary.completed, failed: summary.failed, postponed: summary.postponed },
            { completed: 0, failed: 0, postponed: 1 },
          );
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.locked_until, null);
          assert.ok(row.requested_at instanceof Date);
          assert.ok(Number(row.retry_in_seconds) <= 0, 'claimable again at once');
          assert.equal(await sourceDocument('tradingview-quote', 'AAOI'), undefined);
          assert.equal(await failureRow('tradingview-quote', 'AAOI'), undefined);
          assert.equal(sources.quote?.state.failures, 0);
          await clearRequests();
        },
      );

      await t.test(
        'T-R9: a pass that crosses into the quiet window opens no socket; the quote waits',
        async () => {
          await resetSources();
          // 07:54:58 in Jerusalem (UTC+3): the scan request carries the pass past 07:55.
          const sources = createSources({ startMs: Date.UTC(2026, 9, 9, 4, 54, 58) });
          await sources.publish();
          await getFinancials('AAOI');
          const scanAcrossTheWindow = async (tickers: string[]) => {
            sources.time.nowMs += 5_000;
            return tradingView.fetchHistory(tickers);
          };
          const { summary } = await sources.pass({ fetchHistory: scanAcrossTheWindow });
          assert.equal(summary.quoteSessions, 0);
          assert.equal(summary.completed, 0, 'SEC postponed itself to the window end');
          assert.equal(summary.postponed, 1);
          assert.equal((await symbolRow('AAOI')).attempts, 0);
          assert.equal(await sourceDocument('tradingview-quote', 'AAOI'), undefined);
          // After the window the quote is still due, and the next pass fetches it.
          sources.time.nowMs = Date.UTC(2026, 9, 9, 5, 50, 1);
          await passTime('1 hour');
          await sources.publish();
          const after = await sources.pass();
          assert.equal(after.summary.completed, 1);
          assert.equal(after.summary.quoteSessions, 1);
          assert.equal((await sourceDocument('tradingview-quote', 'AAOI'))?.status, 'ready');
        },
      );

      await t.test(
        'T-R10: a poison ticker backs off alone and never reopens the shared circuit',
        async () => {
          await resetSources();
          const sources = createSources();
          if (sources.quote) sources.quote.state.behaviour = 'timeout';
          await sources.publish();
          await getFinancials('AAOI');
          await sources.pass();
          assert.deepEqual(await failureRow('tradingview-quote', 'AAOI'), {
            attempts: 1,
            last_error: 'quote: TradingView quote timeout',
            retry_minutes: 30,
          });
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'timeout',
            failures: 1,
            paused_minutes: 5,
          });
          // The circuit ends; the ticker still backs off: views raise nothing, no socket opens.
          sources.time.nowMs += 6 * MINUTE_MS;
          await sources.publish();
          assert.equal((await sourceStatusRow('tradingview-quote'))?.state, 'enabled');
          for (let view = 1; view <= 3; view += 1) {
            const { body } = await getFinancials('AAOI');
            assert.equal(body.sections.quote, 'failed');
            assert.equal(body.refreshing, false);
            assert.equal((await symbolRow('AAOI')).requested_at, null);
            await sources.pass();
          }
          assert.equal(sources.quote?.state.sessions.length, 1);
          assert.equal(sources.quote?.state.failures, 1, 'no escalation past the first pause');

          // A Yahoo symbol answering 5xx every time: the same.
          await resetSources();
          const yahooOnly = createSources({ quote: false });
          yahooOnly.yahoo?.state.behaviour.set('AAPL', 'server-error');
          await yahooOnly.publish();
          assert.equal((await getFinancials('AAPL')).body.sections.yahooDividends, 'pending');
          await yahooOnly.pass();
          assert.deepEqual(await failureRow('yahoo-dividends', 'AAPL'), {
            attempts: 1,
            last_error: 'yahoo: Yahoo returned HTTP 502.',
            retry_minutes: 30,
          });
          assert.deepEqual(await sourceStatusRow('yahoo-dividends'), {
            state: 'paused',
            reason: 'server-error',
            failures: 1,
            paused_minutes: 5,
          });
          yahooOnly.time.nowMs += 6 * MINUTE_MS;
          await yahooOnly.publish();
          for (let view = 1; view <= 3; view += 1) {
            const { body } = await getFinancials('AAPL');
            assert.equal(body.sections.yahooDividends, 'failed');
            assert.equal((await symbolRow('AAPL')).requested_at, null);
            await yahooOnly.pass();
          }
          assert.equal(yahooOnly.yahoo?.state.requests.length, 1);
          assert.equal(yahooOnly.yahoo?.state.failures, 1);
        },
      );

      await t.test(
        'T-R11: a paused quote whose payouts are current sends nobody to Yahoo',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          await getFinancials('AAPL');
          await sources.pass();
          sources.quote?.reportProtocolFailure('a pause from another pass');
          await sources.publish();
          const { body } = await getFinancials('AAPL');
          assert.equal(body.sections.quote, 'ready');
          assert.equal(body.sections.yahooDividends, 'unavailable');
          assert.equal(body.yahooDividends, null);
          assert.equal(body.refreshing, false);
          await requestRefresh('AAPL', 'NASDAQ');
          const { summary } = await sources.pass();
          assert.equal(summary.yahooRequests, 0);
        },
      );

      await t.test(
        'T-R12: a healthy socket one ex-date behind the scan still keeps Yahoo out',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', {
            exDates: ['2026-05-11', '2026-08-09'],
          });
          await sources.publish();
          await getFinancials('AAPL');
          await sources.pass();
          const { body } = await getFinancials('AAPL');
          assert.equal(body.sections.yahooDividends, 'unavailable');
          assert.equal(body.yahooDividends, null);
          await requestRefresh('AAPL', 'NASDAQ');
          const { summary } = await sources.pass();
          assert.equal(summary.yahooRequests, 0);
          assert.deepEqual(sources.yahoo?.state.requests, []);
        },
      );

      await t.test(
        'T-R13: a frozen payout table is covered by Yahoo until the quote serves again',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', {
            exDates: ['2026-02-09', '2026-05-11'],
          });
          await sources.publish();
          await getFinancials('AAPL');
          await sources.pass();
          // Paused for hours, while the scan names a distribution the quote has not seen.
          sources.quote?.reportProtocolFailure('paused for hours');
          await sources.publish();
          const frozen = (await getFinancials('AAPL')).body;
          assert.equal(frozen.sections.yahooDividends, 'pending');
          assert.equal(frozen.refreshing, true);
          const { summary } = await sources.pass();
          assert.equal(summary.yahooRequests, 1);
          const covered = (await getFinancials('AAPL')).body;
          assert.equal(covered.sections.quote, 'ready');
          assert.equal(covered.sections.yahooDividends, 'ready');
          assert.equal(covered.yahooDividends.source, 'yahoo-dividends');

          // Recovery: the pause ends and a served pass brings the payouts up to date.
          sources.time.nowMs += 6 * HOUR_MS + MINUTE_MS;
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          await db.query(
            `update public.financials_documents set checked_at = now() - interval '25 hours'
              where source = 'tradingview-quote' and entity_key = 'AAPL'`,
          );
          assert.equal((await getFinancials('AAPL')).body.refreshing, true);
          const served = await sources.pass();
          assert.equal(served.summary.quoteSessions, 1);
          assert.equal(served.summary.yahooRequests, 0);
          const recovered = (await getFinancials('AAPL')).body;
          assert.equal(recovered.sections.yahooDividends, 'unavailable');
          assert.equal(recovered.yahooDividends, null);
        },
      );

      await t.test('T-R14: a depositary receipt never falls back to Yahoo', async () => {
        await resetSources();
        const sources = createSources({ quote: false });
        await sources.publish();
        const { body } = await getFinancials('TSM');
        assert.equal(body.sections.quote, 'unavailable');
        assert.equal(body.sections.yahooDividends, 'unavailable');
        assert.equal(body.refreshing, false);
        await requestRefresh('TSM', 'NYSE');
        const { summary } = await sources.pass();
        assert.equal(summary.yahooRequests, 0);
      });

      await t.test(
        'T-R15: a spent hour publishes `budget` from the step and clears without escalating',
        async () => {
          await resetSources();
          await db.query('truncate public.financials_runs');
          // 59 sessions in the last hour, as a new leader reads them from the runs.
          await db.query(
            `insert into public.financials_runs (started_at, status, quote_sessions, quote_symbols)
             select now() - make_interval(secs => 50 * 60 - i * 30), 'succeeded', 1, 1
               from generate_series(1, 59) as i`,
          );
          const sources = createSources();
          sources.quote?.restore(
            null,
            await selectSourceRunCounts(db, sources.time.now()),
            sources.time.now(),
          );
          await sources.publish();
          assert.equal((await sourceStatusRow('tradingview-quote'))?.state, 'enabled');
          const noSec = { sec: sec.createClient(undefined) };
          // The 60th session.
          await getFinancials('AAOI');
          assert.equal((await sources.pass(noSec)).summary.quoteSessions, 1);
          // A view in that instant still raises; the 61st step finds the hour spent and
          // publishes `paused` before returning.
          assert.equal((await getFinancials('BRK.B')).body.sections.quote, 'pending');
          sources.time.nowMs += QUOTE_SPACING_MS;
          const { summary } = await sources.pass(noSec);
          assert.equal(summary.quoteSessions, 0);
          assert.equal(summary.completed, 1);
          const paused = await sourceStatusRow('tradingview-quote');
          assert.equal(paused?.state, 'paused');
          assert.equal(paused?.reason, 'budget');
          assert.equal(paused?.failures, 0, 'a budget pause never escalates');
          assert.ok(Number(paused?.paused_minutes) >= 9 && Number(paused?.paused_minutes) <= 11);
          const quiet = (await getFinancials('BRK.B')).body;
          assert.equal(quiet.sections.quote, 'unavailable');
          assert.equal((await symbolRow('BRK.B')).requested_at, null);

          // A restart keeps the count: the 60th run is on record, and a new client is spent too.
          await db.query(
            `insert into public.financials_runs (status, quote_sessions, quote_symbols)
             values ('succeeded', 1, 1)`,
          );
          const restarted = createQuoteClientDouble(sources.time);
          const nowMs = sources.time.now();
          restarted.restore(
            (await selectFinancialsSourceStatus(db, nowMs)).find(
              (status) => status.source === 'tradingview-quote',
            ) ?? null,
            await selectSourceRunCounts(db, nowMs),
            nowMs,
          );
          assert.equal(restarted.isAvailable(nowMs), false);

          // Once the oldest session leaves the hour, the gate opens with no escalation.
          sources.time.nowMs += 11 * MINUTE_MS;
          await sources.publish();
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'enabled',
            reason: null,
            failures: 0,
            paused_minutes: null,
          });
          assert.equal((await getFinancials('BRK.B')).body.sections.quote, 'pending');
          assert.equal((await sources.pass(noSec)).summary.quoteSessions, 1);
          assert.equal((await sourceDocument('tradingview-quote', 'BRK.B'))?.status, 'ready');
          await db.query('truncate public.financials_runs');
        },
      );

      await t.test(
        'T-R16: spacing is a wait; views during it share the next socket (worker loop)',
        async () => {
          await resetSources();
          await db.query('truncate public.financials_runs');
          const time = createSourceClock(NOON_MS);
          const quote = createQuoteClientDouble(time);
          const scans: Array<{ atMs: number; tickers: string[] }> = [];
          const secRequests: Array<{ atMs: number; url: string }> = [];
          const views: Array<{ atMs: number; symbol: string }> = [];
          const view = async (symbol: string): Promise<void> => {
            views.push({ atMs: time.now(), symbol });
            assert.equal((await getFinancials(symbol)).body.sections.quote, 'pending', symbol);
          };
          const worker = new FinancialsWorker(
            db,
            { batchSize: 10, idlePollMs: 15_000, prewarmCount: 0, tradingviewTimeoutMs: 5_000 },
            {
              sec: new SecEdgarClient({
                userAgent: CONTACT_USER_AGENT,
                spacingMs: 0,
                timeoutMs: 5_000,
                fetch: (async (input: string | URL | Request) => {
                  secRequests.push({ atMs: time.now(), url: String(input) });
                  return sec.fetch(input);
                }) as typeof fetch,
                now: time.now,
                warn: () => {},
              }),
              fetchHistory: (tickers, options) => {
                scans.push({ atMs: time.now(), tickers: [...tickers] });
                return tradingView.fetchHistory(tickers, options);
              },
              now: time.now,
              wait: time.wait,
              quoteClient: quote,
              normalizeQuote: normalizeQuoteDouble,
              normalizeYahoo: normalizeYahooDouble,
            },
          );
          // The status rows a running worker has published, then A at 0 s, B 5 s later, and C
          // and D during B's wait for its socket slot.
          await writeFinancialsSourceStatus(
            db,
            [quote.snapshot(time.now()), disabledStatus('yahoo-dividends')],
            time.now(),
          );
          await view('AAOI');
          time.at(NOON_MS + 5_000, () => view('BRK.B'));
          time.at(NOON_MS + 10_000, () => view('AAPL'));
          time.at(NOON_MS + 15_000, () => view('DAL'));
          worker.start();
          try {
            const deadline = Date.now() + 20_000;
            while (quote.state.sessions.length < 3) {
              if (Date.now() > deadline) assert.fail('the worker never opened the third socket');
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            // A pass's last write is its run row's quote counts. Stopping once the third pass has
            // stored its quote documents can abort it before its SEC step asks for Apple.
            const finishedQuotePasses = async (): Promise<number> =>
              (
                await db.query<{ n: number }>(
                  `select count(*)::int as n from public.financials_runs where quote_sessions > 0`,
                )
              ).rows[0].n;
            while ((await finishedQuotePasses()) < 3) {
              if (Date.now() > deadline) assert.fail('the third pass never finished');
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
          } finally {
            await worker.stop();
          }
          const seconds = (atMs: number) => (atMs - NOON_MS) / 1_000;
          assert.deepEqual(
            scans.slice(0, 3).map((scan) => [seconds(scan.atMs), scan.tickers]),
            [
              [0, ['NASDAQ:AAOI']],
              [5, ['NYSE:BRK.B']],
              [35, ['NASDAQ:AAPL', 'NYSE:DAL']],
            ],
          );
          assert.deepEqual(
            quote.state.sessions
              .slice(0, 3)
              .map((session) => [seconds(session.atMs), session.tickers]),
            [
              [0, ['NASDAQ:AAOI']],
              // B's pass waited 25 s for the slot instead of skipping.
              [30, ['NYSE:BRK.B']],
              // C and D, viewed during that wait, were claimed together and shared one socket.
              [60, ['NASDAQ:AAPL', 'NYSE:DAL']],
            ],
          );
          // SEC for the third batch starts once its socket is done, 25 s after its claim.
          const appleSec = secRequests.find((request) => request.url.includes(APPLE_CIK));
          assert.equal(seconds(appleSec?.atMs ?? Number.NaN), 60);
          assert.deepEqual(
            views.map((entry) => [seconds(entry.atMs), entry.symbol]),
            [
              [0, 'AAOI'],
              [5, 'BRK.B'],
              [10, 'AAPL'],
              [15, 'DAL'],
            ],
          );
          // Never re-raised: B was served by its own pass.
          assert.equal((await symbolRow('BRK.B')).requested_at, null);
          assert.equal((await getFinancials('BRK.B')).body.sections.quote, 'ready');
          // One socket per pass on the run rows, with the tickers it asked.
          const runs = await db.query(
            `select quote_sessions, quote_symbols from public.financials_runs
              where quote_sessions > 0 order by started_at limit 3`,
          );
          assert.deepEqual(runs.rows, [
            { quote_sessions: 1, quote_symbols: 1 },
            { quote_sessions: 1, quote_symbols: 1 },
            { quote_sessions: 1, quote_symbols: 2 },
          ]);
          await clearRequests();
        },
      );

      await t.test(
        'T-R17: the viewed-stale quote trigger raises exactly the symbols isQuoteDue names',
        async () => {
          await resetSources();
          const quoteStates = [
            'none',
            'ready',
            'ready-stale',
            'empty',
            'empty-stale',
            'ready-other-schema',
            'ready-old-revision',
            'ready-reported-since',
            'ready-release-future',
          ] as const;
          const failureStates = ['none', 'backing-off', 'expired'] as const;
          const symbols: string[] = [];
          const nowMs = await dbNowMs();
          let index = 0;
          for (const quoteState of quoteStates) {
            for (const failureState of failureStates) {
              for (const viewKind of ['company', 'fund'] as const) {
                index += 1;
                const symbol = `P${String(index).padStart(3, '0')}`;
                symbols.push(symbol);
                await db.query(
                  `insert into public.symbol_directory
                     (symbol, name, exchange, instrument_type, instrument_typespecs, source_version)
                   values ($1, $1, 'NYSE', $2, $3, 'test')`,
                  [
                    symbol,
                    viewKind === 'fund' ? 'fund' : 'stock',
                    viewKind === 'fund' ? ['etf'] : ['common'],
                  ],
                );
                await db.query(
                  `insert into public.financials_symbols (symbol, exchange, view_kind, last_viewed_at)
                   values ($1, 'NYSE', $2, now())`,
                  [symbol, viewKind],
                );
                const release =
                  quoteState === 'ready-reported-since'
                    ? nowMs - HOUR_MS
                    : quoteState === 'ready-release-future'
                      ? nowMs + 24 * HOUR_MS
                      : Date.UTC(2026, 6, 30);
                await db.query(
                  `insert into public.financials_documents
                     (entity_kind, entity_key, source, schema_version, status, content_hash, document)
                   values ('symbol', $1, 'tradingview', $2, 'ready', repeat('a', 64), $3::jsonb)`,
                  [
                    symbol,
                    FINANCIALS_SCHEMA_VERSION,
                    JSON.stringify({ earningsReleaseDate: release }),
                  ],
                );
                if (quoteState !== 'none') {
                  const empty = quoteState.startsWith('empty');
                  const document = empty
                    ? null
                    : {
                        ...buildQuoteDocument(
                          `NYSE:${symbol}`,
                          {
                            earnings: 'ok',
                            reportDates: 'none',
                            forward: 'none',
                            dividends: 'none',
                          },
                          [],
                        ),
                        contentRevision:
                          quoteState === 'ready-old-revision'
                            ? TRADINGVIEW_QUOTE_CONTENT_REVISION - 1
                            : TRADINGVIEW_QUOTE_CONTENT_REVISION,
                      };
                  await db.query(
                    `insert into public.financials_documents
                       (entity_kind, entity_key, source, schema_version, status, content_hash,
                        document, checked_at)
                     values ('symbol', $1, 'tradingview-quote', $2, $3, $4, $5::jsonb,
                             now() - make_interval(secs => $6::double precision))`,
                    [
                      symbol,
                      quoteState === 'ready-other-schema'
                        ? FINANCIALS_SCHEMA_VERSION - 1
                        : FINANCIALS_SCHEMA_VERSION,
                      empty ? 'empty' : 'ready',
                      empty ? null : 'b'.repeat(64),
                      document === null ? null : JSON.stringify(document),
                      quoteState.endsWith('stale')
                        ? 25 * 3_600
                        : quoteState.startsWith('ready-re')
                          ? 2 * 3_600
                          : 60,
                    ],
                  );
                }
                if (failureState !== 'none') {
                  await db.query(
                    `insert into public.financials_source_failures
                       (symbol, source, attempts, next_attempt_at, last_error)
                     values ($1, 'tradingview-quote', 1,
                             now() + case when $2 then interval '20 minutes' else interval '-1 minute' end,
                             'quote: x')`,
                    [symbol, failureState === 'backing-off'],
                  );
                }
              }
            }
          }
          const states = await readSourceRefreshStates(db, symbols, {
            quote: FINANCIALS_DOCUMENT_STALE_MS,
            yahoo: FINANCIALS_DOCUMENT_STALE_MS,
          });
          const expected: string[] = [];
          for (const symbol of symbols) {
            const listing = await selectFinancialsListing(db, symbol);
            const stored = states.get(symbol);
            assert.ok(stored, symbol);
            const due = isQuoteDue(buildSourceRefreshState(listing, stored), {
              open: true,
              contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
            });
            if (due) expected.push(symbol);
          }
          // Every other registered symbol already waits in the queue, so only the matrix counts.
          await db.query(
            `update public.financials_symbols set requested_at = now(), priority = 0
              where not (symbol = any($1::text[]))`,
            [symbols],
          );
          const raised = await enqueueFinancialsQuoteViewedRefresh(db, {
            viewedWithinMs: 7 * 24 * HOUR_MS,
            staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
          });
          const requested = await db.query<{ symbol: string }>(
            `select symbol from public.financials_symbols
              where symbol = any($1::text[]) and requested_at is not null and priority = 2
              order by symbol`,
            [symbols],
          );
          assert.deepEqual(
            requested.rows.map((row) => row.symbol),
            expected,
          );
          assert.equal(raised, expected.length);
          // Every due row is a company not backing off; the matrix holds both answers.
          assert.ok(
            expected.length >= 10 && expected.length < symbols.length / 2,
            `${expected.length}`,
          );
          await db.query(
            'delete from public.financials_documents where entity_key = any($1::text[])',
            [symbols],
          );
          await db.query('delete from public.financials_symbols where symbol = any($1::text[])', [
            symbols,
          ]);
          await db.query('delete from public.symbol_directory where symbol = any($1::text[])', [
            symbols,
          ]);
          await clearRequests();
        },
      );

      await t.test(
        'T-R17b: the viewed fund trigger raises exactly the funds isFundDue names',
        async () => {
          await resetSources();
          const fundStates = [
            'none',
            'ready',
            'ready-stale',
            'empty',
            'empty-stale',
            'ready-other-schema',
            'ready-old-revision',
          ] as const;
          const failureStates = ['none', 'backing-off', 'expired'] as const;
          const symbols: string[] = [];
          let index = 0;
          for (const fundState of fundStates) {
            for (const failureState of failureStates) {
              for (const viewKind of ['company', 'fund'] as const) {
                index += 1;
                const symbol = `F${String(index).padStart(3, '0')}`;
                symbols.push(symbol);
                await db.query(
                  `insert into public.symbol_directory
                     (symbol, name, exchange, instrument_type, instrument_typespecs, source_version)
                   values ($1, $1, 'AMEX', $2, $3, 'test')`,
                  [
                    symbol,
                    viewKind === 'fund' ? 'fund' : 'stock',
                    viewKind === 'fund' ? ['etf'] : ['common'],
                  ],
                );
                await db.query(
                  `insert into public.financials_symbols (symbol, exchange, view_kind, last_viewed_at)
                   values ($1, 'AMEX', $2, now())`,
                  [symbol, viewKind],
                );
                if (fundState !== 'none') {
                  const empty = fundState.startsWith('empty');
                  const document = empty
                    ? null
                    : {
                        ...normalizeTradingViewFund(`AMEX:${symbol}`, {
                          legal_structure: 'open-ended-fund',
                          issuer: 'Example Advisors',
                        }).document,
                        contentRevision:
                          fundState === 'ready-old-revision'
                            ? TRADINGVIEW_FUND_CONTENT_REVISION - 1
                            : TRADINGVIEW_FUND_CONTENT_REVISION,
                      };
                  await db.query(
                    `insert into public.financials_documents
                       (entity_kind, entity_key, source, schema_version, status, content_hash,
                        document, checked_at)
                     values ('symbol', $1, 'tradingview-fund', $2, $3, $4, $5::jsonb,
                             now() - make_interval(secs => $6::double precision))`,
                    [
                      symbol,
                      fundState === 'ready-other-schema'
                        ? FINANCIALS_SCHEMA_VERSION - 1
                        : FINANCIALS_SCHEMA_VERSION,
                      empty ? 'empty' : 'ready',
                      empty ? null : 'c'.repeat(64),
                      document === null ? null : JSON.stringify(document),
                      fundState.endsWith('stale') ? 25 * 3_600 : 60,
                    ],
                  );
                }
                if (failureState !== 'none') {
                  await db.query(
                    `insert into public.financials_source_failures
                       (symbol, source, attempts, next_attempt_at, last_error)
                     values ($1, 'tradingview-fund', 1,
                             now() + case when $2 then interval '20 minutes' else interval '-1 minute' end,
                             'fund: x')`,
                    [symbol, failureState === 'backing-off'],
                  );
                }
              }
            }
          }
          const states = await readSourceRefreshStates(db, symbols, {
            quote: FINANCIALS_DOCUMENT_STALE_MS,
            yahoo: FINANCIALS_DOCUMENT_STALE_MS,
          });
          const expected: string[] = [];
          for (const symbol of symbols) {
            const listing = await selectFinancialsListing(db, symbol);
            const stored = states.get(symbol);
            assert.ok(stored, symbol);
            const due = isFundDue(buildSourceRefreshState(listing, stored), {
              open: true,
              contentRevision: TRADINGVIEW_FUND_CONTENT_REVISION,
            });
            if (due) expected.push(symbol);
          }
          await db.query(
            `update public.financials_symbols set requested_at = now(), priority = 0
              where not (symbol = any($1::text[]))`,
            [symbols],
          );
          const trigger = (fundGateOpen: boolean, seriesGateOpen: boolean) =>
            enqueueFinancialsFundViewedRefresh(db, {
              viewedWithinMs: 7 * 24 * HOUR_MS,
              staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
              fundGateOpen,
              seriesGateOpen,
            });
          assert.equal(await trigger(false, false), 0, 'both gates shut: nothing');
          const raised = await trigger(true, false);
          const requested = await db.query<{ symbol: string }>(
            `select symbol from public.financials_symbols
              where symbol = any($1::text[]) and requested_at is not null and priority = 2
              order by symbol`,
            [symbols],
          );
          assert.deepEqual(
            requested.rows.map((row) => row.symbol),
            expected,
          );
          assert.equal(raised, expected.length);
          // Every due row is a fund not backing off; the matrix holds both answers.
          assert.ok(expected.length >= 8 && expected.length < symbols.length / 2, `${expected.length}`);

          // The series gate alone: every fund without a series document is due.
          await db.query(
            'update public.financials_symbols set requested_at = null where symbol = any($1::text[])',
            [symbols],
          );
          const fundCount = symbols.length / 2;
          assert.equal(await trigger(false, true), fundCount);

          await db.query(
            'delete from public.financials_source_failures where symbol = any($1::text[])',
            [symbols],
          );
          await db.query(
            'delete from public.financials_documents where entity_key = any($1::text[])',
            [symbols],
          );
          await db.query('delete from public.financials_symbols where symbol = any($1::text[])', [
            symbols,
          ]);
          await db.query('delete from public.symbol_directory where symbol = any($1::text[])', [
            symbols,
          ]);
          await clearRequests();
        },
      );

      await t.test(
        'T-F1: a fund view raises its fund documents; one pass writes both and the view serves them',
        async () => {
          await resetSources();
          const fundStatus = (source: 'tradingview-fund' | 'tradingview-fund-series', revision: number) =>
            (nowMs: number): SourceStatusSnapshot => ({
              source,
              state: 'enabled',
              reason: null,
              pausedUntil: null,
              failures: 0,
              lastSuccessAt: nowMs,
              lastFailureAt: null,
              lastError: null,
              contentRevision: revision,
            });
          const fund = {
            enabled: true,
            sessionsSent: 0,
            symbolsSent: 0,
            isAvailable: () => true,
            fetchQuotes: async (tickers: readonly string[]) => {
              fund.sessionsSent += 1;
              fund.symbolsSent += tickers.length;
              return new Map(
                tickers.map((ticker): [string, QuoteSymbolAnswer] => [ticker, { kind: 'ok', values: {} }]),
              );
            },
            reportProtocolFailure: () => assert.fail('no canary verdict here'),
            snapshot: fundStatus('tradingview-fund', TRADINGVIEW_FUND_CONTENT_REVISION),
            restore: () => {},
          };
          const day = Date.UTC(2026, 9, 1, 13, 30) / 1000;
          const bars = (value: number) =>
            Array.from({ length: 5 }, (_, index) => ({
              i: index,
              v: [day + index * 86_400, value, value, value, value],
            }));
          const series = {
            enabled: true,
            sessionsSent: 0,
            symbolsSent: 0,
            isAvailable: () => true,
            fetchSeries: async (tickers: readonly string[]) => {
              series.sessionsSent += 1;
              series.symbolsSent += tickers.length;
              return new Map(
                tickers.map((ticker): [string, FundSeriesSymbolAnswer] => [
                  ticker,
                  {
                    kind: 'ok',
                    aum: { kind: 'ok', currency: 'USD', bars: bars(818e9) },
                    flows: { kind: 'ok', currency: 'USD', bars: bars(1e9) },
                  },
                ]),
              );
            },
            reportProtocolFailure: () => assert.fail('no canary verdict here'),
            snapshot: fundStatus('tradingview-fund-series', TRADINGVIEW_FUND_SERIES_CONTENT_REVISION),
            restore: () => {},
          };
          const publish = async (): Promise<void> => {
            await writeFinancialsHeartbeat(db, 'working');
            await writeFinancialsSourceStatus(
              db,
              [
                disabledStatus('tradingview-quote'),
                disabledStatus('yahoo-dividends'),
                fund.snapshot(NOON_MS),
                series.snapshot(NOON_MS),
              ],
              NOON_MS,
            );
          };
          await publish();
          // SPY's fund scan document is stored and fresh: the view is ready, the two fund
          // documents pending while the view's request waits.
          const before = await getFinancials('SPY');
          assert.equal(before.response.status, 200);
          assert.deepEqual(
            [before.body.sections.fund, before.body.sections.fundSeries, before.body.refreshing],
            ['pending', 'pending', true],
          );
          const { claims, summary } = await runPass({
            beat: publish,
            sources: {
              quote: null,
              yahoo: null,
              fund,
              fundSeries: series,
              normalizeQuote: normalizeQuoteDouble,
              normalizeYahoo: normalizeYahooDouble,
              normalizeFund: (ticker) =>
                normalizeTradingViewFund(ticker, {
                  legal_structure: 'unit-investment-trust',
                  issuer: 'Example Advisors',
                }),
              onStatementError: (error: unknown) => statementErrors.push(error),
            },
          });
          assert.deepEqual(
            claims.map((claim) => claim.symbol),
            ['SPY'],
          );
          assert.deepEqual(
            [summary.fundSessions, summary.fundSymbols, summary.fundSeriesSessions, summary.fundSeriesSymbols],
            [1, 1, 1, 1],
          );
          assert.equal((await sourceDocument('tradingview-fund', 'SPY'))?.status, 'ready');
          assert.equal((await sourceDocument('tradingview-fund-series', 'SPY'))?.status, 'ready');
          assert.deepEqual(statementErrors, []);
          // The worker's next read carries the series statuses I7 compares against.
          const spyState = (
            await readSourceRefreshStates(db, ['SPY'], {
              quote: FINANCIALS_DOCUMENT_STALE_MS,
              yahoo: FINANCIALS_DOCUMENT_STALE_MS,
            })
          ).get('SPY');
          assert.deepEqual(spyState?.fundSeriesBlocks, { aum: 'ok', flows: 'ok' });
          // No logo client in this pass: the document holds no logo ids, so none can be lost.
          assert.equal(spyState?.fundHasLogoIds, false);
          await db.query(
            `update public.financials_documents
                set document = jsonb_set(document, '{holdings,logoIds}', '[]'::jsonb)
              where source = 'tradingview-fund' and entity_key = 'SPY'`,
          );
          const withLogos = await readSourceRefreshStates(db, ['SPY'], {
            quote: FINANCIALS_DOCUMENT_STALE_MS,
            yahoo: FINANCIALS_DOCUMENT_STALE_MS,
          });
          assert.equal(withLogos.get('SPY')?.fundHasLogoIds, true);

          const after = await getFinancials('SPY');
          assert.deepEqual(
            [after.body.sections.fund, after.body.sections.fundSeries, after.body.refreshing],
            ['ready', 'ready', false],
          );
          assert.equal(after.body.fund.legalStructure, 'unit-investment-trust');
          assert.equal(after.body.fundSeries.aum.days.length, 5);
          assert.equal(after.body.fundScan.kind, 'fund-scan');
          await db.query(
            "delete from public.financials_documents where source in ('tradingview-fund', 'tradingview-fund-series')",
          );
          await clearRequests();
        },
      );

      await t.test(
        'T-R19: a viewed revision-1 document is served while refreshing, then refetched to revision 2 in one pass',
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          // AAPL's quote document as a Phase 4 worker stored it: fresh and ready, without blocks.
          const {
            profile: _profile,
            segments: _segments,
            ...phase4Document
          } = buildQuoteDocument(
            'NASDAQ:AAPL',
            { earnings: 'ok', reportDates: 'ok', forward: 'none', dividends: 'ok' },
            AAPL_PAYOUTS,
          );
          await writeFinancialsDocument(db, {
            source: 'tradingview-quote',
            entityKey: 'AAPL',
            document: { ...phase4Document, contentRevision: 1 },
            asOf: '2026-07-30',
          });

          // The view serves the revision-1 text as stored and asks the worker for revision 2.
          const before = (await getFinancials('AAPL')).body;
          assert.equal(before.sections.quote, 'ready');
          assert.equal(before.refreshing, true);
          assert.equal(before.quote.contentRevision, 1);
          assert.equal('profile' in before.quote, false);
          assert.equal((await symbolRow('AAPL')).requested_at !== null, true);

          const { claims, summary } = await sources.pass();
          assert.deepEqual(
            claims.map((claim) => claim.symbol),
            ['AAPL'],
          );
          assert.deepEqual(
            [
              summary.completed,
              summary.quoteSessions,
              summary.quoteSymbols,
              summary.sourceFailures,
            ],
            [1, 1, 1, 0],
          );
          assert.deepEqual(
            sources.quote?.state.sessions.map((session) => session.tickers),
            [['NASDAQ:AAPL']],
          );

          const after = (await getFinancials('AAPL')).body;
          assert.equal(after.refreshing, false);
          assert.equal(after.quote.contentRevision, TRADINGVIEW_QUOTE_CONTENT_REVISION);
          assert.equal(after.quote.profile.status, 'ok');
          assert.equal(after.quote.segments.bySource.status, 'ok');
          assert.equal(after.quote.segments.byCountry.status, 'ok');
          assert.equal(statementErrors.length, 0);
        },
      );

      await t.test(
        "T-R20: a symbol description call with no answer keeps the stored text; an answer without text gives the quote's",
        async () => {
          await resetSources();
          const sources = createSources();
          sources.quote?.state.content.set('NASDAQ:AAPL', { exDates: AAPL_PAYOUTS });
          await sources.publish();
          let answer = async (): Promise<string | null> => 'The chart text.';
          const symbolDescription: FinancialsSymbolDescriptionClient = {
            fetchDescription: () => answer(),
          };
          /** A view finds AAPL's quote document stale; the pass it asks for writes the About. */
          const passAfterView = async () => {
            await db.query(
              `update public.financials_documents set checked_at = now() - interval '25 hours'
                where source = 'tradingview-quote' and entity_key = 'AAPL'`,
            );
            await getFinancials('AAPL');
            const { summary } = await sources.pass({
              sources: { ...sources.sourcesContext, symbolDescription },
            });
            assert.deepEqual(
              [summary.completed, summary.quoteSessions, summary.sourceFailures],
              [1, 1, 0],
            );
            const row = await sourceDocument('tradingview-quote', 'AAPL');
            const { about, aboutSource } = (row?.document as TradingViewQuoteDocument).profile!;
            return { about, aboutSource, contentHash: row?.content_hash };
          };

          await getFinancials('AAPL');
          await sources.pass({ sources: { ...sources.sourcesContext, symbolDescription } });
          const described = await sourceDocument('tradingview-quote', 'AAPL');
          assert.equal(
            (described?.document as TradingViewQuoteDocument).profile?.aboutSource,
            'symbol-description',
          );

          // A failed call keeps the stored text: the document is unchanged.
          answer = async () => {
            throw new Error('TradingView symbol description returned HTTP 500.');
          };
          assert.deepEqual(await passAfterView(), {
            about: 'The chart text.',
            aboutSource: 'symbol-description',
            contentHash: described?.content_hash,
          });

          // No text (a 404): the quote's text replaces it.
          answer = async () => null;
          const quoteText = await passAfterView();
          assert.deepEqual([quoteText.about, quoteText.aboutSource], ['A test company.', 'quote']);

          // A stored quote text is not kept by a failed call; a later answer replaces it.
          answer = async () => {
            throw new Error('TradingView symbol description timed out after 5000 ms.');
          };
          assert.deepEqual(await passAfterView(), quoteText);
          answer = async () => 'The new chart text.';
          const renewed = await passAfterView();
          assert.deepEqual(
            [renewed.about, renewed.aboutSource],
            ['The new chart text.', 'symbol-description'],
          );
          assert.equal(statementErrors.length, 0);
        },
      );

      // -------------------------------------------------------------------------------------
      // The passes whose outcome S1's real clients decide, run with them: the quote client over
      // a socket replaying the captured session, the Yahoo client over a stubbed fetch, both on
      // the sources' clock, and the real normalizers.
      // -------------------------------------------------------------------------------------

      const createRealSources = (options: { quote?: boolean; startMs?: number } = {}) => {
        const time = createSourceClock(options.startMs ?? NOON_MS);
        const sleep = async (ms: number, signal?: AbortSignal): Promise<void> => {
          signal?.throwIfAborted();
          await time.wait(ms);
        };
        const socket = createCapturedQuoteSockets(time.now);
        const yahooRequests: string[] = [];
        /** Each Yahoo spelling's answer; any other is a 404. */
        const yahooAnswers = new Map<string, () => Response>();
        const quote = new TradingViewQuoteClient({
          enabled: options.quote !== false,
          socketFactory: socket.factory,
          now: time.now,
          sleep,
          warn: () => {},
          error: () => {},
          connectTimeoutMs: 40,
          answerTimeoutMs: 40,
        });
        const yahoo = new YahooDividendsClient({
          enabled: true,
          fetch: (async (input: string | URL | Request) => {
            yahooRequests.push(String(input));
            const spelling = decodeURIComponent(new URL(String(input)).pathname.split('/').at(-1)!);
            return yahooAnswers.get(spelling)?.() ?? new Response('', { status: 404 });
          }) as typeof fetch,
          now: time.now,
          sleep,
          warn: () => {},
        });
        const beats: number[] = [];
        /** The worker's heartbeat: both clients' status rows, on the sources' clock. */
        const publish = async (): Promise<void> => {
          beats.push(time.now());
          await writeFinancialsHeartbeat(db, 'working');
          await writeFinancialsSourceStatus(
            db,
            [quote.snapshot(time.now()), yahoo.snapshot(time.now())],
            time.now(),
          );
        };
        const sourcesContext = {
          quote,
          yahoo,
          normalizeQuote: normalizeTradingViewQuote,
          normalizeYahoo: normalizeYahooDividends,
          onStatementError: (error: unknown) => statementErrors.push(error),
        };
        const pass = (overrides: Partial<FinancialsRefreshContext> = {}) =>
          runPass({ now: time.now, beat: publish, sources: sourcesContext, ...overrides });
        return {
          time,
          quote,
          yahoo,
          socket: socket.state,
          yahooRequests,
          yahooAnswers,
          beats,
          publish,
          pass,
        };
      };
      const secondsAfterNoon = (atMs: number): number => (atMs - NOON_MS) / 1_000;
      const noSec = () => ({ sec: sec.createClient(undefined) });

      await t.test(
        'T-R1 with the real clients: the captured session fills the quote documents once',
        async () => {
          await resetSources();
          const sources = createRealSources();
          await sources.publish();
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            assert.equal((await getFinancials(symbol)).body.sections.quote, 'pending', symbol);
          }
          // The 2026-10-11 capture never asked for the profile and segment fields: the session
          // logs its warning once per block and still writes every document.
          const warnings: unknown[] = [];
          const consoleWarn = console.warn;
          console.warn = (message: unknown) => warnings.push(message);
          let pass: Awaited<ReturnType<typeof sources.pass>>;
          try {
            pass = await sources.pass();
          } finally {
            console.warn = consoleWarn;
          }
          assert.deepEqual(warnings, [
            '[scanner] financials quote session: profile fields absent',
            '[scanner] financials quote session: revenue_seg_by_business_h absent',
            '[scanner] financials quote session: revenue_seg_by_region_h absent',
          ]);
          const { claims, summary } = pass;
          assert.deepEqual(
            claims.map((claim) => claim.symbol),
            ['AAPL', 'AAOI', 'BRK.B'],
          );
          assert.deepEqual(
            {
              completed: summary.completed,
              quoteSessions: summary.quoteSessions,
              quoteSymbols: summary.quoteSymbols,
              yahooRequests: summary.yahooRequests,
              sourceFailures: summary.sourceFailures,
            },
            {
              completed: 3,
              quoteSessions: 1,
              quoteSymbols: 3,
              yahooRequests: 0,
              sourceFailures: 0,
            },
          );
          assert.deepEqual(
            sources.socket.sockets.map((socket) => ({
              headers: socket.headers,
              asked: socket.asked,
            })),
            [
              {
                headers: { Origin: 'https://www.tradingview.com' },
                asked: ['NASDAQ:AAPL', 'NASDAQ:AAOI', 'NYSE:BRK.B'],
              },
            ],
          );
          const apple = (await getFinancials('AAPL')).body;
          assert.equal(apple.sections.quote, 'ready');
          // The serving quote covers AAPL's payouts: Yahoo is neither asked nor spliced.
          assert.equal(apple.sections.yahooDividends, 'unavailable');
          assert.equal(apple.refreshing, false);
          assert.equal(apple.quote.ticker, 'NASDAQ:AAPL');
          assert.deepEqual(apple.quote.groups, {
            earnings: 'ok',
            reportDates: 'ok',
            forward: 'ok',
            dividends: 'ok',
          });
          assert.equal(apple.quote.forward.ntm['book-value-per-share'], 37.210823);
          assert.equal(apple.quote.dividends.at(-1).exDate, '2026-08-10');
          assert.equal(apple.quote.contentRevision, TRADINGVIEW_QUOTE_CONTENT_REVISION);
          assert.equal(apple.quote.profile.status, 'absent');
          assert.deepEqual(sources.yahooRequests, []);
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'enabled',
            reason: null,
            failures: 0,
            paused_minutes: null,
          });

          // A day later another session (another id) answers the same: only checked_at moves.
          const before = await sourceDocument('tradingview-quote', 'AAPL');
          await db.query(
            `update public.financials_documents set checked_at = now() - interval '25 hours'
              where source = 'tradingview-quote' and entity_key = 'AAPL'`,
          );
          assert.equal((await getFinancials('AAPL')).body.refreshing, true);
          assert.equal((await sources.pass()).summary.quoteSessions, 1);
          const after = await sourceDocument('tradingview-quote', 'AAPL');
          assert.equal(after?.content_hash, before?.content_hash);
          assert.deepEqual(after?.fetched_at, before?.fetched_at);
          assert.ok((after?.checked_at as Date) > (before?.checked_at as Date));
          assert.equal(sources.socket.sockets.length, 2);
          assert.equal(statementErrors.length, 0);
        },
      );

      await t.test(
        'T-R2 and T-R3 with the real clients: a refused handshake pauses the source, views cost nothing',
        async () => {
          await resetSources();
          const sources = createRealSources();
          sources.socket.mode = 'refuse';
          await sources.publish();
          tradingView.requests.length = 0;
          await getFinancials('AAOI');
          const { summary } = await sources.pass();
          assert.deepEqual(
            {
              completed: summary.completed,
              failed: summary.failed,
              postponed: summary.postponed,
              quoteSessions: summary.quoteSessions,
              sourceFailures: summary.sourceFailures,
              tradingviewPause: summary.tradingviewPause,
            },
            {
              completed: 1,
              failed: 0,
              postponed: 0,
              quoteSessions: 1,
              sourceFailures: 0,
              tradingviewPause: null,
            },
          );
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.last_error, null);
          assert.equal(row.requested_at, null);
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'refused',
            failures: 1,
            paused_minutes: 30,
          });
          assert.equal(await failureRow('tradingview-quote', 'AAOI'), undefined, 'nobody charged');
          for (let view = 1; view <= 4; view += 1) {
            const { body } = await getFinancials('AAOI');
            assert.equal(body.sections.quote, 'unavailable');
            assert.equal(body.refreshing, false);
            await sources.pass();
          }
          assert.equal(tradingView.requests.length, 1, 'one scan request in all');
          assert.equal(sources.socket.sockets.length, 1);
          // The next refusal, once the pause is over, doubles it.
          sources.time.nowMs += 31 * MINUTE_MS;
          await sources.publish();
          assert.equal((await getFinancials('AAOI')).body.sections.quote, 'pending');
          await sources.pass();
          assert.equal(sources.socket.sockets.length, 2);
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'refused',
            failures: 2,
            paused_minutes: 60,
          });
        },
      );

      await t.test(
        'T-R8 with the real client: a stop mid-session closes the socket and hands the claim back',
        async () => {
          await resetSources();
          const sources = createRealSources();
          const stopped = new AbortController();
          sources.socket.mode = 'mute';
          sources.socket.onAdd = () => stopped.abort(new Error('Financials worker is stopped.'));
          await sources.publish();
          await getFinancials('AAOI');
          const { summary } = await sources.pass({ signal: stopped.signal });
          assert.deepEqual(
            { completed: summary.completed, failed: summary.failed, postponed: summary.postponed },
            { completed: 0, failed: 0, postponed: 1 },
          );
          // The socket had opened, so it is on the budget; nothing else is recorded.
          assert.equal(summary.quoteSessions, 1);
          const row = await symbolRow('AAOI');
          assert.equal(row.attempts, 0);
          assert.equal(row.locked_until, null);
          assert.ok(Number(row.retry_in_seconds) <= 0, 'claimable again at once');
          assert.equal(await sourceDocument('tradingview-quote', 'AAOI'), undefined);
          assert.equal(await failureRow('tradingview-quote', 'AAOI'), undefined);
          const snapshot = sources.quote.snapshot(sources.time.now());
          assert.equal(snapshot.state, 'enabled');
          assert.equal(snapshot.failures, 0);
          await clearRequests();
        },
      );

      await t.test(
        'T-R10 with the real clients: an unanswered ticker backs off alone; so does a Yahoo 5xx',
        async () => {
          await resetSources();
          const sources = createRealSources();
          // Alone in its session nothing settles: the session times out and charges it.
          sources.socket.mode = 'mute';
          await sources.publish();
          await getFinancials('AAOI');
          await sources.pass();
          assert.deepEqual(await failureRow('tradingview-quote', 'AAOI'), {
            attempts: 1,
            last_error: 'quote: TradingView quote session failed (timeout): no answer within 40 ms',
            retry_minutes: 30,
          });
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'timeout',
            failures: 1,
            paused_minutes: 5,
          });
          // After the circuit, views of it raise nothing and open nothing.
          sources.socket.mode = 'answer';
          sources.time.nowMs += 6 * MINUTE_MS;
          await sources.publish();
          for (let view = 1; view <= 3; view += 1) {
            const { body } = await getFinancials('AAOI');
            assert.equal(body.sections.quote, 'failed');
            assert.equal(body.refreshing, false);
            assert.equal((await symbolRow('AAOI')).requested_at, null);
            await sources.pass();
          }
          assert.equal(sources.socket.sockets.length, 1);
          // Beside an answered ticker, an unanswered one (DAL is not in the capture) is its own
          // failure: no circuit, and the escalation count starts over.
          await getFinancials('AAPL');
          await getFinancials('DAL');
          await sources.pass();
          assert.deepEqual(sources.socket.sockets[1]?.asked, ['NASDAQ:AAPL', 'NYSE:DAL']);
          assert.equal((await sourceDocument('tradingview-quote', 'AAPL'))?.status, 'ready');
          assert.deepEqual(await failureRow('tradingview-quote', 'DAL'), {
            attempts: 1,
            last_error: 'quote: no answer within 15 s',
            retry_minutes: 30,
          });
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'enabled',
            reason: null,
            failures: 0,
            paused_minutes: null,
          });

          // A Yahoo symbol answering 502 every time: charged, one 5-minute circuit, then it rests.
          await resetSources();
          const yahooOnly = createRealSources({ quote: false });
          yahooOnly.yahooAnswers.set('AAPL', () => new Response('', { status: 502 }));
          await yahooOnly.publish();
          assert.equal((await getFinancials('AAPL')).body.sections.yahooDividends, 'pending');
          await yahooOnly.pass();
          assert.deepEqual(await failureRow('yahoo-dividends', 'AAPL'), {
            attempts: 1,
            last_error: 'yahoo: Yahoo returned HTTP 502.',
            retry_minutes: 30,
          });
          assert.deepEqual(await sourceStatusRow('yahoo-dividends'), {
            state: 'paused',
            reason: 'server-error',
            failures: 1,
            paused_minutes: 5,
          });
          yahooOnly.time.nowMs += 6 * MINUTE_MS;
          await yahooOnly.publish();
          for (let view = 1; view <= 3; view += 1) {
            const { body } = await getFinancials('AAPL');
            assert.equal(body.sections.yahooDividends, 'failed');
            assert.equal((await symbolRow('AAPL')).requested_at, null);
            await yahooOnly.pass();
          }
          assert.equal(yahooOnly.yahooRequests.length, 1);
          assert.equal(yahooOnly.yahoo.snapshot(yahooOnly.time.now()).failures, 1);
        },
      );

      await t.test(
        'T-R6 with the real clients: with the quote off, AAPL gets its captured Yahoo events once',
        async () => {
          await resetSources();
          const sources = createRealSources({ quote: false });
          sources.yahooAnswers.set(
            'AAPL',
            () =>
              new Response(JSON.stringify(yahooAppleBody), {
                headers: { 'content-type': 'application/json' },
              }),
          );
          await sources.publish();
          const first = (await getFinancials('AAPL')).body;
          assert.equal(first.sections.quote, 'unavailable');
          assert.equal(first.sections.yahooDividends, 'pending');
          const { summary } = await sources.pass();
          assert.equal(summary.yahooRequests, 1);
          assert.equal(summary.quoteSessions, 0);
          const url = new URL(sources.yahooRequests[0]);
          assert.equal(`${url.origin}${url.pathname}`, `${YAHOO_CHART_BASE}/AAPL`);
          assert.equal(url.searchParams.get('period1'), String(Date.UTC(2018, 0, 1) / 1_000));
          assert.equal((await documentRow('yahoo-dividends', 'AAPL'))?.as_of, '2026-08-10');
          const second = (await getFinancials('AAPL')).body;
          assert.equal(second.sections.yahooDividends, 'ready');
          assert.equal(second.refreshing, false);
          assert.equal(second.yahooDividends.yahooSymbol, 'AAPL');
          assert.equal(second.yahooDividends.payouts.length, 35);
          assert.deepEqual(second.yahooDividends.payouts.at(-1), {
            exDate: '2026-08-10',
            amount: 0.27,
          });
          assert.equal((await symbolRow('AAPL')).requested_at, null);
          assert.equal((await sourceStatusRow('tradingview-quote'))?.state, 'disabled');
        },
      );

      await t.test(
        'T-R15 with the real client: a seeded hour and the symbol edge both publish `budget`',
        async () => {
          await resetSources();
          await db.query('truncate public.financials_runs');
          // 59 sessions in the last hour, as a new leader reads them from the runs.
          await db.query(
            `insert into public.financials_runs (started_at, status, quote_sessions, quote_symbols)
             select now() - make_interval(secs => 50 * 60 - i * 30), 'succeeded', 1, 1
               from generate_series(1, 59) as i`,
          );
          const sources = createRealSources();
          sources.quote.restore(
            null,
            await selectSourceRunCounts(db, sources.time.now()),
            sources.time.now(),
          );
          await sources.publish();
          assert.equal((await sourceStatusRow('tradingview-quote'))?.state, 'enabled');
          // The 60th session spends the hour, and no beat follows it.
          await getFinancials('AAOI');
          assert.equal((await sources.pass(noSec())).summary.quoteSessions, 1);
          assert.equal((await getFinancials('BRK.B')).body.sections.quote, 'pending');
          // The next step finds the gate shut and publishes `paused` before it returns.
          const { summary } = await sources.pass(noSec());
          assert.equal(summary.quoteSessions, 0);
          assert.equal(summary.completed, 1);
          const paused = await sourceStatusRow('tradingview-quote');
          assert.equal(paused?.state, 'paused');
          assert.equal(paused?.reason, 'budget');
          assert.equal(paused?.failures, 0, 'a budget pause never escalates');
          assert.ok(Number(paused?.paused_minutes) >= 10 && Number(paused?.paused_minutes) <= 11);
          assert.equal((await getFinancials('BRK.B')).body.sections.quote, 'unavailable');
          assert.equal((await symbolRow('BRK.B')).requested_at, null);
          // A restart keeps the count: the 60th run is on record, and a new client is spent too.
          await db.query(
            `insert into public.financials_runs (status, quote_sessions, quote_symbols)
             values ('succeeded', 1, 1)`,
          );
          const nowMs = sources.time.now();
          const restarted = new TradingViewQuoteClient({
            enabled: true,
            socketFactory: () => assert.fail('a spent client opened a socket'),
            now: sources.time.now,
            warn: () => {},
          });
          restarted.restore(
            (await selectFinancialsSourceStatus(db, nowMs)).find(
              (status) => status.source === 'tradingview-quote',
            ) ?? null,
            await selectSourceRunCounts(db, nowMs),
            nowMs,
          );
          assert.equal(restarted.isAvailable(nowMs), false);
          assert.equal(restarted.snapshot(nowMs).reason, 'budget');

          // The symbol edge: 598 of 600 asked. The gate reads open, the session for three more
          // tickers is refused, and the step publishes the pause.
          await resetSources();
          await db.query('truncate public.financials_runs');
          const edge = createRealSources();
          edge.quote.restore(
            null,
            [
              {
                startedAtMs: edge.time.now() - 10 * MINUTE_MS,
                quoteSessions: 1,
                quoteSymbols: 598,
                yahooRequests: 0,
              },
            ],
            edge.time.now(),
          );
          assert.equal(edge.quote.isAvailable(edge.time.now()), true);
          await edge.publish();
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            assert.equal((await getFinancials(symbol)).body.sections.quote, 'pending', symbol);
          }
          const refused = (await edge.pass(noSec())).summary;
          assert.equal(refused.completed, 3);
          assert.equal(refused.quoteSessions, 0);
          assert.equal(refused.sourceFailures, 0);
          assert.equal(edge.socket.sockets.length, 0);
          assert.deepEqual(await sourceStatusRow('tradingview-quote'), {
            state: 'paused',
            reason: 'budget',
            failures: 0,
            paused_minutes: 50,
          });
          for (const symbol of ['AAPL', 'AAOI', 'BRK.B']) {
            assert.equal(await failureRow('tradingview-quote', symbol), undefined, symbol);
            const { body } = await getFinancials(symbol);
            assert.equal(body.sections.quote, 'unavailable', symbol);
            assert.equal(body.refreshing, false, symbol);
          }
          await clearRequests();
        },
      );

      await t.test(
        'T-R16 with the real client: the next socket waits out the spacing, a beat on each side',
        async () => {
          await resetSources();
          const sources = createRealSources();
          await sources.publish();
          await getFinancials('AAOI');
          await sources.pass();
          sources.time.nowMs += 5_000;
          await getFinancials('BRK.B');
          sources.beats.length = 0;
          await sources.pass(noSec());
          assert.deepEqual(
            sources.socket.sockets.map((socket) => [secondsAfterNoon(socket.atMs), socket.asked]),
            [
              [0, ['NASDAQ:AAOI']],
              [30, ['NYSE:BRK.B']],
            ],
          );
          // No skip and no silent stretch: a beat before the 25 s wait and one after it.
          assert.deepEqual(sources.beats.map(secondsAfterNoon), [5, 30]);
          assert.equal((await sourceDocument('tradingview-quote', 'BRK.B'))?.status, 'ready');
          assert.equal((await symbolRow('BRK.B')).requested_at, null);
        },
      );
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
