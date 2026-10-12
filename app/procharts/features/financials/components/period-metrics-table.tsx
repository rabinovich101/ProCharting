'use client';

import { memo, type CSSProperties, type ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { buildTableStyle, TableColGroup } from '@/features/financials/components/statement-table';
import { useSyncedTableScroll } from '@/features/financials/hooks/use-synced-table-scroll';
import type {
  PeriodMetricsCell,
  PeriodMetricsTableProps,
  PeriodMetricsTableSkeletonProps,
} from '@/features/financials/types';
import { cn } from '@/lib/utils';

interface MetricsTableFrameProps {
  /** The ARIA table's name; `null` hides the loading frame, whose tab announces the loading. */
  ariaLabel: string | null;
  columns: readonly { id: string }[];
  resetKey: string;
  /** The second line of the Metrics head: "Currency: USD" or its skeleton. */
  currency: ReactNode;
  /** One `<th>` per column. */
  periodHeads: ReactNode;
  /** The body rows. */
  children: ReactNode;
}

/**
 * The Statistics table's split head and body (financials-earnings-dividends.html): one <colgroup>
 * width set, the head sticky in the scroller, the body scrolling sideways under the drawn thumb,
 * opened at the newest columns and again whenever `resetKey` changes. One <tbody>, with no rule
 * under its last row (`.is-open-end`).
 */
function MetricsTableFrame({
  ariaLabel,
  columns,
  resetKey,
  currency,
  periodHeads,
  children,
}: MetricsTableFrameProps) {
  const {
    blockRef,
    headRef,
    bodyRef,
    trackRef,
    thumbRef,
    handleHeadScroll,
    handleScrollChromeSync,
    thumbHandlers,
  } = useSyncedTableScroll(resetKey);
  const tableStyle = buildTableStyle(columns.length);

  return (
    <div
      ref={blockRef}
      className="fin-table-block"
      role={ariaLabel === null ? undefined : 'table'}
      aria-label={ariaLabel ?? undefined}
      aria-hidden={ariaLabel === null ? true : undefined}
    >
      <div ref={headRef} className="fin-table-head" role="rowgroup" onScroll={handleHeadScroll}>
        <table className="fin-table" style={tableStyle} role="presentation">
          <TableColGroup columns={columns} />
          <thead role="presentation">
            <tr role="row">
              <th className="lead" scope="col" role="columnheader">
                <div className="fin-metrics-head">
                  <span className="copy">
                    <span>Metrics</span>
                    {currency}
                  </span>
                </div>
              </th>
              <th className="fin-fill" aria-hidden="true" />
              {periodHeads}
            </tr>
          </thead>
        </table>
      </div>
      <div
        ref={bodyRef}
        className="fin-table-body"
        role="rowgroup"
        onScroll={handleScrollChromeSync}
      >
        <table className="fin-table is-open-end" style={tableStyle} role="presentation">
          <TableColGroup columns={columns} />
          <tbody role="presentation">{children}</tbody>
        </table>
      </div>
      <div ref={trackRef} className="fin-hscroll" aria-hidden="true">
        <span ref={thumbRef} className="fin-hscroll-thumb" {...thumbHandlers} />
      </div>
    </div>
  );
}

/** A charted row: the highlight and the series accent on its label (`--s`). */
const readRowStyle = (colorVar: string | null): CSSProperties | undefined =>
  colorVar === null ? undefined : ({ '--s': `var(${colorVar})` } as CSSProperties);

/** A plain row right above a charted one draws its rule in the page tone. */
const isBeforeCharted = (rows: readonly { colorVar: string | null }[], index: number): boolean =>
  rows[index].colorVar === null && (rows[index + 1]?.colorVar ?? null) !== null;

/** A figure line (the Surprise row): the YoY grammar, coloured by its tone. */
function MetricsCellText({ cell }: { cell: PeriodMetricsCell }) {
  return cell.isFigureLine ? (
    <span className={cn('fin-yoy', cell.tone)}>{cell.text}</span>
  ) : (
    <>{cell.text}</>
  );
}

/**
 * The table under an Earnings or Dividends chart: "Metrics" over "Currency: USD", static period
 * heads with no date line, the unit note first, charted rows with their accent, then plain rows.
 */
function PeriodMetricsTableComponent({ table, resetKey }: PeriodMetricsTableProps) {
  const columnCount = table.columns.length;
  return (
    <MetricsTableFrame
      ariaLabel={table.ariaLabel}
      columns={table.columns}
      resetKey={resetKey}
      currency={<span>Currency: {table.currency}</span>}
      periodHeads={table.columns.map((column) => (
        <th key={column.id} className="num" scope="col" role="columnheader">
          <span className="fin-period is-static">
            <span className="name">{column.label}</span>
          </span>
        </th>
      ))}
    >
      {table.unitNote ? (
        <tr className="fin-note-row" role="row">
          <th className="lead" scope="row" role="rowheader">
            <span className="fin-note">{table.unitNote}</span>
          </th>
          <td colSpan={columnCount + 1} aria-hidden="true" />
        </tr>
      ) : null}
      {table.rows.map((row, index) => (
        <tr
          key={row.id}
          role="row"
          className={cn(
            'fin-row',
            row.colorVar !== null && 'is-charted',
            isBeforeCharted(table.rows, index) && 'before-charted',
          )}
          style={readRowStyle(row.colorVar)}
        >
          <th className="lead" scope="row" role="rowheader">
            {row.label}
          </th>
          <td className="fin-fill" aria-hidden="true" />
          {row.cells.map((cell, cellIndex) => (
            <td key={table.columns[cellIndex]?.id ?? cellIndex} className="num" role="cell">
              <MetricsCellText cell={cell} />
            </td>
          ))}
        </tr>
      ))}
    </MetricsTableFrame>
  );
}

/** Memoized: a chart page change or a hover in the block above renders nothing here. */
export const PeriodMetricsTable = memo(PeriodMetricsTableComponent);

/**
 * A loading row: its real label and accent, or, when the rows are not known yet (Segments), a
 * label skeleton `labelWidth` px wide with no accent.
 */
type SkeletonRowLabel =
  | PeriodMetricsTableSkeletonProps['rowLabels'][number]
  | { label: null; labelWidth: number; colorVar: null };

interface MetricsTableSkeletonProps extends Omit<PeriodMetricsTableSkeletonProps, 'rowLabels'> {
  rowLabels: readonly SkeletonRowLabel[];
}

/**
 * The loading frame (financials-earnings-dividends.html, loading): the real row labels and
 * accents, a skeleton Currency line and period heads, empty cells. Hidden from assistive tech:
 * the tab or block around it announces the loading.
 */
export function PeriodMetricsTableSkeleton({ rowLabels, columnCount }: MetricsTableSkeletonProps) {
  const columns = Array.from({ length: columnCount }, (_, index) => ({ id: `period-${index}` }));
  return (
    <MetricsTableFrame
      ariaLabel={null}
      columns={columns}
      resetKey={`loading|${columnCount}`}
      currency={<Skeleton width={96} height={12} />}
      periodHeads={columns.map((column) => (
        <th key={column.id} className="num" scope="col">
          <Skeleton width={40} height={12} />
        </th>
      ))}
    >
      {rowLabels.map((row, index) => (
        <tr
          key={row.label ?? index}
          className={cn(
            'fin-row',
            row.colorVar !== null && 'is-charted',
            isBeforeCharted(rowLabels, index) && 'before-charted',
          )}
          style={readRowStyle(row.colorVar)}
        >
          <th className="lead" scope="row">
            {row.label === null ? <Skeleton width={row.labelWidth} height={12} /> : row.label}
          </th>
          <td className="fin-fill" />
          {columns.map((column) => (
            <td key={column.id} className="num" />
          ))}
        </tr>
      ))}
    </MetricsTableFrame>
  );
}
