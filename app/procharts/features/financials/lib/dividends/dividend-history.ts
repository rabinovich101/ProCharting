/**
 * Annual dividend history: dividends per share, the yield at each fiscal-year-end close and the
 * payout ratio over diluted EPS. One computation for the Overview's Dividend history card (its
 * five newest years) and the Dividends tab's chart and Metrics table (every year).
 *
 * The figures read the Statistics inputs, so the source is the table's: SEC's declared dividends
 * per share with the engine's diluted EPS for a 10-K/10-Q filer, TradingView's annual dividends
 * per share and EPS for a company without SEC statements. Closes are the lake's period-end closes
 * (`buildPeriodCloseIndex`, the 7-day rule). Pure.
 */
import {
  OVERVIEW_UNAVAILABLE_COPY,
  NO_STATEMENTS_COPY,
  buildSplitWindowCopy,
} from '../overview/overview-copy.ts';
import type { StatementCardContext } from '../overview/overview-sec.ts';
import { readLatestSecPeriod } from '../statistics/guard-notes.ts';
import { formatRatioPeriodLabel } from '../statistics/statistics-inputs.ts';
import type { AnswerStatistics } from '../statistics-view-model.ts';
import type {
  ChartColumn,
  FinancialPeriod,
  FinancialsRowSource,
  OverviewUnavailableReason,
} from '../../types.ts';
import type { FinancialsReady } from '../../../../types/financials.ts';

import { readContentRevision } from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type DividendHistoryResolution =
  | { status: 'loading' }
  | { status: 'unavailable'; reason: OverviewUnavailableReason; message: string }
  | {
      status: 'ready';
      source: FinancialsRowSource;
      currency: string;
      /** The fiscal years shown, oldest → newest. */
      periods: readonly FinancialPeriod[];
      /** The years as chart columns, labelled as the period columns are (`formatRatioPeriodLabel`). */
      columns: ChartColumn[];
      /** Aligned to `periods`, as are the two series below. */
      dividendsPerShare: (number | null)[];
      /** Percent of the fiscal-year-end close; null without a close or in another currency. */
      dividendYield: (number | null)[];
      /** Percent of diluted EPS; null when EPS is missing, zero or negative. */
      payoutRatio: (number | null)[];
      /** False: the statements are not in the lake's price currency, so every yield is null. */
      isPriceCurrencyAllowed: boolean;
    };

const unavailable = (
  reason: OverviewUnavailableReason,
  message: string,
): DividendHistoryResolution => ({ status: 'unavailable', reason, message });

/** Annual dividends per share: SEC's declared figures, or TradingView's for its own table. */
export const readDividendsPerShare = (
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

/** Dividends per share over diluted EPS, in percent; a payout of a loss (EPS ≤ 0) is undefined. */
export const computePayoutRatio = (
  dividendPerShare: number | null,
  eps: number | null,
): number | null =>
  dividendPerShare === null || eps === null || !(eps > 0) ? null : (dividendPerShare / eps) * 100;

/**
 * The history of the newest `periodCount` fiscal years (every year when omitted), or why there is
 * none. Checked in this order: a source still loading, no statements, a multi-class issuer, a
 * document stored before content revision 2 (loading while it is rebuilt and the hook polls),
 * quarters with no fiscal year, dividends per share untagged in every shown SEC year, the split
 * window. Statements in a currency other than the lake's prices keep their dividends per share and
 * payout ratio and lose the yield.
 */
export const resolveDividendHistory = (
  response: FinancialsReady,
  context: StatementCardContext,
  periodCount?: number,
): DividendHistoryResolution => {
  const { readiness, statistics } = context;
  if (
    readiness.statements === 'loading' ||
    readiness.prices === 'loading' ||
    readiness.tradingview === 'loading'
  ) {
    return { status: 'loading' };
  }
  if (!statistics) return unavailable('no-statements', NO_STATEMENTS_COPY);
  const { inputs, closes, guards } = statistics;
  if (inputs.shareBasis === 'tradingview-per-class') {
    return unavailable('per-class', OVERVIEW_UNAVAILABLE_COPY.dividendHistoryPerClass);
  }
  const dividends = readDividendsPerShare(response, statistics);
  if (dividends === null) {
    return response.refreshing && context.isPolling
      ? { status: 'loading' }
      : unavailable('source-unavailable', OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet);
  }
  const first =
    periodCount === undefined ? 0 : Math.max(inputs.periods.annual.length - periodCount, 0);
  const periods = inputs.periods.annual.slice(first);
  // A filer with quarters only (a recent IPO, a new holding company) has filed no fiscal year yet:
  // its dividends per share may well be tagged, there is just no annual column to draw.
  if (periods.length === 0) {
    return unavailable('not-reported', OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet);
  }
  const dividendsPerShare = periods.map((_period, index) => dividends[first + index] ?? null);
  if (inputs.source === 'sec' && dividendsPerShare.every((value) => value === null)) {
    return unavailable('not-reported', OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotReported);
  }
  const latestSecPeriod = readLatestSecPeriod(inputs);
  if (guards.splitWindow && latestSecPeriod) {
    return unavailable(
      'split-window',
      buildSplitWindowCopy('dividend-history', guards.splitWindow.factor, latestSecPeriod),
    );
  }
  const { isPriceCurrencyAllowed } = guards;
  return {
    status: 'ready',
    source: inputs.source,
    currency: inputs.currency,
    periods,
    columns: periods.map((period) => ({
      id: period.id,
      label: formatRatioPeriodLabel(inputs, period, 'annual'),
    })),
    dividendsPerShare,
    dividendYield: periods.map((period, index) => {
      const close = closes.get(period.end) ?? null;
      const amount = dividendsPerShare[index] ?? null;
      return !isPriceCurrencyAllowed || amount === null || close === null
        ? null
        : (amount / close) * 100;
    }),
    payoutRatio: periods.map((_period, index) =>
      computePayoutRatio(
        dividendsPerShare[index] ?? null,
        inputs.dilutedEps.annual[first + index] ?? null,
      ),
    ),
    isPriceCurrencyAllowed,
  };
};
