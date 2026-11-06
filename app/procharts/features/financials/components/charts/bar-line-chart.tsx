'use client';

import { Fragment, useRef, type CSSProperties } from 'react';

import { BarMark } from '@/features/financials/components/charts/bar-mark';
import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import {
  describeBarLineFigures,
  labelChartWithFigures,
  readSeriesFigure,
} from '@/features/financials/lib/chart-figure-text';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import { ChartPager } from '@/features/financials/components/charts/chart-pager';
import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import type {
  BarLineChartProps,
  CardChartSeries,
} from '@/features/financials/components/charts/chart-types';
import { useAxisWidth } from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import {
  CARD_FRAME,
  LARGE_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  spanValueToY,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import { CARD_POINT_RADIUS, LARGE_POINT_RADIUS } from '@/features/financials/lib/chart-marks';
import {
  layoutBarColumns,
  resolveBarColumnOptions,
} from '@/features/financials/lib/column-layout';
import { describePeriodRange, resolveChartWindow } from '@/features/financials/lib/page-window';
import {
  buildBoundedSpanScale,
  buildBoundedValueScale,
  buildLinePath,
  formatScaleTick,
  formatPercentTicks,
  readBarBox,
  resolveAxisValueKind,
  roundCoordinate,
} from '@/features/financials/lib/scale';

const isFiniteValue = (value: number | null) => value !== null && Number.isFinite(value);

const ignorePageChange = () => {};

/**
 * The bar/line chart (financials-charts.html "grouped bars — card", "line with points",
 * "bar + line on dual axes"): Debt level and coverage, Financial position analysis, Valuation
 * ratios, Performance and Dividend history on the cards, and the Dividends tab's large chart.
 * `value` series share the right, zero-anchored axis; `percent` series read the left axis. Bars
 * stand on the value axis' zero. With no value on either axis the rules run across the full width
 * with no labels. Both axes are TradingView's over every column, so paging never moves them: the
 * value axis zero-based (`buildBoundedValueScale`), the percent axis floored at its lowest value
 * (`buildBoundedSpanScale`) with its labels at the decimals their rules need.
 *
 * Card: every column, the zero rule as the ink baseline with a bold label when TradingView's
 * arithmetic lands it on exactly 0 (`boldRuleIndex`), an accessible name carrying every column's
 * figures as the tooltip prints them. Large: seven periods a page from the
 * newest between the pagers, or every period across the plot with no pagers when the history
 * holds seven or fewer (`resolveChartWindow`), every rule in the grid tone, a regular 0.00, and
 * the page's period range in the accessible name.
 */
export function BarLineChart({
  title,
  columns,
  series,
  currency,
  hasCategoryColumns = false,
  variant = 'card',
  pageFromNewest = 0,
  onPageChange = ignorePageChange,
}: BarLineChartProps) {
  const isLarge = variant === 'large';
  const frame = isLarge ? LARGE_FRAME : CARD_FRAME;
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const valueAxisRef = useRef<SVGGElement>(null);
  const percentAxisRef = useRef<SVGGElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const pixelRatio = useDevicePixelRatio();
  const hasPlot = boxWidth > 0;

  // The large chart draws its visible page, seven columns or a shorter history across the plot; a
  // card draws every column.
  const chartWindow = isLarge ? resolveChartWindow(columns.length, pageFromNewest) : null;
  const pageWindow = chartWindow?.pageWindow ?? null;
  const slotCount = chartWindow ? chartWindow.slotCount : columns.length;
  const visibleColumns = pageWindow ? columns.slice(pageWindow.start, pageWindow.end) : columns;
  const visibleSeries = pageWindow
    ? series.map((entry) => ({
        ...entry,
        values: entry.values.slice(pageWindow.start, pageWindow.end),
      }))
    : series;

  const valueSeries = visibleSeries.filter((entry) => entry.axis === 'value');
  // The axes read every column: a card draws them all, and the large chart's hold across pages.
  const valueValues = series.flatMap((entry) => (entry.axis === 'value' ? entry.values : []));
  const percentValues = series.flatMap((entry) => (entry.axis === 'percent' ? entry.values : []));
  const hasValueAxis = valueValues.some(isFiniteValue);
  const hasPercentAxis = percentValues.some(isFiniteValue);
  const valueScale = buildBoundedValueScale(valueValues);
  // TradingView's axis without zero (`considerZero: false`).
  const percentScale = buildBoundedSpanScale(percentValues);
  const valueAxisKind = resolveAxisValueKind(valueSeries[0]?.valueKind);
  const valueLabels = hasValueAxis
    ? valueScale.ticks.map((tick) => formatScaleTick(tick, valueAxisKind, valueScale.step))
    : [];
  const percentLabels = hasPercentAxis ? formatPercentTicks(percentScale.ticks) : [];
  const valueAxisWidth = useAxisWidth(valueAxisRef, valueLabels.join('|'), hasPlot && hasValueAxis);
  const percentAxisWidth = useAxisWidth(
    percentAxisRef,
    percentLabels.join('|'),
    hasPlot && hasPercentAxis,
  );

  const plot = resolvePlotSpan(
    boxWidth,
    hasPercentAxis ? percentAxisWidth : null,
    hasValueAxis ? valueAxisWidth : null,
  );
  const pitch = slotCount > 0 ? plot.width / slotCount : 0;
  /** The centre of the visible column at `offset`. */
  const columnCenter = (offset: number) => plot.left + (offset + 0.5) * pitch;
  // Bars of both signs start on the zero value row, as TradingView's.
  const zeroY = valueToY(frame, valueScale, 0);
  const readY = (entry: CardChartSeries, value: number) =>
    entry.axis === 'percent'
      ? spanValueToY(frame, percentScale, value)
      : valueToY(frame, valueScale, value);

  const barSeries = valueSeries.filter((entry) => entry.mark === 'bar');
  const lineSeries = visibleSeries.filter((entry) => entry.mark === 'line');
  // The columns as Chromium lays TradingView's out: a share each on the large chart, sized from
  // their bars on a card; the bars take its column gap and spacer floor for the area (Layout,
  // Phone). Category columns (Financial position) abut at every width, as TradingView's do.
  const columnGap = useColumnGap(plotBoxRef, 'stock');
  const barColumns = layoutBarColumns(
    plot.width,
    slotCount,
    barSeries.length,
    resolveBarColumnOptions(
      columnGap,
      isLarge ? 'share' : 'content',
      pixelRatio,
      hasCategoryColumns,
    ),
  );
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot: 0,
    slotCount: visibleColumns.length,
  });

  const periodRange = isLarge ? describePeriodRange(visibleColumns) : null;
  const ariaLabel = isLarge
    ? periodRange
      ? `${title}, ${periodRange}`
      : title
    : labelChartWithFigures(title, describeBarLineFigures(columns, series, currency));

  const plotBox = (
    <div
      ref={plotBoxRef}
      className={isLarge ? 'fin-paged-plot' : 'fin-plot'}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <svg
        className={isLarge ? 'fin-chart is-large' : 'fin-chart'}
        width={hasPlot ? roundCoordinate(boxWidth) : undefined}
        height={frame.height}
        viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${frame.height}` : undefined}
        role="img"
        aria-label={ariaLabel}
      >
        {hasPlot ? (
          <>
            {hoveredSlot === null ? null : (
              <rect
                className="fin-band"
                x={roundCoordinate(plot.left + hoveredSlot * pitch)}
                y={frame.gridRows[0]}
                width={roundCoordinate(pitch)}
                height={frame.gridRows[4] - frame.gridRows[0]}
              />
            )}
            <ChartGrid
              frame={frame}
              x1={plot.left}
              x2={plot.left + plot.width}
              baselineIndex={hasValueAxis && !isLarge ? valueScale.boldRuleIndex : null}
            />
            {hasValueAxis
              ? visibleColumns.flatMap((column, offset) =>
                  barSeries.map((entry, seriesIndex) => {
                    const value = entry.values[offset];
                    const slot = barColumns[offset]?.bars[seriesIndex];
                    if (value === null || value === undefined || !slot) return null;
                    return (
                      <BarMark
                        key={`${column.id}:${entry.id}`}
                        style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
                        box={readBarBox(
                          plot.left + slot.x,
                          slot.width,
                          zeroY,
                          valueToY(frame, valueScale, value),
                          { isZeroAtTop: valueScale.zeroIndex === 0, pixelRatio },
                        )}
                      />
                    );
                  }),
                )
              : null}
            {lineSeries.map((entry) => {
              const points = entry.values.map((value, offset) =>
                value === null || !Number.isFinite(value)
                  ? null
                  : { x: columnCenter(offset), y: readY(entry, value) },
              );
              const style = { '--s': `var(${entry.colorVar})` } as CSSProperties;
              const path = buildLinePath(points);
              return (
                <Fragment key={entry.id}>
                  {path ? <path className="fin-line" style={style} d={path} /> : null}
                  {points.map((point, offset) =>
                    point ? (
                      <circle
                        key={visibleColumns[offset]?.id ?? offset}
                        className="fin-point"
                        style={style}
                        cx={roundCoordinate(point.x)}
                        cy={roundCoordinate(point.y)}
                        r={isLarge ? LARGE_POINT_RADIUS : CARD_POINT_RADIUS}
                      />
                    ) : null,
                  )}
                </Fragment>
              );
            })}
            {hasValueAxis ? (
              <g ref={valueAxisRef}>
                <ValueAxis
                  frame={frame}
                  labels={valueLabels}
                  x={boxWidth}
                  boldIndex={isLarge ? null : valueScale.boldRuleIndex}
                />
              </g>
            ) : null}
            {hasPercentAxis ? (
              <g ref={percentAxisRef}>
                <ValueAxis
                  frame={frame}
                  labels={percentLabels}
                  x={percentAxisWidth}
                  boldIndex={null}
                />
              </g>
            ) : null}
            <CategoryAxis
              frame={frame}
              isCategory={hasCategoryColumns}
              labels={visibleColumns.map((column, offset) => ({
                id: column.id,
                lines: [column.label],
                x: columnCenter(offset),
              }))}
            />
          </>
        ) : null}
      </svg>
      <ChartTooltip
        boxRef={plotBoxRef}
        hoverKey={hoveredSlot}
        anchor={
          hoveredSlot === null
            ? null
            : { x: columnCenter(hoveredSlot), y: frame.ruleRows[0] - TOOLTIP_OFFSET }
        }
      >
        {hoveredSlot === null
          ? null
          : visibleSeries.map((entry) => {
              const { text, unit } = readSeriesFigure(entry, hoveredSlot, currency);
              return (
                <SeriesTooltipRow
                  key={entry.id}
                  label={entry.tooltipLabel}
                  colorVar={entry.colorVar}
                  text={text}
                  unit={unit}
                />
              );
            })}
      </ChartTooltip>
    </div>
  );

  return (
    <>
      {chartWindow ? (
        <ChartPager
          pageWindow={chartWindow.pageWindow}
          isPaged={chartWindow.isPaged}
          onPageChange={onPageChange}
        >
          {plotBox}
        </ChartPager>
      ) : (
        plotBox
      )}
      <ChartLegend
        items={series.map((entry) => ({
          id: entry.id,
          label: entry.legendLabel,
          colorVar: entry.colorVar,
        }))}
      />
    </>
  );
}
