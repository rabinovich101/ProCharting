'use client';

import { memo, type CSSProperties } from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { useSyncedTableScroll } from '@/features/financials/hooks/use-synced-table-scroll';
import {
  listDisplayedRows,
  STATEMENT_LABELS,
} from '@/features/financials/lib/statement-view-model';
import type {
  FinancialsPeriodMode,
  StatementColumn,
  StatementKind,
  StatementTableModel,
  StatementTableRow,
} from '@/features/financials/types';
import { cn } from '@/lib/utils';

// Column widths of financials-statements.html, shared by the Statistics table: the frozen label
// column (globals.css `--fin-label-column-width`: 370px, 200px at phone width), 96px periods and a
// last column that carries the 20px right inset.
const LABEL_COLUMN_WIDTH = 'var(--fin-label-column-width)';
const PERIOD_COLUMN_WIDTH = 96;
const LAST_COLUMN_WIDTH = 116;

interface StatementTableProps {
  model: StatementTableModel;
  /** A change of statement or period jumps the table back to its newest columns. */
  statement: StatementKind;
  period: FinancialsPeriodMode;
  expandedRowIds: ReadonlySet<string>;
  onRowToggle: (rowId: string) => void;
}

/**
 * The statement table (design/DESIGN.md § Financials view, Statement table). The header row and
 * the body are two tables in two containers with one <colgroup> width set: the header container
 * is sticky in the view's vertical scroller, which a single horizontally scrolling container would
 * trap. The body scrolls horizontally with its native bar hidden; its position is mirrored to the
 * header, to the drawn 4px thumb and to the seam class by direct DOM writes, so no scroll renders.
 * The two tables are one ARIA table (role="table" on the wrapper), so a cell keeps its headers.
 */
