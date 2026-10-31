/**
 * The Statistics numbers (final-architecture §5.2): every row for every Annual and Quarterly column
 * and for Current, from `StatisticsInputs`, the period-end closes and the Current price. Numbers
 * only: labels, formats and badges are the view model's. Pure, so every formula is unit-tested
 * against TradingView's own figures (tests/financials-statistics-engine.test.mts).
 *
 * Column rules (TradingView's, back-solved in tv-formulas §3):
 * - Annual: the fiscal year's figures, priced at the close on or before the year end.
 * - Quarterly: flows are trailing twelve months, margins the single quarter, balances the quarter
 *   end, priced at the quarter-end close; per-share flows divide by the quarter's weighted shares.
 * - Current: the latest quarter under the quarterly rules (the latest year under the annual rules
 *   when there are no quarters), priced at the settled latest close.
 * - Returns and turnovers average the balance with the same period a year earlier.
 *
 * A missing input is never 0, except four line items whose absence means the line is absent:
 * minority interest, goodwill, intangible assets and inventory. Every output is finite or `null`.
 *
 * The six forward rows are not computed here: their values come in through `context.forward`.
 */
import { findPriorYearIndexes } from '../yoy.ts';
import type {
  PriceBasis,
  StatisticsGroupId,
  StatisticsRowId,
  StatisticsValueFormat,
} from '../../types.ts';
import type { TradingViewHistoryDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';
import type { ForwardRatioInputs, ForwardRatioRowId } from './forward-ratios.ts';
import { listTrailingWindows, round4, sumWindow } from './period-math.ts';
import type { StatisticsGuards } from './statistics-guards.ts';
import type { PeriodSeries, StatisticsInputs } from './statistics-inputs.ts';

/** How a TradingView-sourced table shows a row (addendum A1); an SEC table shows every row. */
export type StatisticsRowAvailability = 'history' | 'current' | 'hidden';

export interface StatisticsRowSpec {
  id: StatisticsRowId;
  group: StatisticsGroupId;
  label: string;
  format: StatisticsValueFormat;
  /** False for Free float, Number of employees and Number of shareholders (Annual only). */
  isQuarterly: boolean;
  /** Divides or multiplies by a close: P/E, P/S, P/CF, P/B, EV, EV/EBITDA. */
  isPriceRow: boolean;
  /** The share count the row rests on, if any: what a split window blanks. */
  shareBasis: 'weighted' | 'period-end' | null;
  /** A Current-only TradingView value on an SEC table (the "TV" badge). */
  isTradingViewCurrent: boolean;
  /** One of the six forward rows: TradingView's forward ratios (`StatisticsContext.forward`). */
  isForwardRatio: boolean;
  tradingviewAvailability: StatisticsRowAvailability;
}

const defineRow = (
  id: StatisticsRowId,
  group: StatisticsGroupId,
  label: string,
  options: Partial<Omit<StatisticsRowSpec, 'id' | 'group' | 'label'>> = {},
): StatisticsRowSpec => ({
  id,
  group,
  label,
  format: 'figure',
  isQuarterly: true,
  isPriceRow: false,
  shareBasis: null,
  isTradingViewCurrent: false,
  isForwardRatio: false,
  tradingviewAvailability: 'history',
  ...options,
});

const TRADINGVIEW_CURRENT = {
  isQuarterly: false,
  isTradingViewCurrent: true,
  tradingviewAvailability: 'current',
} as const;

/**
 * The forward rows: TradingView's own values, so no share basis for a split window to blank and no
 * price currency guard (`forward-ratios.ts` applies its own to Current). An SEC table only.
 */
const FORWARD_RATIO = {
  isForwardRatio: true,
  tradingviewAvailability: 'hidden',
} as const;

/** Gallery order and labels, verbatim (financials-statistics.html). */
export const STATISTICS_ROW_SPECS: readonly StatisticsRowSpec[] = [
  defineRow('total-common-shares-outstanding', 'key-stats', 'Total common shares outstanding', {
    shareBasis: 'period-end',
    tradingviewAvailability: 'current',
  }),
  defineRow('free-float', 'key-stats', 'Free float', TRADINGVIEW_CURRENT),
  defineRow('number-of-employees', 'key-stats', 'Number of employees', {
    ...TRADINGVIEW_CURRENT,
    format: 'count',
  }),
  defineRow('number-of-shareholders', 'key-stats', 'Number of shareholders', {
    ...TRADINGVIEW_CURRENT,
    format: 'count',
  }),
  defineRow('price-to-earnings', 'valuation', 'Price to earnings ratio', {
    isPriceRow: true,
    shareBasis: 'weighted',
  }),
  defineRow('price-to-sales', 'valuation', 'Price to sales ratio', {
    isPriceRow: true,
    shareBasis: 'weighted',
  }),
  defineRow('price-to-cash-flow', 'valuation', 'Price to cash flow ratio', {
    isPriceRow: true,
    shareBasis: 'weighted',
  }),
  defineRow('price-to-book', 'valuation', 'Price to book ratio', {
    isPriceRow: true,
    shareBasis: 'period-end',
    tradingviewAvailability: 'current',
  }),
  defineRow('enterprise-value', 'valuation', 'Enterprise value', {
    isPriceRow: true,
    shareBasis: 'weighted',
    tradingviewAvailability: 'current',
  }),
  defineRow('enterprise-value-to-ebitda', 'valuation', 'Enterprise value to EBITDA ratio', {
    isPriceRow: true,
    shareBasis: 'weighted',
    tradingviewAvailability: 'current',
  }),
  defineRow('price-to-sales-forward', 'valuation', 'Price to sales forward', FORWARD_RATIO),
  defineRow('price-to-earnings-forward', 'valuation', 'Price to earnings forward', FORWARD_RATIO),
  defineRow('price-to-book-forward', 'valuation', 'Price to book forward', FORWARD_RATIO),
  defineRow(
    'enterprise-value-to-ebitda-forward',
    'valuation',
    'Enterprise value to EBITDA forward',
    FORWARD_RATIO,
  ),
  defineRow(
    'enterprise-value-to-ebit-forward',
    'valuation',
    'Enterprise value to EBIT forward',
    FORWARD_RATIO,
  ),
  defineRow(
    'enterprise-value-to-revenue-forward',
    'valuation',
    'Enterprise value to revenue forward',
    FORWARD_RATIO,
  ),
  defineRow('return-on-assets', 'profitability', 'Return on assets %'),
  defineRow('return-on-equity', 'profitability', 'Return on equity %', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('return-on-invested-capital', 'profitability', 'Return on invested capital %', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('gross-margin', 'profitability', 'Gross margin %'),
  defineRow('operating-margin', 'profitability', 'Operating margin %', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('ebitda-margin', 'profitability', 'EBITDA margin %'),
  defineRow('net-margin', 'profitability', 'Net margin %'),
  defineRow('quick-ratio', 'liquidity', 'Quick ratio', { tradingviewAvailability: 'hidden' }),
  defineRow('current-ratio', 'liquidity', 'Current ratio', { tradingviewAvailability: 'hidden' }),
  defineRow('inventory-turnover', 'liquidity', 'Inventory turnover', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('asset-turnover', 'liquidity', 'Asset turnover'),
  defineRow('debt-to-assets', 'solvency', 'Debt to assets ratio'),
  defineRow('debt-to-equity', 'solvency', 'Debt to equity ratio', {
    tradingviewAvailability: 'current',
  }),
  defineRow('long-term-debt-to-total-assets', 'solvency', 'Long term debt to total assets ratio', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('long-term-debt-to-total-equity', 'solvency', 'Long term debt to total equity ratio', {
    tradingviewAvailability: 'hidden',
  }),
  defineRow('revenue-per-share', 'per-share', 'Revenue per share', { shareBasis: 'weighted' }),
  defineRow('operating-cash-flow-per-share', 'per-share', 'Operating cash flow per share', {
    shareBasis: 'weighted',
  }),
  defineRow('free-cash-flow-per-share', 'per-share', 'Free cash flow per share', {
    shareBasis: 'weighted',
  }),
  defineRow('ebit-per-share', 'per-share', 'EBIT per share', {
    shareBasis: 'weighted',
    tradingviewAvailability: 'hidden',
  }),
  defineRow('ebitda-per-share', 'per-share', 'EBITDA per share', { shareBasis: 'weighted' }),
  defineRow('book-value-per-share', 'per-share', 'Book value per share', {
    shareBasis: 'period-end',
    tradingviewAvailability: 'current',
  }),
  defineRow('total-debt-per-share', 'per-share', 'Total debt per share', {
    shareBasis: 'weighted',
  }),
  defineRow('cash-per-share', 'per-share', 'Cash per share', {
    shareBasis: 'weighted',
    tradingviewAvailability: 'current',
  }),
  defineRow('net-current-asset-value-per-share', 'per-share', 'Net current asset value per share', {
    shareBasis: 'period-end',
    tradingviewAvailability: 'hidden',
  }),
  defineRow('tangible-book-value-per-share', 'per-share', 'Tangible book value per share', {
    shareBasis: 'period-end',
    tradingviewAvailability: 'hidden',
  }),
  defineRow('working-capital-per-share', 'per-share', 'Working capital per share', {
    shareBasis: 'period-end',
    tradingviewAvailability: 'hidden',
  }),
  defineRow('capex-per-share', 'per-share', 'CapEx per share', { shareBasis: 'weighted' }),
];

export interface StatisticsValues {
  annual: Record<StatisticsRowId, (number | null)[]>;
  quarterly: Record<StatisticsRowId, (number | null)[]>;
  current: Record<StatisticsRowId, number | null>;
}

export interface StatisticsContext {
  /** Period-end closes by period end (`buildPeriodCloseIndex`). */
  closes: ReadonlyMap<string, number>;
  /** The Current column's price; `null` prints — in its price rows. */
  price: PriceBasis | null;
  guards: StatisticsGuards;
  /** Free float, employees and shareholders; `null` when TradingView is not ready. */
  tradingview: TradingViewHistoryDocument | null;
  /** The six forward rows' values (`buildForwardRatioInputs`); absent or `null` leaves them —. */
  forward?: ForwardRatioInputs | null;
}

export const toFiniteOrNull = (value: number): number | null =>
  Number.isFinite(value) ? value : null;

type Figure = number | null;

/** `n / d` for a multiple or a turnover: `null` when the denominator is not positive. */
export const divide = (numerator: Figure, denominator: Figure): Figure =>
  numerator === null || denominator === null || denominator <= 0 ? null : numerator / denominator;

/** `n / d` shown signed (returns, ratios, per-share): `null` only for a zero denominator. */
const divideSigned = (numerator: Figure, denominator: Figure): Figure =>
  numerator === null || denominator === null || denominator === 0 ? null : numerator / denominator;

const percent = (value: Figure): Figure => (value === null ? null : value * 100);
const negate = (value: Figure): Figure => (value === null ? null : -value);
const subtract = (left: Figure, right: Figure): Figure =>
  left === null || right === null ? null : left - right;
const average = (current: Figure, prior: Figure): Figure =>
  current === null || prior === null ? null : (current + prior) / 2;

/** One column of one mode: which period, its year-earlier twin, its window and its price. */
interface ColumnFrame {
  mode: 'annual' | 'quarterly';
  index: number;
  priorIndex: number | null;
  /** Trailing four quarters (quarterly mode only). */
  window: readonly number[] | null;
  price: Figure;
  isCurrent: boolean;
}

const buildRowValues = (
  inputs: StatisticsInputs,
  frame: ColumnFrame,
  tradingview: TradingViewHistoryDocument | null,
  forward: ForwardRatioInputs | null,
): Record<StatisticsRowId, Figure> => {
  const { mode, index, priorIndex, window, price, isCurrent } = frame;
  const at = (series: PeriodSeries | null, slot: number | null): Figure =>
    series === null || slot === null ? null : (series[mode][slot] ?? null);
  const row = (id: string) => inputs.readRow(id);

  // Flows: the year, or the trailing four quarters. Margins: the single period.
  const flow = (id: string): Figure =>
    mode === 'annual' ? at(row(id), index) : sumWindow(row(id).quarterly, window);
  const single = (id: string): Figure => at(row(id), index);
  // Balances: the period-end instant; Current reads the latest-only balances first.
  const balanceAt = (id: string, slot: number | null): Figure =>
    isCurrent && slot === index && id in inputs.currentBalances
      ? (inputs.currentBalances[id] ?? null)
      : at(row(id), slot);
  const balance = (id: string) => balanceAt(id, index);
  const averageBalance = (read: (slot: number | null) => Figure): Figure =>
    average(read(index), read(priorIndex));

  // Equity attributable to the parent, preferred included, and common equity (tv-formulas §1.6).
  const parentEquityAt = (slot: number | null): Figure => {
    const total = balanceAt('total-equity', slot);
    return total === null ? null : total - (balanceAt('minority-interest', slot) ?? 0);
  };
  const parentEquity = parentEquityAt(index);
  const commonEquity = balance('common-equity');
  const preferred =
    parentEquity !== null && commonEquity !== null ? Math.max(parentEquity - commonEquity, 0) : 0;
  const totalDebt = balance('total-debt');
  const cash = balance('cash-and-short-term-investments');
  const longTermDebt = balance('long-term-debt');
  const totalAssets = (slot: number | null) => balanceAt('total-assets', slot);

  const weightedShares = at(inputs.weightedShares, index);
  const periodEndShares =
    isCurrent && 'common-shares-outstanding' in inputs.currentBalances
      ? (inputs.currentBalances['common-shares-outstanding'] ?? null)
      : at(inputs.periodEndShares, index);
  const epsSum =
    mode === 'annual'
      ? at(inputs.dilutedEps, index)
      : sumWindow(inputs.dilutedEps.quarterly, window);
  const eps = epsSum === null ? null : round4(epsSum);

  const marketCap = price === null || weightedShares === null ? null : price * weightedShares;
  const enterpriseValue =
    marketCap === null || totalDebt === null || cash === null
      ? null
      : marketCap + totalDebt + (balance('minority-interest') ?? 0) + preferred - cash;
  const revenue = flow('total-revenue');
  const ebitda = flow('ebitda');
  const margin = (id: string) => percent(divide(single(id), single('total-revenue')));
  const currentAssets = balance('total-current-assets');
  const currentLiabilities = balance('total-current-liabilities');
  const tangibleEquity =
    commonEquity === null
      ? null
      : commonEquity - (balance('goodwill') ?? 0) - (balance('intangible-assets') ?? 0);
  const scalar = (key: string): Figure =>
    isCurrent && tradingview ? (tradingview.scalars[key] ?? null) : null;
  // Current's frame is the latest quarter's, so it reads its own value, not the quarter's.
  const forwardRatio = (id: ForwardRatioRowId): Figure =>
    forward === null ? null : isCurrent ? forward.current[id] : (forward[mode][id][index] ?? null);

  return {
    // Current shows the cover's count, and a filer whose cover counts each class its listed
    // class's; the per-share rows divide by the company's period-end count.
    'total-common-shares-outstanding':
      isCurrent && inputs.currentShares !== null
        ? inputs.currentShares
        : inputs.listedClassShares === null
          ? periodEndShares
          : at(inputs.listedClassShares, index),
    'free-float': scalar('float_shares_outstanding'),
    'number-of-employees': scalar('number_of_employees'),
    'number-of-shareholders': scalar('number_of_shareholders'),
    'price-to-earnings': divide(price, eps),
    'price-to-sales': divide(marketCap, revenue),
    'price-to-cash-flow': divide(marketCap, flow('cash-from-operating-activities')),
    'price-to-book': divide(price, divide(commonEquity, periodEndShares)),
    'enterprise-value': enterpriseValue,
    'enterprise-value-to-ebitda': divide(enterpriseValue, ebitda),
    // TradingView's published ratios, read as they are (lib/statistics/forward-ratios.ts).
    'price-to-sales-forward': forwardRatio('price-to-sales-forward'),
    'price-to-earnings-forward': forwardRatio('price-to-earnings-forward'),
    'price-to-book-forward': forwardRatio('price-to-book-forward'),
    'enterprise-value-to-ebitda-forward': forwardRatio('enterprise-value-to-ebitda-forward'),
    'enterprise-value-to-ebit-forward': forwardRatio('enterprise-value-to-ebit-forward'),
    'enterprise-value-to-revenue-forward': forwardRatio('enterprise-value-to-revenue-forward'),
    'return-on-assets': percent(divideSigned(flow('net-income'), averageBalance(totalAssets))),
    'return-on-equity': percent(divideSigned(flow('net-income'), averageBalance(parentEquityAt))),
    'return-on-invested-capital': percent(
      divideSigned(
        flow('net-income'),
        averageBalance((slot) => {
          const equity = parentEquityAt(slot);
          const debt = balanceAt('long-term-debt', slot);
          return equity === null || debt === null ? null : equity + debt;
        }),
      ),
    ),
    'gross-margin': margin('gross-profit'),
    'operating-margin': margin('operating-income'),
    'ebitda-margin': margin('ebitda'),
    'net-margin': margin('net-income'),
    'quick-ratio': divideSigned(
      subtract(currentAssets, balance('total-inventory') ?? 0),
      currentLiabilities,
    ),
    'current-ratio': divideSigned(currentAssets, currentLiabilities),
    'inventory-turnover': divide(
      negate(flow('cost-of-goods-sold')),
      averageBalance((slot) => balanceAt('total-inventory', slot)),
    ),
    'asset-turnover': divide(revenue, averageBalance(totalAssets)),
    'debt-to-assets': divideSigned(totalDebt, totalAssets(index)),
    'debt-to-equity': divideSigned(totalDebt, parentEquity),
    'long-term-debt-to-total-assets': divideSigned(longTermDebt, totalAssets(index)),
    'long-term-debt-to-total-equity': divideSigned(longTermDebt, parentEquity),
    'revenue-per-share': divideSigned(revenue, weightedShares),
    'operating-cash-flow-per-share': divideSigned(
      flow('cash-from-operating-activities'),
      weightedShares,
    ),
    'free-cash-flow-per-share': divideSigned(flow('free-cash-flow'), weightedShares),
    'ebit-per-share': divideSigned(flow('ebit'), weightedShares),
    'ebitda-per-share': divideSigned(ebitda, weightedShares),
    'book-value-per-share': divideSigned(commonEquity, periodEndShares),
    'total-debt-per-share': divideSigned(totalDebt, weightedShares),
    'cash-per-share': divideSigned(cash, weightedShares),
    'net-current-asset-value-per-share': divideSigned(
      subtract(subtract(currentAssets, balance('total-liabilities')), preferred),
      periodEndShares,
    ),
    'tangible-book-value-per-share': divideSigned(tangibleEquity, periodEndShares),
    'working-capital-per-share': divideSigned(
      subtract(currentAssets, currentLiabilities),
      periodEndShares,
    ),
    'capex-per-share': divideSigned(negate(flow('capital-expenditures')), weightedShares),
  };
};

/**
 * The split window's and the currency's blanks, then the finite-or-null pass. The SEC lag blanks
 * nothing: Current keeps SEC's latest quarter, and the table's note row names it.
 */
const applyGuards = (
  values: Record<StatisticsRowId, Figure>,
  guards: StatisticsGuards,
): Record<StatisticsRowId, Figure> => {
  const guarded = { ...values };
  for (const spec of STATISTICS_ROW_SPECS) {
    const value = guarded[spec.id];
    const isBlank =
      (spec.isPriceRow && !guards.isPriceCurrencyAllowed) ||
      (guards.splitWindow !== null && spec.shareBasis !== null);
    guarded[spec.id] = isBlank || value === null ? null : toFiniteOrNull(value);
  }
  return guarded;
};

const transpose = (
  columns: readonly Record<StatisticsRowId, Figure>[],
): Record<StatisticsRowId, Figure[]> =>
  Object.fromEntries(
    STATISTICS_ROW_SPECS.map((spec) => [spec.id, columns.map((column) => column[spec.id])]),
  ) as Record<StatisticsRowId, Figure[]>;

export const computeStatistics = (
  inputs: StatisticsInputs,
  context: StatisticsContext,
): StatisticsValues => {
  const { annual, quarterly } = inputs.periods;
  const annualPriors = findPriorYearIndexes(annual);
  const quarterlyPriors = findPriorYearIndexes(quarterly);
  const windows = listTrailingWindows(quarterly);
  const closeAt = (end: string): Figure => context.closes.get(end) ?? null;

  const forward = context.forward ?? null;
  const computeColumn = (frame: ColumnFrame) =>
    applyGuards(buildRowValues(inputs, frame, context.tradingview, forward), context.guards);

  const annualColumns = annual.map((period, index) =>
    computeColumn({
      mode: 'annual',
      index,
      priorIndex: annualPriors[index] ?? null,
      window: null,
      price: closeAt(period.end),
      isCurrent: false,
    }),
  );
  const quarterlyColumns = quarterly.map((period, index) =>
    computeColumn({
      mode: 'quarterly',
      index,
      priorIndex: quarterlyPriors[index] ?? null,
      window: windows[index] ?? null,
      price: closeAt(period.end),
      isCurrent: false,
    }),
  );

  const currentPrice = context.price?.close ?? null;
  const latestQuarter = quarterly.length - 1;
  const latestYear = annual.length - 1;
  const current =
    latestQuarter >= 0
      ? computeColumn({
          mode: 'quarterly',
          index: latestQuarter,
          priorIndex: quarterlyPriors[latestQuarter] ?? null,
          window: windows[latestQuarter] ?? null,
          price: currentPrice,
          isCurrent: true,
        })
      : latestYear >= 0
        ? computeColumn({
            mode: 'annual',
            index: latestYear,
            priorIndex: annualPriors[latestYear] ?? null,
            window: null,
            price: currentPrice,
            isCurrent: true,
          })
        : (Object.fromEntries(STATISTICS_ROW_SPECS.map((spec) => [spec.id, null])) as Record<
            StatisticsRowId,
            Figure
          >);

  return {
    annual: transpose(annualColumns),
    quarterly: transpose(quarterlyColumns),
    current,
  };
};
