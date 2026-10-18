import type { TradingViewHistoryDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import {
  toFinancialsSymbol,
  toTradingViewTicker,
} from '../../../packages/scanner-core/src/financials/identity.ts';
import { listTradingViewPeriodEnds } from '../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';

import { logHeldClientErrors, type Db, type DbQueryExecutor } from './db.ts';
import {
  chooseSettledClose,
  readNewYorkClock,
  resolvePricesBudgetMs,
  type FinancialsPrices,
} from './financials-closes.ts';
import {
  recordFinancialsView,
  selectFinancialsDocuments,
  selectFinancialsHeartbeat,
  selectFinancialsListing,
  selectFinancialsPrices,
  selectFinancialsSymbol,
  type FinancialsHeartbeat,
  type FinancialsListing,
  type FinancialsSymbolState,
  type StoredFinancialsDocument,
  type StoredFinancialsDocuments,
} from './financials-db.ts';
import { FINANCIALS_DOCUMENT_STALE_MS } from './financials-refresh.ts';
import {
  buildSourceRefreshState,
  isSourceRefreshDue,
  readFundSection,
  readFundSeriesSection,
  readQuoteSection,
  readYahooDividendsSection,
  SOURCE_STATUS_NOT_LIVE,
  type SourceSectionInputs,
  type SourceStatusView,
} from './financials-sources.ts';
import {
  selectFinancialsSourceReading,
  selectSourceTablesInstalled,
  type FinancialsSourceReading,
  type FinancialsSourceStatusReading,
} from './financials-sources-db.ts';
import { getQuietWindowRemainingMs } from './quiet-window.ts';

/**
 * `GET /financials?symbol=BRK.B`: what the worker has stored for a directory symbol, in the wire
 * shape of `app/procharts/types/financials.ts`. The types below mirror that file because the
 * scanner image does not contain the app.
 *
 * A view registers the symbol and asks the worker for a refresh (priority 0) when a document it
 * needs is missing or older than a day. The stored documents are read as text and spliced into
 * the response, so a ~200 KB document is never parsed on the event loop. A company's ready answer
 * also carries lake closes (`prices`) for the ratio tabs, read after the view is written, and the
 * quote and Yahoo documents (migration 045), which never decide ready, `no-data`, 503 or 202. A
 * fund's ready answer carries its scan document and, beside it, its fund and series documents
 * (migration 046); it is pending until the fund scan document is stored.
 */

export type {
  FinancialsCloseAtDate,
  FinancialsPrices,
  FinancialsSettledClose,
} from './financials-closes.ts';

type FinancialsSectionState = 'ready' | 'pending' | 'unavailable' | 'failed';

interface FinancialsSections {
  statements: FinancialsSectionState;
  tradingview: FinancialsSectionState;
  /** Sent with every ready answer; absent from 202 bodies. */
  prices?: FinancialsSectionState;
  /** Sent with every ready answer; absent from 202 bodies. `pending` only with `refreshing`. */
  quote?: FinancialsSectionState;
  /** As `quote`. `ready` only when the quote does not cover the payouts. */
  yahooDividends?: FinancialsSectionState;
  /** A fund's ready answers only. `pending` only with `refreshing`. */
  fund?: FinancialsSectionState;
  /** As `fund`. */
  fundSeries?: FinancialsSectionState;
}

type FinancialsUnavailableReason = 'not-listed' | 'unsupported-instrument' | 'no-data';

/** With no heartbeat this recent, nothing is going to fetch a symbol: 503 instead of 202. */
export const FINANCIALS_HEARTBEAT_STALE_MS = 2 * 60_000;
const PENDING_RETRY_MS = 2_000;
const MAX_PENDING_RETRY_MS = 10 * 60_000;
const WORKER_DOWN_RETRY_SECONDS = 30;
/** Every read here is a primary-key lookup; this only bounds a lock wait or a sick database. */
const STATEMENT_TIMEOUT_MS = 5_000;

export interface FinancialsAnswer {
  status: number;
  /** The JSON text to send. */
  body: string;
  headers: Record<string, string>;
}

export interface FinancialsReading {
  symbol: string;
  /** A listing whose view kind is `company` or `fund`. */
  listing: FinancialsListing;
  state: FinancialsSymbolState | null;
  documents: StoredFinancialsDocuments;
  heartbeat: FinancialsHeartbeat | null;
  /** The quote and Yahoo status rows; `null` while migration 045 is not applied. */
  sources: FinancialsSourceReading | null;
}

/** What the prices read produced, before it reaches the wire. */
export interface FinancialsPricesReading {
  /** `pending` only when the time budget ran out or was too small to start. */
  state: FinancialsSectionState;
  /** Non-null only with `ready`. */
  prices: FinancialsPrices | null;
}

/** A fund, an answer that is not ready, or reads switched off. */
export const PRICES_NOT_READ: FinancialsPricesReading = { state: 'unavailable', prices: null };
const PRICES_PENDING: FinancialsPricesReading = { state: 'pending', prices: null };
const PRICES_FAILED: FinancialsPricesReading = { state: 'failed', prices: null };

/** The pure view decision, made before the prices read so the view write can come first. */
export interface FinancialsViewPlan {
  /** `recordFinancialsView` has something to change: no row yet, a view stamp due, a request. */
  recordView: boolean;
  /** A document the view needs is missing or stale. */
  needsRefresh: boolean;
  refreshing: boolean;
  secExpected: boolean;
  /** The answer will be 200 ready for a company: read prices (TSM included, with no ends). */
  readsPrices: boolean;
  /** The quote and Yahoo sections' inputs, judged by the worker's own rules. */
  sources: SourceSectionInputs;
}

export interface FinancialsPlan extends Pick<FinancialsViewPlan, 'recordView' | 'needsRefresh'> {
  answer: FinancialsAnswer;
}

export interface FinancialsEndpointOptions {
  /** `SCANNER_FINANCIALS_PRICES_ENABLED` (default on). Off: `sections.prices` is `unavailable`. */
  pricesEnabled: boolean;
  now?: () => number;
}

const answerJson = (
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): FinancialsAnswer => ({ status, body: JSON.stringify(value), headers });

const answerUnavailable = (symbol: string, reason: FinancialsUnavailableReason): FinancialsAnswer =>
  answerJson(200, { status: 'unavailable', symbol, reason });

/**
 * An untyped fund: nothing is registered or requested, because whether it files statements is
 * unknown. Only the directory's next pass can answer, so the client is asked to wait the longest.
 */
const answerUntyped = (symbol: string): FinancialsAnswer =>
  answerJson(
    202,
    {
      status: 'pending',
      symbol,
      sections: { statements: 'pending', tradingview: 'pending' },
      retryAfterMs: MAX_PENDING_RETRY_MS,
    },
    { 'retry-after': String(MAX_PENDING_RETRY_MS / 1_000) },
  );

/**
 * Whether the view waits for an SEC document. A fund files no 10-K; a company waits until the
 * worker has resolved its CIK, then only if it has one; and while the worker runs with SEC
 * disabled nothing would ever arrive.
 */
const expectsSecStatements = (reading: FinancialsReading): boolean => {
  if (reading.listing.viewKind !== 'company') return false;
  if (reading.heartbeat?.state === 'sec-disabled') return false;
  if (reading.state === null || reading.state.identityCheckedAt === null) return true;
  return reading.state.cik !== null;
};

/** The worker's last attempts for this symbol failed and have not succeeded since. */
const hasFailedAttempts = (state: FinancialsSymbolState | null): boolean =>
  state !== null && state.attempts > 0 && state.lastError !== null;

/**
 * A fund's scan document is stored: a ready `tradingview` row of kind `fund-scan`. A fund's `empty`
 * row, or a ready one of another kind, was written before Phase 6 and counts as missing.
 */
const isFundScanStored = (reading: FinancialsReading): boolean => {
  const stored = reading.documents.tradingview;
  return stored?.status === 'ready' && stored.isFundScan;
};

/** A fund's `sections.tradingview`: its scan document, never `unavailable` (no-data). */
const readFundScanSection = (reading: FinancialsReading): FinancialsSectionState => {
  if (isFundScanStored(reading)) return 'ready';
  return hasFailedAttempts(reading.state) ? 'failed' : 'pending';
};

const readTradingViewSection = (reading: FinancialsReading): FinancialsSectionState => {
  const stored = reading.documents.tradingview;
  if (stored?.status === 'ready') return 'ready';
  if (stored?.status === 'empty') return 'unavailable';
  return hasFailedAttempts(reading.state) ? 'failed' : 'pending';
};

const readStatementsSection = (
  reading: FinancialsReading,
  secExpected: boolean,
): FinancialsSectionState => {
  const stored = reading.documents.secStatements;
  if (stored?.status === 'ready') return 'ready';
  if (stored?.status === 'empty' || !secExpected) return 'unavailable';
  return hasFailedAttempts(reading.state) ? 'failed' : 'pending';
};

/**
 * When to poll again: 2 s normally, until the quiet window ends while the worker sleeps through
 * it, and until the next attempt while the symbol backs off after failures.
 */
const readPendingRetryMs = (reading: FinancialsReading, nowMs: number): number => {
  let waitMs = PENDING_RETRY_MS;
  if (reading.heartbeat?.state === 'quiet-window') waitMs = getQuietWindowRemainingMs(nowMs);
  const nextAttemptAt = reading.state?.nextAttemptAt?.getTime();
  if (nextAttemptAt !== undefined && nextAttemptAt > nowMs) {
    waitMs = Math.max(waitMs, nextAttemptAt - nowMs);
  }
  return Math.min(Math.max(waitMs, PENDING_RETRY_MS), MAX_PENDING_RETRY_MS);
};

/**
 * The document the Statements tab reads: one with fiscal years, SEC first. A filer that has filed
 * only 10-Qs has quarters but no year (a recent listing, or a new holding company such as
 * ExxonMobil Holdings under CIK 0002115436), while TradingView carries the earlier history.
 */
const chooseStatementSource = (
  statements: StoredFinancialsDocument | null,
  tradingview: StoredFinancialsDocument | null,
): 'sec' | 'tradingview' | null => {
  if (statements?.hasAnnualHistory) return 'sec';
  if (tradingview?.hasAnnualHistory) return 'tradingview';
  return statements !== null ? 'sec' : null;
};

const toSourceStatusView = (row: FinancialsSourceStatusReading | null): SourceStatusView =>
  row === null
    ? SOURCE_STATUS_NOT_LIVE
    : {
        live: row.ageMs < FINANCIALS_HEARTBEAT_STALE_MS,
        disabled: row.state === 'disabled',
        paused: row.paused,
        contentRevision: row.contentRevision,
      };

/**
 * The quote and Yahoo inputs of this view, on the database clock. Without migration 045 every
 * gate is closed: both sections read `unavailable` and raise nothing.
 */
const readSourceInputs = (reading: FinancialsReading, nowMs: number): SourceSectionInputs => {
  const { documents, state } = reading;
  const sources = reading.sources ?? null;
  const dbNowMs = sources?.nowMs ?? nowMs;
  const nextAttemptAt = state?.nextAttemptAt?.getTime() ?? null;
  return {
    installed: sources !== null,
    state: buildSourceRefreshState(reading.listing, {
      nowMs: dbNowMs,
      scan: documents.tradingview,
      quote: documents.quote ?? null,
      yahoo: documents.yahooDividends ?? null,
      quoteBackingOff: sources?.quote?.backingOff ?? false,
      yahooBackingOff: sources?.yahoo?.backingOff ?? false,
      fund: documents.fund ?? null,
      fundSeries: documents.fundSeries ?? null,
      fundBackingOff: sources?.fund?.backingOff ?? false,
      fundSeriesBackingOff: sources?.fundSeries?.backingOff ?? false,
    }),
    quote: toSourceStatusView(sources?.quote ?? null),
    yahoo: toSourceStatusView(sources?.yahoo ?? null),
    fund: toSourceStatusView(sources?.fund ?? null),
    fundSeries: toSourceStatusView(sources?.fundSeries ?? null),
    quietWindow: reading.heartbeat?.state === 'quiet-window',
    claimBlocked:
      state !== null &&
      ((state.attempts > 0 && nextAttemptAt !== null && nextAttemptAt > dbNowMs) ||
        !state.acceptsRequest),
  };
};

/**
 * The `FinancialsReady` envelope with the stored documents spliced in as text, then `prices`, then
 * the quote and Yahoo documents (each only when its section is `ready`).
 */
const buildReadyBody = (
  reading: FinancialsReading,
  sections: FinancialsSections,
  refreshing: boolean,
  prices: FinancialsPrices | null,
): string => {
  const { documents, listing, state, symbol } = reading;
  const statements = documents.secStatements?.status === 'ready' ? documents.secStatements : null;
  const tradingview = documents.tradingview?.status === 'ready' ? documents.tradingview : null;
  const quote = sections.quote === 'ready' ? documents.quote : null;
  const yahooDividends = sections.yahooDividends === 'ready' ? documents.yahooDividends : null;
  const envelope = JSON.stringify({
    status: 'ready',
    symbol,
    ticker: toTradingViewTicker(listing.exchange, symbol),
    viewKind: listing.viewKind,
    cik: state?.cik ?? null,
    multiClassIssuer: state?.multiClassIssuer ?? false,
    statementSource: chooseStatementSource(statements, tradingview),
    sections,
    refreshing,
  });
  return (
    `${envelope.slice(0, -1)},"statements":${statements?.documentText ?? 'null'},` +
    `"tradingview":${tradingview?.documentText ?? 'null'},"prices":${JSON.stringify(prices)},` +
    `"quote":${quote?.documentText ?? 'null'},` +
    `"yahooDividends":${yahooDividends?.documentText ?? 'null'}}`
  );
};

/**
 * A fund's `FinancialsReady`: every company document `null` and its section `unavailable`, then the
 * scan document as `fundScan` and the fund and series documents, each spliced as text and `null`
 * unless its section is `ready`.
 */
const buildFundReadyBody = (
  reading: FinancialsReading,
  sections: FinancialsSections,
  refreshing: boolean,
): string => {
  const { documents, listing, symbol } = reading;
  const fund = sections.fund === 'ready' ? (documents.fund ?? null) : null;
  const fundSeries = sections.fundSeries === 'ready' ? (documents.fundSeries ?? null) : null;
  const envelope = JSON.stringify({
    status: 'ready',
    symbol,
    ticker: toTradingViewTicker(listing.exchange, symbol),
    viewKind: 'fund',
    cik: null,
    multiClassIssuer: false,
    statementSource: null,
    sections,
    refreshing,
  });
  return (
    `${envelope.slice(0, -1)},"statements":null,"tradingview":null,"prices":null,"quote":null,` +
    `"yahooDividends":null,"fundScan":${documents.tradingview?.documentText ?? 'null'},` +
    `"fund":${fund?.documentText ?? 'null'},"fundSeries":${fundSeries?.documentText ?? 'null'}}`
  );
};

/** The 503 when nothing is stored and no live worker would fetch it. */
const answerWorkerDown = (): FinancialsAnswer =>
  answerJson(
    503,
    { error: 'Financials are not being refreshed right now. Try again shortly.' },
    { 'retry-after': String(WORKER_DOWN_RETRY_SECONDS) },
  );

const answerPending = (
  reading: FinancialsReading,
  sections: Pick<FinancialsSections, 'statements' | 'tradingview'>,
  nowMs: number,
): FinancialsAnswer => {
  const retryAfterMs = readPendingRetryMs(reading, nowMs);
  return answerJson(
    202,
    { status: 'pending', symbol: reading.symbol, sections, retryAfterMs },
    { 'retry-after': String(Math.ceil(retryAfterMs / 1_000)) },
  );
};

/**
 * A fund: 200 ready once its scan document is stored, with the fund and series sections beside it;
 * otherwise 503 without a live worker, else 202. Never `no-data`: a ticker the scan leaves out
 * still gets a scan document, with every figure `null`.
 */
const buildFundAnswer = (
  reading: FinancialsReading,
  plan: FinancialsViewPlan,
  nowMs: number,
): FinancialsAnswer => {
  const sections: Pick<FinancialsSections, 'statements' | 'tradingview'> = {
    statements: 'unavailable',
    tradingview: readFundScanSection(reading),
  };
  if (sections.tradingview === 'ready') {
    const body = buildFundReadyBody(
      reading,
      {
        ...sections,
        prices: 'unavailable',
        quote: readQuoteSection(plan.sources, plan.refreshing),
        yahooDividends: readYahooDividendsSection(plan.sources, plan.refreshing),
        fund: readFundSection(plan.sources, plan.refreshing),
        fundSeries: readFundSeriesSection(plan.sources, plan.refreshing),
      },
      plan.refreshing,
    );
    return { status: 200, body, headers: {} };
  }
  const heartbeat = reading.heartbeat;
  if (heartbeat === null || heartbeat.ageMs > FINANCIALS_HEARTBEAT_STALE_MS) {
    return answerWorkerDown();
  }
  return answerPending(reading, sections, nowMs);
};

/**
 * - 200 ready: a document is stored, with the prices read's state in `sections.prices` and the
 *   quote and Yahoo sections beside it (a fund: `buildFundAnswer`);
 * - 200 unavailable `no-data`: both sources answered and have nothing;
 * - 503: nothing to show and no live worker to fetch it;
 * - 202 pending otherwise.
 */
export const buildFinancialsAnswer = (
  reading: FinancialsReading,
  plan: FinancialsViewPlan,
  prices: FinancialsPricesReading,
  nowMs: number,
): FinancialsAnswer => {
  if (reading.listing.viewKind === 'fund') return buildFundAnswer(reading, plan, nowMs);
  const sections: FinancialsSections = {
    statements: readStatementsSection(reading, plan.secExpected),
    tradingview: readTradingViewSection(reading),
  };
  if (sections.statements === 'ready' || sections.tradingview === 'ready') {
    return {
      status: 200,
      body: buildReadyBody(
        reading,
        {
          ...sections,
          prices: prices.state,
          quote: readQuoteSection(plan.sources, plan.refreshing),
          yahooDividends: readYahooDividendsSection(plan.sources, plan.refreshing),
        },
        plan.refreshing,
        prices.prices,
      ),
      headers: {},
    };
  }
  if (sections.statements === 'unavailable' && sections.tradingview === 'unavailable') {
    return answerUnavailable(reading.symbol, 'no-data');
  }
  const heartbeat = reading.heartbeat;
  if (heartbeat === null || heartbeat.ageMs > FINANCIALS_HEARTBEAT_STALE_MS) {
    return answerWorkerDown();
  }
  return answerPending(reading, sections, nowMs);
};

/**
 * Pure: whether the view has to be written, and whether the answer reads prices. `nowMs` stands in
 * for the database clock only while migration 045 is missing, when no source rule can hold.
 */
export const planFinancialsView = (
  reading: FinancialsReading,
  nowMs: number,
): FinancialsViewPlan => {
  const { documents, listing, state } = reading;
  const secExpected = expectsSecStatements(reading);
  const isMissingOrStale = (stored: { stale: boolean } | null): boolean =>
    stored === null || stored.stale;
  const sources = readSourceInputs(reading, nowMs);
  // A fund's scan counts only as a fresh fund scan document (`isFundScanStored`).
  const scanNeedsRefresh =
    listing.viewKind === 'fund'
      ? !isFundScanStored(reading) || documents.tradingview!.stale
      : isMissingOrStale(documents.tradingview);
  const needsRefresh =
    scanNeedsRefresh ||
    (secExpected && isMissingOrStale(documents.secStatements)) ||
    isSourceRefreshDue(sources);
  // A symbol that used up its attempts ignores demands until its give-up window ends.
  const raisesRequest = needsRefresh && (state === null || state.acceptsRequest);
  const recordView =
    state === null ||
    state.viewStampDue ||
    (raisesRequest && (state.requestedAt === null || state.priority > 0));
  const refreshing = (state !== null && state.requestedAt !== null) || raisesRequest;
  const readsPrices =
    listing.viewKind === 'company' &&
    (documents.secStatements?.status === 'ready' || documents.tradingview?.status === 'ready');
  return { recordView, needsRefresh, refreshing, secExpected, readsPrices, sources };
};

/** Pure: `planFinancialsView` and `buildFinancialsAnswer` in one call. */
export const planFinancialsAnswer = (
  reading: FinancialsReading,
  nowMs: number,
  prices: FinancialsPricesReading = PRICES_NOT_READ,
): FinancialsPlan => {
  const plan = planFinancialsView(reading, nowMs);
  return {
    recordView: plan.recordView,
    needsRefresh: plan.needsRefresh,
    answer: buildFinancialsAnswer(reading, plan, prices, nowMs),
  };
};

/**
 * The dates closes are read for: the SEC document's period ends; with no SEC periods, a ready
 * TradingView document's (parsed here: about 20 KB, where the SEC document is ~200 KB and never
 * parsed); otherwise none, which reads the latest close only.
 */
const listPriceDates = (documents: StoredFinancialsDocuments): string[] => {
  const secEnds = documents.secStatements?.periodEnds ?? [];
  if (secEnds.length > 0) return secEnds;
  const text =
    documents.tradingview?.status === 'ready' ? documents.tradingview.documentText : null;
  if (text === null) return [];
  const ends = listTradingViewPeriodEnds(JSON.parse(text) as TradingViewHistoryDocument);
  return [...new Set([...ends.annual, ...ends.quarterly])]
    .filter((end): end is string => end !== null)
    .sort();
};

/**
 * The lake closes, in a savepoint with a time budget derived from the time already spent. Any
 * failure rolls back to the savepoint (which also restores the statement timeout) and never
 * reaches the caller, so the view written before it still commits. Only a connection too broken
 * to roll back throws.
 */
const readFinancialsPrices = async (
  client: DbQueryExecutor,
  reading: FinancialsReading,
  startedAtMs: number,
  now: () => number,
): Promise<FinancialsPricesReading> => {
  const budgetMs = resolvePricesBudgetMs(startedAtMs, now());
  if (budgetMs === null) return PRICES_PENDING;
  const clock = readNewYorkClock(now());
  await client.query('savepoint financials_prices');
  try {
    await client.query(`set local statement_timeout = ${budgetMs}`);
    const rows = await selectFinancialsPrices(client, {
      symbol: reading.symbol,
      ends: listPriceDates(reading.documents),
      todayStartMs: clock.todayStartMs,
      tomorrowStartMs: clock.tomorrowStartMs,
    });
    // Set before the release: a SET LOCAL inside a released savepoint lasts to the commit.
    await client.query(`set local statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query('release savepoint financials_prices');
    return {
      state: 'ready',
      prices: {
        symbol: reading.symbol,
        closes: rows.closes,
        latest: chooseSettledClose(rows.latestCandidates, clock),
      },
    };
  } catch (error) {
    await client.query('rollback to savepoint financials_prices');
    // 57014 = query_canceled: the budget's statement timeout.
    if ((error as { code?: unknown }).code === '57014') return PRICES_PENDING;
    console.warn(`[scanner] financials prices read failed for ${reading.symbol}:`, error);
    return PRICES_FAILED;
  }
};

/**
 * One API-pool connection for the whole request, its reads one after another in a transaction
 * that bounds each statement. The caller can leave while this waits for the connection.
 */
const runOnFinancialsClient = async <T>(
  db: Db,
  signal: AbortSignal,
  work: (client: DbQueryExecutor) => Promise<T>,
): Promise<T> => {
  signal.throwIfAborted();
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let broken = false;
  try {
    signal.throwIfAborted();
    await client.query('begin');
    await client.query(`set local statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release(broken);
  }
};

/** Pools whose database has shown migration 045's tables; sticky, so the probe stops once seen. */
const sourceTablesInstalled = new WeakSet<Db>();

const readSourceTablesInstalled = async (db: Db, client: DbQueryExecutor): Promise<boolean> => {
  if (sourceTablesInstalled.has(db)) return true;
  if (!(await selectSourceTablesInstalled(client))) return false;
  sourceTablesInstalled.add(db);
  return true;
};

/** Answers `GET /financials`. `rawSymbol` must already be a directory key (`BRK.B`, not `brk-b`). */
export const answerFinancialsRequest = async (
  db: Db,
  rawSymbol: string | null,
  signal: AbortSignal,
  options: FinancialsEndpointOptions,
): Promise<FinancialsAnswer> => {
  const now = options.now ?? Date.now;
  // Before the connection wait: the prices budget counts it.
  const startedAtMs = now();
  const symbol = rawSymbol === null ? null : toFinancialsSymbol(rawSymbol);
  if (symbol === null || symbol !== rawSymbol) {
    return answerJson(400, { error: 'symbol must be a directory symbol such as AAPL or BRK.B.' });
  }
  return runOnFinancialsClient(db, signal, async (client) => {
    const listing = await selectFinancialsListing(client, symbol);
    if (listing === null) return answerUnavailable(symbol, 'not-listed');
    if (listing.viewKind === 'none') return answerUnavailable(symbol, 'unsupported-instrument');
    if (listing.viewKind === 'untyped') return answerUntyped(symbol);
    const state = await selectFinancialsSymbol(client, symbol);
    const documents = await selectFinancialsDocuments(
      client,
      { cik: state?.cik ?? null, symbol },
      FINANCIALS_DOCUMENT_STALE_MS,
    );
    const heartbeat = await selectFinancialsHeartbeat(client);
    const sources = (await readSourceTablesInstalled(db, client))
      ? await selectFinancialsSourceReading(client, symbol)
      : null;
    signal.throwIfAborted();
    const reading: FinancialsReading = { symbol, listing, state, documents, heartbeat, sources };
    const plan = planFinancialsView(reading, now());
    // Before the prices read: an app-side abort during it must not lose the view or its request.
    if (plan.recordView) {
      await recordFinancialsView(client, {
        symbol,
        exchange: listing.exchange,
        viewKind: listing.viewKind,
        request: plan.needsRefresh,
      });
    }
    const prices =
      plan.readsPrices && options.pricesEnabled
        ? await readFinancialsPrices(client, reading, startedAtMs, now)
        : PRICES_NOT_READ;
    return buildFinancialsAnswer(reading, plan, prices, now());
  });
};
