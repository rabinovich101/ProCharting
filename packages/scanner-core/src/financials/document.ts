/**
 * The financials documents the scanner stores (`public.financials_documents.document`) and the app
 * renders. Pure types and constants only: `services/scanner` and `app/procharts` both import this
 * file by relative path, so it must not import anything that either side cannot load (the field
 * lists below are type-only imports, erased at run time).
 *
 * Every series is aligned to a periods array and runs oldest → newest. A missing value is `null`,
 * never `0`: zero is a reported figure.
 */
import type {
  TradingViewCapitalStructureField,
  TradingViewQuoteHistoryField,
} from './tradingview-quote-fields.ts';

export const FINANCIALS_SCHEMA_VERSION = 1;

/**
 * Additive content level of an SEC document. `FINANCIALS_SCHEMA_VERSION` marks breaking shape
 * changes: readers reject other versions, every document rebuilds and the app cache key rotates. A
 * content revision marks optional fields readers may use but must not require: an older document
 * stays valid, and the worker downloads companyfacts again at its next refresh of a ready document
 * below this revision. Absent means 1. TradingView documents need none: every claim refetches them.
 * 2 added `supplementaryRows`; 3 changed no shape, it rebuilds the documents for a concept-map
 * change (short-term investments add current equity securities filed beside the debt ones); 4 does
 * the same for long-term debt (at least the sum of the long-term notes the filer tags); 5 added
 * `instanceShareCounts` and the `listed-class-shares-outstanding` supplementary row, and rebuilds
 * the documents for the restatement cutoff (with its split-basis, scale-slip and sign-slip guards
 * on the per-share and share rows, each split dated at the first filing on its basis, and an
 * amendment's repeats on the basis of the filing it amends), free cash flow without capex, notes
 * payable, equity in
 * earnings and the Pretax equity in earnings row, diluted shares read from the basic count, a
 * successor filer's predecessor history and the 10-Q equity statement share counts; 6 added
 * `bankStatements`, TradingView's banking template for a bank filer.
 */
export const SEC_STATEMENTS_CONTENT_REVISION = 6;

export const readContentRevision = (document: { contentRevision?: number }): number =>
  document.contentRevision ?? 1;

/**
 * Which provider produced a document. One document per (entity, source). `tradingview-quote` and
 * `yahoo-dividends` are symbol-keyed like `tradingview` (migration 045), and so are a fund's
 * `tradingview-fund` and `tradingview-fund-series` (migration 046). A fund's scan document is
 * stored under `tradingview` (`TradingViewFundScanDocument`, `kind: 'fund-scan'`).
 */
export type FinancialsSource =
  | 'sec-statements'
  | 'tradingview'
  | 'tradingview-quote'
  | 'yahoo-dividends'
  | 'tradingview-fund'
  | 'tradingview-fund-series';

/**
 * Additive content level of a quote document, read as `readContentRevision`. Absent means 1. A
 * ready document below it is due: the worker refetches it at its next pass. 2 added the `profile`
 * and `segments` blocks (Phase 5); 3 added `nextReport.annualExactReleasedAt` and the `layout`,
 * `capitalStructure` and `history` blocks (G3a).
 */
export const TRADINGVIEW_QUOTE_CONTENT_REVISION = 3;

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
   *   derived);
   * - `listed-class-shares-outstanding`: the listed class's count, for a filer whose cover counts
   *   each class (META's Class A); written only when it has a value.
   *
   * Never part of `statements`, so an older app never renders them. All null for a multi-class
   * issuer. Absent below content revision 2.
   */
  supplementaryRows?: Partial<Record<SecSupplementaryRowId, StatementRow>>;
  /**
   * The 10-Q XBRL instances read for quarter-end share counts, one entry per instance, so none is
   * read twice. `common-shares-outstanding` takes a quarter's count from here when companyfacts
   * has none. Absent below content revision 5, and when no instance was read.
   */
  instanceShareCounts?: SecInstanceShareCounts[];
  /**
   * TradingView's banking template (`BANK_ROW_DEFINITIONS`): its 50 income, 81 balance sheet and
   * 43 cash-flow rows in its order, aligned to `periods` like `statements`, every row written,
   * empty ones included. Present only for a filer with total deposits, net interest income and
   * non-interest income (JPM); absent below content revision 6. Kept out of `statements`, so an
   * older app never renders them and the computed tabs read the same rows.
   */
  bankStatements?: Record<StatementKind, StatementRow[]>;
}

/**
 * The common share counts in one 10-Q's XBRL instance: facts with a dimension, which companyfacts
 * leaves out. NVDA shows its 10-Q count only in the equity statement
 * (`StatementEquityComponentsAxis` = `CommonStockMember`, 24,147M at 2026-07-26).
 */
