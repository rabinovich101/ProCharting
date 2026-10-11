/**
 * The financials documents the scanner stores (`public.financials_documents.document`) and the app
 * renders. Pure types and constants only: `services/scanner` and `app/procharts` both import this
 * file by relative path, so it must not import anything that either side cannot load.
 *
 * Every series is aligned to a periods array and runs oldest → newest. A missing value is `null`,
 * never `0`: zero is a reported figure.
 */

export const FINANCIALS_SCHEMA_VERSION = 1;

/**
 * Additive content level of an SEC document. `FINANCIALS_SCHEMA_VERSION` marks breaking shape
 * changes: readers reject other versions, every document rebuilds and the app cache key rotates. A
 * content revision marks optional fields readers may use but must not require: an older document
 * stays valid, and the worker downloads companyfacts again at its next refresh of a ready document
 * below this revision. Absent means 1. TradingView documents need none: every claim refetches them.
 * 2 added `supplementaryRows`; 3 changed no shape, it rebuilds the documents for a concept-map
 * change (short-term investments add current equity securities filed beside the debt ones).
 */
export const SEC_STATEMENTS_CONTENT_REVISION = 3;

export const readContentRevision = (document: { contentRevision?: number }): number =>
  document.contentRevision ?? 1;

/** Which provider produced a document. One document per (entity, source). */
export type FinancialsSource = 'sec-statements' | 'tradingview';

// ---------------------------------------------------------------------------------------------
// SEC statements (keyed by CIK: GOOG and GOOGL share one company and one document)
// ---------------------------------------------------------------------------------------------

export type FiscalPeriodKind = 'FY' | 'Q1' | 'Q2' | 'Q3' | 'Q4';

/**
 * How a quarterly value was obtained. SEC filers tag three-month income values in 10-Qs, but the
 * fourth quarter is only in the 10-K as a full year, and cash-flow quarters are year-to-date.
 */
export type PeriodDerivation = 'reported' | 'fy-minus-nine-months' | 'ytd-difference';

export interface FinancialPeriod {
  /** `FY2025` or `2025-Q3`, in the filer's own fiscal calendar. */
  id: string;
  fiscalYear: number;
  fiscalPeriod: FiscalPeriodKind;
  /** First day of the period (ISO date). */
  start: string;
  /** Last day of the period (ISO date); balance-sheet rows are the instant at this date. */
  end: string;
  /** The filing whose facts this period's values were taken from (the latest filed wins). */
  form: string;
  accession: string;
  filed: string;
}

export type StatementKind = 'income' | 'balance' | 'cash-flow';

export type StatementRowUnit = 'currency' | 'per-share' | 'shares';

export interface StatementRow {
  /** Stable kebab-case id, for example `total-revenue` or `cost-of-goods-sold`. */
  id: string;
  label: string;
  /** The row this one expands from, or `null` for a top-level row. */
  parentId: string | null;
  unit: StatementRowUnit;
  /** Aligned to `periods.annual`. */
  annual: (number | null)[];
  /** Aligned to `periods.quarterly`. */
  quarterly: (number | null)[];
  /** How each quarterly value was obtained; aligned to `quarterly`, `null` where the value is null. */
  quarterlyDerivation: (PeriodDerivation | null)[];
  /**
   * Trailing twelve months (the sum of the last four quarters) for flow rows, the latest instant
   * for balance-sheet rows, `null` when any input is missing.
   */
  trailing: number | null;
  /** XBRL concepts that supplied at least one value, e.g. `us-gaap:Revenues`. */
  concepts: string[];
}

export interface SecStatementsDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'sec-statements';
  /** Ten digits, zero-padded. */
  cik: string;
  entityName: string;
  /** ISO 4217 code of the monetary facts (`USD` for every us-gaap filer handled here). */
  currency: string;
  periods: { annual: FinancialPeriod[]; quarterly: FinancialPeriod[] };
  statements: Record<StatementKind, StatementRow[]>;
  /** `dei:EntityCommonStockSharesOutstanding`, summed across classes per cover date. */
  sharesOutstanding: { end: string; value: number }[];
  /** Absent below content revision 2. */
  contentRevision?: number;
  /**
   * Rows the computed tabs read and no statement table renders. Built like statement rows (latest
   * filed wins, split-adjusted with the splits the statement rows found, aligned to `periods`,
   * never adding a period):
   * - `common-shares-outstanding`: the balance-sheet count at each period end (Q4 = the FY
   *   instant);
   * - `dividends-per-share-declared`: FY and reported quarters (Q4 null; per-share rows are never
   *   derived).
   *
   * Never part of `statements`, so an older app never renders them. All null for a multi-class
   * issuer. Absent below content revision 2.
   */
  supplementaryRows?: Partial<Record<SecSupplementaryRowId, StatementRow>>;
}

/** Rows the computed tabs read and no statement table renders (`supplementaryRows`). */
export type SecSupplementaryRowId = 'common-shares-outstanding' | 'dividends-per-share-declared';

// ---------------------------------------------------------------------------------------------
// TradingView history (keyed by symbol: per-share figures differ between BRK.A and BRK.B)
// ---------------------------------------------------------------------------------------------

/** The statement series TradingView's scanner publishes as history arrays. */
export type TradingViewHistoryField =
  | 'total-revenue'
  | 'gross-profit'
  | 'net-income'
  | 'ebitda'
  | 'free-cash-flow'
  | 'capital-expenditures'
  | 'eps-diluted'
  | 'eps-basic'
  | 'total-assets'
  | 'total-debt'
  | 'dividends-per-share';

/** One quarter of an estimate series (`earnings_fq_h` / `revenues_fq_h`), forecasts included. */
export interface TradingViewEstimatePoint {
  /** `2026-Q3`, TradingView's fiscal label. */
  period: string;
  actual: number | null;
  estimate: number | null;
  reported: boolean;
}

export interface TradingViewHistoryDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'tradingview';
  /** `EXCHANGE:SYMBOL`, e.g. `NASDAQ:AAOI`. */
  ticker: string;
  /** `fundamental_currency_code`: ADR history is converted to this currency per ADR. */
  currency: string | null;
  /** Fiscal years, oldest → newest. */
  annualPeriods: number[];
  /** `2025-Q3` labels, oldest → newest. */
  quarterlyPeriods: string[];
  /** Aligned to `annualPeriods`; a field TradingView does not publish for this symbol is absent. */
  annual: Partial<Record<TradingViewHistoryField, (number | null)[]>>;
  /** Aligned to `quarterlyPeriods`. */
  quarterly: Partial<Record<TradingViewHistoryField, (number | null)[]>>;
  /** Adjusted (consensus-basis) EPS: reported quarters then forecasts, oldest → newest. */
  earnings: TradingViewEstimatePoint[];
  revenues: TradingViewEstimatePoint[];
  /** Latest-period scalars keyed by TradingView column name (`total_revenue_ttm`, `total_debt_fq`, …). */
  scalars: Record<string, number | null>;
  /** Epoch milliseconds. */
  earningsReleaseDate: number | null;
  earningsReleaseNextDate: number | null;
}

export type FinancialsDocument = SecStatementsDocument | TradingViewHistoryDocument;
