import { toYahooSymbols } from '../../../packages/scanner-core/src/financials/identity.ts';

import {
  YahooUnavailableError,
  type FinancialsYahooClient,
  type SourceRunCounts,
  type SourceStatusSnapshot,
  type YahooChartAnswer,
  type YahooPauseReason,
} from './financials-sources.ts';
import { parseRetryAfterMs, SecRequestGate, type SleepUnlessAborted } from './sec-edgar.ts';

/**
 * The scanner's Yahoo chart client, used only by the leader-only financials worker, for one thing:
 * a payer's dividend events (ex-date and amount) when TradingView's quote document does not cover
 * its payouts. Never on a user request.
 *
 * Daily bars over an explicit window are the only form proven to return every event (`range=max`
 * and monthly bars drop some), so each request asks for 1 January eight UTC years back to now with
 * `interval=1d`. Requests start at least 2 s apart, at most 60 in any hour. A 403, 429 or 503 pauses
 * every request for `Retry-After`, else 30 minutes doubling to 6 hours; another 5xx, a timeout or
 * a network error for 5 minutes doubling to 1 hour, and that request still fails as its symbol's.
 */
export const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
const YAHOO_USER_AGENT = 'Mozilla/5.0 (compatible; ProCharting/1.0)';
/** A plain timer kept armed through `response.json()`. */
export const YAHOO_TIMEOUT_MS = 12_000;
export const YAHOO_SPACING_MS = 2_000;
/** Rolling hour; both spellings count. */
export const YAHOO_REQUESTS_PER_HOUR = 60;
export const YAHOO_HISTORY_YEARS = 8;
const RATE_LIMITED_PAUSE_MS = 30 * 60_000;
const RATE_LIMITED_MAX_PAUSE_MS = 6 * 3_600_000;
const SERVER_ERROR_PAUSE_MS = 5 * 60_000;
const SERVER_ERROR_MAX_PAUSE_MS = 3_600_000;

const HOUR_MS = 3_600_000;
const MAX_ERROR_LENGTH = 500;
type CircuitReason = Exclude<YahooPauseReason, 'budget'>;

/** The spent hour is not restored as a pause: the restored runs refill it. */
const CIRCUIT_REASONS: ReadonlySet<unknown> = new Set<CircuitReason>([
  'rate-limited',
  'server-error',
]);

/**
 * A request reached Yahoo, or tried to, and failed for its symbol: an HTTP error, a timeout, a
 * network error or a body that is not JSON. After a 5xx, a timeout or a network error the circuit
 * is open as well, so only this request fails this way.
 */
