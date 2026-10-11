import type { QuoteGroupStatus } from '../../../packages/scanner-core/src/financials/document.ts';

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

/** The two sources with a status row and per-symbol backoff. */
export type GatedSource = 'tradingview-quote' | 'yahoo-dividends';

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

/** One `financials_runs` row of the last hour. A new leader seeds both rolling budgets from them. */
export interface SourceRunCounts {
  /** The run's `started_at`, epoch ms: its counts are pushed at this instant. */
  startedAtMs: number;
  quoteSessions: number;
  quoteSymbols: number;
  yahooRequests: number;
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
   * @throws `signal.reason` when the signal aborts: the socket closes at once and nothing counts.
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
  /** `listing.viewKind === 'company'` (Phase 6 adds `fund`). */
  eligibleQuote: boolean;
  /** A company that is not a depositary receipt. */
  eligibleYahoo: boolean;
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
  /** A failure row with `next_attempt_at > now()`. */
  quoteBackingOff: boolean;
  yahooBackingOff: boolean;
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

// ---------------------------------------------------------------------------------------------
// In-pass steps
// ---------------------------------------------------------------------------------------------

// S2 adds the steps here: `refreshQuoteDocuments` (with `judgeQuoteSession` and
// `storeQuoteAnswer`) after the TradingView write, and `refreshYahooDividends` after SEC.
