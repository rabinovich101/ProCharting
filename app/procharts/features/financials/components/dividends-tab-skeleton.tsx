import { ChartGrid } from '@/features/financials/components/charts/chart-axes';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import { DividendPayoutHistory } from '@/features/financials/components/dividend-payout-history';
import { PeriodMetricsTableSkeleton } from '@/features/financials/components/period-metrics-table';
import { TabKeyFacts } from '@/features/financials/components/tab-key-facts';
import { LARGE_FRAME } from '@/features/financials/lib/chart-frame';
import {
  DIVIDEND_METRIC_ROWS,
  DIVIDENDS_LOADING_FACTS,
} from '@/features/financials/lib/dividends-view-model';
import { PERIODS_PER_PAGE } from '@/features/financials/lib/page-window';

const LEGEND_ITEMS = DIVIDEND_METRIC_ROWS.flatMap(({ id, label, colorVar }) =>
  colorVar === null ? [] : [{ id, label, colorVar }],
);

/**
 * The chart and Metrics table while statements or prices are still loading, or while a revision-1
 * document is rebuilt and the page polls (financials-earnings-dividends.html, partial b): the
 * chart's five full-width grid rules with no pagers, axes or marks, the real legend, and the table
 * with its real row labels under skeleton heads.
 */
export function DividendHistoryLoading() {
  return (
    <>
      <div className="fin-paged-chart">
        <svg
          className="fin-chart is-large is-loading"
          height={LARGE_FRAME.height}
          aria-hidden="true"
        >
          <ChartGrid frame={LARGE_FRAME} x1={0} x2={null} baselineIndex={null} />
        </svg>
        <ChartLegend items={LEGEND_ITEMS} />
      </div>
      <PeriodMetricsTableSkeleton rowLabels={DIVIDEND_METRIC_ROWS} columnCount={PERIODS_PER_PAGE} />
    </>
  );
}

/**
 * The Dividends tab while TradingView is loading (financials-earnings-dividends.html, Dividends
 * loading). A payer is assumed, so the payer frame is drawn: the fact labels, the legend, the
 * Metrics row labels and the payout history's title and head are real; the figures are skeleton.
 */
export function DividendsTabSkeleton() {
  return (
    <div className="fin-dividends-skeleton" role="status" aria-busy="true">
      <TabKeyFacts facts={DIVIDENDS_LOADING_FACTS} isLoading />
      <DividendHistoryLoading />
      <DividendPayoutHistory payouts={{ status: 'loading' }} />
      <span className="sr-only">Loading dividends</span>
    </div>
  );
}
