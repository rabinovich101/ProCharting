/**
 * The TradingView scanner columns the financials worker requests, and the document field each one
 * fills. Every name was checked against `POST https://scanner.tradingview.com/america/metainfo` on
 * 2026-10-09, and the five G3a columns on 2026-10-31. A name the scanner does not know is not an
 * error: it comes back `null` for every symbol, which would read as "not published", so a renamed
 * column fails silently.
 *
 * The history document has no content revision: every claim refetches it, and a viewed symbol's
 * document is refetched once it is 24 hours old, so an appended column reaches every viewed
 * symbol within a day without a bump. A document written before a column was appended has no key
 * for it in `scalars` until then, so a reader can tell not stored yet (no key) from unpublished
 * (`null`).
 *
 * Plain `*_fy_h` / `*_fq_h` arrays are newest first. `earnings_fq_h` and `revenues_fq_h` are oldest
 * first and carry their own fiscal labels. There is no `fiscal_period_fq_h`, so the quarterly arrays
 * are labelled from `fiscal_period_current` or the fiscal-year and quarter end dates.
 */
import type { TradingViewHistoryField } from './document.ts';

export const FINANCIALS_HISTORY_COLUMNS = [
  'total_revenue_fy_h',
  'total_revenue_fq_h',
  'gross_profit_fy_h',
  'gross_profit_fq_h',
  'net_income_fy_h',
  'net_income_fq_h',
  'ebitda_fy_h',
  'ebitda_fq_h',
  'free_cash_flow_fy_h',
  'free_cash_flow_fq_h',
  'capital_expenditures_unchanged_fy_h',
  'capital_expenditures_unchanged_fq_h',
  'earnings_per_share_diluted_fy_h',
  'earnings_per_share_diluted_fq_h',
  'earnings_per_share_basic_fy_h',
  'total_assets_fy_h',
  'total_assets_fq_h',
  'total_debt_fy_h',
  'total_debt_fq_h',
  'dps_common_stock_prim_issue_fy_h',
  'fiscal_period_fy_h',
  'fiscal_period_current',
  'fiscal_period_end_current',
  'fiscal_period_end_fy',
  'fiscal_period_end_fq',
  'earnings_fq_h',
  'revenues_fq_h',
  'fundamental_currency_code',
  'earnings_release_date',
  'earnings_release_next_date',
  'total_revenue_ttm',
  'net_income_ttm',
  'gross_profit_ttm',
  'earnings_per_share_basic_ttm',
  'number_of_shareholders',
  'number_of_employees',
  'float_shares_outstanding',
  'total_shares_outstanding_fundamental',
  'total_debt_fq',
  'cash_n_short_term_invest_fq',
  'total_liabilities_fq',
  'total_equity_fq',
  'enterprise_value_fq',
  'dividend_amount_recent',
  'dividend_ex_date_recent',
  'dividend_amount_upcoming',
  'dividend_ex_date_upcoming',
  'type',
  'typespecs',
  // Phase 3 (Overview). Appended, never inserted: the normalizer reads the row by position.
  'close',
  'market_cap_basic',
  'earnings_per_share_diluted_ttm',
  'revenue_per_share_ttm',
  'sum_for_enterprise_value',
  'dividends_yield',
  'dividends_yield_current',
  'dividend_payout_ratio_ttm',
  'dividend_payment_date_recent',
  // G3a (2026-10-31): the Dividends "Next payment date", the Statements TTM column of EBITDA,
  // free cash flow and capital expenditures (`capital_expenditures_ttm` is already negative, the
  // twin of `neg_capital_expenditures_ttm`), and a bank's Summary "Net revenue". Appended.
  'dividend_payment_date_upcoming',
  'ebitda_ttm',
  'free_cash_flow_ttm',
  'capital_expenditures_ttm',
  'net_revenue_ttm',
] as const;

export type FinancialsHistoryColumn = (typeof FINANCIALS_HISTORY_COLUMNS)[number];

