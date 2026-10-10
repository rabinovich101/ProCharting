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
import { getQuietWindowRemainingMs } from './quiet-window.ts';

/**
 * `GET /financials?symbol=BRK.B`: what the worker has stored for a directory symbol, in the wire
 * shape of `app/procharts/types/financials.ts`. The types below mirror that file because the
 * scanner image does not contain the app.
 *
 * A view registers the symbol and asks the worker for a refresh (priority 0) when a document it
 * needs is missing or older than a day. The stored documents are read as text and spliced into
 * the response, so a ~200 KB document is never parsed on the event loop. A company's ready answer
 * also carries lake closes (`prices`) for the ratio tabs, read after the view is written.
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

/** The `FinancialsReady` envelope with the stored documents spliced in as text, then `prices`. */
const buildReadyBody = (
  reading: FinancialsReading,
  sections: FinancialsSections,
  refreshing: boolean,
  prices: FinancialsPrices | null,
): string => {
  const { documents, listing, state, symbol } = reading;
  const statements = documents.secStatements?.status === 'ready' ? documents.secStatements : null;
  const tradingview = documents.tradingview?.status === 'ready' ? documents.tradingview : null;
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
    `"tradingview":${tradingview?.documentText ?? 'null'},"prices":${JSON.stringify(prices)}}`
  );
};

/**
 * - 200 ready: a document is stored (a fund once TradingView has answered at all, so its view
 *   kind reaches the app even though TradingView has no statements for funds), with the prices
 *   read's state in `sections.prices`;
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
  const sections: FinancialsSections = {
    statements: readStatementsSection(reading, plan.secExpected),
    tradingview: readTradingViewSection(reading),
  };
  const answeredFund =
    reading.listing.viewKind === 'fund' && reading.documents.tradingview !== null;
  if (sections.statements === 'ready' || sections.tradingview === 'ready' || answeredFund) {
    return {
      status: 200,
      body: buildReadyBody(
        reading,
        { ...sections, prices: prices.state },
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
    return answerJson(
      503,
      { error: 'Financials are not being refreshed right now. Try again shortly.' },
      { 'retry-after': String(WORKER_DOWN_RETRY_SECONDS) },
    );
  }
  const retryAfterMs = readPendingRetryMs(reading, nowMs);
  return answerJson(
    202,
    { status: 'pending', symbol: reading.symbol, sections, retryAfterMs },
    { 'retry-after': String(Math.ceil(retryAfterMs / 1_000)) },
  );
};

/** Pure: whether the view has to be written, and whether the answer reads prices. */
export const planFinancialsView = (reading: FinancialsReading): FinancialsViewPlan => {
  const { documents, listing, state } = reading;
  const secExpected = expectsSecStatements(reading);
  const isMissingOrStale = (stored: { stale: boolean } | null): boolean =>
    stored === null || stored.stale;
  const needsRefresh =
    isMissingOrStale(documents.tradingview) ||
    (secExpected && isMissingOrStale(documents.secStatements));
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
  return { recordView, needsRefresh, refreshing, secExpected, readsPrices };
};

/** Pure: `planFinancialsView` and `buildFinancialsAnswer` in one call. */
export const planFinancialsAnswer = (
  reading: FinancialsReading,
  nowMs: number,
  prices: FinancialsPricesReading = PRICES_NOT_READ,
): FinancialsPlan => {
  const plan = planFinancialsView(reading);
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
    const state = await selectFinancialsSymbol(client, symbol);
    const documents = await selectFinancialsDocuments(
      client,
      { cik: state?.cik ?? null, symbol },
      FINANCIALS_DOCUMENT_STALE_MS,
    );
    const heartbeat = await selectFinancialsHeartbeat(client);
    signal.throwIfAborted();
    const reading: FinancialsReading = { symbol, listing, state, documents, heartbeat };
    const plan = planFinancialsView(reading);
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
