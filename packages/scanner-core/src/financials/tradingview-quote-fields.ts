/**
 * The fields the financials worker asks TradingView's quote websocket for, in one
 * `quote_set_fields` (never empty), and the key fields that decide each document group's status.
 * Every name was seen in a probe capture. A renamed field leaves its group `absent`; the worker's
 * session canary catches that for the earnings and dividend groups. The profile and segments
 * fields feed blocks, not groups: a session that loses them everywhere is only logged as a warning
 * (`readQuoteSessionWarnings`), never paused for.
 *
 * Dates are epoch seconds. `normalize-tradingview-quote.ts` orders every array oldest → newest.
 */
import type { TradingViewQuoteGroup } from './document.ts';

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
