/**
 * The Overview cards built from statements (final-architecture §5.4, addendum A1): Valuation
 * ratios, Performance, Revenue to profit conversion, Dividend history, Debt level and coverage, and
 * Financial position analysis.
 *
 * One source per card. A 10-K/10-Q filer's cards read its SEC statements (and lake closes for the
 * ratios); a company without SEC statements reads TradingView's headline history through the same
 * Statistics inputs, so Valuation ratios is the Statistics P/S either way. TradingView's history
 * has no cost lines, no current/non-current split and cash only as a current figure, so those
 * cards or series are unavailable for such a company.
 */
import {
  OVERVIEW_UNAVAILABLE_COPY,
  NO_STATEMENTS_COPY,
  buildSplitWindowCopy,
  buildUnavailableCard,
} from '@/features/financials/lib/overview/overview-copy';
import { formatQuarterLabel } from '@/features/financials/lib/statement-view-model';
import { readLatestSecPeriod } from '@/features/financials/lib/statistics/guard-notes';
import type {
  AnswerStatistics,
  RatioSourceReadiness,
} from '@/features/financials/lib/statistics-view-model';
import type {
  CardChartModel,
  CardChartSeries,
  ChartColumn,
  FinancialPeriod,
  FinancialPositionModel,
  FinancialsPeriodMode,
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
  WaterfallStepModel,
} from '@/features/financials/types';
import { formatCompactFigure } from '@/lib/financial-number-format';
import type { FinancialsReady } from '@/types/financials';

import { readContentRevision } from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** Every card chart shows the five newest periods of its mode. */
const CARD_PERIOD_COUNT = 5;

export interface StatementCardContext {
  readiness: RatioSourceReadiness;
  /** `computeAnswerStatistics`: `null` without SEC statements or TradingView history. */
  statistics: AnswerStatistics | null;
  /** The hook will ask again: a refreshing document's Dividend history shows its skeleton. */
  isPolling: boolean;
}

type CardSource =
  | { status: 'ready'; statistics: AnswerStatistics }
  | Exclude<OverviewCard<never>, { status: 'ready' }>;

/**
 * Loading while a source the card needs is still being fetched (or, without SEC statements, while
 * TradingView is); unavailable with neither SEC statements nor TradingView history.
 */
const resolveCardSource = (
  response: FinancialsReady,
  context: StatementCardContext,
  needs: readonly (keyof RatioSourceReadiness)[],
): CardSource => {
  const { readiness, statistics } = context;
  const isLoading =
    needs.some((source) => readiness[source] === 'loading') ||
    (response.statements === null && readiness.tradingview === 'loading');
  if (isLoading) return { status: 'loading' };
  if (!statistics) {
    return { status: 'unavailable', reason: 'no-statements', message: NO_STATEMENTS_COPY };
  }
  return { status: 'ready', statistics };
};

/** Indexes of the newest periods of a mode, oldest first. */
const listNewestIndexes = (
  periods: readonly FinancialPeriod[],
  count = CARD_PERIOD_COUNT,
): number[] => periods.map((_period, index) => index).slice(-count);

const formatPeriodLabel = (period: FinancialPeriod, mode: FinancialsPeriodMode): string =>
  mode === 'annual' ? String(period.fiscalYear) : formatQuarterLabel(period);

const buildColumns = (
  periods: readonly FinancialPeriod[],
  indexes: readonly number[],
  mode: FinancialsPeriodMode,
): ChartColumn[] =>
  indexes.map((index) => ({
    id: periods[index].id,
    label: formatPeriodLabel(periods[index], mode),
  }));

const pick = (values: readonly (number | null)[], indexes: readonly number[]) =>
  indexes.map((index) => values[index] ?? null);

const marginOf = (numerator: number | null, revenue: number | null): number | null =>
  numerator === null || revenue === null || revenue <= 0 ? null : (numerator / revenue) * 100;

const buildPeriodModels = <Model>(
  build: (mode: FinancialsPeriodMode) => Model | null,
): PeriodModels<Model> => ({ annual: build('annual'), quarterly: build('quarterly') });

const hasAnyModel = <Model>(models: PeriodModels<Model>) =>
  models.annual !== null || models.quarterly !== null;

const defineSeries = (
  series: Omit<CardChartSeries, 'values'>,
  values: (number | null)[],
): CardChartSeries => ({ ...series, values });

/** The split window's unavailable line for a card priced on SEC's share basis, else `null`. */
const buildSplitWindowCard = <Model>(
  statistics: AnswerStatistics,
  card: 'valuation-ratios' | 'dividend-history',
): OverviewCard<Model> | null => {
  const { splitWindow } = statistics.guards;
  const period = readLatestSecPeriod(statistics.inputs);
  return splitWindow && period
    ? buildUnavailableCard('split-window', buildSplitWindowCopy(card, splitWindow.factor, period))
    : null;
};

