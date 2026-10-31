/**
 * The fields the financials worker asks TradingView's quote websocket for, in one
 * `quote_set_fields` (never empty), and the key fields that decide each document group's status.
 * Every name was seen in a probe capture. A renamed field leaves its group `absent`; the worker's
 * session canary catches that for the earnings and dividend groups. The profile and segments
 * fields feed blocks, not groups: a session that loses them everywhere is only logged as a warning
 * (`readQuoteSessionWarnings`), never paused for. So do the content revision 3 fields: none of
 * them is a group key.
 *
 * Dates are epoch seconds. `normalize-tradingview-quote.ts` orders every array oldest → newest.
 */
import type { TradingViewQuoteGroup } from './document.ts';

/**
 * Capital structure's latest preferred stock, minority interest and bank cash, each the latest
 * quarter (`_fq`), else the latest half year (`_fh`). TradingView's in-chart card reads them as
 * `<name>_fq || <name>_fh` (chunk 62164, 2026-10-31). Not in the scanner's metainfo.
 */
export const TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS = [
  'preferred_stock_carrying_value_fq',
  'preferred_stock_carrying_value_fh',
  'minority_interest_fq',
  'minority_interest_fh',
  'cash_n_due_f_banks_fq',
  'cash_n_due_f_banks_fh',
] as const;

export type TradingViewCapitalStructureField =
  (typeof TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS)[number];

/**
 * Every series TradingView's in-chart Overview cards read as `<name>_fy_h` / `<name>_fq_h`
 * (chunks 49711 and 62164, 2026-10-31): Revenue to profit conversion in each view mode, and
 * Financial health's Industrial, Banking and Insurance cards. Each array is newest first and as
 * long as `fiscal_period_fy_h` / `fiscal_period_fq_h` (20 and 32 on 2026-10-31). Appended, never
 * inserted.
 */
export const TRADINGVIEW_QUOTE_HISTORY_FIELDS = [
  // Revenue to profit conversion, Industrial.
  'total_revenue',
  'cost_of_goods',
  'gross_profit',
  'operating_expenses',
  'oper_income',
  'total_non_oper_income',
  'income_tax',
  'after_tax_other_income',
  'equity_in_earnings',
  'minority_interest_exp',
  'discontinued_operations',
  'net_income',
  // Revenue to profit conversion, Banking, Insurance and Other.
  'interest_income',
  'non_interest_income',
  'interest_expense',
  'loan_loss_provision',
  'non_interest_expense',
  'non_oper_income',
  'unusual_expense_inc',
  'pretax_income',
  'total_oper_expense',
  'preferred_dividends',
  // Financial health, Industrial: Debt level and Financial position analysis.
  'total_debt',
  'free_cash_flow',
  'cash_n_equivalents',
  'total_current_assets',
  'total_non_current_assets',
  'total_current_liabilities',
  'total_non_current_liabilities',
  // Financial health, Banking: Loans and customer deposits, Capital adequacy analysis.
  'loans_net',
  'total_deposits',
  'loan_loss_allowances',
  'common_equity_tier1_ratio',
  'tier1_capital_ratio',
  'total_capital_ratio',
  // Financial health, Insurance: Insurance reserves, claims and premiums; Capital allocation.
  'insurance_reserves',
  'policy_claims',
  'premiums_earned',
  'reserve_to_total_capital',
  'unearned_premium_to_total_capital',
] as const;

export type TradingViewQuoteHistoryField = (typeof TRADINGVIEW_QUOTE_HISTORY_FIELDS)[number];

export type TradingViewQuoteHistoryColumn = `${TradingViewQuoteHistoryField}_${'fy' | 'fq'}_h`;

/** `<name>_fy_h` then `<name>_fq_h`, for each history name in order. */
const TRADINGVIEW_QUOTE_HISTORY_COLUMNS: readonly TradingViewQuoteHistoryColumn[] =
  TRADINGVIEW_QUOTE_HISTORY_FIELDS.flatMap((field) => [
    `${field}_fy_h` as const,
    `${field}_fq_h` as const,
  ]);

/** Appended, never inserted or reordered: the order is the request text, and tests pin it. */
export const TRADINGVIEW_QUOTE_FIELDS = [
  // Identity: the unit check against the scan document's `currency`.
  'fundamental_currency_code',
  // earnings: Earnings tab Annual and its forecast years; Overview Annual.
  'earnings_fy_h',
  'revenues_fy_h',
  // reportDates: tooltip Dates, 8 periods deep each.
  'earnings_release_date_fq_h',
  'earnings_fiscal_period_fq_h',
  'earnings_release_date_fy_h',
  'earnings_fiscal_period_fy_h',
  // reportDates, next report: the "≈" mark and the first forecast year's Date.
  'earnings_release_next_date',
  'earnings_publication_type_next_fq',
  'earnings_release_next_trading_date_fy',
  // forward: the Statistics forward rows, Annual and Quarterly columns.
  'fiscal_period_fy_h',
  'fiscal_period_fq_h',
  'price_sales_fwd_fy_h',
  'price_sales_fwd_fq_h',
  'price_earnings_fwd_fy_h',
  'price_earnings_fwd_fq_h',
  'price_book_fwd_fy_h',
  'price_book_fwd_fq_h',
  'enterprise_value_ebitda_fwd_fy_h',
  'enterprise_value_ebitda_fwd_fq_h',
  'enterprise_value_ebit_fwd_fy_h',
  'enterprise_value_ebit_fwd_fq_h',
  'enterprise_value_sales_fwd_fy_h',
  'enterprise_value_sales_fwd_fq_h',
  // forward, NTM: the forward rows' Current. The BVPS family is reduced to one scalar.
  'revenue_estimate_ntm',
  'eps_estimate_ntm',
  'ebitda_estimate_ntm',
  'ebit_estimate_ntm',
  'book_value_per_share_estimates_fq_h',
  // dividends: the payout history.
  'dividend_ex_date_h',
  'dividend_record_date_h',
  'dividend_payment_date_h',
  'dividend_amount_h',
  'dividend_type_h',
  // profile (content revision 2): Key facts Founded, CEO, Website; About. A block, never a group.
  'ceo',
  'founded',
  'web_site_url',
  'business_description',
  // segments (content revision 2): the Segments tab and the Overview Segment revenue cards. A
  // block, never a group.
  'revenue_seg_by_business_h',
  'revenue_seg_by_region_h',
  // content revision 3 (G3a). Blocks, never groups.
  // nextReport.annualExactReleasedAt: the Earnings card's Annual "Next:" date.
  'earnings_release_next_date_fy',
  // layout: TradingView's statement template and Overview branch.
  'report_type',
  'fund_view_modes',
  // capitalStructure.
  ...TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS,
  // history.
  ...TRADINGVIEW_QUOTE_HISTORY_COLUMNS,
] as const;

export type TradingViewQuoteField = (typeof TRADINGVIEW_QUOTE_FIELDS)[number];

/**
 * The field each group's status reads. A group is `ok` when a key field has entries, `none` when
 * a key field is present and none has entries, and `absent` when every key field is missing.
 */
export const TRADINGVIEW_QUOTE_GROUP_KEYS: Readonly<
  Record<TradingViewQuoteGroup, readonly TradingViewQuoteField[]>
> = {
  earnings: ['earnings_fy_h', 'revenues_fy_h'],
  reportDates: ['earnings_release_date_fq_h'],
  forward: ['fiscal_period_fy_h'],
  dividends: ['dividend_ex_date_h'],
};
