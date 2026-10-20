/**
 * The Holdings tab and the Overview's Top 10 holdings (design/gallery/components/financials-profile.html
 * § Holdings): rows as printed, and the table's sort. Every stored row is listed (up to 1,000);
 * a list cut at 1,000 says so under the table. Pure.
 */
import {
  formatCompactFigure,
  formatPercentFigure,
} from '../../../../lib/financial-number-format.ts';

import type {
  TradingViewFundHolding,
  TradingViewFundHoldings,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type FundHoldingsSortKey = 'symbol' | 'weight' | 'shares' | 'marketValue';
export type FundHoldingsSortDirection = 'ascending' | 'descending';

export interface FundHoldingsSort {
  key: FundHoldingsSortKey;
  direction: FundHoldingsSortDirection;
}

/** The tab opens on Weight %, largest first: the order stored. */
export const DEFAULT_FUND_HOLDINGS_SORT: FundHoldingsSort = { key: 'weight', direction: 'descending' };

export interface FundHoldingRow {
  /** Position in the stored order (largest weight first). */
  index: number;
  /** The symbol after its exchange (`NASDAQ:NVDA` → "NVDA"); `null` for cash or an unlisted bond. */
  ticker: string | null;
  name: string;
  /** The logo letter: the ticker's first character, else the name's. */
  logo: string;
  weight: number | null;
  shares: number | null;
  marketValue: number | null;
  weightText: string;
  sharesText: string;
  marketValueText: string;
}

const toTicker = (symbol: string | null): string | null => {
  if (symbol === null) return null;
  const ticker = symbol.slice(symbol.indexOf(':') + 1).trim();
  return ticker === '' ? null : ticker;
};

const toRow = (holding: TradingViewFundHolding, index: number): FundHoldingRow => {
  const [symbol, name, weight, shares, marketValue] = holding;
  const ticker = toTicker(symbol);
  return {
    index,
    ticker,
    name,
    logo: (ticker ?? name).trim().charAt(0).toUpperCase() || '·',
    weight,
    shares,
    marketValue,
    weightText: formatPercentFigure(weight),
    sharesText: formatCompactFigure(shares, { fixedSmallFigures: true }),
    marketValueText: formatCompactFigure(marketValue, { fixedSmallFigures: true }),
  };
};

/** Every stored row, in the stored order (largest weight first). */
export const buildFundHoldingRows = (holdings: TradingViewFundHoldings): FundHoldingRow[] =>
  holdings.rows.map(toRow);

const compareText = (left: string, right: string): number =>
  left.localeCompare(right, 'en', { sensitivity: 'base', numeric: true });

/**
 * The rows in a column's order. A missing figure sorts last in either direction; equal values keep
 * the stored order. Symbol sorts by ticker, else name.
 */
export const sortFundHoldingRows = (
  rows: readonly FundHoldingRow[],
  sort: FundHoldingsSort,
): FundHoldingRow[] => {
  const sign = sort.direction === 'ascending' ? 1 : -1;
  return [...rows].sort((left, right) => {
    if (sort.key === 'symbol') {
      return sign * compareText(left.ticker ?? left.name, right.ticker ?? right.name) || left.index - right.index;
    }
    const leftValue = left[sort.key];
    const rightValue = right[sort.key];
    if (leftValue === null || rightValue === null) {
      return leftValue === rightValue ? left.index - right.index : leftValue === null ? 1 : -1;
    }
    return sign * (leftValue - rightValue) || left.index - right.index;
  });
};

/** A header click: the same column flips its direction; another column opens largest first (A–Z for Symbol). */
export const nextFundHoldingsSort = (
  current: FundHoldingsSort,
  key: FundHoldingsSortKey,
): FundHoldingsSort =>
  current.key === key
    ? { key, direction: current.direction === 'descending' ? 'ascending' : 'descending' }
    : { key, direction: key === 'symbol' ? 'ascending' : 'descending' };

/** "Showing the 1,000 largest of 17,397 holdings." for a cut list, else `null`. */
export const describeFundHoldingsCut = (holdings: TradingViewFundHoldings): string | null =>
  holdings.truncated && holdings.total !== null
    ? `Showing the ${holdings.rows.length.toLocaleString('en-US')} largest of ${holdings.total.toLocaleString('en-US')} holdings.`
    : null;

/** "505 total holdings": the fund's count, else the rows held. */
export const describeFundHoldingsTotal = (holdings: TradingViewFundHoldings): string => {
  const total = holdings.total ?? holdings.rows.length;
  return `${total.toLocaleString('en-US')} total holding${total === 1 ? '' : 's'}`;
};

const LONG_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "As of October 7, 2026": the holdings' report date, read from the string; `null` without one. */
export const describeFundHoldingsAsOf = (holdings: TradingViewFundHoldings): string | null => {
  if (holdings.asOf === null) return null;
  const [year = NaN, month = NaN, day = NaN] = holdings.asOf.split('-').map(Number);
  const monthName = LONG_MONTHS[month - 1];
  return monthName && Number.isInteger(day) ? `As of ${monthName} ${day}, ${year}` : null;
};
