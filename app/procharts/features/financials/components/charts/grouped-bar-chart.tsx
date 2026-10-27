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
  useWrappedPeriodLabels,
} from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import { AXIS_GAP, LARGE_FRAME, TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import { CENTRED_LABEL_FRAME } from '@/features/financials/lib/chart-marks';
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
   * The Earnings tab's y labels (financials-charts.html, Y axis): centred on their rules.
   * Statements and Statistics keep the Statements specimen's 1px offset.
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
  const axisRef = useRef<SVGGElement>(null);
  const labelSampleRef = useRef<SVGTextElement>(null);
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
  // The y label column is the widest label as rendered, tabular figures included, as TradingView's
  // ("−200.00 M" 61.09 at 12px on its Statements chart).
  const axisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasValues && hasPlot);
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
  // "Q4 '24" wraps on a narrow column and the chart grows a line, as TradingView's.
  const labelLines = useWrappedPeriodLabels(
    visibleColumns.map((column) => column.label),
    pitch,
    labelSampleRef,
    hasPlot,
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = FRAME.height + (lineCount - 1) * FRAME.xLabelLeading;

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
            height={height}
            viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${height}` : undefined}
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
                    />
                  </g>
                ) : null}
                <CategoryAxis
                  frame={FRAME}
                  sampleRef={labelSampleRef}
                  labels={visibleColumns.map((column, offset) => ({
                    id: column.id,
                    lines: labelLines[offset] ?? [column.label],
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
            hoverKey={hoveredSlot}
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