export const buildValuationRatiosCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<PeriodModels<CardChartModel>> => {
  const source = resolveCardSource(response, context, ['statements', 'prices', 'tradingview']);
  if (source.status !== 'ready') return source;
  const { inputs, values } = source.statistics;
  if (inputs.shareBasis === 'tradingview-per-class') {
    return buildUnavailableCard('per-class', OVERVIEW_UNAVAILABLE_COPY.valuationRatiosPerClass);
  }
  const splitWindowCard = buildSplitWindowCard<PeriodModels<CardChartModel>>(
    source.statistics,
    'valuation-ratios',
  );
  if (splitWindowCard) return splitWindowCard;
  // Another currency or missing closes leave the values null: the empty grammar.
  return {
    status: 'ready',
    model: buildPeriodModels((mode) => {
      const periods = inputs.periods[mode];
      const indexes = listNewestIndexes(periods);
      if (indexes.length === 0) return null;
      return {
        columns: buildColumns(periods, indexes, mode),
        series: [
          defineSeries(
            {
              id: 'price-to-sales',
              legendLabel: 'P/S',
              tooltipLabel: 'P/S',
              colorVar: '--viz-series-6',
              mark: 'line',
              axis: 'value',
              valueKind: 'ratio',
            },
            pick(values[mode]['price-to-sales'], indexes),
          ),
        ],
        currency: inputs.currency,
      };
    }),
  };
};

export const buildPerformanceCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<PeriodModels<CardChartModel>> => {
  const source = resolveCardSource(response, context, ['statements']);
  if (source.status !== 'ready') return source;
  const { inputs } = source.statistics;
  const revenue = inputs.readRow('total-revenue');
  const netIncome = inputs.readRow('net-income');
  return {
    status: 'ready',
    model: buildPeriodModels((mode) => {
      const periods = inputs.periods[mode];
      const indexes = listNewestIndexes(periods);
      if (indexes.length === 0) return null;
      const revenues = pick(revenue[mode], indexes);
      const incomes = pick(netIncome[mode], indexes);
      return {
        columns: buildColumns(periods, indexes, mode),
        series: [
          defineSeries(
            {
              id: 'revenue',
              legendLabel: 'Revenue',
              tooltipLabel: 'Revenue',
              colorVar: '--viz-series-1',
              mark: 'bar',
              axis: 'value',
              valueKind: 'money',
            },
            revenues,
          ),
          defineSeries(
            {
              id: 'net-income',
              legendLabel: 'Net income',
              tooltipLabel: 'Net income',
              colorVar: '--viz-series-2',
              mark: 'bar',
              axis: 'value',
              valueKind: 'money',
            },
            incomes,
          ),
          defineSeries(
            {
              id: 'net-margin',
              legendLabel: 'Net margin %',
              tooltipLabel: 'Net margin',
              colorVar: '--viz-series-3',
              mark: 'line',
              axis: 'percent',
              valueKind: 'percent',
            },
            incomes.map((income, index) => marginOf(income, revenues[index])),
          ),
        ],
        currency: inputs.currency,
      };
    }),
  };
};

const formatAmount = (value: number | null) =>
  formatCompactFigure(value, { fixedSmallFigures: true });

const buildStep = (
  id: string,
  label: string,
  kind: WaterfallStepModel['kind'] | 'delta',
  value: number | null,
): WaterfallStepModel => ({
  id,
  label,
  // A delta's kind follows its sign: stored signs make costs negative (TradingView's convention).
  kind: kind === 'delta' ? (value !== null && value < 0 ? 'decrease' : 'increase') : kind,
  value,
  text: formatAmount(value),
});

