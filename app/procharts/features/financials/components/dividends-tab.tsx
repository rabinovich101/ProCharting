'use client';

import { useMemo, useState } from 'react';

import { BarLineChart } from '@/features/financials/components/charts/bar-line-chart';
import { DividendPayoutHistory } from '@/features/financials/components/dividend-payout-history';
import {
  DividendHistoryLoading,
  DividendsTabSkeleton,
} from '@/features/financials/components/dividends-tab-skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { PreparingLine } from '@/features/financials/components/financials-states';
import { PeriodMetricsTable } from '@/features/financials/components/period-metrics-table';
import { TabKeyFacts } from '@/features/financials/components/tab-key-facts';
import {
  buildDividendsTabModel,
  type DividendsHistoryState,
} from '@/features/financials/lib/dividends-view-model';
import { hasPendingSection } from '@/features/financials/lib/financials-poll';
import type { FinancialsTabBodyProps } from '@/features/financials/types';

const MINUTE_MS = 60_000;

/** A non-payer's settled fact: no frame and no dashes, 67px below the scroller top (tv-20). */
function DividendsNonPayerFact({ message }: { message: string }) {
  return (
    <div className="fin-fact-empty is-tab">
      <FinancialsIcon name="no-dividends" />
      <strong>No dividends</strong>
      <p>{message}</p>
    </div>
  );
}

interface DividendHistoryBlockProps {
  history: DividendsHistoryState;
  chartPage: number;
  onChartPageChange: (pageFromNewest: number) => void;
}

/**
 * The annual history: the paged chart (dividends per share bars, the FY yield line) over its
 * Metrics table, the loading shape while its sources load, or one line in their place.
 */
function DividendHistoryBlock({
  history,
  chartPage,
  onChartPageChange,
}: DividendHistoryBlockProps) {
  if (history.status === 'loading') {
    return (
      <>
        <span className="sr-only" role="status">
          Loading dividend history
        </span>
        <DividendHistoryLoading />
      </>
    );
  }
  if (history.status === 'unavailable') {
    return <p className="fin-unavailable fin-tab-line">{history.message}</p>;
  }
  const { columns, series, table } = history;
  return (
    <>
      <div className="fin-paged-chart">
        <BarLineChart
          variant="large"
          title="Dividend history, annual"
          columns={columns}
          series={series}
          currency={table.currency}
          pageFromNewest={chartPage}
          onPageChange={onChartPageChange}
        />
      </div>
      <PeriodMetricsTable table={table} resetKey={String(columns.length)} />
    </>
  );
}

/**
 * The Dividends tab (financials-earnings-dividends.html): TradingView's top stats, the annual
 * dividend history chart over its Metrics table, and the payout history; a non-payer's settled
 * fact instead. Without TradingView the tab is one line. Each block keeps its loading shape while
 * its own source loads.
 */
export function DividendsTab({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps) {
  const [chartPage, setChartPage] = useState(0);

  // Minute precision is enough: the Statistics inputs the history reads take `nowMs` only to date
  // the Current price, which the history does not use.
  const nowMinute = Math.floor(Date.now() / MINUTE_MS);
  const model = useMemo(
    () =>
      buildDividendsTabModel({
        response,
        isPolling,
        isDepositaryReceipt,
        displaySymbol,
        nowMs: nowMinute * MINUTE_MS,
      }),
    [response, isPolling, isDepositaryReceipt, displaySymbol, nowMinute],
  );

  if (model.kind === 'loading') {
    return (
      <>
        {stillPreparing && isPolling && hasPendingSection(response) ? (
          <div className="fin-status">
            <PreparingLine displaySymbol={displaySymbol} stillPreparing onRetry={onRetry} />
          </div>
        ) : null}
        <DividendsTabSkeleton />
      </>
    );
  }
  if (model.kind === 'unavailable') {
    return <p className="fin-unavailable fin-tab-line">{model.message}</p>;
  }
  if (model.kind === 'non-payer') return <DividendsNonPayerFact message={model.message} />;

  return (
    <>
      <TabKeyFacts facts={model.facts} />
      <DividendHistoryBlock
        history={model.history}
        chartPage={chartPage}
        onChartPageChange={setChartPage}
      />
      {model.payouts.status === 'absent' ? null : <DividendPayoutHistory payouts={model.payouts} />}
    </>
  );
}