export class YahooRequestError extends Error {
  /** The HTTP status, or `null` for a timeout, a network error or an unreadable body. */
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = 'YahooRequestError';
    this.status = status;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Yahoo's answer to a symbol it does not know, sent with a 404 or a 200. */
const isNotFoundChart = (body: unknown): boolean =>
  isRecord(body) &&
  isRecord(body.chart) &&
  isRecord(body.chart.error) &&
  body.chart.error.code === 'Not Found';

/** The chart URL for `yahooSymbol`: daily bars from 1 January eight UTC years back to `nowMs`. */
export const buildYahooDividendsUrl = (yahooSymbol: string, nowMs: number): string => {
  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(yahooSymbol)}`);
  const firstYear = new Date(nowMs).getUTCFullYear() - YAHOO_HISTORY_YEARS;
  url.searchParams.set('period1', String(Date.UTC(firstYear, 0, 1) / 1000));
  url.searchParams.set('period2', String(Math.ceil(nowMs / 1000)));
  url.searchParams.set('interval', '1d');
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includeAdjustedClose', 'false');
  return String(url);
};

export interface YahooDividendsClientOptions {
  /** `SCANNER_FINANCIALS_YAHOO_ENABLED`. */
  enabled: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  warn?: (message: string) => void;
  /** Tests shorten it. */
  timeoutMs?: number;
}

/** One per process: the gate, the budget and the circuit only protect Yahoo if every request shares them. */
export class YahooDividendsClient implements FinancialsYahooClient {
  readonly enabled: boolean;
  /** Chart requests sent since start; a pass reads its own as the difference. */
  requestsSent = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private readonly timeoutMs: number;
  private readonly gate: SecRequestGate;
  private pausedUntil = 0;
  private pauseReason: CircuitReason | null = null;
  /** Consecutive failed requests; any answer that is not a failure resets it. */
  private failures = 0;
  private lastSuccessAt: number | null = null;
  private lastFailureAt: number | null = null;
  private lastError: string | null = null;
  /** When each request of the rolling hour started, restored runs included. */
  private usage: { atMs: number; requests: number }[] = [];

  constructor(options: YahooDividendsClientOptions) {
    this.enabled = options.enabled;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? ((message): void => console.warn(message));
    this.timeoutMs = options.timeoutMs ?? YAHOO_TIMEOUT_MS;
    this.gate = new SecRequestGate({
      spacingMs: YAHOO_SPACING_MS,
      now: this.now,
      sleep: options.sleep,
    });
  }

  isAvailable(nowMs: number): boolean {
    return this.enabled && this.readPause(nowMs) === null;
  }

  async fetchDividends(symbol: string, signal: AbortSignal): Promise<YahooChartAnswer | null> {
    signal.throwIfAborted();
    const [primary, alternative] = toYahooSymbols(symbol);
    const body = await this.requestChart(primary, signal);
    if (body !== null) return { yahooSymbol: primary, body };
    if (alternative === null) return null;
    const alternativeBody = await this.requestChart(alternative, signal);
    return alternativeBody === null ? null : { yahooSymbol: alternative, body: alternativeBody };
  }

  snapshot(nowMs: number): SourceStatusSnapshot {
    const pause = this.enabled ? this.readPause(nowMs) : null;
    return {
      source: 'yahoo-dividends',
      state: !this.enabled ? 'disabled' : pause === null ? 'enabled' : 'paused',
      reason: pause?.reason ?? null,
      pausedUntil: pause?.until ?? null,
      failures: this.failures,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      lastError: this.lastError,
      contentRevision: 1,
    };
  }

  /** As `TradingViewQuoteClient.restore`, with each run's `yahooRequests`. */
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void {
    if (status !== null) {
      this.lastSuccessAt = status.lastSuccessAt;
      this.lastFailureAt = status.lastFailureAt;
      this.lastError = status.lastError;
      if (
        status.state === 'paused' &&
        status.pausedUntil !== null &&
        status.pausedUntil > nowMs &&
        CIRCUIT_REASONS.has(status.reason)
      ) {
        this.pausedUntil = status.pausedUntil;
        this.pauseReason = status.reason as CircuitReason;
        this.failures = status.failures;
      }
    }
    for (const run of runs) {
      if (run.yahooRequests > 0)
        this.usage.push({ atMs: run.startedAtMs, requests: run.yahooRequests });
    }
  }

  /** The circuit, else the spent rolling hour, at `nowMs`. */
  private readPause(nowMs: number): { reason: YahooPauseReason; until: number } | null {
    if (nowMs < this.pausedUntil && this.pauseReason !== null) {
      return { reason: this.pauseReason, until: this.pausedUntil };
    }
    this.usage = this.usage.filter((entry) => entry.atMs > nowMs - HOUR_MS);
    let requests = 0;
    let oldestAtMs = nowMs;
    for (const entry of this.usage) {
      requests += entry.requests;
      oldestAtMs = Math.min(oldestAtMs, entry.atMs);
    }
    return requests < YAHOO_REQUESTS_PER_HOUR
      ? null
      : { reason: 'budget', until: oldestAtMs + HOUR_MS };
  }

  private assertAvailable(): void {
    if (!this.enabled) throw new Error('The Yahoo dividends client is disabled.');
    const pause = this.readPause(this.now());
    if (pause === null) return;
    throw new YahooUnavailableError(
      pause.reason,
      pause.until,
      `Yahoo requests are paused until ${new Date(pause.until).toISOString()} (${pause.reason}).`,
    );
  }

  /** @returns The parsed body, or `null` when Yahoo does not know this spelling. */
  private async requestChart(yahooSymbol: string, signal: AbortSignal): Promise<unknown> {
    this.assertAvailable();
    try {
      await this.gate.waitForSlot(signal);
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    }
    this.assertAvailable();

    const startedAt = this.now();
    this.usage.push({ atMs: startedAt, requests: 1 });
    this.requestsSent += 1;
    const budget = this.readPause(startedAt);
    if (budget !== null) this.logPause(budget, 'this request spent the hour');

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    const requestSignal = AbortSignal.any([signal, timeout.signal]);
    try {
      const response = await this.fetchImpl(buildYahooDividendsUrl(yahooSymbol, startedAt), {
        headers: { 'user-agent': YAHOO_USER_AGENT, accept: 'application/json' },
        signal: requestSignal,
      });
      const { status } = response;
      if (status === 403 || status === 429 || status === 503) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'), this.now());
        await response.body?.cancel();
        const until = this.openCircuit('rate-limited', `answered HTTP ${status}`, retryAfterMs);
        throw new YahooUnavailableError(
          'rate-limited',
          until,
          `Yahoo answered HTTP ${status}; requests paused.`,
        );
      }
      if (status >= 500) {
        await response.body?.cancel();
        // Yahoo is failing, not this symbol: the requests after this one wait. This one still
        // fails as its symbol's, so a symbol whose request always fails backs off on its own.
        this.openCircuit('server-error', `answered HTTP ${status}`, null);
        throw new YahooRequestError(`Yahoo returned HTTP ${status}.`, status);
      }
      if (status === 404) {
        await response.body?.cancel();
        this.recordAnswer();
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel();
        this.recordAnswer();
        throw new YahooRequestError(`Yahoo returned HTTP ${status}.`, status);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (requestSignal.aborted) throw error;
        this.recordAnswer();
        throw new YahooRequestError('Yahoo returned a body that is not JSON.', status);
      }
      this.recordAnswer();
      return isNotFoundChart(body) ? null : body;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof YahooUnavailableError || error instanceof YahooRequestError) throw error;
      if (timeout.signal.aborted) {
        this.openCircuit('server-error', `did not answer within ${this.timeoutMs} ms`, null);
        throw new YahooRequestError(`Yahoo request timed out after ${this.timeoutMs} ms.`, null);
      }
      const message = error instanceof Error ? error.message : String(error);
      this.openCircuit('server-error', `request failed: ${message}`, null);
      throw new YahooRequestError(`Yahoo request failed: ${message}`, null);
    } finally {
      clearTimeout(timer);
    }
  }

  private recordAnswer(): void {
    this.failures = 0;
    this.lastSuccessAt = this.now();
  }

  /** `failure` completes "Yahoo ...": `answered HTTP 429`, `did not answer within 12000 ms`. */
  private openCircuit(reason: CircuitReason, failure: string, retryAfterMs: number | null): number {
    this.failures += 1;
    const [basePauseMs, maxPauseMs] =
      reason === 'rate-limited'
        ? [RATE_LIMITED_PAUSE_MS, RATE_LIMITED_MAX_PAUSE_MS]
        : [SERVER_ERROR_PAUSE_MS, SERVER_ERROR_MAX_PAUSE_MS];
    const pauseMs = Math.min(retryAfterMs ?? basePauseMs * 2 ** (this.failures - 1), maxPauseMs);
    const nowMs = this.now();
    this.pausedUntil = nowMs + pauseMs;
    this.pauseReason = reason;
    this.lastFailureAt = nowMs;
    this.lastError = `Yahoo ${failure}`.slice(0, MAX_ERROR_LENGTH);
    this.logPause({ reason, until: this.pausedUntil }, failure);
    return this.pausedUntil;
  }

  /** Once per opening; requests refused while it runs do not log. */
  private logPause(pause: { reason: YahooPauseReason; until: number }, message: string): void {
    const seconds = Math.round((pause.until - this.now()) / 1_000);
    this.warn(`[scanner] Yahoo ${pause.reason}; no request for ${seconds} s. ${message}`);
  }
}
