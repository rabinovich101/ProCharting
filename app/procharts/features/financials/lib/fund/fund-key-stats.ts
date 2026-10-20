/**
 * Key stats and Returns (design/DESIGN.md § Fund Profile), from the fund's scan document: the
 * values as printed, in TradingView's order. Pure.
 */
import {
  formatCompactFigure,
  formatPercentFigure,
  formatSignedPercent,
  NO_VALUE,
} from '../../../../lib/financial-number-format.ts';

import type {
  FundReturnPeriod,
  TradingViewFundScanDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** One stat of a fund stat grid: the label over the value and its unit. */
export interface FundStat {
  id: string;
  /** TradingView's copy, verbatim ("Assets under management (AUM)"). */
  label: string;
  /** "818.71 B", "0.99%", "—". */
  text: string;
  /** The currency after a money value ("USD"); `null` for every other value and for "—". */
  unit: string | null;
}

type FundKeyStatId = keyof TradingViewFundScanDocument['keyStats'];

const KEY_STATS: readonly { id: FundKeyStatId; label: string; kind: 'money' | 'percent' | 'count' }[] =
  [
    { id: 'aum', label: 'Assets under management (AUM)', kind: 'money' },
    { id: 'fundFlows1Y', label: 'Fund flows (1Y)', kind: 'money' },
    { id: 'dividendYieldIndicated', label: 'Dividend yield (indicated)', kind: 'percent' },
    { id: 'navDiscountPremium', label: 'Discount/Premium to NAV', kind: 'percent' },
    { id: 'sharesOutstanding', label: 'Shares outstanding', kind: 'count' },
    { id: 'expenseRatio', label: 'Expense ratio', kind: 'percent' },
  ];

/** The labels, for the loading grid. */
export const FUND_KEY_STAT_LABELS: readonly string[] = KEY_STATS.map((stat) => stat.label);

/** The six Key stats; AUM and fund flows carry the document's currency. */
export const buildFundKeyStats = (scan: TradingViewFundScanDocument): FundStat[] =>
  KEY_STATS.map(({ id, label, kind }) => {
    const value = scan.keyStats[id];
    const text = kind === 'percent' ? formatPercentFigure(value) : formatCompactFigure(value);
    return {
      id,
      label,
      text,
      unit: kind === 'money' && text !== NO_VALUE ? (scan.currency ?? null) : null,
    };
  });

export const FUND_RETURN_COLUMNS: readonly { period: FundReturnPeriod; label: string }[] = [
  { period: '1M', label: '1 month' },
  { period: '3M', label: '3 months' },
  { period: 'YTD', label: 'Year to date' },
  { period: '1Y', label: '1 year' },
  { period: '3Y', label: '3 years' },
  { period: '5Y', label: '5 years' },
];

export interface FundReturnCell {
  /** "+0.63%", "−19.24%", "0.00%", "—". */
  text: string;
  tone: 'up' | 'down' | null;
}

export interface FundReturnsRow {
  id: 'price' | 'navTotal';
  label: 'Price performance' | 'NAV total return';
  cells: FundReturnCell[];
}

const toReturnCell = (value: number | null): FundReturnCell => {
  const text = formatSignedPercent(value);
  return {
    text,
    tone: text.startsWith('+') ? 'up' : value !== null && value < 0 && text !== '0.00%' ? 'down' : null,
  };
};

/** Price performance and NAV total return over every period, each printed when stored. */
export const buildFundReturnsRows = (scan: TradingViewFundScanDocument): FundReturnsRow[] => [
  {
    id: 'price',
    label: 'Price performance',
    cells: FUND_RETURN_COLUMNS.map(({ period }) => toReturnCell(scan.returns.price[period])),
  },
  {
    id: 'navTotal',
    label: 'NAV total return',
    cells: FUND_RETURN_COLUMNS.map(({ period }) => toReturnCell(scan.returns.navTotal[period])),
  },
];
