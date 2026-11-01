'use client';

import { useId, useRef, type CSSProperties } from 'react';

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
import type { StackedBarChartProps } from '@/features/financials/components/charts/chart-types';
import { useAxisWidth } from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import { AXIS_GAP, LARGE_FRAME, TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import {
  buildBoundedValueScale,
  formatScaleTick,
  roundCoordinate,
  snapToDevicePixel,
} from '@/features/financials/lib/scale';
import {
  describeStackedPeriodRange,
  layoutStackedBar,
  layoutStackSegments,
  listPositiveStackTotals,
  resolveStackedChartWindow,
  STACKED_BAR_RADIUS,
} from '@/features/financials/lib/stacked-bars';
import { formatCompactFigure } from '@/lib/financial-number-format';

const FRAME = LARGE_FRAME;
const RULE_ROWS = FRAME.ruleRows;

/**
 * The paged stacked bar chart of a Segments block (financials-segments.html, financials-charts.html
 * § stacked). Hand-built SVG at 1 unit per CSS px: one bar per fiscal year, clamp(3, pitch − gap,
 * 116) wide and centred, the gap stepping with the analysis area as TradingView's in-chart view's
 * does (with the window on a phone window). Each bar stacks
 * the year's values above zero bottom-up in series order, square, inside one outline clipped to a
 * 2px top radius. The axis spans the largest positive column total of every year held, so paging
 * never moves it. Under seven years there are no pagers and the years divide the plot.
 */
export function StackedBarChart({
  title,
  columns,
  series,
  currency,
  pageFromNewest,
  onPageChange,
}: StackedBarChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const clipIdBase = `fin-stack-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const pixelRatio = useDevicePixelRatio();
  const columnGap = useColumnGap(plotBoxRef, 'stock');

  const { pageWindow, slotCount, isPaged } = resolveStackedChartWindow(
    columns.length,
    pageFromNewest,
  );
  const visibleColumns = columns.slice(pageWindow.start, pageWindow.end);
  const scale = buildBoundedValueScale(listPositiveStackTotals(series, columns.length));
  const tickLabels = scale.ticks.map((tick) => formatScaleTick(tick));

  const hasPlot = boxWidth > 0;
  const axisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasPlot);
  const plotWidth = Math.max(boxWidth - AXIS_GAP - axisWidth, 0);
  const pitch = plotWidth / slotCount;
  const bar = layoutStackedBar(pitch, columnGap);
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: 0,
    plotWidth,
    firstSlot: 0,
    slotCount: visibleColumns.length,
  });
  const hoveredIndex = hoveredSlot === null ? null : pageWindow.start + hoveredSlot;
  // The hovered year's rows: every series with a value, zero included, in series order.
  const tooltipSeries =
    hoveredIndex === null
      ? []
      : series.filter((entry) => typeof entry.values[hoveredIndex] === 'number');

  const periodRange = describeStackedPeriodRange(visibleColumns);
  const ariaLabel = `${title} revenue, stacked by segment${periodRange ? `, ${periodRange}` : ''}`;

  const plot = (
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
            {hoveredSlot !== null ? (
              <rect
                className="fin-band"
                x={roundCoordinate(hoveredSlot * pitch)}
                y={RULE_ROWS[0]}
                width={roundCoordinate(pitch)}
                height={RULE_ROWS[4] - RULE_ROWS[0]}
              />
            ) : null}
            <ChartGrid frame={FRAME} x1={0} x2={plotWidth} baselineIndex={null} />
            {visibleColumns.map((column, slot) => {
              const columnIndex = pageWindow.start + slot;
              const stack = layoutStackSegments(
                series.map((entry) => entry.values[columnIndex]),
                scale,
                FRAME,
                pixelRatio,
              );
              if (stack.outline === null) return null;
              // The stack's edges on device pixels, as Chromium paints TradingView's `.stackWrap`.
              const x = snapToDevicePixel(slot * pitch + bar.x, pixelRatio);
              const width = snapToDevicePixel(slot * pitch + bar.x + bar.width, pixelRatio) - x;
              const clipId = `${clipIdBase}-c${columnIndex}`;
              return (
                <g key={column.id}>
                  <clipPath id={clipId}>
                    <rect
                      x={x}
                      y={stack.outline.top}
                      width={width}
                      height={roundCoordinate(stack.outline.bottom - stack.outline.top)}
                      rx={STACKED_BAR_RADIUS}
                    />
                  </clipPath>
                  <g clipPath={`url(#${clipId})`}>
                    {stack.segments.map((segment) => {
                      const entry = series[segment.seriesIndex];
                      return (
                        <rect
                          key={entry.rowId}
                          className="fin-mark"
                          style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
                          x={x}
                          y={segment.top}
                          width={width}
                          height={roundCoordinate(segment.bottom - segment.top)}
                        />
                      );
                    })}
                  </g>
                </g>
              );
            })}
            <g ref={axisRef}>
              <ValueAxis
                frame={FRAME}
                labels={tickLabels}
                x={boxWidth}
                boldIndex={null}
              />
            </g>
            <CategoryAxis
              frame={FRAME}
              labels={visibleColumns.map((column, slot) => ({
                id: column.id,
                lines: [column.label],
                x: (slot + 0.5) * pitch,
              }))}
            />
          </>
        ) : null}
      </svg>
      <ChartTooltip
        boxRef={plotBoxRef}
        hoverKey={hoveredSlot}
        anchor={
          hoveredSlot !== null && tooltipSeries.length > 0
            ? { x: (hoveredSlot + 0.5) * pitch, y: RULE_ROWS[0] - TOOLTIP_OFFSET }
            : null
        }
      >
        {hoveredIndex === null
          ? null
          : tooltipSeries.map((entry) => (
              <SeriesTooltipRow
                key={entry.rowId}
                label={entry.label}
                colorVar={entry.colorVar}
                text={formatCompactFigure(entry.values[hoveredIndex], { fixedSmallFigures: true })}
                unit={currency}
              />
            ))}
      </ChartTooltip>
    </div>
  );

  return (
    <>
      {isPaged ? (
        <ChartPager pageWindow={pageWindow} onPageChange={onPageChange}>
          {plot}
        </ChartPager>
      ) : (
        <div className="fin-paged">{plot}</div>
      )}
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
