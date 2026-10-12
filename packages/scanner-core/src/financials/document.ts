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

/**
 * Which provider produced a document. One document per (entity, source). `tradingview-quote` and
 * `yahoo-dividends` are symbol-keyed like `tradingview` (migration 045).
 */
export type FinancialsSource =
  | 'sec-statements'
  | 'tradingview'
  | 'tradingview-quote'
  | 'yahoo-dividends';

/**
 * Additive content level of a quote document, read as `readContentRevision`. Absent means 1. A
 * ready document below it is due: the worker refetches it at its next pass. 2 added the `profile`
 * and `segments` blocks (Phase 5).
 */
export const TRADINGVIEW_QUOTE_CONTENT_REVISION = 2;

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

/**
 * One period of an estimate series, forecasts included: a quarter of `earnings_fq_h` /
 * `revenues_fq_h`, or a fiscal year of the quote document's `earnings_fy_h` / `revenues_fy_h`.
 */
export interface TradingViewEstimatePoint {
  /** `2026-Q3` or `2025`, TradingView's fiscal label. */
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

// ---------------------------------------------------------------------------------------------
// TradingView quote (keyed by symbol): the quote websocket's answer for one ticker
// ---------------------------------------------------------------------------------------------

/** `ok`: published with entries; `none`: published empty; `absent`: the group's key field is missing. */
export type QuoteGroupStatus = 'ok' | 'none' | 'absent';

/** The field groups of `TRADINGVIEW_QUOTE_GROUP_KEYS`, each judged on its key field. */
export type TradingViewQuoteGroup = 'earnings' | 'reportDates' | 'forward' | 'dividends';

/** When one period's results were published. */
export interface TradingViewReportDate {
  /** TradingView's fiscal label: `2025`, `2026-Q2`, `2026-H1`. */
  period: string;
  /** Epoch ms, the exact release timestamp. */
  releasedAt: number;
}

/** One distribution from the quote session. */
export interface TradingViewPayout {
  /** `YYYY-MM-DD`, the UTC day of TradingView's 11:59Z stamp. */
  exDate: string;
  recordDate: string | null;
  /** `null` on a declared row whose payment date is not set yet (TM). */
  paymentDate: string | null;
  /** Per share, split-adjusted, `Number(x.toFixed(6))`. */
  amount: number;
  /** `dividend_type_h` as sent: Quarterly | Monthly | Semi-Annual | Annual | Other. */
  frequency: string | null;
}

/** TradingView's forward ratios, `*_fwd_fy_h` / `*_fwd_fq_h` (`enterprise_value_sales` is revenue). */
export type TradingViewForwardRatio =
  | 'price-to-sales'
  | 'price-to-earnings'
  | 'price-to-book'
  | 'enterprise-value-to-ebitda'
  | 'enterprise-value-to-ebit'
  | 'enterprise-value-to-revenue';

/** Next-twelve-months consensus scalars; `book-value-per-share` sums the next four quarters. */
export type TradingViewNtmEstimate = 'revenue' | 'eps' | 'ebitda' | 'ebit' | 'book-value-per-share';

export interface TradingViewQuoteDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'tradingview-quote';
  /** `TRADINGVIEW_QUOTE_CONTENT_REVISION` when written. */
  contentRevision: number;
  /** `EXCHANGE:SYMBOL` as asked (`toTradingViewTicker`). */
  ticker: string;
  /** `fundamental_currency_code`. */
  currency: string | null;
  groups: Record<TradingViewQuoteGroup, QuoteGroupStatus>;
  /** `earnings_fy_h`: adjusted EPS, reported years then forecasts, oldest → newest. */
  annualEarnings: TradingViewEstimatePoint[];
  /** `revenues_fy_h`, same order. */
  annualRevenues: TradingViewEstimatePoint[];
  /** Label-joined, oldest → newest, at most 8 each. */
  reportDates: { quarterly: TradingViewReportDate[]; annual: TradingViewReportDate[] };
  nextReport: {
    /** `earnings_release_next_date`, epoch ms. Read by the "≈" same-date guard. */
    releasedAt: number | null;
    /** `earnings_publication_type_next_fq`. 10 = date not confirmed. */
    publicationType: number | null;
    /** `earnings_release_next_trading_date_fy`, epoch ms (a 00:00 UTC day stamp). */
    annualReleasedAt: number | null;
  };
  forward: {
    /** `fiscal_period_fy_h` strings, oldest → newest. */
    annualPeriods: string[];
    /** `fiscal_period_fq_h`, oldest → newest; `[]` for half-year reporters. */
    quarterlyPeriods: string[];
    /** Aligned to `annualPeriods`; a ratio TradingView does not publish is absent. */
    annual: Partial<Record<TradingViewForwardRatio, (number | null)[]>>;
    /** Aligned to `quarterlyPeriods`. */
    quarterly: Partial<Record<TradingViewForwardRatio, (number | null)[]>>;
    /** Every key present, in this order; `null` when unpublished. */
    ntm: Record<TradingViewNtmEstimate, number | null>;
  };
  /** Oldest → newest, declared future rows included. `[]` when `groups.dividends` is not `ok`. */
  dividends: TradingViewPayout[];
  /**
   * Absent below content revision 2. Never in `groups`, so I7, the canary and the null-document
   * rule never read it.
   */
  profile?: TradingViewQuoteProfile;
  /** Absent below content revision 2. Values are in `currency`. */
  segments?: TradingViewQuoteSegments;
}

