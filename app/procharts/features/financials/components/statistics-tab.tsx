'use client';

import { useCallback, useId, useMemo, useState } from 'react';

import { GroupedBarChart } from '@/features/financials/components/charts/grouped-bar-chart';
import { PreparingLine } from '@/features/financials/components/financials-states';
import { PeriodToggle } from '@/features/financials/components/period-toggle';
import { StatisticsDefinitionSheet } from '@/features/financials/components/statistics-definition-sheet';
import { StatisticsSkeleton } from '@/features/financials/components/statistics-skeleton';
import {
  getDefineButtonElementId,
  StatisticsTable,
} from '@/features/financials/components/statistics-table';
import { hasPendingSection } from '@/features/financials/lib/financials-poll';
import { buildStatisticsTabModel } from '@/features/financials/lib/statistics-view-model';
import type {
  FinancialsPeriodMode,
  StatisticsRowId,
  StatisticsTabProps,
} from '@/features/financials/types';

const MINUTE_MS = 60_000;

/** DESIGN § States: a company with neither SEC statements nor TradingView history. */
const NO_STATEMENTS_COPY = 'No financial statements are available for this company.';

/**
 * The Statistics tab (financials-statistics.html): the title with the Annual | Quarterly segment,
 * the paged P/E and P/CF chart, the grouped table and the definition sheet. The skeleton stands in
 * while a source the table needs is still loading; with neither SEC statements nor TradingView
 * history the title keeps a muted line and the segment goes.
 *
 * Its blocks are direct children of the view's scroller: the sheet must have `.fin-view`, not a
 * wrapper, as its containing block.
 */
export function StatisticsTab({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
}: StatisticsTabProps) {
  const idBase = useId();
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const [chartPage, setChartPage] = useState(0);
  const [openDefinitionRowId, setOpenDefinitionRowId] = useState<StatisticsRowId | null>(null);

  // Minute precision: `nowMs` only decides whether the latest close is too old to price Current.
  const nowMinute = Math.floor(Date.now() / MINUTE_MS);
  const model = useMemo(
    () =>
      buildStatisticsTabModel({
        response,
        period: selectedPeriod,
        isPolling,
        isDepositaryReceipt,
        nowMs: nowMinute * MINUTE_MS,
      }),
    [response, selectedPeriod, isPolling, isDepositaryReceipt, nowMinute],
  );
  const table = model.kind === 'ready' ? model.table : null;

  // The explained row left the table (Free float and two others are Annual-only): close the sheet.
  if (
    openDefinitionRowId !== null &&
    !table?.groups.some((group) => group.rows.some((row) => row.id === openDefinitionRowId))
  ) {
    setOpenDefinitionRowId(null);
  }

  // Stable, so the memoized table and rows re-render only for the rows whose state changed.
  const handleDefinitionOpen = useCallback((rowId: StatisticsRowId) => {
    setOpenDefinitionRowId((current) => (current === rowId ? null : rowId));
  }, []);

  // Focus returns to the row's button only from inside the sheet; focus elsewhere stays put.
  const handleDefinitionClose = (restoreFocus: boolean) => {
    if (openDefinitionRowId === null) return;
    setOpenDefinitionRowId(null);
    if (restoreFocus) {
      document.getElementById(getDefineButtonElementId(idBase, openDefinitionRowId))?.focus();
    }
  };

  if (model.kind === 'loading') {
    return (
      <>
        {stillPreparing && isPolling && hasPendingSection(response) ? (
          <div className="fin-status">
            <PreparingLine displaySymbol={displaySymbol} stillPreparing onRetry={onRetry} />
          </div>
        ) : null}
        <StatisticsSkeleton />
      </>
    );
  }

  if (model.kind === 'unavailable' || !table) {
    return (
      <>
        <div className="fin-tab-head">
          <h2 className="fin-h3">Statistics</h2>
        </div>
        <div className="fin-section">
          <p className="fin-unavailable">{NO_STATEMENTS_COPY}</p>
        </div>
      </>
    );
  }

  const handlePeriodChange = (next: FinancialsPeriodMode) => {
    if (next === table.period) return;
    setSelectedPeriod(next);
    setChartPage(0);
  };

  const definitionSheetId = `${idBase}-definition`;

  return (
    <>
      <div className="fin-tab-head">
        <h2 className="fin-h3">Statistics</h2>
        <PeriodToggle
          value={table.period}
          availablePeriods={table.availablePeriods}
          onPeriodChange={handlePeriodChange}
        />
      </div>
      {table.chartSeries.length > 0 ? (
        <div className="fin-paged-chart">
          <GroupedBarChart
            title={`Price to earnings and price to cash flow, ${table.period}`}
            columns={table.chartColumns}
            series={table.chartSeries}
            currency={table.currency}
            unit={null}
            pageFromNewest={chartPage}
            onPageChange={setChartPage}
          />
        </div>
      ) : null}
      <StatisticsTable
        table={table}
        idBase={idBase}
        openDefinitionRowId={openDefinitionRowId}
        definitionSheetId={definitionSheetId}
        onDefinitionOpen={handleDefinitionOpen}
      />
      {openDefinitionRowId === null ? null : (
        <StatisticsDefinitionSheet
          id={definitionSheetId}
          rowId={openDefinitionRowId}
          onClose={handleDefinitionClose}
        />
      )}
    </>
  );
}
