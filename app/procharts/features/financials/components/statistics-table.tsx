'use client';

import { memo, useRef, type CSSProperties } from 'react';

import { ChartTooltip } from '@/features/financials/components/charts/chart-tooltip';
import { useDismissibleHover } from '@/features/financials/components/charts/use-chart-hover';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { buildTableStyle, TableColGroup } from '@/features/financials/components/statement-table';
import { useSyncedTableScroll } from '@/features/financials/hooks/use-synced-table-scroll';
import { TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import type {
  StatisticsBadge,
  StatisticsColumn,
  StatisticsRow,
  StatisticsRowId,
  StatisticsTableModel,
} from '@/features/financials/types';
import { cn } from '@/lib/utils';

/** The badge's title and accessible name (DESIGN § Financials view, Row sources). */
const BADGE_TITLES: Record<StatisticsBadge, string> = {
  'tradingview-current': 'Current value from TradingView',
  'tradingview-per-class': 'Per-class figure from TradingView',
  'tradingview-forward': 'Forward ratio from TradingView',
};

/** The Show definition button is 22px square; its tooltip hangs centred 4px above it. */
const DEFINE_TOOLTIP_ANCHOR = { x: 11, y: -TOOLTIP_OFFSET };

/** A row's Show definition button, so the tab can return focus to it when the sheet closes. */
export const getDefineButtonElementId = (idBase: string, rowId: StatisticsRowId) =>
  `${idBase}-define-${rowId}`;

interface StatisticsTableProps {
  table: StatisticsTableModel;
  /** The tab's `useId`, prefix of the Show definition button ids. */
  idBase: string;
  /** The row the definition sheet explains, `null` while it is closed. */
  openDefinitionRowId: StatisticsRowId | null;
  /** The sheet's element id, for the open row's `aria-controls`. */
  definitionSheetId: string;
  onDefinitionOpen: (rowId: StatisticsRowId) => void;
}

/**
 * The Statistics table (financials-statistics.html): the statement table's split header and body
 * containers, one ARIA table, one <tbody> per group under its caption row. Every label carries a
 * Show definition button; a row from another source than the table's carries the "TV" badge.
 */
function StatisticsTableComponent({
  table,
  idBase,
  openDefinitionRowId,
  definitionSheetId,
  onDefinitionOpen,
}: StatisticsTableProps) {
  // The table opens at its newest columns, and again whenever the period mode changes.
  const columnCount = table.columns.length;
  const {
    blockRef,
    headRef,
    bodyRef,
    trackRef,
    thumbRef,
    handleHeadScroll,
    handleScrollChromeSync,
    thumbHandlers,
  } = useSyncedTableScroll(`${table.period}|${columnCount}`);

  const tableStyle = buildTableStyle(columnCount);
  const colorByRowId = new Map(table.chartSeries.map((series) => [series.rowId, series.colorVar]));
  // The ADR unit note (a TradingView table) or the guard notes (an SEC table), first under the header.
  const notes = table.unitNote ? [table.unitNote, ...table.guardNotes] : table.guardNotes;

  return (
    <div ref={blockRef} className="fin-table-block" role="table" aria-label="Statistics">
      <div ref={headRef} className="fin-table-head" role="rowgroup" onScroll={handleHeadScroll}>
        <table className="fin-table" style={tableStyle} role="presentation">
          <TableColGroup columns={table.columns} />
          <thead role="presentation">
            <tr role="row">
              <th className="lead" scope="col" role="columnheader">
                <div className="fin-metrics-head">
                  <span className="copy">
                    <span>Metrics</span>
                    <span>Currency: {table.currency}</span>
                  </span>
                </div>
              </th>
              <th className="fin-fill" aria-hidden="true" />
              {table.columns.map((column) => (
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
        <table className="fin-table is-grouped" style={tableStyle} role="presentation">
          <TableColGroup columns={table.columns} />
          {table.groups.map((group, groupIndex) => (
            <tbody key={group.id} role="presentation">
              {groupIndex === 0
                ? notes.map((note) => (
                    <tr key={note} className="fin-note-row" role="row">
                      <th className="lead" scope="row" role="rowheader">
                        <span className="fin-note">{note}</span>
                      </th>
                      <td colSpan={columnCount + 1} aria-hidden="true" />
                    </tr>
                  ))
                : null}
              <tr className="fin-group" role="row">
                <th className="lead" scope="rowgroup" role="rowheader">
                  {group.label}
                </th>
                <td colSpan={columnCount + 1} aria-hidden="true" />
              </tr>
              {group.rows.map((row) => (
                <StatisticsRowView
                  key={row.id}
                  row={row}
                  colorVar={colorByRowId.get(row.id) ?? null}
                  defineButtonId={getDefineButtonElementId(idBase, row.id)}
                  isDefinitionOpen={row.id === openDefinitionRowId}
                  definitionSheetId={definitionSheetId}
                  onDefinitionOpen={onDefinitionOpen}
                />
              ))}
            </tbody>
          ))}
        </table>
      </div>
      <div ref={trackRef} className="fin-hscroll" aria-hidden="true">
        <span ref={thumbRef} className="fin-hscroll-thumb" {...thumbHandlers} />
      </div>
    </div>
  );
}

/** Memoized: a chart page change or a hover in the tab above renders nothing here. */
export const StatisticsTable = memo(StatisticsTableComponent);

/**
 * A period's name over its period-end month, or Current over its price date (spoken "Price as of
 * Oct 9, 2026"). Never a link.
 */
function PeriodHeaderCell({ column }: { column: StatisticsColumn }) {
  return (
    <th className="num" scope="col" role="columnheader">
      <span className="fin-period is-static">
        <span className="name">{column.label}</span>
        {column.dateLabel ? (
          <span className="date">
            {column.kind === 'current' ? <span className="sr-only">Price as of </span> : null}
            {column.dateLabel}
          </span>
        ) : null}
      </span>
    </th>
  );
}

interface StatisticsRowViewProps {
  row: StatisticsRow;
  /** `--viz-series-n` of a charted row, `null` otherwise. */
  colorVar: string | null;
  defineButtonId: string;
  isDefinitionOpen: boolean;
  definitionSheetId: string;
  onDefinitionOpen: (rowId: StatisticsRowId) => void;
}

const StatisticsRowView = memo(function StatisticsRowView({
  row,
  colorVar,
  defineButtonId,
  isDefinitionOpen,
  definitionSheetId,
  onDefinitionOpen,
}: StatisticsRowViewProps) {
  const isCharted = colorVar !== null;
  return (
    <tr
      role="row"
      className={cn('fin-row', isCharted && 'is-charted', row.isBeforeCharted && 'before-charted')}
      style={isCharted ? ({ '--s': `var(${colorVar})` } as CSSProperties) : undefined}
    >
      <th className="lead" scope="row" role="rowheader">
        <span className="fin-term">
          <span className="fin-term-label">{row.label}</span>
          {row.badge ? (
            <span
              className="fin-source"
              role="img"
              aria-label={BADGE_TITLES[row.badge]}
              title={BADGE_TITLES[row.badge]}
            >
              TV
            </span>
          ) : null}
          <DefineButton
            id={defineButtonId}
            rowId={row.id}
            label={row.label}
            isOpen={isDefinitionOpen}
            sheetId={definitionSheetId}
            onDefinitionOpen={onDefinitionOpen}
          />
        </span>
      </th>
      <td className="fin-fill" aria-hidden="true" />
      {row.cells.map((cell, index) => (
        <td key={index} className="num" role="cell">
          {cell.text}
        </td>
      ))}
    </tr>
  );
});

interface DefineButtonProps {
  id: string;
  rowId: StatisticsRowId;
  label: string;
  isOpen: boolean;
  sheetId: string;
  onDefinitionOpen: (rowId: StatisticsRowId) => void;
}

/**
 * Show definition: shown on row hover and on focus, and kept visible in the hover ink while its
 * sheet is open. Its own hover shows the "Show definition" tooltip in the page's floating layer,
 * since the label cell clips its overflow.
 */
function DefineButton({ id, rowId, label, isOpen, sheetId, onDefinitionOpen }: DefineButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // A scroll drops it, as on the charts: the tooltip is a fixed layer.
  const [hover, setHover] = useDismissibleHover<'define'>();
  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className="fin-define"
        aria-label={`Show definition: ${label}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? sheetId : undefined}
        onClick={() => onDefinitionOpen(rowId)}
        onPointerEnter={() => setHover('define')}
        onPointerLeave={() => setHover(null)}
      >
        <FinancialsIcon name="help" />
      </button>
      {hover ? (
        <ChartTooltip boxRef={buttonRef} anchor={DEFINE_TOOLTIP_ANCHOR}>
          <span className="label fin-tip-text">Show definition</span>
        </ChartTooltip>
      ) : null}
    </>
  );
}
