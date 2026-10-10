'use client';

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type PointerEvent,
} from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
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

// Column widths of financials-statements.html: the frozen 370px label column, 96px periods and a
// last column that carries the 20px right inset.
const LABEL_COLUMN_WIDTH = 370;
const PERIOD_COLUMN_WIDTH = 96;
const LAST_COLUMN_WIDTH = 116;
/** The overlay thumb keeps 2px off each end of its track. */
const THUMB_INSET = 2;
const MIN_THUMB_WIDTH = 24;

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
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const blockRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startScrollLeft: number; ratio: number } | null>(null);
  /** The header position this component last wrote, to tell its echo from a focus scroll. */
  const syncedHeadScrollLeftRef = useRef(0);

  const handleScrollChromeSync = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const { scrollLeft, scrollWidth, clientWidth } = body;
    const head = headRef.current;
    if (head) {
      head.scrollLeft = scrollLeft;
      syncedHeadScrollLeftRef.current = head.scrollLeft;
    }
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (track && thumb) {
      const maxScroll = scrollWidth - clientWidth;
      const usable = track.clientWidth - 2 * THUMB_INSET;
      if (maxScroll <= 0 || usable <= 0) {
        thumb.style.display = 'none';
      } else {
        const thumbWidth = Math.max((usable * clientWidth) / scrollWidth, MIN_THUMB_WIDTH);
        const left = THUMB_INSET + (scrollLeft / maxScroll) * (usable - thumbWidth);
        thumb.style.display = '';
        thumb.style.width = `${thumbWidth}px`;
        thumb.style.transform = `translateX(${left}px)`;
      }
    }
    // The seam shows at every position but the oldest end (TradingView hides it at scrollLeft 0).
    // A class toggle, not state: React never sets this class, so it cannot overwrite it.
    blockRef.current?.classList.toggle('is-scrolled', scrollLeft > 0);
  }, []);

  // Tabbing to an off-screen period link scrolls the header container by itself; the body follows.
  // The header's scroll event also fires, a frame later, for every position written above: that
  // echo is ignored, or it would drag the body back mid-scroll.
  const handleHeadScroll = () => {
    const head = headRef.current;
    const body = bodyRef.current;
    if (!head || !body) return;
    if (Math.abs(head.scrollLeft - syncedHeadScrollLeftRef.current) < 1) return;
    body.scrollLeft = head.scrollLeft;
  };

  // The table opens at its newest columns, and again whenever the statement or period changes.
  const columnCount = model.columns.length;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollLeft = body.scrollWidth - body.clientWidth;
    handleScrollChromeSync();
  }, [statement, period, columnCount, handleScrollChromeSync]);

  useEffect(() => {
    const body = bodyRef.current;
    const head = headRef.current;
    if (!body || !head) return;
    const observer = new ResizeObserver(handleScrollChromeSync);
    observer.observe(body);
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    // The header hides its overflow, so a sideways wheel over it would go nowhere.
    const handleHeadWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) body.scrollLeft += event.deltaX;
    };
    head.addEventListener('wheel', handleHeadWheel, { passive: true });
    return () => {
      observer.disconnect();
      head.removeEventListener('wheel', handleHeadWheel);
    };
  }, [handleScrollChromeSync]);

  const handleThumbPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    const body = bodyRef.current;
    const track = trackRef.current;
    if (!body || !track || event.button !== 0) return;
    const maxScroll = body.scrollWidth - body.clientWidth;
    const travel = track.clientWidth - 2 * THUMB_INSET - event.currentTarget.offsetWidth;
    if (maxScroll <= 0 || travel <= 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startScrollLeft: body.scrollLeft,
      ratio: maxScroll / travel,
    };
  };

  const handleThumbPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    const body = bodyRef.current;
    if (!drag || !body) return;
    body.scrollLeft = drag.startScrollLeft + (event.clientX - drag.startX) * drag.ratio;
  };

  const handleThumbPointerEnd = (event: PointerEvent<HTMLSpanElement>) => {
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const tableStyle: CSSProperties = {
    width: `max(100%, ${
      LABEL_COLUMN_WIDTH +
      PERIOD_COLUMN_WIDTH * Math.max(columnCount - 1, 0) +
      (columnCount > 0 ? LAST_COLUMN_WIDTH : 0)
    }px)`,
  };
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
          <StatementColGroup columns={model.columns} />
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
                    <FinancialsIcon name="search" />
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
          <StatementColGroup columns={model.columns} />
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
        <span
          ref={thumbRef}
          className="fin-hscroll-thumb"
          onPointerDown={handleThumbPointerDown}
          onPointerMove={handleThumbPointerMove}
          onPointerUp={handleThumbPointerEnd}
          onPointerCancel={handleThumbPointerEnd}
        />
      </div>
    </div>
  );
}

/** Memoized: a chart page change or a pager click in the tab above renders nothing here. */
export const StatementTable = memo(StatementTableComponent);

/**
 * Identical widths for both tables. The filler column after the labels takes whatever the period
 * columns leave of the container, so a short history still ends at the right edge, where a long
 * one opens; it is 0 wide once the table scrolls.
 */
function StatementColGroup({ columns }: { columns: readonly StatementColumn[] }) {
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