export interface TradingViewHistorySeries {
  field: TradingViewHistoryField;
  annual: FinancialsHistoryColumn;
  /** `null` where metainfo has no `_fq_h` twin (basic EPS, dividends per share). */
  quarterly: FinancialsHistoryColumn | null;
  /** The column's sign is the opposite of the document's. */
  negated?: true;
}

export const TRADINGVIEW_HISTORY_SERIES: readonly TradingViewHistorySeries[] = [
  { field: 'total-revenue', annual: 'total_revenue_fy_h', quarterly: 'total_revenue_fq_h' },
  { field: 'gross-profit', annual: 'gross_profit_fy_h', quarterly: 'gross_profit_fq_h' },
  { field: 'net-income', annual: 'net_income_fy_h', quarterly: 'net_income_fq_h' },
  { field: 'ebitda', annual: 'ebitda_fy_h', quarterly: 'ebitda_fq_h' },
  { field: 'free-cash-flow', annual: 'free_cash_flow_fy_h', quarterly: 'free_cash_flow_fq_h' },
  // The column is positive, cash spent (AAPL FY2025: 12,715,000,000). The document stores an
  // outflow as negative, as TradingView's statements and the SEC document do (-12,715,000,000).
  {
    field: 'capital-expenditures',
    annual: 'capital_expenditures_unchanged_fy_h',
    quarterly: 'capital_expenditures_unchanged_fq_h',
    negated: true,
  },
  {
    field: 'eps-diluted',
    annual: 'earnings_per_share_diluted_fy_h',
    quarterly: 'earnings_per_share_diluted_fq_h',
  },
  { field: 'eps-basic', annual: 'earnings_per_share_basic_fy_h', quarterly: null },
  { field: 'total-assets', annual: 'total_assets_fy_h', quarterly: 'total_assets_fq_h' },
  { field: 'total-debt', annual: 'total_debt_fy_h', quarterly: 'total_debt_fq_h' },
  { field: 'dividends-per-share', annual: 'dps_common_stock_prim_issue_fy_h', quarterly: null },
];

/**
 * Latest-period numbers stored under their column name in the document's `scalars`. `close` is the
 * price at capture time: the Overview reads TradingView's share basis as `market_cap_basic / close`
 * and re-prices the price-dependent values at the page's settled close.
 */
export const TRADINGVIEW_SCALAR_COLUMNS: readonly FinancialsHistoryColumn[] = [
  'total_revenue_ttm',
  'net_income_ttm',
  'gross_profit_ttm',
  'earnings_per_share_basic_ttm',
  'number_of_shareholders',
  'number_of_employees',
  'float_shares_outstanding',
  'total_shares_outstanding_fundamental',
  'total_debt_fq',
  'cash_n_short_term_invest_fq',
  'total_liabilities_fq',
  'total_equity_fq',
  'enterprise_value_fq',
  'dividend_amount_recent',
  'dividend_ex_date_recent',
  'dividend_amount_upcoming',
  'dividend_ex_date_upcoming',
  'fiscal_period_end_fy',
  'fiscal_period_end_fq',
  'close',
  'market_cap_basic',
  'earnings_per_share_diluted_ttm',
  'revenue_per_share_ttm',
  'sum_for_enterprise_value',
  'dividends_yield',
  'dividends_yield_current',
  'dividend_payout_ratio_ttm',
  'dividend_payment_date_recent',
  'dividend_payment_date_upcoming',
  'ebitda_ttm',
  'free_cash_flow_ttm',
  'capital_expenditures_ttm',
  'net_revenue_ttm',
];

/**
 * Columns metainfo types as `time`. The scanner sends epoch seconds; the document stores epoch
 * milliseconds, like `earningsReleaseDate`.
 */
export const TRADINGVIEW_TIME_COLUMNS: ReadonlySet<FinancialsHistoryColumn> = new Set([
  'dividend_ex_date_recent',
  'dividend_ex_date_upcoming',
  'fiscal_period_end_fy',
  'fiscal_period_end_fq',
  'fiscal_period_end_current',
  'earnings_release_date',
  'earnings_release_next_date',
  'dividend_payment_date_recent',
  'dividend_payment_date_upcoming',
]);
