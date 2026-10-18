/**
 * The Financials wire contract: what the scanner's `GET /financials` answers and what the app's
 * `GET /api/financials` passes on. Pure types, imported by relative path from the app and, later,
 * from `app/mobile`. The stored documents themselves are defined next to the code that builds them.
 */
import type {
  SecStatementsDocument,
  TradingViewFundDocument,
  TradingViewFundScanDocument,
  TradingViewFundSeriesDocument,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
  YahooDividendsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';

export type {
  SecStatementsDocument,
  TradingViewFundDocument,
  TradingViewFundScanDocument,
  TradingViewFundSeriesDocument,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
  YahooDividendsDocument,
};

/** `fund` opens the Profile view (ETFs and funds); `company` opens Financials. */
export type FinancialsViewKind = 'company' | 'fund';

/**
 * One source's state for this symbol:
 * - `ready`: a document is stored and included;
 * - `pending`: the worker has it queued and nothing is stored yet;
 * - `unavailable`: the source has no data for this symbol (a settled answer);
 * - `failed`: the last attempts failed and nothing is stored.
 */
export type FinancialsSectionState = 'ready' | 'pending' | 'unavailable' | 'failed';

export interface FinancialsSections {
  statements: FinancialsSectionState;
  /** The scan document: a company's history, or a fund's scan document (`fundScan`). */
  tradingview: FinancialsSectionState;
  /**
   * The lake daily-close read behind `prices`. Absent from a scanner older than Phase 3: read it as
   * `unavailable`.
   * - `ready`: the read ran; `prices` holds what the lake has (possibly no rows);
   * - `pending`: the read ran out of its time budget; ask again (the answer is not settled);
   * - `unavailable`: not read (a fund, an answer that is not ready, or reads switched off);
   * - `failed`: the read failed for another reason (settled until the next fresh-window miss).
   */
  prices?: FinancialsSectionState;
  /**
   * TradingView's quote document: annual EPS and revenue with forecasts, report dates, forward
   * ratios, payout history. Absent from a scanner older than Phase 4, from bodies cached before its
   * deploy, and from every 202: read as `unavailable`. `pending` only with `refreshing: true`.
   * - `unavailable`: settled (TradingView has none, the source is off or paused, the view kind
   *   takes none);
   * - `failed`: this symbol's last quote attempts failed and nothing is stored.
   */
  quote?: FinancialsSectionState;
  /**
   * Yahoo's payout history (ex-date and amount). `ready` only when the quote document does not
   * cover a payer's payouts; the body then carries the document. Absent as `quote` is.
   */
  yahooDividends?: FinancialsSectionState;
  /**
   * A fund's quote-websocket document (`fund`: fund info, classification, exposure, holdings,
   * payouts, About). Sent with a fund's ready answers only; absent from a company answer, a scanner
   * older than Phase 6 and every 202: read as `unavailable`. `pending` only with `refreshing`.
   */
  fund?: FinancialsSectionState;
  /** A fund's AUM and flow series (`fundSeries`), as `fund`. */
  fundSeries?: FinancialsSectionState;
}

/** The last New York session on or before a requested date, from `public.market_candles` (1d). */
export interface FinancialsCloseAtDate {
  /** The date asked about (a period end), `YYYY-MM-DD`. */
  asOf: string;
  /** The bar's New York trading date, `YYYY-MM-DD`; on or before `asOf`, possibly much earlier. */
  date: string;
  /**
   * Split-adjusted to today's basis, not dividend-adjusted. SIP rows (2020-07-27 on) are also
   * spin-off adjusted.
   */
  close: number;
}

/** The latest settled session: before New York today, or today's SIP row from 16:30 New York. */
export interface FinancialsSettledClose {
  /** New York trading date, `YYYY-MM-DD`. */
  date: string;
  close: number;
}

/** Closes from `public.market_candles` (venue `stocks`, interval `1d`) for this response's symbol. */
export interface FinancialsPrices {
  /** The lake series read: the directory key (`BRK.B`, never `BRK-B`). */
  symbol: string;
  /** One per requested date that has a bar on or before it, ascending by `asOf`. */
  closes: FinancialsCloseAtDate[];
  latest: FinancialsSettledClose | null;
}

/** Which document the Statements tab reads: SEC for 10-K/10-Q filers, TradingView otherwise. */
export type FinancialsStatementSource = 'sec' | 'tradingview';

export interface FinancialsReady {
  status: 'ready';
  /** The dot-form directory key, e.g. `BRK.B`. */
  symbol: string;
  /** `EXCHANGE:SYMBOL`, e.g. `NYSE:BRK.B`. */
  ticker: string;
  viewKind: FinancialsViewKind;
  /** Ten-digit SEC CIK, or `null` for a listing with no SEC filer. */
  cik: string | null;
  /** More than one listed share class reports under this CIK (BRK.A/BRK.B, GOOG/GOOGL). */
  multiClassIssuer: boolean;
  statementSource: FinancialsStatementSource | null;
  sections: FinancialsSections;
  /** True while the worker is refreshing a symbol that already has stored documents. */
  refreshing: boolean;
  statements: SecStatementsDocument | null;
  tradingview: TradingViewHistoryDocument | null;
  /**
   * Period-end and latest settled closes for the ratio tabs. Absent from a scanner older than
   * Phase 3; `null` unless `sections.prices` is `ready`. The period ends are the SEC document's,
   * or the TradingView document's when there are no SEC statements.
   */
  prices?: FinancialsPrices | null;
  /**
   * Absent from an older scanner; `null` unless `sections.quote` is `ready`. The route does not check
   * it: read it through `features/financials/lib/quote-document.ts`.
   */
  quote?: TradingViewQuoteDocument | null;
  /** Absent from an older scanner; `null` unless `sections.yahooDividends` is `ready`. Read as `quote`. */
  yahooDividends?: YahooDividendsDocument | null;
  /**
   * A fund's answer only (`viewKind: 'fund'`, whose `statements`, `tradingview`, `prices`, `quote`
   * and `yahooDividends` are `null`): the scan document, `null` unless `sections.tradingview` is
   * `ready`. The route checks its envelope; read it through `features/financials/lib/fund/fund-document.ts`.
   */
  fundScan?: TradingViewFundScanDocument | null;
  /** A fund's answer only; `null` unless `sections.fund` is `ready`. Unchecked by the route. */
  fund?: TradingViewFundDocument | null;
  /** A fund's answer only; `null` unless `sections.fundSeries` is `ready`. Unchecked by the route. */
  fundSeries?: TradingViewFundSeriesDocument | null;
}

export interface FinancialsPending {
  status: 'pending';
  symbol: string;
  sections: FinancialsSections;
  /** When to ask again. */
  retryAfterMs: number;
}

export type FinancialsUnavailableReason = 'not-listed' | 'unsupported-instrument' | 'no-data';

export interface FinancialsUnavailable {
  status: 'unavailable';
  symbol: string;
  reason: FinancialsUnavailableReason;
}

export type FinancialsResponse = FinancialsReady | FinancialsPending | FinancialsUnavailable;