export interface SecInstanceShareCounts {
  accession: string;
  /** ISO date the 10-Q was filed. */
  filed: string;
  /** The company's count at every instant the 10-Q shows, oldest first; empty when none. */
  counts: { end: string; value: number }[];
  /**
   * The listed class's balance-sheet count, oldest first, when the cover counts each class and
   * names one listed class (META's Class A: 2,214M at 2026-09-30, of 2,556M). Absent otherwise.
   */
  listedClassCounts?: { end: string; value: number }[];
}

/** Rows the computed tabs read and no statement table renders (`supplementaryRows`). */
export type SecSupplementaryRowId =
  | 'common-shares-outstanding'
  | 'dividends-per-share-declared'
  | 'listed-class-shares-outstanding';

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
    /**
     * `earnings_release_next_date_fy`, epoch ms: when the next fiscal-year report comes out, to
     * the minute (AAPL 2026-11-02T21:30Z; `annualReleasedAt` is that session's 00:00 UTC). The
     * Earnings card's Annual "Next:" date. Absent below content revision 3.
     */
    annualExactReleasedAt?: number | null;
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
  /** Absent below content revision 3. Never in `groups`, like `profile`. */
  layout?: TradingViewQuoteLayout;
  /**
   * Capital structure's latest values by field name (`TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS`),
   * every key present, `null` when not sent; in `currency`. Absent below content revision 3.
   */
  capitalStructure?: Record<TradingViewCapitalStructureField, number | null>;
  /** Absent below content revision 3. Never in `groups`. */
  history?: TradingViewQuoteHistory;
}

/**
 * TradingView's `FundViewMode` names (the enum in its in-chart bundle, chunk 66727, 2026-10-31):
 * the values `report_type` and `fund_view_modes` take.
 */
export const TRADINGVIEW_VIEW_MODES = [
  'banking',
  'etf',
  'industrial',
  'synthetic',
  'insurance',
  'other',
  'crypto-derivative-metrics',
  'bond',
] as const;

export type TradingViewViewMode = (typeof TRADINGVIEW_VIEW_MODES)[number];

/** How TradingView lays out this company's Financials. Absent below content revision 3. */
export interface TradingViewQuoteLayout {
  /**
   * `report_type`: the statement template, `banking`, `industrial`, `insurance` or `other` (JPM
   * `banking`, SCHW `other`). `null` when not sent or not one of `TRADINGVIEW_VIEW_MODES`.
   */
  reportType: TradingViewViewMode | null;
  /**
   * `fund_view_modes.traditional[0]`, as TradingView's `extractTraditionalFundViewMode` reads it:
   * the Overview branch, `banking`, `insurance`, `other` or `industrial` (a fund sends `etf`).
   * `null` when not sent or not one of `TRADINGVIEW_VIEW_MODES`; TradingView then draws
   * Industrial.
   */
  viewMode: TradingViewViewMode | null;
}

/**
 * The series TradingView's Overview cards read (`TRADINGVIEW_QUOTE_HISTORY_FIELDS`), keyed by
 * TradingView's field name without its period suffix, each aligned to its own periods. Ratios
 * (`common_equity_tier1_ratio`, `reserve_to_total_capital`) are in percent, the rest in the
 * document's `currency`, signed as sent (expenses negative). Absent below content revision 3.
 */