export const buildRevenueConversionCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<PeriodModels<RevenueConversionModel>> => {
  const source = resolveCardSource(response, context, ['statements']);
  if (source.status !== 'ready') return source;
  const { inputs } = source.statistics;
  if (inputs.source === 'tradingview') {
    return buildUnavailableCard(
      'not-reported',
      OVERVIEW_UNAVAILABLE_COPY.revenueConversionNotReported.tradingview,
    );
  }
  const read = (id: string, mode: FinancialsPeriodMode, index: number) =>
    inputs.readRow(id)[mode][index] ?? null;
  const models = buildPeriodModels((mode): RevenueConversionModel | null => {
    const periods = inputs.periods[mode];
    const index = periods.length - 1;
    if (index < 0) return null;
    const costOfGoodsSold = read('cost-of-goods-sold', mode, index);
    const grossProfit = read('gross-profit', mode, index);
    const operatingIncome = read('operating-income', mode, index);
    if (costOfGoodsSold === null || grossProfit === null || operatingIncome === null) return null;
    const netIncome = read('net-income', mode, index);
    const pretaxIncome = read('pretax-income', mode, index);
    return {
      periodLabel: formatPeriodLabel(periods[index], mode),
      currency: inputs.currency,
      steps: [
        buildStep('revenue', 'Revenue', 'start', read('total-revenue', mode, index)),
        buildStep('cost-of-goods-sold', 'COGS', 'delta', costOfGoodsSold),
        buildStep('gross-profit', 'Gross profit', 'subtotal', grossProfit),
        buildStep(
          'operating-expenses',
          'Op expenses',
          'delta',
          read('operating-expenses', mode, index),
        ),
        buildStep('operating-income', 'Op income', 'subtotal', operatingIncome),
        buildStep(
          'non-operating-income',
          'Non-Op income/expenses',
          'delta',
          read('non-operating-income', mode, index),
        ),
        // Taxes, equity earnings, minority interest and discontinued operations, as one residual.
        buildStep(
          'taxes-and-other',
          'Taxes & Other',
          'delta',
          netIncome === null || pretaxIncome === null ? null : netIncome - pretaxIncome,
        ),
        buildStep('net-income', 'Net income', 'subtotal', netIncome),
      ],
    };
  });
  return hasAnyModel(models)
    ? { status: 'ready', model: models }
    : buildUnavailableCard(
        'not-reported',
        OVERVIEW_UNAVAILABLE_COPY.revenueConversionNotReported.sec,
      );
};

export const buildDebtCoverageCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<PeriodModels<CardChartModel>> => {
  const source = resolveCardSource(response, context, ['statements']);
  if (source.status !== 'ready') return source;
  const { inputs } = source.statistics;
  const isSec = inputs.source === 'sec';
  const debt = inputs.readRow('total-debt');
  const freeCashFlow = inputs.readRow('free-cash-flow');
  const cash = inputs.readRow('cash-and-short-term-investments');
  const models = buildPeriodModels((mode): CardChartModel | null => {
    const periods = inputs.periods[mode];
    const indexes = listNewestIndexes(periods);
    const debts = pick(debt[mode], indexes);
    const freeCashFlows = pick(freeCashFlow[mode], indexes);
    if (indexes.length === 0) return null;
    // Cash alone is not enough (the bank frame): SEC needs debt or free cash flow.
    if (isSec && [...debts, ...freeCashFlows].every((value) => value === null)) return null;
    const series = [
      defineSeries(
        {
          id: 'debt',
          legendLabel: 'Debt',
          tooltipLabel: 'Debt',
          colorVar: '--viz-series-10',
          mark: 'bar',
          axis: 'value',
          valueKind: 'money',
        },
        debts,
      ),
      defineSeries(
        {
          id: 'free-cash-flow',
          legendLabel: 'Free cash flow',
          tooltipLabel: 'Free cash flow',
          colorVar: '--viz-free-cash-flow',
          mark: 'bar',
          axis: 'value',
          valueKind: 'money',
        },
        freeCashFlows,
      ),
    ];
    // TradingView stores cash as a current figure only: no Cash series and no legend chip.
    if (isSec) {
      series.push(
        defineSeries(
          {
            id: 'cash',
            legendLabel: 'Cash & equivalents',
            tooltipLabel: 'Cash & equivalents',
            colorVar: '--viz-series-6',
            mark: 'bar',
            axis: 'value',
            valueKind: 'money',
          },
          pick(cash[mode], indexes),
        ),
      );
    }
    return { columns: buildColumns(periods, indexes, mode), series, currency: inputs.currency };
  });
  return hasAnyModel(models)
    ? { status: 'ready', model: models }
    : buildUnavailableCard('not-reported', OVERVIEW_UNAVAILABLE_COPY.debtCoverageNotReported);
};