function StatementTableComponent({
  model,
  statement,
  period,
  expandedRowIds,
  onRowToggle,
}: StatementTableProps) {
  // The table opens at its newest columns, and again whenever the statement or period changes.
  const columnCount = model.columns.length;
  const {
    blockRef,
    headRef,
    bodyRef,
    trackRef,
    thumbRef,
    handleHeadScroll,
    handleScrollChromeSync,
    thumbHandlers,
  } = useSyncedTableScroll(`${statement}|${period}|${columnCount}`);

  const tableStyle = buildTableStyle(columnCount);
  const colorByRowId = new Map(model.chartSeries.map((series) => [series.rowId, series.colorVar]));
  const displayedRows = listDisplayedRows(model.rows, expandedRowIds);

  return (
    <div
      ref={blockRef}
      className="fin-table-block"
      role="table"
      // TradingView's single table mixes income, balance and cash-flow headlines.
      aria-label={
        model.source === 'tradingview' ? 'Headline financials' : STATEMENT_LABELS[statement]
      }
    >
      <div ref={headRef} className="fin-table-head" role="rowgroup" onScroll={handleHeadScroll}>
        <table className="fin-table" style={tableStyle} role="presentation">
          <TableColGroup columns={model.columns} />
          <thead role="presentation">
            <tr role="row">
              <th className="lead" scope="col" role="columnheader">
                <div className="fin-metrics-head">
                  <button
                    type="button"
                    className="fin-icon-btn"
                    disabled
                    aria-label="Search metrics (coming soon)"
                    title="Search metrics — coming soon"
                  >
                    <FinancialsIcon name="metrics-search" />
                  </button>
                  <span className="copy">
                    <span>Metrics</span>
                    <span>Currency: {model.currency}</span>
                  </span>
                </div>
              </th>
              <th className="fin-fill" aria-hidden="true" />
              {model.columns.map((column) => (
                <PeriodHeaderCell key={column.id} column={column} />
              ))}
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
        <table className="fin-table" style={tableStyle} role="presentation">
          <TableColGroup columns={model.columns} />
          <tbody role="presentation">
            {model.unitNote ? (
              <tr className="fin-note-row" role="row">
                <th className="lead" scope="row" role="rowheader">
                  <span className="fin-note">{model.unitNote}</span>
                </th>
                <td colSpan={columnCount + 1} aria-hidden="true" />
              </tr>
            ) : null}
            {displayedRows.map(({ row, isExpanded, isBeforeCharted }) => (
              <StatementRowView
                key={row.id}
                row={row}
                colorVar={colorByRowId.get(row.id) ?? null}
                isExpanded={isExpanded}
                isBeforeCharted={isBeforeCharted}
                showsYoyLabel={period === 'quarterly'}
                onRowToggle={onRowToggle}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div ref={trackRef} className="fin-hscroll" aria-hidden="true">
        <span ref={thumbRef} className="fin-hscroll-thumb" {...thumbHandlers} />
      </div>
    </div>
  );
}

/** Memoized: a chart page change or a pager click in the tab above renders nothing here. */
export const StatementTable = memo(StatementTableComponent);

/** The header and body tables' width: the container, or the columns when they overflow it. */
export const buildTableStyle = (columnCount: number): CSSProperties => ({
  width: `max(100%, calc(${LABEL_COLUMN_WIDTH} + ${
    PERIOD_COLUMN_WIDTH * Math.max(columnCount - 1, 0) + (columnCount > 0 ? LAST_COLUMN_WIDTH : 0)
  }px))`,
});

/**
 * Identical widths for both tables. The filler column after the labels takes whatever the period
 * columns leave of the container, so a short history still ends at the right edge, where a long
 * one opens; it is 0 wide once the table scrolls.
 */
export function TableColGroup({ columns }: { columns: readonly { id: string }[] }) {
  return (
    <colgroup>
      <col style={{ width: LABEL_COLUMN_WIDTH }} />
      <col />
      {columns.map((column, index) => (
        <col
          key={column.id}
          style={{
            width: index === columns.length - 1 ? LAST_COLUMN_WIDTH : PERIOD_COLUMN_WIDTH,
          }}
        />
      ))}
    </colgroup>
  );
}

function PeriodHeaderCell({ column }: { column: StatementColumn }) {
  return (
    <th className="num" scope="col" role="columnheader">
      <span className={cn('fin-period', column.filingUrl === null && 'is-static')}>
        {column.filingUrl ? (
          <a
            className="name"
            href={column.filingUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the SEC filing"
          >
            <FinancialsIcon name="doc" />
            {column.label}
          </a>
        ) : (
          <span className="name">{column.label}</span>
        )}
        {column.dateLabel ? <span className="date">{column.dateLabel}</span> : null}
      </span>
    </th>
  );
}

interface StatementRowViewProps {
  row: StatementTableRow;
  /** `--viz-series-n` of a charted row, `null` otherwise. */
  colorVar: string | null;
  isExpanded: boolean;
  isBeforeCharted: boolean;
  /** Quarterly tables label a charted row's YoY line. */
  showsYoyLabel: boolean;
  onRowToggle: (rowId: string) => void;
}

const StatementRowView = memo(function StatementRowView({
  row,
  colorVar,
  isExpanded,
  isBeforeCharted,
  showsYoyLabel,
  onRowToggle,
}: StatementRowViewProps) {
  const isCharted = colorVar !== null;
  return (
    <tr
      role="row"
      className={cn(
        'fin-row',
        row.hasYoy && 'has-yoy',
        isCharted && 'is-charted',
        isBeforeCharted && 'before-charted',
        isExpanded && 'is-expanded',
      )}
      data-depth={row.depth > 0 ? row.depth : undefined}
      style={isCharted ? ({ '--s': `var(${colorVar})` } as CSSProperties) : undefined}
    >
      <th className="lead" scope="row" role="rowheader">
        {row.hasChildren ? (
          <button
            type="button"
            className="fin-expand"
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? 'Hide' : 'Show'} ${row.label} breakdown`}
            onClick={() => onRowToggle(row.id)}
          >
            <FinancialsIcon name="expand" />
          </button>
        ) : null}
        {row.label}
        {row.badgeSource === 'tradingview' ? (
          <span
            className="fin-source"
            role="img"
            aria-label="Source: TradingView"
            title="Source: TradingView"
          >
            TV
          </span>
        ) : null}
        {isCharted && row.hasYoy && showsYoyLabel ? (
          <span className="fin-yoy-label">YoY growth</span>
        ) : null}
      </th>
      <td className="fin-fill" aria-hidden="true" />
      {row.cells.map((cell, index) => (
        <td key={index} className="num" role="cell">
          {cell.text}
          {cell.yoy ? (
            <span className={cn('fin-yoy', cell.yoy.tone !== 'flat' && cell.yoy.tone)}>
              <span className="sr-only">Year over year </span>
              {cell.yoy.text}
            </span>
          ) : null}
        </td>
      ))}
    </tr>
  );
});
