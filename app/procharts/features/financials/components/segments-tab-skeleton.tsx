import { Skeleton } from '@/components/ui/skeleton';
import { ChartGrid } from '@/features/financials/components/charts/chart-axes';
import { PeriodMetricsTableSkeleton } from '@/features/financials/components/period-metrics-table';
import { LARGE_FRAME } from '@/features/financials/lib/chart-frame';
import { SEGMENT_BLOCK_TITLES } from '@/features/financials/lib/segments-view-model';
import type { SegmentBlockTitle } from '@/features/financials/types';

/** The legend's skeleton chips, 12 tall (financials-segments.html, loading). */
const LOADING_CHIP_WIDTHS = [96, 72, 64, 150, 48] as const;
/** Three row-label skeletons with no accents: the series are not known yet. */
const LOADING_ROW_LABELS = [120, 96, 72].map((labelWidth) => ({
  label: null,
  labelWidth,
  colorVar: null,
}));
const LOADING_PERIOD_COUNT = 12;

/**
 * One block while the quote document loads (financials-segments.html, loading): the real title,
 * the chart's five full-width grid rules with no pagers, axes or marks, skeleton legend chips, and
 * the table frame with skeleton heads and row labels.
 */
function SegmentBlockLoading({ title }: { title: SegmentBlockTitle }) {
  return (
    <section className="fin-seg-block">
      <h2 className="fin-h3 fin-seg-title">{title}</h2>
      <div className="fin-seg-chart" aria-hidden="true">
        <svg className="fin-chart is-large is-loading" height={LARGE_FRAME.height}>
          <ChartGrid frame={LARGE_FRAME} x1={0} x2={null} baselineIndex={null} />
        </svg>
        <div className="fin-seg-skeleton-legend">
          {LOADING_CHIP_WIDTHS.map((width, index) => (
            <Skeleton key={index} width={width} height={12} />
          ))}
        </div>
      </div>
      <PeriodMetricsTableSkeleton
        rowLabels={LOADING_ROW_LABELS}
        columnCount={LOADING_PERIOD_COUNT}
        keepsNarrowLastRule
      />
    </section>
  );
}

/**
 * The Segments tab while the quote document loads. One document feeds both blocks, so both load
 * together: their titles are real, everything that depends on the data is skeleton.
 */
export function SegmentsTabSkeleton() {
  return (
    <div className="fin-seg-skeleton" aria-busy="true">
      <span className="sr-only" role="status">
        Loading segments
      </span>
      {SEGMENT_BLOCK_TITLES.map((title) => (
        <SegmentBlockLoading key={title} title={title} />
      ))}
    </div>
  );
}