export interface TradingViewQuoteHistory {
  /** `fiscal_period_fy_h` labels ("2025"), oldest first; `[]` unless every entry is a label. */
  annualPeriods: string[];
  /** `fiscal_period_fq_h` labels ("2026-Q3"), oldest first; `[]` for half-year reporters. */
  quarterlyPeriods: string[];
  /**
   * `<name>_fy_h` aligned to `annualPeriods`. A name TradingView did not send, or sent with
   * another length than its labels, is absent; one sent with no value is all `null`.
   */
  annual: Partial<Record<TradingViewQuoteHistoryField, (number | null)[]>>;
  /** `<name>_fq_h` aligned to `quarterlyPeriods`, by the same rule. */
  quarterly: Partial<Record<TradingViewQuoteHistoryField, (number | null)[]>>;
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

// ---------------------------------------------------------------------------------------------
// Funds (keyed by symbol): the scan, the quote websocket's fund session, the chart websocket
// ---------------------------------------------------------------------------------------------

/**
 * Additive content level of a fund document, read as `readContentRevision`; absent means 1. 2 added
 * `info.issuerStockSymbol`, `info.issuerLogoId` and `holdings.logoIds` (G3a).
 */
export const TRADINGVIEW_FUND_CONTENT_REVISION = 2;
/** Additive content level of a fund series document; absent means 1. */
export const TRADINGVIEW_FUND_SERIES_CONTENT_REVISION = 1;

/** The Returns table's periods. */
export type FundReturnPeriod = '1M' | '3M' | 'YTD' | '1Y' | '3Y' | '5Y';

/**
 * A fund's scan document: TradingView's `america/scan` with the fund columns. Stored under the
 * `tradingview` source, where a company keeps its history document; `kind` tells them apart. A
 * ticker the scan leaves out is stored with every figure `null`, so `empty` under this source
 * always means a document written before Phase 6.
 */
export interface TradingViewFundScanDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'tradingview';
  kind: 'fund-scan';
  /** `EXCHANGE:SYMBOL`. */
  ticker: string;
  /** `currency`: the unit of AUM and fund flows (`USD`). */
  currency: string | null;
  /** Key stats, as TradingView's scan publishes them; percents in percent. */
  keyStats: {
    aum: number | null;
    /** `fund_flows.1Y`. */
    fundFlows1Y: number | null;
    /** `dividends_yield`: TradingView's indicated yield. */
    dividendYieldIndicated: number | null;
    navDiscountPremium: number | null;
    sharesOutstanding: number | null;
    expenseRatio: number | null;
  };
  /** `Perf.*` and `nav_total_return.*`, in percent. */
  returns: {
    price: Record<FundReturnPeriod, number | null>;
    navTotal: Record<FundReturnPeriod, number | null>;
  };
}

/** Fund info, as the socket sends it; readable codes are kept as codes. */
export interface TradingViewFundInfo {
  issuer: string | null;
  /**
   * `issuer_stock_symbol`: the issuer's own listing, `EXCHANGE:SYMBOL` (SPY `NYSE:STT`, VXX
   * `LSE:BARC`); `null` when the issuer has none (BND's Vanguard). Absent below content revision 2.
   */
  issuerStockSymbol?: string | null;
  brand: string | null;
  /** `homepage` through `new URL()`: `.href` when http(s) with no credentials, else `null`. */
  homepage: string | null;
  /** `launch_date`, the UTC day (`YYYY-MM-DD`). */
  launchDate: string | null;
  indexTracked: string | null;
  /** `replication_method` as sent: `physical`, `synthetic`. */
  replicationMethod: string | null;
  /** `actively_managed`: `'1'` true, `'0'` false. */
  activelyManaged: boolean | null;
  /** `dividend_treatment` as sent: `Distributes`, `Capitalizes`. */
  dividendTreatment: string | null;
  /** `tax_type_dist` as sent: `qualified-dividends`, `ordinary-income`, `no-distributions`, … */
  distributionTaxTreatment: string | null;
  /** `tax_type` as sent: `capital-gains`, `collectibles`, `60-40`. */
  incomeTaxType: string | null;
  /** In percent. */
  maxShortTermCapitalGainsRate: number | null;
  maxLongTermCapitalGainsRate: number | null;
  primaryAdvisor: string | null;
  distributor: string | null;
  isin: string | null;
  cusip: string | null;
  /** `figi['country-composite']`, else `figi['exchange-level']`. */
  figi: string | null;
  cfiCode: string | null;
  /**
   * `issuerStockSymbol`'s TradingView logo id (`state-street`), from the worker's logo lookup;
   * `null` when it has none. Absent below content revision 2, and when the lookup had no answer
   * for a fund stored the first time.
   */
  issuerLogoId?: string | null;
}

/**
 * Classification codes as sent. Only the app turns them into labels; a code it has no label for
 * hides its row.
 */
export interface TradingViewFundClassification {
  assetClass: string | null;
  category: string | null;
  focus: string | null;
  niche: string | null;
  strategy: string | null;
  /** `holdings_region_specific`: an ISO country code (`US`) or a numeric region code (`59`). */
  geography: string | null;
  weightingScheme: string | null;
  selectionCriteria: string | null;
}

/** One weighted name of an exposure breakdown, in percent (negative when TradingView says so). */
export interface TradingViewFundWeight {
  name: string;
  weight: number | null;
}

/** `etf_asset_type_exposure`: types (Stock, Bond, Cash, Fund, Other) with their members. */
export interface TradingViewFundExposure {
  /** `ok`: at least one type; `none`: sent, but nothing readable; `absent`: not sent (an ETN). */
  status: QuoteGroupStatus;
  /** In the order sent. */
  types: (TradingViewFundWeight & { members: TradingViewFundWeight[] })[];
}

/** `etf_region_exposure`, raw: the seven regions plus Cash and N/A, as sent. */
export interface TradingViewFundRegions {
  status: QuoteGroupStatus;
  regions: TradingViewFundWeight[];
}