/** Key facts Founded, CEO, Website and About. Absent below content revision 2. */
export interface TradingViewQuoteProfile {
  /**
   * Judged on the final `about`: `ok` when it holds text. Without text it is judged on
   * `business_description`: `none` sent but not non-blank text; `absent` not sent or null. A
   * missing CEO, year or website never changes it.
   */
  status: QuoteGroupStatus;
  /** `ceo` trimmed, as spelled ("Jen Hsun Huang"); `null` when not sent or blank. */
  ceo: string | null;
  /** `founded`: an integer 1–9999, else `null`. */
  founded: number | null;
  /**
   * `web_site_url` through `new URL()`: `.href` when http(s) with no username or password, else
   * `null`. The app derives the display host.
   */
  website: string | null;
  /**
   * Trimmed text when `status` is `ok`, else `null`: the symbol description first,
   * `business_description` as the fallback (`aboutSource` says which).
   */
  about: string | null;
  /**
   * The text `about` holds. `symbol-description`: TradingView's symbol description endpoint, the
   * text its chart's About shows (the worker's quote step fetches it; `status` is then `ok`).
   * `quote`: `business_description`, used when that call answered no text (a 404 included), or
   * got no answer and no symbol description was stored. A call with no answer keeps a stored
   * symbol description. Absent when `about` is `null`. Readers ignore it.
   */
  aboutSource?: 'symbol-description' | 'quote';
}

export interface TradingViewSegmentSeries {
  label: string;
  /** Aligned to `periods`; `null` where TradingView does not list the label that year. As published. */
  values: (number | null)[];
}

/** `revenue_seg_by_business_h` (`bySource`) or `revenue_seg_by_region_h` (`byCountry`). */
export interface TradingViewSegmentBreakdown {
  /**
   * `ok`: at least one finite value. `none`: sent, but not an array or with no finite value.
   * `absent`: not sent or null (SPY). `ok` says nothing about recency (MFG By source has values
   * only for 2006–2013).
   */
  status: QuoteGroupStatus;
  /**
   * TradingView's fiscal-year labels as text (NVDA's year ending in January 2026 is "2025"),
   * oldest → newest. Every year listed, empty years included. Not contiguous (IDCBF has no 2023):
   * join by label.
   */
  periods: string[];
  /**
   * TradingView's series order: scanning the years newest first, and each year's entries in the
   * order sent, a label enters at its first value `>= 0`. Labels that are never `>= 0` follow, in
   * the order first seen. Never sorted by value.
   */
  series: TradingViewSegmentSeries[];
}

export interface TradingViewQuoteSegments {
  bySource: TradingViewSegmentBreakdown;
  byCountry: TradingViewSegmentBreakdown;
}

// ---------------------------------------------------------------------------------------------
// Yahoo dividends (keyed by symbol): the payout fallback when the quote has none
// ---------------------------------------------------------------------------------------------

export interface YahooDividendsDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'yahoo-dividends';
  /** The Yahoo spelling that answered (`BRK-B`). */
  yahooSymbol: string;
  /** `chart.result[0].meta.currency`. */
  currency: string | null;
  /** Oldest → newest. Ex-date is the New York day of Yahoo's `date`; amount `Number(x.toFixed(6))`. */
  payouts: { exDate: string; amount: number }[];
}

export type FinancialsDocument =
  | SecStatementsDocument
  | TradingViewHistoryDocument
  | TradingViewQuoteDocument
  | YahooDividendsDocument;
