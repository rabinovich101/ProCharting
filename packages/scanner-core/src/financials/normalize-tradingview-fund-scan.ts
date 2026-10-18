/**
 * Turns one TradingView scanner row (values in `FUND_SCAN_COLUMNS` order) into a fund's scan
 * document. Pure; every object is a literal in the interface's key order, so the change-only hash
 * depends only on the values.
 */
import { FINANCIALS_SCHEMA_VERSION } from './document.ts';
import type { FundReturnPeriod, TradingViewFundScanDocument } from './document.ts';
import { FUND_SCAN_COLUMNS } from './tradingview-fund-fields.ts';
import type { FundScanColumn } from './tradingview-fund-fields.ts';

const COLUMN_INDEX = new Map<FundScanColumn, number>(
  FUND_SCAN_COLUMNS.map((column, index) => [column, index]),
);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const readNumber = (values: readonly unknown[], column: FundScanColumn): number | null =>
  toFiniteNumber(values[COLUMN_INDEX.get(column) ?? -1]);

const readReturns = (
  values: readonly unknown[],
  columns: Record<FundReturnPeriod, FundScanColumn>,
): Record<FundReturnPeriod, number | null> => ({
  '1M': readNumber(values, columns['1M']),
  '3M': readNumber(values, columns['3M']),
  YTD: readNumber(values, columns.YTD),
  '1Y': readNumber(values, columns['1Y']),
  '3Y': readNumber(values, columns['3Y']),
  '5Y': readNumber(values, columns['5Y']),
});

/**
 * The fund scan document of one row, or of no row (`null`, a ticker the scan left out): then every
 * figure is `null`, so the worker never stores a fund's scan as `empty`.
 * @throws when `values` does not have one entry per `FUND_SCAN_COLUMNS` column.
 */
export const normalizeTradingViewFundScan = (
  ticker: string,
  values: readonly unknown[] | null,
): TradingViewFundScanDocument => {
  if (values !== null && values.length !== FUND_SCAN_COLUMNS.length) {
    throw new Error(
      `Expected ${FUND_SCAN_COLUMNS.length} TradingView fund values for ${ticker}, got ${values.length}.`,
    );
  }
  const row = values ?? [];
  const currency = row[COLUMN_INDEX.get('currency') ?? -1];
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'tradingview',
    kind: 'fund-scan',
    ticker,
    currency: typeof currency === 'string' && currency.trim() ? currency.trim() : null,
    keyStats: {
      aum: readNumber(row, 'aum'),
      fundFlows1Y: readNumber(row, 'fund_flows.1Y'),
      dividendYieldIndicated: readNumber(row, 'dividends_yield'),
      navDiscountPremium: readNumber(row, 'nav_discount_premium'),
      sharesOutstanding: readNumber(row, 'shares_outstanding'),
      expenseRatio: readNumber(row, 'expense_ratio'),
    },
    returns: {
      price: readReturns(row, {
        '1M': 'Perf.1M',
        '3M': 'Perf.3M',
        YTD: 'Perf.YTD',
        '1Y': 'Perf.Y',
        '3Y': 'Perf.3Y',
        '5Y': 'Perf.5Y',
      }),
      navTotal: readReturns(row, {
        '1M': 'nav_total_return.1M',
        '3M': 'nav_total_return.3M',
        YTD: 'nav_total_return.YTD',
        '1Y': 'nav_total_return.1Y',
        '3Y': 'nav_total_return.3Y',
        '5Y': 'nav_total_return.5Y',
      }),
    },
  };
};

/** Whether a stored `tradingview` document is a fund's scan document (by its `kind`). */
export const isTradingViewFundScanDocument = (value: unknown): value is TradingViewFundScanDocument =>
  typeof value === 'object' &&
  value !== null &&
  (value as { source?: unknown }).source === 'tradingview' &&
  (value as { kind?: unknown }).kind === 'fund-scan';
