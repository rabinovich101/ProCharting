import { FUND_HOLDINGS_LIMIT } from '../../../packages/scanner-core/src/financials/document.ts';

import type { FinancialsSymbolLogoClient } from './financials-sources.ts';
import { SecRequestGate, type SleepUnlessAborted } from './sec-edgar.ts';

/**
 * The fund step's logo lookup: TradingView's global scanner asked for each listing's `logoid`, the
 * id TradingView's Top 10 holdings, Holdings and Issuer draw from its logo CDN. Only the
 * leader-only financials worker's fund step calls it, once or twice per fund document it writes,
 * so the fund session's hourly symbol budget bounds it too.
 *
 * The global scanner resolves every kind of listing a fund holds (US and foreign stocks, Treasury
 * and corporate bonds) and needs no cookie. Measured 2026-10-31: SPY's 503 holdings came back in
 * one answer, but a request answers at most 10 bond rows (BND: 10 of 573), which is why the step
 * looks its drawn rows up again on their own. Calls start at least 1 s apart in the process and
 * time out after 10 s, body included. The client keeps no pause: a failed lookup only keeps the
 * fund's stored document, and the fund session's own pause covers the socket.
 */
export const TRADINGVIEW_GLOBAL_SCAN_URL = 'https://scanner.tradingview.com/global/scan';
/** A plain timer kept armed through the body read. */
export const SYMBOL_LOGO_TIMEOUT_MS = 10_000;
export const SYMBOL_LOGO_SPACING_MS = 1_000;
/** A fund document's holdings and its issuer. */
export const SYMBOL_LOGO_TICKER_LIMIT = FUND_HOLDINGS_LIMIT + 1;
/** About 10 times the largest answer expected (1,001 rows of about 50 characters). */
export const SYMBOL_LOGO_MAX_BODY_CHARS = 500_000;

export interface TradingViewSymbolLogoClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  /** Tests shorten it. */
  timeoutMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The scanner's answer as `logoid` by ticker: the rows whose `d[0]` is text. A ticker the scanner
 * does not know is left out of its answer, so it is absent here too.
 * @throws when the answer has no `data` array.
 */
export const readSymbolLogoAnswer = (body: unknown): Map<string, string> => {
  if (!isRecord(body) || !Array.isArray(body.data)) {
    throw new Error('TradingView logo lookup answered without a data array.');
  }
  const logoIds = new Map<string, string>();
  for (const row of body.data) {
    if (!isRecord(row) || typeof row.s !== 'string' || !Array.isArray(row.d)) continue;
    const [logoId] = row.d as unknown[];
    if (typeof logoId === 'string' && logoId !== '') logoIds.set(row.s, logoId);
  }
  return logoIds;
};

/** One per process, so the spacing holds across passes. */
export class TradingViewSymbolLogoClient implements FinancialsSymbolLogoClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly gate: SecRequestGate;

  constructor(options: TradingViewSymbolLogoClientOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? SYMBOL_LOGO_TIMEOUT_MS;
    this.gate = new SecRequestGate({
      spacingMs: SYMBOL_LOGO_SPACING_MS,
      now: options.now,
      sleep: options.sleep,
    });
  }

  async fetchLogoIds(
    tickers: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    if (tickers.length > SYMBOL_LOGO_TICKER_LIMIT) {
      throw new Error(
        `At most ${SYMBOL_LOGO_TICKER_LIMIT} tickers per logo lookup, got ${tickers.length}.`,
      );
    }
    // The scanner reads an empty ticker list as every listing.
    if (tickers.length === 0) return new Map();
    signal.throwIfAborted();
    try {
      await this.gate.waitForSlot(signal);
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(TRADINGVIEW_GLOBAL_SCAN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Without a range the scanner answers its first 10 rows only.
        body: JSON.stringify({
          symbols: { tickers, query: { types: [] } },
          columns: ['logoid'],
          range: [0, tickers.length],
        }),
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`TradingView logo lookup returned HTTP ${response.status}.`);
      }
      const text = await response.text();
      if (text.length > SYMBOL_LOGO_MAX_BODY_CHARS) {
        throw new Error(
          `TradingView logo lookup is over ${SYMBOL_LOGO_MAX_BODY_CHARS} characters.`,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error('TradingView logo lookup is not JSON.');
      }
      return readSymbolLogoAnswer(body);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (timeout.signal.aborted) {
        throw new Error(`TradingView logo lookup timed out after ${this.timeoutMs} ms.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
