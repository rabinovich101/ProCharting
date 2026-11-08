'use client';

import { useId, useMemo, useState } from 'react';

import { StackedBarChart } from '@/features/financials/components/charts/stacked-bar-chart';
import { PreparingLine } from '@/features/financials/components/financials-states';
import { PeriodMetricsTable } from '@/features/financials/components/period-metrics-table';
import { SegmentsTabSkeleton } from '@/features/financials/components/segments-tab-skeleton';
import { hasPendingSection } from '@/features/financials/lib/financials-poll';
import { buildSegmentsTabModel } from '@/features/financials/lib/segments-view-model';
import type { FinancialsTabBodyProps, SegmentBlockModel } from '@/features/financials/types';

/**
 * One breakdown (financials-segments.html): its title, the paged stacked chart and its legend,
 * then the table of every fiscal year, opened at the newest; or the title over its line. The block
 * keeps its own chart page.
 */
function SegmentBlock({ block }: { block: SegmentBlockModel }) {
  const titleId = useId();
  const [chartPage, setChartPage] = useState(0);

  if (block.status === 'unavailable') {
    return (
      <section className="fin-seg-block" aria-labelledby={titleId}>
        <h2 className="fin-h3 fin-seg-title" id={titleId}>
          {block.title}
        </h2>
        <p className="fin-unavailable">{block.message}</p>
      </section>
    );
  }
  return (
    <section className="fin-seg-block" aria-labelledby={titleId}>
      <h2 className="fin-h3 fin-seg-title" id={titleId}>
        {block.title}
      </h2>
      <div className="fin-seg-chart">
        <StackedBarChart
          title={block.title}
          columns={block.columns}
          series={block.series}
          currency={block.currency}
          pageFromNewest={chartPage}
          onPageChange={setChartPage}
        />
      </div>
      <PeriodMetricsTable
        table={block.table}
        resetKey={`${block.id}|${block.columns.length}`}
        keepsNarrowLastRule
      />
    </section>
  );
}

/**
 * The Segments tab (financials-segments.html): By source and By country from the quote document,
 * each a stacked chart over its table. The loading frame while the document loads; one line when
 * it is unavailable, not stored yet, or holds no segment data.
 */
export function SegmentsTab({
  response,
  isPolling,
  stillPreparing,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps) {
  const model = useMemo(
    () => buildSegmentsTabModel({ response, isPolling }),
    [response, isPolling],
  );

  if (model.kind === 'loading') {
    return (
      <>
        {stillPreparing && isPolling && hasPendingSection(response) ? (
          <div className="fin-status">
            <PreparingLine displaySymbol={displaySymbol} stillPreparing onRetry={onRetry} />
          </div>
        ) : null}
        <SegmentsTabSkeleton />
      </>
    );
  }
  if (model.kind === 'unavailable') {
    return <p className="fin-unavailable fin-tab-line">{model.message}</p>;
  }
  return (
    <>
      {model.blocks.map((block) => (
        // A history that gains or loses years is a new block: the chart measures its plot box
        // again and both the chart and the table return to the newest years.
        <SegmentBlock
          key={`${block.id}|${block.status === 'ready' ? block.columns.length : 0}`}
          block={block}
        />
      ))}
    </>
  );
}