/**
 * One holding, compact (a fund answer carries up to 1,000): the `EXCHANGE:SYMBOL` as sent or
 * `null` (cash, an unlisted bond), the name, the weight in percent, shares and market value.
 */
export type TradingViewFundHolding = [
  symbol: string | null,
  name: string,
  weight: number | null,
  shares: number | null,
  marketValue: number | null,
];

/** The most rows a fund document keeps; TradingView's socket sends at most this many. */
export const FUND_HOLDINGS_LIMIT = 1_000;

export interface TradingViewFundHoldings {
  /** `ok`: at least one row; `none`: sent with no row; `absent`: not sent (an ETN). */
  status: QuoteGroupStatus;
  /** `holding_report_date`, the UTC day. */
  asOf: string | null;
  /** `etf_holdings_count`: every holding, not only the rows kept. */
  total: number | null;
  /** `weight_top_10`, in percent. */
  weightTop10: number | null;
  /** The rows' `iso_currency` when every row agrees, else `null`. */
  currency: string | null;
  /** Largest weight first, at most `FUND_HOLDINGS_LIMIT`. */
  rows: TradingViewFundHolding[];
  /** `total` is above the rows kept. */
  truncated: boolean;
  /**
   * Each row's TradingView logo id (`nvidia`, `the-united-states-of-america`), aligned to `rows`,
   * from the worker's logo lookup; `null` for a row without a symbol or one the lookup did not
   * resolve. A parallel array, not a sixth tuple element: the deployed web and native readers pin
   * a row's length. Absent below content revision 2, and when the lookup had no answer for a fund
   * stored the first time.
   */
  logoIds?: (string | null)[];
}

/** About: TradingView's symbol description, else `business_description`. */
export interface TradingViewFundProfile {
  /** As `TradingViewQuoteProfile.status`. */
  status: QuoteGroupStatus;
  about: string | null;
  aboutSource?: 'symbol-description' | 'quote';
}

/** A fund's quote-websocket answer (its own fund session, not the companies'). */
export interface TradingViewFundDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'tradingview-fund';
  /** `TRADINGVIEW_FUND_CONTENT_REVISION` when written. */
  contentRevision: number;
  /** `EXCHANGE:SYMBOL` as asked. */
  ticker: string;
  /** `legal_structure` as sent: `exchange-traded-note` makes the listing an ETN. */
  legalStructure: string | null;
  info: TradingViewFundInfo;
  classification: TradingViewFundClassification;
  exposure: TradingViewFundExposure;
  regions: TradingViewFundRegions;
  holdings: TradingViewFundHoldings;
  /** Phase 4's payout rows, oldest first; `status` judged on `dividend_ex_date_h`. */
  payouts: { status: QuoteGroupStatus; rows: TradingViewPayout[] };
  profile: TradingViewFundProfile;
}

/** `legal_structure` names an exchange-traded note: no holdings, exposure or classification. */
export const isExchangeTradedNote = (
  document: Pick<TradingViewFundDocument, 'legalStructure'>,
): boolean => document.legalStructure === 'exchange-traded-note';

/**
 * One daily fund series from the chart websocket, compact: parallel arrays, oldest first. A day is
 * the UTC day number (days since 1970-01-01) of the session; a value is whole dollars.
 */
export interface TradingViewFundDailySeries {
  /** `ok`: at least one point; `none`: resolved with no bars; `absent`: TradingView has no series. */
  status: QuoteGroupStatus;
  days: number[];
  values: number[];
}

/** How many days of fund flows are kept: TradingView's longest flows range is one year. */
export const FUND_FLOWS_SERIES_DAYS = 400;

/** A fund's AUM and flows history: `FUND:{EX};{SYM};AUM_D` and `FUND_FLOWS_D`. */
export interface TradingViewFundSeriesDocument {
  schemaVersion: typeof FINANCIALS_SCHEMA_VERSION;
  source: 'tradingview-fund-series';
  /** `TRADINGVIEW_FUND_SERIES_CONTENT_REVISION` when written. */
  contentRevision: number;
  /** `EXCHANGE:SYMBOL` of the fund. */
  ticker: string;
  /** The series' `currency_code` (`USD`). */
  currency: string | null;
  /** Every session TradingView holds (SPY from 1993). */
  aum: TradingViewFundDailySeries;
  /** The last `FUND_FLOWS_SERIES_DAYS` days. */
  flows: TradingViewFundDailySeries;
}

export type FinancialsDocument =
  | SecStatementsDocument
  | TradingViewHistoryDocument
  | TradingViewFundScanDocument
  | TradingViewQuoteDocument
  | YahooDividendsDocument
  | TradingViewFundDocument
  | TradingViewFundSeriesDocument;
