import { readTradingViewSymbolDescriptionAnswer } from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';

import type { FinancialsSymbolDescriptionClient } from './financials-sources.ts';
import { SecRequestGate, type SleepUnlessAborted } from './sec-edgar.ts';

/**
 * The client of TradingView's symbol description endpoint, the text its chart's About shows. Only
 * the leader-only financials worker's quote step calls it, for the symbols whose quote answer it
 * stores, so the quote socket's hourly symbol budget bounds it too.
 *
 * The endpoint needs no cookie, Origin or Referer: a plain User-Agent was answered 200 in the
 * 2026-10-12 probe, in 0.2-0.3 s (0.8 s on a new connection). Calls start at least 250 ms apart in
 * the process and time out after 5 s, body included. The client keeps no pause: the quote step
 * stops calling for the rest of its pass after 2 failures in a row.
 */
export const TRADINGVIEW_SYMBOL_DESCRIPTION_URL =
  'https://www.tradingview.com/api/v1/symbol-ast-description/';
const USER_AGENT = 'Mozilla/5.0 (compatible; ProCharting/1.0)';
/** A plain timer kept armed through the body read. */
export const SYMBOL_DESCRIPTION_TIMEOUT_MS = 5_000;
export const SYMBOL_DESCRIPTION_SPACING_MS = 250;
/** About 40 times the largest answer seen (NYSE:BRK.B, 1664 characters). */
export const SYMBOL_DESCRIPTION_MAX_BODY_CHARS = 64_000;

/** The endpoint's URL for `ticker` (`EXCHANGE:SYMBOL`). */
export const buildSymbolDescriptionUrl = (ticker: string): string => {
  const url = new URL(TRADINGVIEW_SYMBOL_DESCRIPTION_URL);
  url.searchParams.set('symbol', ticker);
  return String(url);
};

export interface TradingViewSymbolDescriptionClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  /** Tests shorten it. */
  timeoutMs?: number;
}

/** One per process, so the spacing holds across passes. */
export class TradingViewSymbolDescriptionClient implements FinancialsSymbolDescriptionClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly gate: SecRequestGate;

  constructor(options: TradingViewSymbolDescriptionClientOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? SYMBOL_DESCRIPTION_TIMEOUT_MS;
    this.gate = new SecRequestGate({
      spacingMs: SYMBOL_DESCRIPTION_SPACING_MS,
      now: options.now,
      sleep: options.sleep,
    });
  }

  async fetchDescription(ticker: string, signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted();
    try {
      await this.gate.waitForSlot(signal);
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(buildSymbolDescriptionUrl(ticker), {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      // `{"code":"not_found"}`: TradingView has no description for this symbol.
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`TradingView symbol description returned HTTP ${response.status}.`);
      }
      const text = await response.text();
      if (text.length > SYMBOL_DESCRIPTION_MAX_BODY_CHARS) {
        throw new Error(
          `TradingView symbol description is over ${SYMBOL_DESCRIPTION_MAX_BODY_CHARS} characters.`,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error('TradingView symbol description is not JSON.');
      }
      // A 200 is no text only as a root without text. Any other body fails the call, so the quote
      // step keeps a stored symbol description instead of the quote's text.
      const answer = readTradingViewSymbolDescriptionAnswer(body);
      if (answer === 'unreadable') {
        throw new Error('TradingView symbol description is not a readable root.');
      }
      return answer.text;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (timeout.signal.aborted) {
        throw new Error(`TradingView symbol description timed out after ${this.timeoutMs} ms.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
