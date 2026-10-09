/**
 * The Financials wire contract: what the scanner's `GET /financials` answers and what the app's
 * `GET /api/financials` passes on. Pure types, imported by relative path from the app and, later,
 * from `app/mobile`. The stored documents themselves are defined next to the code that builds them.
 */
import type {
  SecStatementsDocument,
  TradingViewHistoryDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';

export type { SecStatementsDocument, TradingViewHistoryDocument };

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
  tradingview: FinancialsSectionState;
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
