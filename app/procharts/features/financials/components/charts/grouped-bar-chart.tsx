'use client';

import { useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import type { GroupedBarChartFormatProps } from '@/features/financials/components/charts/chart-types';
import { useCanvasAxisWidth } from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { AXIS_GAP, LARGE_FRAME, TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import {
  buildBarPath,
  buildValueScale,
  formatScaleTick,
  layoutBarSlots,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import type { ChartColumn, StatementChartSeries } from '@/features/financials/types';
import { NO_VALUE, formatCompactFigure } from '@/lib/financial-number-format';

/** Periods per page; the plot always holds seven column slots. */
export const PERIODS_PER_PAGE = 7;

// Geometry of the large chart (financials-statements.html, LARGE_FRAME): a 162px SVG, five rules
// 32.5 apart, x labels centred 16 under the bottom rule, the y labels right-aligned 16 off the plot.
const FRAME = LARGE_FRAME;
const RULE_ROWS = FRAME.ruleRows;

export type { ChartColumn };

/** A statement figure: "455.71 M", "0.69". */
const formatStatementFigure = (value: number) =>
  formatCompactFigure(value, { fixedSmallFigures: true });

interface GroupedBarChartProps extends GroupedBarChartFormatProps {
  /** The chart's accessible name before its period range: "Income statement, annual". */
  title: string;
  /** Oldest → newest; each series' values are aligned to it. */
  columns: readonly ChartColumn[];
  series: readonly StatementChartSeries[];
  /** ISO 4217, the unit after each tooltip figure unless `unit` says otherwise. */
  currency: string;
  /** 0 is the newest page. */
  pageFromNewest: number;
  onPageChange: (pageFromNewest: number) => void;
}

const FISCAL_YEAR_ID = /^FY(\d{4})$/;
const QUARTER_ID = /^(\d{4})-(Q[1-4])$/;

/** "2025" for `FY2025`, "Q3 2025" for `2025-Q3`: the period range in the accessible name. */
const describePeriod = (column: ChartColumn): string => {
  const fiscalYear = column.id.match(FISCAL_YEAR_ID);
  if (fiscalYear) return fiscalYear[1];
  const quarter = column.id.match(QUARTER_ID);
  return quarter ? `${quarter[2]} ${quarter[1]}` : column.label;
};

interface PageWindow {
  /** The page shown, clamped to the pages there are; 0 is the newest. */
  page: number;
  start: number;
  end: number;
  hasEarlier: boolean;
  hasLater: boolean;
}

/** Pages of seven from the newest; the oldest page is filled from the oldest period. */
const resolvePageWindow = (columnCount: number, pageFromNewest: number): PageWindow => {
  const pageCount = Math.max(1, Math.ceil(columnCount / PERIODS_PER_PAGE));
  const page = Math.min(Math.max(pageFromNewest, 0), pageCount - 1);
  const pageEnd = columnCount - page * PERIODS_PER_PAGE;
  const start = Math.max(0, pageEnd - PERIODS_PER_PAGE);
  const end = start === 0 ? Math.min(columnCount, PERIODS_PER_PAGE) : pageEnd;
  return { page, start, end, hasEarlier: start > 0, hasLater: page > 0 };
};

/**
 * The paged grouped bar chart above the statement table (financials-statements.html,
 * financials-charts.html "grouped bars — large"). Hand-built SVG at 1 unit per CSS pixel, so the
 * 12px axis text never scales: the plot is the measured width less the y label column. Statistics
 * passes its ratio format and no unit; the defaults are the statement figures in `currency`.
 */
export function GroupedBarChart({
  title,
  columns,
  series,
  currency,
  pageFromNewest,
  onPageChange,
  formatValue = formatStatementFigure,
  unit,
}: GroupedBarChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisSampleRef = useRef<SVGTextElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const tooltipUnit = unit === undefined ? currency : unit;

  const pageWindow = resolvePageWindow(columns.length, pageFromNewest);
  const visibleColumns = columns.slice(pageWindow.start, pageWindow.end);
  const firstSlot = PERIODS_PER_PAGE - visibleColumns.length;
  const pageValues = series.flatMap((entry) =>
    entry.values.slice(pageWindow.start, pageWindow.end),
  );
  const hasValues = pageValues.some((value) => value !== null && Number.isFinite(value));
  const scale = buildValueScale(pageValues);
  const tickLabels = scale.ticks.map((tick) => formatScaleTick(tick));

  const hasPlot = boxWidth > 0;
  // The y label column is the widest label as rendered.
  const axisWidth = useCanvasAxisWidth(tickLabels, axisSampleRef, hasValues && hasPlot);
  const plotWidth = hasValues ? Math.max(boxWidth - AXIS_GAP - axisWidth, 0) : boxWidth;
  const pitch = plotWidth / PERIODS_PER_PAGE;
  const zeroY = RULE_ROWS[scale.zeroIndex];
  const pixelsPerUnit = FRAME.bandHeight / scale.step;
  const barSlots = layoutBarSlots(pitch, series.length);
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: 0,
    plotWidth,
    firstSlot,
    slotCount: PERIODS_PER_PAGE,
  });
  const hoveredIndex = hoveredSlot === null ? null : pageWindow.start + hoveredSlot - firstSlot;
  const hoveredColumn = hoveredIndex === null ? null : columns[hoveredIndex];

  const firstColumn = visibleColumns[0];
  const lastColumn = visibleColumns.at(-1);
  const ariaLabel =
    firstColumn && lastColumn
      ? `${title}, ${describePeriod(firstColumn)} to ${describePeriod(lastColumn)}`
      : title;

  return (
    <>
      <div className="fin-paged">
        <button
          type="button"
          className="fin-pager"
          aria-label="Earlier periods"
          aria-disabled={!pageWindow.hasEarlier}
          onClick={() => {
            if (pageWindow.hasEarlier) onPageChange(pageWindow.page + 1);
          }}
        >
          <FinancialsIcon name="prev" />
        </button>
        <div
          ref={plotBoxRef}
          className="fin-paged-plot"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          <svg
            className="fin-chart is-large"
            width={hasPlot ? roundCoordinate(boxWidth) : undefined}
            height={FRAME.height}
            viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${FRAME.height}` : undefined}
            role="img"
            aria-label={ariaLabel}
          >
            {hasPlot ? (
              <>
                {hoveredSlot !== null && hoveredColumn ? (
                  <rect
                    className="fin-band"
                    x={roundCoordinate(hoveredSlot * pitch)}
                    y={RULE_ROWS[0]}
                    width={roundCoordinate(pitch)}
                    height={RULE_ROWS[4] - RULE_ROWS[0]}
                  />
                ) : null}
                <ChartGrid frame={FRAME} x1={0} x2={plotWidth} baselineIndex={null} />
                {hasValues
                  ? visibleColumns.flatMap((column, offset) => {
                      const columnLeft = (firstSlot + offset) * pitch;
                      const columnIndex = pageWindow.start + offset;
                      return series.map((entry, seriesIndex) => {
                        const value = entry.values[columnIndex];
                        const slot = barSlots[seriesIndex];
                        if (value === null || value === undefined || !slot) return null;
                        const path = buildBarPath(
                          columnLeft + slot.x,
                          slot.width,
                          zeroY,
                          zeroY - value * pixelsPerUnit,
                        );
                        return path ? (
                          <path
                            key={`${column.id}:${entry.rowId}`}
                            className="fin-mark"
                            style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
                            d={path}
                          />
                        ) : null;
                      });
                    })
                  : null}
                {hasValues ? (
                  <ValueAxis
                    frame={FRAME}
                    labels={tickLabels}
                    x={boxWidth}
                    boldIndex={null}
                    sampleRef={axisSampleRef}
                  />
                ) : null}
                <CategoryAxis
                  frame={FRAME}
                  labels={visibleColumns.map((column, offset) => ({
                    id: column.id,
                    lines: [column.label],
                    x: (firstSlot + offset + 0.5) * pitch,
                  }))}
                />
              </>
            ) : null}
          </svg>
          <ChartTooltip
            boxRef={plotBoxRef}
            anchor={
              hoveredSlot !== null && hoveredColumn
                ? { x: (hoveredSlot + 0.5) * pitch, y: RULE_ROWS[0] - TOOLTIP_OFFSET }
                : null
            }
          >
            {hoveredIndex !== null && hoveredColumn
              ? series.map((entry) => {
                  const value = entry.values[hoveredIndex] ?? null;
                  return (
                    <SeriesTooltipRow
                      key={entry.rowId}
                      label={entry.label}
                      colorVar={entry.colorVar}
                      text={value === null ? NO_VALUE : formatValue(value)}
                      unit={value === null ? null : tooltipUnit}
                    />
                  );
                })
              : null}
          </ChartTooltip>
        </div>
        <button
          type="button"
          className="fin-pager"
          aria-label="Later periods"
          aria-disabled={!pageWindow.hasLater}
          onClick={() => {
            if (pageWindow.hasLater) onPageChange(pageWindow.page - 1);
          }}
        >
          <FinancialsIcon name="next" />
        </button>
      </div>
      <ChartLegend
        items={series.map((entry) => ({
          id: entry.rowId,
          label: entry.label,
          colorVar: entry.colorVar,
        }))}
      />
    </>
  );
}
