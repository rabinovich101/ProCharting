/**
 * What the financials worker asks TradingView for a fund (an ETF or an ETN), and nothing a company
 * asks: the scan columns of the fund scan document, the quote-websocket fields of the fund
 * session, and the chart-websocket series of the series document. Every name was seen in a probe
 * on 2026-10-17 (SPY, BND, AGG, QQQ, VXX, TLT, VXUS, TQQQ, GLD, IBIT, USO and seven more).
 *
 * The socket's own `fund_flows` and `nav_discount_premium` disagree with TradingView's screen and
 * are never asked; Key stats come from the scan. `etf_holdings` (a second copy of the holdings),
 * `options-info`, `daily-summary` and the price fields are never asked either: they would grow the
 * answer and change the hash every session.
 */

/** Appended, never inserted: the fund scan normalizer reads a row by position. */
export const FUND_SCAN_COLUMNS = [
  'currency',
  'aum',
  'fund_flows.1Y',
  'dividends_yield',
  'nav_discount_premium',
  'shares_outstanding',
  'expense_ratio',
  'Perf.1M',
  'Perf.3M',
  'Perf.YTD',
  'Perf.Y',
  'Perf.3Y',
  'Perf.5Y',
  'nav_total_return.1M',
  'nav_total_return.3M',
  'nav_total_return.YTD',
  'nav_total_return.1Y',
  'nav_total_return.3Y',
  'nav_total_return.5Y',
] as const;

export type FundScanColumn = (typeof FUND_SCAN_COLUMNS)[number];

/** Appended, never inserted or reordered: the order is the request text, and tests pin it. */
export const TRADINGVIEW_FUND_FIELDS = [
  // The ETN test and Structure.
  'legal_structure',
  // Fund info.
  'issuer',
  'brand',
  'homepage',
  'launch_date',
  'index_tracked',
  'replication_method',
  'actively_managed',
  'dividend_treatment',
  'tax_type_dist',
  'tax_type',
  'max_st_capital_gains',
  'max_lt_capital_gains',
  'primary_advisor',
  'distributor',
  'isin',
  'cusip',
  'figi',
  'cfi_code',
  // Classification, as codes.
  'asset_class',
  'category',
  'focus',
  'niche',
  'strategy',
  'holdings_region_specific',
  'weighting_scheme',
  'selection_criteria',
  // What's in the fund and Breakdown by region.
  'etf_asset_type_exposure',
  'etf_region_exposure',
  // Holdings: at most 1,000 rows, the count of all of them.
  'holding_report_date',
  'etf_holdings_count',
  'weight_top_10',
  'top_holdings',
  // Payouts: Phase 4's five arrays.
  'dividend_ex_date_h',
  'dividend_record_date_h',
  'dividend_payment_date_h',
  'dividend_amount_h',
  'dividend_type_h',
  // About when TradingView's symbol description has no text.
  'business_description',
  // content revision 2 (G3a): Fund info's Issuer links to the issuer's own listing.
  'issuer_stock_symbol',
] as const;

export type TradingViewFundField = (typeof TRADINGVIEW_FUND_FIELDS)[number];

/** The chart websocket's daily fund series: AUM and fund flows. */
export type FundSeriesKind = 'AUM_D' | 'FUND_FLOWS_D';

/**
 * TradingView's symbol of a fund series: `FUND:{EX};{SYM};AUM_D` for `AMEX:SPY`. A ticker that is
 * not `EXCHANGE:SYMBOL` has none.
 */
export const toFundSeriesSymbol = (ticker: string, kind: FundSeriesKind): string | null => {
  const separator = ticker.indexOf(':');
  if (separator <= 0 || separator === ticker.length - 1) return null;
  return `FUND:${ticker.slice(0, separator)};${ticker.slice(separator + 1)};${kind}`;
};