export const buildFinancialPositionCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<PeriodModels<FinancialPositionModel>> => {
  const source = resolveCardSource(response, context, ['statements']);
  if (source.status !== 'ready') return source;
  const { inputs } = source.statistics;
  if (inputs.source === 'tradingview') {
    return buildUnavailableCard(
      'not-reported',
      OVERVIEW_UNAVAILABLE_COPY.financialPositionNotReported.tradingview,
    );
  }
  const read = (id: string, mode: FinancialsPeriodMode, index: number) =>
    inputs.readRow(id)[mode][index] ?? null;
  const models = buildPeriodModels((mode): FinancialPositionModel | null => {
    const periods = inputs.periods[mode];
    const index = periods.length - 1;
    if (index < 0) return null;
    const currentAssets = read('total-current-assets', mode, index);
    const currentLiabilities = read('total-current-liabilities', mode, index);
    if (currentAssets === null || currentLiabilities === null) return null;
    return {
      periodLabel: formatPeriodLabel(periods[index], mode),
      chart: {
        columns: [
          { id: 'short-term', label: 'Short term' },
          { id: 'long-term', label: 'Long term' },
        ],
        series: [
          defineSeries(
            {
              id: 'assets',
              legendLabel: 'Assets',
              tooltipLabel: 'Assets',
              colorVar: '--viz-series-1',
              mark: 'bar',
              axis: 'value',
              valueKind: 'money',
            },
            [currentAssets, read('total-non-current-assets', mode, index)],
          ),
          defineSeries(
            {
              id: 'liabilities',
              legendLabel: 'Liabilities',
              tooltipLabel: 'Liabilities',
              colorVar: '--viz-liabilities',
              mark: 'bar',
              axis: 'value',
              valueKind: 'money',
            },
            [currentLiabilities, read('total-non-current-liabilities', mode, index)],
          ),
        ],
        currency: inputs.currency,
      },
    };
  });
  return hasAnyModel(models)
    ? { status: 'ready', model: models }
    : buildUnavailableCard(
        'not-reported',
        OVERVIEW_UNAVAILABLE_COPY.financialPositionNotReported.sec,
      );
};

/** Annual dividends per share: SEC's declared figures, or TradingView's for its own table. */
const readDividendsPerShare = (
  response: FinancialsReady,
  statistics: AnswerStatistics,
): (number | null)[] | null => {
  if (statistics.inputs.source === 'tradingview') {
    const values = response.tradingview?.annual['dividends-per-share'];
    return statistics.inputs.periods.annual.map((_period, index) => values?.[index] ?? null);
  }
  const statements = response.statements;
  const row = statements?.supplementaryRows?.['dividends-per-share-declared'];
  return statements && readContentRevision(statements) >= 2 && row ? row.annual : null;
};

/**
 * Dividends per share (FY) bars and the dividend yield at each fiscal-year-end close. Annual only.
 * A document stored before content revision 2 has no dividends per share yet: the card loads while
 * the document is being rebuilt and the hook polls, and says it is not available yet otherwise.
 */
export const buildDividendHistoryCard = (
  response: FinancialsReady,
  context: StatementCardContext,
): OverviewCard<CardChartModel> => {
  const source = resolveCardSource(response, context, ['statements', 'prices', 'tradingview']);
  if (source.status !== 'ready') return source;
  const { statistics } = source;
  const { inputs, closes, guards } = statistics;
  if (inputs.shareBasis === 'tradingview-per-class') {
    return buildUnavailableCard('per-class', OVERVIEW_UNAVAILABLE_COPY.dividendHistoryPerClass);
  }
  const dividends = readDividendsPerShare(response, statistics);
  if (dividends === null) {
    return response.refreshing && context.isPolling
      ? { status: 'loading' }
      : buildUnavailableCard(
          'source-unavailable',
          OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
        );
  }
  const periods = inputs.periods.annual;
  // A filer with quarters only (a recent IPO, a new holding company) has filed no fiscal year yet:
  // its dividends per share may well be tagged, there is just no annual column to draw.
  if (periods.length === 0) {
    return buildUnavailableCard(
      'not-reported',
      OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
    );
  }
  const indexes = listNewestIndexes(periods);
  const perShare = pick(dividends, indexes);
  if (inputs.source === 'sec' && perShare.every((value) => value === null)) {
    return buildUnavailableCard(
      'not-reported',
      OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotReported,
    );
  }
  const splitWindowCard = buildSplitWindowCard<CardChartModel>(statistics, 'dividend-history');
  if (splitWindowCard) return splitWindowCard;
  // Figures in another currency: the empty grammar.
  const shown = guards.isPriceCurrencyAllowed ? perShare : perShare.map(() => null);
  return {
    status: 'ready',
    model: {
      columns: buildColumns(periods, indexes, 'annual'),
      series: [
        defineSeries(
          {
            id: 'dividends-per-share',
            legendLabel: 'Dividends per share (FY)',
            tooltipLabel: 'Dividends per share (FY)',
            colorVar: '--viz-series-9',
            mark: 'bar',
            axis: 'value',
            valueKind: 'per-share',
          },
          shown,
        ),
        defineSeries(
          {
            id: 'dividend-yield',
            legendLabel: 'Dividend yield (FY) %',
            tooltipLabel: 'Dividend yield (FY)',
            colorVar: '--viz-reported-revenue',
            mark: 'line',
            axis: 'percent',
            valueKind: 'percent',
          },
          indexes.map((index, slot) => {
            const close = closes.get(periods[index].end) ?? null;
            const amount = shown[slot];
            return amount === null || close === null ? null : (amount / close) * 100;
          }),
        ),
      ],
      currency: inputs.currency,
    },
  };
};
