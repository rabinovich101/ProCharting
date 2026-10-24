'use client';

import { useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import { ChartPager } from '@/features/financials/components/charts/chart-pager';
import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import type { GroupedBarChartFormatProps } from '@/features/financials/components/charts/chart-types';
import {
  useAxisWidth,
  useCanvasAxisWidth,
} from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import {
  AXIS_GAP,
  LARGE_FRAME,
  TOOLTIP_OFFSET,
  type ChartFrame,
} from '@/features/financials/lib/chart-frame';
import { resolveForecastZone } from '@/features/financials/lib/forecast-zone';
import {
  describePeriodRange,
  PERIODS_PER_PAGE,
  resolveFirstSlot,
  resolvePageWindow,
} from '@/features/financials/lib/page-window';
import {
  buildBarPath,
  buildBoundedValueScale,
  formatScaleTick,
  layoutBarSlots,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import { resolveBarSlotOptions } from '@/features/financials/lib/stacked-bars';
import type { ChartColumn, StatementChartSeries } from '@/features/financials/types';
import { NO_VALUE, formatCompactFigure } from '@/lib/financial-number-format';

// Geometry of the large chart (financials-statements.html, LARGE_FRAME): a 162px SVG, five rules
// 32.5 apart, x labels centred 16 under the bottom rule, the y labels right-aligned 16 off the plot.
const FRAME = LARGE_FRAME;
const RULE_ROWS = FRAME.ruleRows;
/**
 * The Earnings tab follows financials-charts.html's large chart: the y labels centre on their rule.
 * Statements and Statistics keep the Statements specimen's 1px offset.
 */
const CENTRED_LABEL_FRAME: ChartFrame = { ...LARGE_FRAME, tickLabelOffset: 0 };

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
  /**
   * The Earnings tab's y labels (financials-charts.html, Y axis): centred on their rules, the column
   * measured as rendered. Statements and Statistics keep the Statements specimen's labels.
   */
  centreAxisLabels?: boolean;
}

/**
 * The paged grouped bar chart above the statement table (financials-statements.html,
 * financials-charts.html "grouped bars — large"). Hand-built SVG at 1 unit per CSS pixel, so the
 * 12px axis text never scales: the plot is the measured width less the y label column. Statistics
 * passes its ratio format and no unit; the defaults are the statement figures in `currency`. The
 * Earnings tab adds the forecast hatch and chip, its estimate bar fill and its own tooltip rows.
 * The value axis is TradingView's (`buildBoundedValueScale`) over every column, so paging never
 * moves it, and an empty page keeps the axis of the periods around it.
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
  forecastFromIndex = null,
  renderTooltip,
  centreAxisLabels = false,
}: GroupedBarChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisSampleRef = useRef<SVGTextElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const columnGap = useColumnGap(plotBoxRef, 'stock');
  const tooltipUnit = unit === undefined ? currency : unit;

  const pageWindow = resolvePageWindow(columns.length, pageFromNewest);
  const visibleColumns = columns.slice(pageWindow.start, pageWindow.end);
  const firstSlot = resolveFirstSlot(pageWindow);
  const values = series.flatMap((entry) => entry.values);
  const hasValues = values.some((value) => value !== null && Number.isFinite(value));
  const scale = buildBoundedValueScale(values);
  const tickLabels = scale.ticks.map((tick) => formatScaleTick(tick));

  const hasPlot = boxWidth > 0;
  // The y label column is the widest label. Centred labels measure it as rendered, tabular figures
  // included (financials-charts.html, Y axis); Statements and Statistics keep the canvas measure,
  // which runs short when a label has a narrow digit ("−1.60").
  const canvasAxisWidth = useCanvasAxisWidth(tickLabels, axisSampleRef, hasValues && hasPlot);
  const renderedAxisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasValues && hasPlot);
  const axisWidth = centreAxisLabels ? renderedAxisWidth : canvasAxisWidth;
  const plotWidth = hasValues ? Math.max(boxWidth - AXIS_GAP - axisWidth, 0) : boxWidth;
  const pitch = plotWidth / PERIODS_PER_PAGE;
  const zeroY = RULE_ROWS[scale.zeroIndex];
  const pixelsPerUnit = FRAME.bandHeight / scale.step;
  // The bars take TradingView's column gap and spacer floor for the area (Layout, Phone).
  const barSlots = layoutBarSlots(pitch, series.length, resolveBarSlotOptions(columnGap));
  // An empty plot draws its rules alone (financials-charts.html, the empty specimen).
  const forecastZone =
    hasPlot && hasValues ? resolveForecastZone({ pageWindow, forecastFromIndex, pitch }) : null;
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: 0,
    plotWidth,
    firstSlot,
    slotCount: PERIODS_PER_PAGE,
  });
  const hoveredIndex = hoveredSlot === null ? null : pageWindow.start + hoveredSlot - firstSlot;
  const hoveredColumn = hoveredIndex === null ? null : columns[hoveredIndex];

  const periodRange = describePeriodRange(visibleColumns);
  const ariaLabel = periodRange ? `${title}, ${periodRange}` : title;

  return (
    <>
      <ChartPager pageWindow={pageWindow} onPageChange={onPageChange}>
        <div
          ref={plotBoxRef}
          className="fin-paged-plot"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          {/* HTML under the SVG: the hatch is a CSS background the rules and bars paint over. */}
          {forecastZone ? (
            <div
              className="fin-forecast"
              aria-hidden="true"
              style={{
                left: roundCoordinate(forecastZone.left),
                width: roundCoordinate(forecastZone.width),
              }}
            />
          ) : null}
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
                            style={
                              {
                                '--s': `var(${entry.barColorVar ?? entry.colorVar})`,
                              } as CSSProperties
                            }
                            d={path}
                          />
                        ) : null;
                      });
                    })
                  : null}
                {hasValues ? (
                  <g ref={axisRef}>
                    <ValueAxis
                      frame={centreAxisLabels ? CENTRED_LABEL_FRAME : FRAME}
                      labels={tickLabels}
                      x={boxWidth}
                      boldIndex={null}
                      sampleRef={axisSampleRef}
                    />
                  </g>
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
          {forecastZone ? (
            <span
              className="fin-forecast-chip"
              aria-hidden="true"
              style={{ left: roundCoordinate(forecastZone.chipLeft) }}
            >
              Forecast
            </span>
          ) : null}
          <ChartTooltip
            boxRef={plotBoxRef}
            anchor={
              hoveredSlot !== null && hoveredColumn
                ? { x: (hoveredSlot + 0.5) * pitch, y: RULE_ROWS[0] - TOOLTIP_OFFSET }
                : null
            }
          >
            {hoveredIndex !== null && hoveredColumn
              ? renderTooltip
                ? renderTooltip(hoveredIndex)
                : series.map((entry) => {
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
      </ChartPager>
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
