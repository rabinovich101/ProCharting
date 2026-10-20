/**
 * The fund Profile's Dividends section (design/DESIGN.md § Fund Profile): the amount per
 * distribution chart over the newest seven distributions, as TradingView draws it, and the payout
 * history in Phase 4's table, every distribution behind "Show more". Pure.
 */
import type { DividendPayoutRow } from '../dividends-view-model.ts';
import {
  formatCalendarDate,
  formatPayoutAmount,
  NO_VALUE,
} from '../../../../lib/financial-number-format.ts';

import type { TradingViewPayout } from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** Bars on the chart, and history rows before "Show more": TradingView's seven. */
export const FUND_PAYOUTS_SHOWN = 7;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One distribution on the chart: "Mar '25" under the bar, the tooltip's "Ex-date Mar 21, 2025". */
export interface FundDividendColumn {
  id: string;
  label: string;
  exDateText: string;
  amount: number;
  /** Three decimals, as the payout history prints it: "1.696". */
  amountText: string;
}

/** `2025-03-21` → "Mar '25". */
const formatMonthLabel = (isoDate: string): string => {
  const [year = '', month] = isoDate.split('-');
  return `${MONTHS[Number(month) - 1] ?? NO_VALUE} '${year.slice(2)}`;
};

/** The newest seven distributions, oldest → newest (the document's payouts are oldest first). */
export const buildFundDividendColumns = (
  payouts: readonly TradingViewPayout[],
): FundDividendColumn[] =>
  payouts.slice(-FUND_PAYOUTS_SHOWN).map((payout, index) => ({
    id: `${payout.exDate}:${index}`,
    label: formatMonthLabel(payout.exDate),
    exDateText: formatCalendarDate(payout.exDate),
    amount: payout.amount,
    amountText: formatPayoutAmount(payout.amount),
  }));

const formatOptionalDate = (isoDate: string | null) =>
  isoDate === null ? NO_VALUE : formatCalendarDate(isoDate);

/** Every distribution, newest first, in the stock Dividends tab's row shape. */
export const buildFundPayoutRows = (payouts: readonly TradingViewPayout[]): DividendPayoutRow[] =>
  [...payouts].reverse().map((payout, index) => ({
    // A special and a regular payout can share an ex-date.
    id: `${payout.exDate}:${index}`,
    exDateText: formatCalendarDate(payout.exDate),
    recordDateText: formatOptionalDate(payout.recordDate),
    paymentDateText: formatOptionalDate(payout.paymentDate),
    amountText: formatPayoutAmount(payout.amount),
    frequencyText: payout.frequency ?? NO_VALUE,
  }));
