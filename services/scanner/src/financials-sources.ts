import {
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  type QuoteGroupStatus,
  type TradingViewQuoteDocument,
  type TradingViewQuoteGroup,
  type YahooDividendsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  readTradingViewQuoteAsOf,
  type NormalizedTradingViewQuote,
  type TradingViewQuoteValues,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import type {
  NormalizedTradingViewFund,
  TradingViewFundValues,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import type { FundSeriesAnswer } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import type { NormalizeYahooDividendsOptions } from '../../../packages/scanner-core/src/financials/normalize-yahoo-dividends.ts';
import { withSymbolDescription } from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';
import { TRADINGVIEW_QUOTE_GROUP_KEYS } from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';

import type { DbQueryExecutor } from './db.ts';
import {
  confirmReadyFinancialsDocument,
  writeFinancialsDocument,
  type FinancialsListing,
  type StoredFinancialsDocument,
} from './financials-db.ts';
import {
  clearSourceFailures,
  readSourceRefreshStates,
  recordSourceFailures,
} from './financials-sources-db.ts';
import { isInQuietWindow } from './quiet-window.ts';

/**
 * TradingView's quote websocket and Yahoo's dividend events inside the financials worker's pass,
 * and the pure rules the worker and `GET /financials` share (both read the same inputs on the
 * database clock, so what a view asks for is what the pass fetches).
 *
 * Both sources run beside the claim, never in it: no outcome here enters `combineOutcomes` or
 * writes `financials_symbols.attempts`, `next_attempt_at` or `last_error`. Each source's
 * availability is one `financials_source_status` row, written with every heartbeat; a failing
 * symbol backs off in `financials_source_failures` (migration 045). The SQL is in
 * `financials-sources-db.ts`.
 */

/**
 * The sources with a status row and per-symbol backoff: the companies' quote and Yahoo (045), and a
 * fund's quote session and chart series (046).
 */
export type GatedSource =
  | 'tradingview-quote'
  | 'yahoo-dividends'
  | 'tradingview-fund'
  | 'tradingview-fund-series';

/** The quote websocket's two kinds of session, each with a client of its own. */
export type QuoteSource = 'tradingview-quote' | 'tradingview-fund';

/**
 * Why the quote client is paused: `refused` (the socket never opened), `timeout`, `closed` (the
 * server closed before every ticker settled), `protocol` (an undecodable or oversized answer, a
 * `critical_error`, or the session canary's verdict), `budget` (the rolling hour is spent).
 */
export type QuotePauseReason = 'refused' | 'timeout' | 'closed' | 'protocol' | 'budget';

/**
 * Why the Yahoo client is paused: a 403, 429 or 503 (`rate-limited`); another 5xx, a timeout or a
 * network error (`server-error`); the spent hour (`budget`).
 */
export type YahooPauseReason = 'rate-limited' | 'server-error' | 'budget';

export type SourcePauseReason = QuotePauseReason | YahooPauseReason;

/** One `financials_source_status` row as the worker writes it. */
export interface SourceStatusSnapshot {
  source: GatedSource;
  state: 'enabled' | 'disabled' | 'paused';
  reason: SourcePauseReason | null;
  /** Epoch ms; non-null exactly when `state === 'paused'`. */
  pausedUntil: number | null;
  /** Consecutive session failures (the escalation count). */
  failures: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  /** At most 500 characters. */
  lastError: string | null;
  /**
   * The document revision this worker writes: `TRADINGVIEW_QUOTE_CONTENT_REVISION` for the quote,
   * 1 for Yahoo. The endpoint compares stored documents against it, never against its own
   * constant, so new API pods beside an older worker never ask for a revision it cannot write.
   */
  contentRevision: number;
}

/** One `financials_runs` row of the last hour. A new leader seeds the rolling budgets from them. */
export interface SourceRunCounts {
  /** The run's `started_at`, epoch ms: its counts are pushed at this instant. */
  startedAtMs: number;
  quoteSessions: number;
  quoteSymbols: number;
  yahooRequests: number;
  /** The fund session's sockets and tickers (046); 0 before it. */
  fundSessions?: number;
  fundSymbols?: number;
  /** The fund series client's sockets and series (046); 0 before it. */
  fundSeriesSessions?: number;
  fundSeriesSymbols?: number;
}

// ---------------------------------------------------------------------------------------------
// Clients (tradingview-quote.ts, yahoo-dividends.ts)
// ---------------------------------------------------------------------------------------------

/** One ticker's answer in a quote session. */
export type QuoteSymbolAnswer =
  /** `quote_completed` arrived; `values` merges every `qsd` `v` (empty when none came: SPY). */
  | { kind: 'ok'; values: Readonly<Record<string, unknown>> }
  /** A `qsd` with `s: 'error'`, terminal: `errmsg` as sent (`no_such_symbol`). */
  | { kind: 'error'; message: string }
  /** Unsettled when its chunk timed out while another ticker of the session settled `ok`. */
  | { kind: 'silent' };

/**
 * The quote session failed as a whole; the client has already set its pause. Nothing is the
 * symbols' fault except under `timeout` and `closed`, which charge the session's unsettled
 * tickers (SEC's rule: the request that opens the circuit counts against its symbol), so a ticker
 * TradingView hangs on backs off alone.
 */
export class QuoteUnavailableError extends Error {
  readonly reason: QuotePauseReason;
  /** When the client's pause ends (epoch ms). */
  readonly retryAt: number;
  /** `timeout` and `closed`: the unsettled tickers (`EXCHANGE:SYMBOL`). Empty otherwise. */
  readonly chargedTickers: readonly string[];

  constructor(
    reason: QuotePauseReason,
    retryAt: number,
    message: string,
    chargedTickers: readonly string[] = [],
  ) {
    super(message);
    this.name = 'QuoteUnavailableError';
    this.reason = reason;
    this.retryAt = retryAt;
    this.chargedTickers = chargedTickers;
  }
}

/**
 * Yahoo cannot be asked now for a reason that is not the symbol's: the gate is closed (pause or
 * spent hour), or this answer was a 403, 429 or 503. The step stops; nobody is charged.
 */
export class YahooUnavailableError extends Error {
  readonly reason: YahooPauseReason;
  /** When the client's pause ends (epoch ms). */
  readonly retryAt: number;

  constructor(reason: YahooPauseReason, retryAt: number, message: string) {
    super(message);
    this.name = 'YahooUnavailableError';
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

/** The quote websocket client as the pass and the worker use it (`TradingViewQuoteClient`). */
export interface FinancialsQuoteClient {
  /** False when `SCANNER_FINANCIALS_QUOTE_ENABLED=0` or the runtime has no global WebSocket. */
  readonly enabled: boolean;
  /** Sockets opened since start; a pass reads its own as the difference (SEC's `requestsSent`). */
  readonly sessionsSent: number;
  /** Tickers asked since start, read the same way. */
  readonly symbolsSent: number;
  /**
   * Enabled, not paused at `nowMs`, and the rolling hour has a session and the symbols left.
   * Spacing is not part of it: `fetchQuotes` waits for its slot.
   */
  isAvailable(nowMs: number): boolean;
  /**
   * One socket for `tickers` (`EXCHANGE:SYMBOL`), asked in chunks of `QUOTE_SYMBOLS_PER_ADD`. It
   * waits for the spacing slot first, and calls `beat` before and after that wait and between
   * chunks, so no stretch without a heartbeat outlasts the endpoint's 2-minute rule. Every ticker
   * asked has an answer in the map.
   * @throws QuoteUnavailableError when the session failed as a whole or the hour is spent.
   * @throws `signal.reason` when the signal aborts: the socket closes at once. A socket already
   *   opened still counts toward the hourly budget; no failure, pause or charge is recorded.
   */
  fetchQuotes(
    tickers: readonly string[],
    signal: AbortSignal,
    beat: () => Promise<void>,
  ): Promise<Map<string, QuoteSymbolAnswer>>;
  /** The session canary's verdict: the fixed `protocol` pause, logged with `console.error`. */
  reportProtocolFailure(message: string): void;
  /** The status row published with every heartbeat write. */
  snapshot(nowMs: number): SourceStatusSnapshot;
  /**
   * A new leader's memory. A stored pause still running at `nowMs` is taken over with its reason,
   * failures and last success and failure; the last hour's runs refill the rolling budget.
   */
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void;
}

/** One fund's answer on the chart websocket: its two series, or no answer within the timeout. */
export type FundSeriesSymbolAnswer =
  | { kind: 'ok'; aum: FundSeriesAnswer; flows: FundSeriesAnswer }
  | { kind: 'silent' };

/**
 * TradingView's chart websocket as the fund series step uses it (`TradingViewFundSeriesClient`):
 * a fund's daily AUM and flow series, under the same gate as the quote clients (pause, budget,
 * the shared socket spacing, its own `tradingview-fund-series` status row).
 */
export interface FinancialsFundSeriesClient {
  readonly enabled: boolean;
  /** Sockets opened since start; a pass reads its own as the difference. */
  readonly sessionsSent: number;
  /** Funds asked since start (two series each). */
  readonly symbolsSent: number;
  isAvailable(nowMs: number): boolean;
  /**
   * One socket for `tickers` (`EXCHANGE:SYMBOL`), one fund at a time, with `beat` before the
   * spacing wait and between funds. Every ticker asked has an answer in the map.
   * @throws QuoteUnavailableError when the session failed as a whole or the hour is spent.
   * @throws `signal.reason` when the signal aborts.
   */
  fetchSeries(
    tickers: readonly string[],
    signal: AbortSignal,
    beat: () => Promise<void>,
  ): Promise<Map<string, FundSeriesSymbolAnswer>>;
  reportProtocolFailure(message: string): void;
  snapshot(nowMs: number): SourceStatusSnapshot;
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void;
}

/**
 * TradingView's symbol description endpoint as the quote step uses it
 * (`TradingViewSymbolDescriptionClient`): the text its chart's About shows.
 */
export interface FinancialsSymbolDescriptionClient {
  /**
   * One call through the client's 250 ms spacing.
   * @returns The trimmed text, or `null` when the answer has none (a 404 included).
   * @throws on another status, a timeout, a network error or an unreadable answer;
   *   `signal.reason` when the signal aborts.
   */
  fetchDescription(ticker: string, signal: AbortSignal): Promise<string | null>;
}

/**
 * TradingView's global scanner asked for listings' `logoid` (`TradingViewSymbolLogoClient`): the
 * fund step's logos for a fund's holdings and issuer.
 */
export interface FinancialsSymbolLogoClient {
  /**
   * One request through the client's 1 s spacing, for at most 1,001 tickers.
   * @returns each answered ticker's logo id as sent; a ticker the scanner left out is absent.
   * @throws on more tickers, another status than 200, a timeout, a network error or an
   *   unreadable answer; `signal.reason` when the signal aborts.
   */
  fetchLogoIds(tickers: readonly string[], signal: AbortSignal): Promise<Map<string, string>>;
}

/** A Yahoo chart answer for one symbol. */
export interface YahooChartAnswer {
  /** The spelling that answered (`BRK-B`), stored as `YahooDividendsDocument.yahooSymbol`. */
  yahooSymbol: string;
  /** The parsed body, for `normalizeYahooDividends`. */
  body: unknown;
}

/** The Yahoo chart client as the pass and the worker use it (`YahooDividendsClient`). */
export interface FinancialsYahooClient {
  /** False when `SCANNER_FINANCIALS_YAHOO_ENABLED=0`. */
  readonly enabled: boolean;
  /** Chart requests sent since start, both spellings counted; read as `sessionsSent` is. */
  readonly requestsSent: number;
  /** Enabled, not paused at `nowMs`, and the rolling hour has a request left. */
  isAvailable(nowMs: number): boolean;
  /**
   * The dividend events of a directory symbol (`BRK.B`) since 1 January eight UTC years back:
   * one request through the spacing gate, and the alternative spelling once after a 404 or a
   * `Not Found` chart error.
   * @returns `null` when neither spelling exists.
   * @throws YahooUnavailableError when the gate is closed or this answer was a 403, 429 or 503.
   *   Any other error is the symbol's: the request that opened a 5xx, timeout or network pause,
   *   or an unreadable body.
   */
  fetchDividends(symbol: string, signal: AbortSignal): Promise<YahooChartAnswer | null>;
  snapshot(nowMs: number): SourceStatusSnapshot;
  /** As `FinancialsQuoteClient.restore`, with `yahooRequests` for the budget. */
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void;
}

// ---------------------------------------------------------------------------------------------
// Shared due and relevance rules (worker pass, endpoint sections, viewed-stale trigger)
// ---------------------------------------------------------------------------------------------

/** One symbol's inputs to the rules, read in one query on the database clock. */
export interface SourceRefreshState {
  /** The database clock, `extract(epoch from now()) * 1000`. */
  nowMs: number;
  /** `listing.viewKind === 'company'`. */
  eligibleQuote: boolean;
  /** A company that is not a depositary receipt. */
  eligibleYahoo: boolean;
  /** `listing.viewKind === 'fund'`: the fund and fund-series sources. */
  eligibleFund: boolean;
  quote: {
    status: 'ready' | 'empty' | null;
    stale: boolean;
    /** `coalesce((document ->> 'contentRevision')::int, 1)`. */
    revision: number;
    checkedAtMs: number | null;
    dividendsGroup: QuoteGroupStatus | null;
    /** The last payout row's `exDate`, `YYYY-MM-DD`. */
    newestExDate: string | null;
  };
  /** `stale` is computed against the caller's threshold: 24 h at the endpoint, 23 h in the worker. */
  yahoo: { status: 'ready' | 'empty' | null; stale: boolean };
  /** A fund's quote-websocket document and its series document, each against 24 h. */
  fund: { status: 'ready' | 'empty' | null; stale: boolean; revision: number };
  fundSeries: { status: 'ready' | 'empty' | null; stale: boolean; revision: number };
  /** A failure row with `next_attempt_at > now()`. */
  quoteBackingOff: boolean;
  yahooBackingOff: boolean;
  fundBackingOff: boolean;
  fundSeriesBackingOff: boolean;
  /** The stored TradingView scan document; `hasQuarterlyEstimates` is the canary's covered set. */
  scan: {
    ready: boolean;
    paysDividends: boolean;
    hasQuarterlyEstimates: boolean;
    /** `dividend_ex_date_recent`, epoch ms (an 11:59Z stamp). */
    recentExDateMs: number | null;
    /** `earningsReleaseDate`, epoch ms. */
    latestReleaseAtMs: number | null;
  };
}

/**
 * A source's gate as one side sees it. Worker: `client.isAvailable(now)` and the revision it
 * writes. Endpoint: the status row is live and enabled or past its pause, and its
 * `content_revision`.
 */
export interface SourceGate {
  open: boolean;
  contentRevision: number;
}

/** `YYYY-MM-DD` of an epoch-ms instant in UTC: scan scalars are 11:59Z stamps, payout rows days. */
export const toUtcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The quote source will answer for this symbol now. */
export const isQuoteServing = (s: SourceRefreshState, quote: SourceGate): boolean =>
  quote.open && !s.quoteBackingOff && s.quote.status === 'ready' && !s.quote.stale;

/**
 * Missing, stale, below the writer's revision, or older than a report already published. The
 * `latestReleaseAtMs <= nowMs` guard keeps a release dated in the future from making every pass due.
 */
export const isQuoteDue = (s: SourceRefreshState, quote: SourceGate): boolean =>
  quote.open &&
  s.eligibleQuote &&
  !s.quoteBackingOff &&
  (s.quote.status === null ||
    s.quote.stale ||
    (s.quote.status === 'ready' && s.quote.revision < quote.contentRevision) ||
    (s.quote.status === 'ready' &&
      s.scan.latestReleaseAtMs !== null &&
      s.scan.latestReleaseAtMs <= s.nowMs &&
      (s.quote.checkedAtMs ?? 0) < s.scan.latestReleaseAtMs));

/**
 * Yahoo is relevant: the quote does not cover this payer's payouts. Decides relevance and the
 * splice only.
 */
export const isYahooRelevant = (s: SourceRefreshState, quote: SourceGate): boolean => {
  if (!s.eligibleYahoo || !s.scan.ready || !s.scan.paysDividends) return false;
  const hasPayouts =
    s.quote.status === 'ready' && s.quote.dividendsGroup === 'ok' && s.quote.newestExDate !== null;
  if (!hasPayouts) return true;
  // A healthy socket never sends traffic to Yahoo.
  if (isQuoteServing(s, quote)) return false;
  // A frozen table missed a distribution.
  return (
    s.scan.recentExDateMs !== null && s.quote.newestExDate! < toUtcDay(s.scan.recentExDateMs)
  );
};

/** Due-ness never depends on content: missing or stale, not backing off, gate open. */
export const isYahooDue = (s: SourceRefreshState, quote: SourceGate, yahoo: SourceGate): boolean =>
  yahoo.open &&
  isYahooRelevant(s, quote) &&
  !s.yahooBackingOff &&
  (s.yahoo.status === null || s.yahoo.stale);

/**
 * A fund's quote-websocket document: missing, stale (24 h) or below the writer's revision. No
 * report makes it due: a fund has none, and its holdings date moves on the fund's own schedule.
 */
export const isFundDue = (s: SourceRefreshState, fund: SourceGate): boolean =>
  fund.open &&
  s.eligibleFund &&
  !s.fundBackingOff &&
  (s.fund.status === null ||
    s.fund.stale ||
    (s.fund.status === 'ready' && s.fund.revision < fund.contentRevision));

/** A fund's series document, by the same rule. */
export const isFundSeriesDue = (s: SourceRefreshState, series: SourceGate): boolean =>
  series.open &&
  s.eligibleFund &&
  !s.fundSeriesBackingOff &&
  (s.fundSeries.status === null ||
    s.fundSeries.stale ||
    (s.fundSeries.status === 'ready' && s.fundSeries.revision < series.contentRevision));

// ---------------------------------------------------------------------------------------------
// One symbol's state, as both sides build it
// ---------------------------------------------------------------------------------------------

/**
 * What the rules read from one stored document: `selectFinancialsDocuments` fills it for the
 * endpoint, `readSourceRefreshStates` for the worker. A field that does not apply to the
 * document's source keeps its `null` or `false`.
 */
export type SourceDocumentFacts = Pick<
  StoredFinancialsDocument,
  | 'status'
  | 'stale'
  | 'contentRevision'
  | 'quoteDividendsGroup'
  | 'quoteNewestExDate'
  | 'scanPaysDividends'
  | 'scanHasQuarterlyEstimates'
  | 'scanRecentExDateMs'
  | 'scanLatestReleaseAtMs'
> & { checkedAt: Date | null };

/** One symbol's stored scan, quote and Yahoo documents and its backoff, on the database clock. */
export interface StoredSourceDocuments {
  nowMs: number;
  scan: SourceDocumentFacts | null;
  quote: SourceDocumentFacts | null;
  yahoo: SourceDocumentFacts | null;
  quoteBackingOff: boolean;
  yahooBackingOff: boolean;
  /** A fund's documents and backoff (046); absent reads as none stored and no backoff. */
  fund?: SourceDocumentFacts | null;
  fundSeries?: SourceDocumentFacts | null;
  fundBackingOff?: boolean;
  fundSeriesBackingOff?: boolean;
  /** The worker's read only: a ready fund document's block statuses, for I7. */
  fundBlocks?: Partial<Record<string, QuoteGroupStatus>> | null;
  /** The worker's read only: a ready series document's `aum` and `flows` statuses, for I7. */
  fundSeriesBlocks?: Partial<Record<string, QuoteGroupStatus>> | null;
  /** The worker's read only: a ready fund document's stored symbol description, as the quote's. */
  fundSymbolDescription?: string | null;
  /**
   * The worker's read only: a ready fund document holds `holdings.logoIds`, which a logo lookup
   * that answered wrote. A lookup with no answer must not replace it with a document without them.
   */
  fundHasLogoIds?: boolean;
  /** The worker's read only: a ready quote document's `groups`, for I7. */
  quoteGroups?: Partial<Record<TradingViewQuoteGroup, QuoteGroupStatus>> | null;
  /**
   * The worker's read only: a ready quote document's `profile.about` when its `aboutSource` is
   * `symbol-description`, kept by a pass whose symbol description call gets no answer.
   */
  quoteSymbolDescription?: string | null;
}

/** The listing fields eligibility reads; `null` when the directory no longer lists the symbol. */
export type SourceListing = Pick<FinancialsListing, 'viewKind' | 'instrumentType'> | null;

/**
 * The one construction of `SourceRefreshState`. The endpoint and the worker both build it here,
 * so what a view asks for is what the pass fetches.
 */
export const buildSourceRefreshState = (
  listing: SourceListing,
  stored: StoredSourceDocuments,
): SourceRefreshState => {
  const company = listing?.viewKind === 'company';
  const { quote, yahoo, scan } = stored;
  const fund = stored.fund ?? null;
  const fundSeries = stored.fundSeries ?? null;
  return {
    nowMs: stored.nowMs,
    eligibleQuote: company,
    eligibleYahoo: company && listing?.instrumentType !== 'dr',
    eligibleFund: listing?.viewKind === 'fund',
    quote: {
      status: quote?.status ?? null,
      stale: quote?.stale ?? false,
      revision: quote?.contentRevision ?? 1,
      checkedAtMs: quote?.checkedAt?.getTime() ?? null,
      dividendsGroup: quote?.quoteDividendsGroup ?? null,
      newestExDate: quote?.quoteNewestExDate ?? null,
    },
    yahoo: { status: yahoo?.status ?? null, stale: yahoo?.stale ?? false },
    fund: {
      status: fund?.status ?? null,
      stale: fund?.stale ?? false,
      revision: fund?.contentRevision ?? 1,
    },
    fundSeries: {
      status: fundSeries?.status ?? null,
      stale: fundSeries?.stale ?? false,
      revision: fundSeries?.contentRevision ?? 1,
    },
    quoteBackingOff: stored.quoteBackingOff,
    yahooBackingOff: stored.yahooBackingOff,
    fundBackingOff: stored.fundBackingOff ?? false,
    fundSeriesBackingOff: stored.fundSeriesBackingOff ?? false,
    scan: {
      ready: scan?.status === 'ready',
      paysDividends: scan?.scanPaysDividends ?? false,
      hasQuarterlyEstimates: scan?.scanHasQuarterlyEstimates ?? false,
      recentExDateMs: scan?.scanRecentExDateMs ?? null,
      latestReleaseAtMs: scan?.scanLatestReleaseAtMs ?? null,
    },
  };
};

// ---------------------------------------------------------------------------------------------
// GET /financials sections (the first matching row wins)
// ---------------------------------------------------------------------------------------------

export type SourceSectionState = 'ready' | 'pending' | 'unavailable' | 'failed';

/** A source's status row as the endpoint judges it. */
export interface SourceStatusView {
  /** The row exists and its `beat_at` is under 2 minutes old. */
  live: boolean;
  disabled: boolean;
  /** `state = 'paused'` and `paused_until > now()`. */
  paused: boolean;
  /** The revision the worker writes. */
  contentRevision: number;
}

/** No row, a row nobody beats any more, or migration 045 not applied. */
export const SOURCE_STATUS_NOT_LIVE: SourceStatusView = {
  live: false,
  disabled: false,
  paused: false,
  contentRevision: 1,
};

/** The endpoint's gate: the row is live and neither disabled nor paused. */
export const readEndpointGate = (view: SourceStatusView): SourceGate => ({
  open: view.live && !view.disabled && !view.paused,
  contentRevision: view.contentRevision,
});

export interface SourceSectionInputs {
  /** Migration 045 is applied (the endpoint's probe). */
  installed: boolean;
  state: SourceRefreshState;
  quote: SourceStatusView;
  yahoo: SourceStatusView;
  /** The fund sources' status rows (046); absent reads as not live. */
  fund?: SourceStatusView;
  fundSeries?: SourceStatusView;
  /** The worker's heartbeat reads `quiet-window`. */
  quietWindow: boolean;
  /** The claim backs off after failures (`attempts > 0`, `next_attempt_at > now`) or gave up. */
  claimBlocked: boolean;
}

/** What a view adds to `needsRefresh`: a source is due by the worker's own rules. */
export const isSourceRefreshDue = (inputs: SourceSectionInputs): boolean => {
  if (!inputs.installed) return false;
  const quoteGate = readEndpointGate(inputs.quote);
  return (
    isQuoteDue(inputs.state, quoteGate) ||
    isYahooDue(inputs.state, quoteGate, readEndpointGate(inputs.yahoo)) ||
    isFundDue(inputs.state, readEndpointGate(inputs.fund ?? SOURCE_STATUS_NOT_LIVE)) ||
    isFundSeriesDue(inputs.state, readEndpointGate(inputs.fundSeries ?? SOURCE_STATUS_NOT_LIVE))
  );
};

/** `sections.quote`. `pending` comes only from `refreshing`. */
export const readQuoteSection = (
  inputs: SourceSectionInputs,
  refreshing: boolean,
): SourceSectionState => {
  const { state, quote } = inputs;
  if (!state.eligibleQuote) return 'unavailable';
  if (state.quote.status === 'ready') return 'ready';
  if (state.quote.status === 'empty') return 'unavailable';
  if (!inputs.installed || !quote.live || quote.disabled || quote.paused) return 'unavailable';
  if (state.quoteBackingOff) return 'failed';
  // The request waits for the window end.
  if (inputs.quietWindow) return 'unavailable';
  if (inputs.claimBlocked) return 'failed';
  return refreshing ? 'pending' : 'unavailable';
};

/**
 * A fund source's section (`sections.fund`, `sections.fundSeries`), in `readQuoteSection`'s order.
 * `pending` comes only from `refreshing`.
 */
const readFundSourceSection = (
  inputs: SourceSectionInputs,
  refreshing: boolean,
  stored: SourceRefreshState['fund'],
  view: SourceStatusView,
  backingOff: boolean,
): SourceSectionState => {
  if (!inputs.state.eligibleFund) return 'unavailable';
  if (stored.status === 'ready') return 'ready';
  if (stored.status === 'empty') return 'unavailable';
  if (!inputs.installed || !view.live || view.disabled || view.paused) return 'unavailable';
  if (backingOff) return 'failed';
  if (inputs.quietWindow) return 'unavailable';
  if (inputs.claimBlocked) return 'failed';
  return refreshing ? 'pending' : 'unavailable';
};

/** `sections.fund`. */
export const readFundSection = (inputs: SourceSectionInputs, refreshing: boolean) =>
  readFundSourceSection(
    inputs,
    refreshing,
    inputs.state.fund,
    inputs.fund ?? SOURCE_STATUS_NOT_LIVE,
    inputs.state.fundBackingOff,
  );

/** `sections.fundSeries`. */
export const readFundSeriesSection = (inputs: SourceSectionInputs, refreshing: boolean) =>
  readFundSourceSection(
    inputs,
    refreshing,
    inputs.state.fundSeries,
    inputs.fundSeries ?? SOURCE_STATUS_NOT_LIVE,
    inputs.state.fundSeriesBackingOff,
  );

/**
 * `sections.yahooDividends`: spliced only when the quote does not cover this payer's payouts, so
 * the app never chooses between two payout sources. `pending` comes only from `refreshing`.
 */
export const readYahooDividendsSection = (
  inputs: SourceSectionInputs,
  refreshing: boolean,
): SourceSectionState => {
  const { state, yahoo } = inputs;
  const quoteGate = readEndpointGate(inputs.quote);
  if (!state.eligibleYahoo || !inputs.installed) return 'unavailable';
  if (!isYahooRelevant(state, quoteGate)) return 'unavailable';
  if (state.yahoo.status === 'ready') return 'ready';
  if (state.yahoo.status === 'empty') return 'unavailable';
  if (!yahoo.live || yahoo.disabled || yahoo.paused) return 'unavailable';
  if (state.yahooBackingOff) return 'failed';
  if (inputs.quietWindow) return 'unavailable';
  if (inputs.claimBlocked) return 'failed';
  return refreshing && isYahooDue(state, quoteGate, readEndpointGate(yahoo))
    ? 'pending'
    : 'unavailable';
};

// ---------------------------------------------------------------------------------------------
// In-pass steps
// ---------------------------------------------------------------------------------------------

/** Yahoo's freshness in the worker: under the endpoint's 24 h, since Yahoo is written after SEC. */
export const YAHOO_WORKER_STALE_MS = 23 * 3_600_000;
/** Yahoo symbols asked in one pass. */
export const YAHOO_MAX_REQUESTS_PER_PASS = 10;

/** `normalizeTradingViewQuote`, injected so tests can stand in for it. */
export type NormalizeTradingViewQuote = (
  ticker: string,
  values: TradingViewQuoteValues,
) => NormalizedTradingViewQuote;

/** `normalizeTradingViewFund`, injected so tests can stand in for it. */
export type NormalizeTradingViewFund = (
  ticker: string,
  values: TradingViewFundValues,
) => NormalizedTradingViewFund;

/** `normalizeYahooDividends`: `null` on a chart error or no payouts. */
export type NormalizeYahooDividends = (
  body: unknown,
  options: NormalizeYahooDividendsOptions,
) => YahooDividendsDocument | null;

/** The two sources in a pass; the pass has none while migration 045 is missing. */
export interface FinancialsSourcesContext {
  /** `null` while `SCANNER_FINANCIALS_QUOTE_ENABLED=0`: its status row reads `disabled`. */
  quote: FinancialsQuoteClient | null;
  /** `null` while `SCANNER_FINANCIALS_YAHOO_ENABLED=0`. */
  yahoo: FinancialsYahooClient | null;
  /**
   * The quote step's About source. Absent or `null`: no call, and every written About is the
   * quote's `business_description`.
   */
  symbolDescription?: FinancialsSymbolDescriptionClient | null;
  normalizeQuote: NormalizeTradingViewQuote;
  normalizeYahoo: NormalizeYahooDividends;
  /**
   * The fund session's client (`FUND_QUOTE_SESSION`); absent or `null` while migration 046 is
   * missing or `SCANNER_FINANCIALS_FUND_ENABLED=0`.
   */
  fund?: FinancialsQuoteClient | null;
  normalizeFund?: NormalizeTradingViewFund;
  /**
   * The fund step's logo lookup. Absent or `null`: no call, and every fund document is written
   * without logo ids.
   */
  symbolLogos?: FinancialsSymbolLogoClient | null;
  /** The chart websocket's client for a fund's AUM and flows; absent or `null` as `fund`. */
  fundSeries?: FinancialsFundSeriesClient | null;
  /** Every error a source statement threw: 42P01 or 42703 turns the sources off. */
  onStatementError: (error: unknown) => void;
}

export interface SourceStepContext {
  db: DbQueryExecutor;
  signal: AbortSignal;
  now: () => number;
  /** The worker's heartbeat; it also publishes both status rows. */
  beat: () => Promise<void>;
  sources: FinancialsSourcesContext;
  /** The quote document's freshness, `FINANCIALS_DOCUMENT_STALE_MS`. */
  documentStaleMs: number;
}

/** One claimed symbol as the source steps see it. */
export interface SourceWork {
  symbol: string;
  /** `EXCHANGE:SYMBOL`, as the scan request asked. */
  ticker: string;
  listing: SourceListing;
}

export interface QuoteStepSummary {
  /** Sockets this step opened (`sessionsSent` before and after). */
  sessions: number;
  /** Tickers it asked (`symbolsSent` before and after). */
  symbols: number;
  /** Per-symbol failures written to `financials_source_failures`. */
  failed: number;
  firstError: string | null;
}

export interface YahooStepSummary {
  /** Chart requests this step sent (`requestsSent` before and after). */
  requests: number;
  failed: number;
  firstError: string | null;
}

/** A source step's per-symbol results: the symbols it answered and the failures it charges. */
interface SourceOutcomes {
  served: string[];
  failures: Map<string, string>;
}

/** The worker's due gate: due-ness reads the switch only; pause and budget are checked after. */
const WORKER_QUOTE_DUE_GATE: SourceGate = {
  open: true,
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
};
const WORKER_YAHOO_DUE_GATE: SourceGate = { open: true, contentRevision: 1 };

const QUOTE_GROUPS = Object.keys(TRADINGVIEW_QUOTE_GROUP_KEYS) as TradingViewQuoteGroup[];
const SILENT_ANSWER: QuoteSymbolAnswer = { kind: 'silent' };

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const yieldToEventLoop = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

/** Steps never throw into the pass (I2): an error is logged and handed to the worker. */
const reportStepError = (context: SourceStepContext, step: string, error: unknown): void => {
  console.error(`[scanner] financials ${step} failed:`, error);
  context.sources.onStatementError(error);
};

/** Clears the served symbols' backoff and charges the failures, each in its own statement. */
const settleSourceOutcomes = async (
  context: SourceStepContext,
  source: GatedSource,
  outcomes: SourceOutcomes,
): Promise<{ failed: number; firstError: string | null }> => {
  try {
    await clearSourceFailures(context.db, source, outcomes.served);
  } catch (error) {
    reportStepError(context, `${source} backoff clear`, error);
  }
  try {
    await recordSourceFailures(context.db, source, outcomes.failures);
  } catch (error) {
    reportStepError(context, `${source} failure write`, error);
  }
  return {
    failed: outcomes.failures.size,
    firstError: outcomes.failures.values().next().value ?? null,
  };
};

/**
 * The pass's first state read, after the scan write. A failed read is logged and leaves the quote
 * step without states: nothing is fetched, and the claim settles on TradingView and SEC as usual.
 */
export const readSourceStates = async (
  context: SourceStepContext,
  works: readonly SourceWork[],
): Promise<Map<string, StoredSourceDocuments> | null> => {
  try {
    return await readSourceRefreshStates(
      context.db,
      works.map((work) => work.symbol),
      { quote: context.documentStaleMs, yahoo: YAHOO_WORKER_STALE_MS },
    );
  } catch (error) {
    reportStepError(context, 'source state read', error);
    return null;
  }
};

export interface QuoteSessionEntry {
  state: SourceRefreshState;
  answer: QuoteSymbolAnswer;
  /** The normalizer's groups for an `ok` answer it could read; `null` otherwise. */
  groups: Record<TradingViewQuoteGroup, QuoteGroupStatus> | null;
}

/**
 * The session canary: a field list TradingView stopped honouring looks like every symbol at once
 * losing a group the scan document says it has. It reads only `ok` answers, except the last rule.
 * @returns the verdict, or `null` when the session looks sound.
 */
export const judgeQuoteSession = (entries: readonly QuoteSessionEntry[]): string | null => {
  const answered = entries.flatMap((entry) =>
    entry.answer.kind === 'ok' && entry.groups !== null ? [{ ...entry, groups: entry.groups }] : [],
  );
  const covered = answered.filter((entry) => entry.state.scan.hasQuarterlyEstimates);
  if (covered.length >= 2 && covered.every((entry) => entry.groups.earnings !== 'ok')) {
    return 'earnings fields absent';
  }
  const payers = answered.filter((entry) => entry.state.scan.paysDividends);
  if (payers.length >= 2 && payers.every((entry) => entry.groups.dividends === 'absent')) {
    return 'dividend fields absent';
  }
  if (entries.length >= 3 && entries.every((entry) => entry.answer.kind === 'error')) {
    return 'every symbol refused';
  }
  return null;
};

/**
 * The blocks' warning: at least 2 documents in the session, every one missing a block the whole
 * registry carries, points at the field list, not the symbols. Unlike the canary it never pauses,
 * charges or blocks a write: the four groups still decide what is stored. A document without the
 * block at all reads as missing.
 * @returns `profile fields absent`, `revenue_seg_by_business_h absent`,
 *   `revenue_seg_by_region_h absent`, each at most once.
 */
export const readQuoteSessionWarnings = (
  documents: readonly TradingViewQuoteDocument[],
): string[] => {
  if (documents.length < 2) return [];
  const checks: ReadonlyArray<[string, (document: TradingViewQuoteDocument) => boolean]> = [
    ['profile fields absent', (document) => (document.profile?.status ?? 'absent') === 'absent'],
    [
      'revenue_seg_by_business_h absent',
      (document) => (document.segments?.bySource.status ?? 'absent') === 'absent',
    ],
    [
      'revenue_seg_by_region_h absent',
      (document) => (document.segments?.byCountry.status ?? 'absent') === 'absent',
    ],
  ];
  return checks.flatMap(([warning, isMissing]) => (documents.every(isMissing) ? [warning] : []));
};

/** The longest the quote step spends on symbol descriptions in one pass. */
export const SYMBOL_DESCRIPTION_PASS_BUDGET_MS = 60_000;
/** Failed symbol description calls in a row that end the calls for the rest of the pass. */
export const SYMBOL_DESCRIPTION_STOP_FAILURES = 2;

/**
 * Finishes a document the quote step is about to write. Never throws.
 * @param storedDescription `StoredSourceDocuments.quoteSymbolDescription`, or `null`.
 */
export type PrepareQuoteDocument = (
  document: TradingViewQuoteDocument,
  storedDescription: string | null,
) => Promise<TradingViewQuoteDocument>;

/** A symbol description call's outcome: its text (`null`: none, a 404 included), or no answer. */
export type SymbolDescriptionRead = { answered: true; text: string | null } | { answered: false };

const NO_DESCRIPTION_ANSWER: SymbolDescriptionRead = { answered: false };

/**
 * One step's symbol description calls: a heartbeat and one call per ticker asked. After 2 failures
 * in a row, or once `SYMBOL_DESCRIPTION_PASS_BUDGET_MS` is spent, the rest of the step makes no
 * call, and the stop is logged once. A failure is never the symbol's: no backoff, pause or claim
 * reads it. The quote step and the fund step each make one.
 */
export const createSymbolDescriptionReader = (
  context: SourceStepContext,
): ((ticker: string) => Promise<SymbolDescriptionRead>) => {
  const client = context.sources.symbolDescription ?? null;
  const deadline = context.now() + SYMBOL_DESCRIPTION_PASS_BUDGET_MS;
  let stopped = false;
  let failuresInARow = 0;
  const stop = (reason: string): void => {
    stopped = true;
    console.warn(
      `[scanner] financials symbol descriptions stopped for this pass: ${reason}; the rest keep their stored symbol description or the quote's text`,
    );
  };
  return async (ticker) => {
    if (client === null || stopped || context.signal.aborted) return NO_DESCRIPTION_ANSWER;
    if (context.now() >= deadline) {
      stop(`${SYMBOL_DESCRIPTION_PASS_BUDGET_MS / 1_000} s spent`);
      return NO_DESCRIPTION_ANSWER;
    }
    try {
      // A failing heartbeat counts as a failed call: it must not keep the document from its write.
      await context.beat();
      const text = await client.fetchDescription(ticker, context.signal);
      failuresInARow = 0;
      return { answered: true, text };
    } catch (error) {
      if (context.signal.aborted) return NO_DESCRIPTION_ANSWER;
      failuresInARow += 1;
      if (failuresInARow >= SYMBOL_DESCRIPTION_STOP_FAILURES) {
        stop(`${failuresInARow} failures in a row (${readErrorMessage(error)})`);
      }
      return NO_DESCRIPTION_ANSWER;
    }
  };
};

/**
 * One pass's About: for each document the quote step writes, a symbol description call
 * (`createSymbolDescriptionReader`), then `withSymbolDescription`. An answer without text (a 404
 * included) gives the quote's text. A call with no answer (it failed, the pass stopped calling, or
 * the worker stopped) keeps the stored symbol description when there is one, else gives the
 * quote's text: a degraded answer never replaces a ready document.
 */
const createAboutStep = (context: SourceStepContext): PrepareQuoteDocument => {
  const client = context.sources.symbolDescription ?? null;
  const readDescription = createSymbolDescriptionReader(context);
  return async (document, storedDescription) => {
    if (document.profile === undefined) return document;
    const read = await readDescription(document.ticker);
    // Without a client no call is made and nothing is kept: the About is the quote's text.
    const kept = client === null ? null : storedDescription;
    return {
      ...document,
      profile: withSymbolDescription(document.profile, read.answered ? read.text : kept),
    };
  };
};

/**
 * Stores one ticker's answer. A degraded answer never replaces a ready document (I7): it is the
 * symbol's failure and the stored document stays.
 * @param prepare runs only on a document that is written (the quote step's About), with the
 *   stored symbol description.
 * @returns `null` when the symbol was served (written, or settled as empty), else its failure.
 */
export const storeQuoteAnswer = async (
  db: DbQueryExecutor,
  work: SourceWork,
  answer: QuoteSymbolAnswer,
  normalized: NormalizedTradingViewQuote | Error | undefined,
  stored: StoredSourceDocuments,
  prepare: PrepareQuoteDocument = async (document) => document,
): Promise<string | null> => {
  const storedReady = stored.quote?.status === 'ready';
  const write = (document: TradingViewQuoteDocument | null) =>
    writeFinancialsDocument(db, {
      source: 'tradingview-quote',
      entityKey: work.symbol,
      document,
      asOf: document === null ? null : readTradingViewQuoteAsOf(document),
    });
  try {
    if (answer.kind === 'silent') return 'quote: no answer within 15 s';
    if (answer.kind === 'error') {
      if (answer.message !== 'no_such_symbol' || storedReady) return `quote: ${answer.message}`;
      await write(null);
      return null;
    }
    if (normalized instanceof Error) return `quote: ${normalized.message}`;
    if (normalized === undefined) return 'quote: the answer was not normalized';
    const { document, groups } = normalized;
    if (document === null || !QUOTE_GROUPS.some((group) => groups[group] === 'ok')) {
      if (storedReady) return 'quote: answer has no data';
      await write(null);
      return null;
    }
    const lost = storedReady
      ? QUOTE_GROUPS.find(
          (group) => stored.quoteGroups?.[group] === 'ok' && groups[group] === 'absent',
        )
      : undefined;
    if (lost !== undefined) return `quote: ${lost} fields missing`;
    await write(await prepare(document, stored.quoteSymbolDescription ?? null));
    return null;
  } catch (error) {
    return `quote: ${readErrorMessage(error)}`;
  }
};

const runQuoteSession = async (
  context: SourceStepContext,
  client: FinancialsQuoteClient,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments>,
  options: { scanPaused: boolean },
): Promise<SourceOutcomes> => {
  const outcomes: SourceOutcomes = { served: [], failures: new Map() };
  const due = works.flatMap((work) => {
    const stored = states.get(work.symbol);
    if (stored === undefined) return [];
    const state = buildSourceRefreshState(work.listing, stored);
    return isQuoteDue(state, WORKER_QUOTE_DUE_GATE) ? [{ work, stored, state }] : [];
  });
  if (due.length === 0 || context.signal.aborted) return outcomes;
  // I6: TradingView's own outcome postpones these claims; nothing completes.
  if (options.scanPaused) return outcomes;
  // Only a pass that straddles the window start gets here: the quote stays due for after it.
  if (isInQuietWindow(context.now())) return outcomes;
  if (!client.isAvailable(context.now())) {
    // Circuit or budget: the status row says `paused` before the next view reads it.
    await context.beat();
    return outcomes;
  }

  let answers: Map<string, QuoteSymbolAnswer>;
  try {
    answers = await client.fetchQuotes(
      due.map(({ work }) => work.ticker),
      context.signal,
      context.beat,
    );
  } catch (error) {
    if (context.signal.aborted) return outcomes;
    if (!(error instanceof QuoteUnavailableError)) throw error;
    // `timeout` and `closed` charge the unsettled tickers, so a poison ticker backs off alone.
    const charged = new Set(error.chargedTickers);
    for (const { work } of due) {
      if (charged.has(work.ticker)) outcomes.failures.set(work.symbol, `quote: ${error.message}`);
    }
    await context.beat();
    return outcomes;
  }

  const normalized = new Map<string, NormalizedTradingViewQuote | Error>();
  for (const { work } of due) {
    const answer = answers.get(work.ticker);
    if (answer?.kind !== 'ok') continue;
    try {
      normalized.set(work.ticker, context.sources.normalizeQuote(work.ticker, answer.values));
    } catch (error) {
      normalized.set(work.ticker, error instanceof Error ? error : new Error(String(error)));
    }
  }
  const verdict = judgeQuoteSession(
    due.map(({ work, state }) => {
      const read = normalized.get(work.ticker);
      return {
        state,
        answer: answers.get(work.ticker) ?? SILENT_ANSWER,
        groups: read === undefined || read instanceof Error ? null : read.groups,
      };
    }),
  );
  if (verdict !== null) {
    // Nothing is written and nobody is charged: the fields, not the symbols, are wrong.
    client.reportProtocolFailure(`TradingView quote session: ${verdict}`);
    await context.beat();
    return outcomes;
  }
  const documents = [...normalized.values()].flatMap((read) =>
    read instanceof Error || read.document === null ? [] : [read.document],
  );
  // Judged on the websocket's own fields: a symbol description must not hide a lost one.
  for (const warning of readQuoteSessionWarnings(documents)) {
    console.warn(`[scanner] financials quote session: ${warning}`);
  }

  const prepareDocument = createAboutStep(context);
  for (const { work, stored } of due) {
    if (context.signal.aborted) break;
    const failure = await storeQuoteAnswer(
      context.db,
      work,
      answers.get(work.ticker) ?? SILENT_ANSWER,
      normalized.get(work.ticker),
      stored,
      prepareDocument,
    );
    if (failure === null) outcomes.served.push(work.symbol);
    else outcomes.failures.set(work.symbol, failure);
    await yieldToEventLoop();
  }
  return outcomes;
};

/**
 * The quote step, after the scan write and before SEC: one socket for every due symbol of the
 * batch, then one symbol description call per document it writes (`createAboutStep`). Its outcomes
 * stay outside the claim (I1), and nothing it does escapes into the pass (I2). Spacing is never a
 * reason to skip: `fetchQuotes` waits for its slot.
 */
export const refreshQuoteDocuments = async (
  context: SourceStepContext,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments> | null,
  options: { scanPaused: boolean },
): Promise<QuoteStepSummary> => {
  const summary: QuoteStepSummary = { sessions: 0, symbols: 0, failed: 0, firstError: null };
  const client = context.sources.quote;
  if (client === null || !client.enabled || states === null) return summary;
  const sessionsBefore = client.sessionsSent;
  const symbolsBefore = client.symbolsSent;
  try {
    const outcomes = await runQuoteSession(context, client, works, states, options);
    Object.assign(summary, await settleSourceOutcomes(context, 'tradingview-quote', outcomes));
  } catch (error) {
    reportStepError(context, 'quote step', error);
  }
  summary.sessions = client.sessionsSent - sessionsBefore;
  summary.symbols = client.symbolsSent - symbolsBefore;
  return summary;
};

/** Stores one Yahoo answer. Nothing never replaces a ready document: it is confirmed instead. */
const storeYahooAnswer = async (
  context: SourceStepContext,
  work: SourceWork,
  answer: YahooChartAnswer | null,
): Promise<string | null> => {
  try {
    const document =
      answer === null
        ? null
        : context.sources.normalizeYahoo(answer.body, {
            yahooSymbol: answer.yahooSymbol,
            todayMs: context.now(),
          });
    if (
      document === null &&
      (await confirmReadyFinancialsDocument(context.db, 'yahoo-dividends', work.symbol))
    ) {
      return null;
    }
    await writeFinancialsDocument(context.db, {
      source: 'yahoo-dividends',
      entityKey: work.symbol,
      document,
      asOf: document?.payouts.at(-1)?.exDate ?? null,
    });
    return null;
  } catch (error) {
    return `yahoo: ${readErrorMessage(error)}`;
  }
};

const runYahooRequests = async (
  context: SourceStepContext,
  client: FinancialsYahooClient,
  works: readonly SourceWork[],
): Promise<SourceOutcomes> => {
  const outcomes: SourceOutcomes = { served: [], failures: new Map() };
  if (context.signal.aborted || isInQuietWindow(context.now())) return outcomes;
  // Read again: the quote step may just have written the payouts that make Yahoo irrelevant.
  const states = await readSourceRefreshStates(
    context.db,
    works.map((work) => work.symbol),
    { quote: context.documentStaleMs, yahoo: YAHOO_WORKER_STALE_MS },
  );
  // A session that failed in this pass has closed the quote gate: the quote is not serving.
  const quote = context.sources.quote;
  const quoteGate: SourceGate = {
    open: quote !== null && quote.enabled && quote.isAvailable(context.now()),
    contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  };
  const due = works
    .filter((work) => {
      const stored = states.get(work.symbol);
      return (
        stored !== undefined &&
        isYahooDue(buildSourceRefreshState(work.listing, stored), quoteGate, WORKER_YAHOO_DUE_GATE)
      );
    })
    .slice(0, YAHOO_MAX_REQUESTS_PER_PASS);
  if (due.length === 0) return outcomes;
  if (!client.isAvailable(context.now())) {
    await context.beat();
    return outcomes;
  }
  for (const work of due) {
    if (context.signal.aborted || isInQuietWindow(context.now())) break;
    await context.beat();
    if (!client.isAvailable(context.now())) break;
    let answer: YahooChartAnswer | null;
    try {
      answer = await client.fetchDividends(work.symbol, context.signal);
    } catch (error) {
      if (context.signal.aborted) break;
      if (error instanceof YahooUnavailableError) {
        // Not the symbol's: nobody is charged, and the row says `paused` before the next view.
        await context.beat();
        break;
      }
      outcomes.failures.set(work.symbol, `yahoo: ${readErrorMessage(error)}`);
      // The request that opened the circuit is the symbol's; the row says `paused` at once.
      if (!client.isAvailable(context.now())) {
        await context.beat();
        break;
      }
      continue;
    }
    const failure = await storeYahooAnswer(context, work, answer);
    if (failure === null) outcomes.served.push(work.symbol);
    else outcomes.failures.set(work.symbol, failure);
    await yieldToEventLoop();
  }
  return outcomes;
};

/**
 * The Yahoo step, after SEC so a slow Yahoo never delays Statements: payers the quote does not
 * cover, at most `YAHOO_MAX_REQUESTS_PER_PASS`. Outside the claim, and wrapped whole, as the quote
 * step is.
 */
export const refreshYahooDividends = async (
  context: SourceStepContext,
  works: readonly SourceWork[],
): Promise<YahooStepSummary> => {
  const summary: YahooStepSummary = { requests: 0, failed: 0, firstError: null };
  const client = context.sources.yahoo;
  if (client === null || !client.enabled) return summary;
  const requestsBefore = client.requestsSent;
  try {
    const outcomes = await runYahooRequests(context, client, works);
    Object.assign(summary, await settleSourceOutcomes(context, 'yahoo-dividends', outcomes));
  } catch (error) {
    reportStepError(context, 'Yahoo step', error);
  }
  summary.requests = client.requestsSent - requestsBefore;
  return summary;
};
