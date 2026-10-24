'use client';

import { Fragment, useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import {
  describeBarLineFigures,
  labelChartWithFigures,
  readSeriesFigure,
} from '@/features/financials/components/charts/chart-figure-text';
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
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import {
  CARD_FRAME,
  LARGE_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  spanValueToY,
  valueToY,
  type ChartFrame,
} from '@/features/financials/lib/chart-frame';
import {
  describePeriodRange,
  PERIODS_PER_PAGE,
  resolveFirstSlot,
  resolvePageWindow,
} from '@/features/financials/lib/page-window';
import {
  buildBarPath,
  buildBoundedSpanScale,
  buildBoundedValueScale,
  buildLinePath,
  formatScaleTick,
  formatPercentTicks,
  layoutBarSlots,
  resolveAxisValueKind,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import { resolveBarSlotOptions } from '@/features/financials/lib/stacked-bars';

/** Card line points: r 2.5 with a 1.5 stroke on the page tone (tv-04). */
const CARD_POINT_RADIUS = 2.5;
/** Large line points: r 4.5 with a 3 stroke (financials-charts.html, Dividends tab). */
const LARGE_POINT_RADIUS = 4.5;
/**
 * The large chart (the Dividends tab) takes the bounded axis, and like the Earnings tab it follows
 * financials-charts.html's large chart: the y labels centre on their rule. Statements and
 * Statistics keep Statements' 1px offset.
 */
const BOUNDED_LARGE_FRAME: ChartFrame = { ...LARGE_FRAME, tickLabelOffset: 0 };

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
 * Card: every column, the zero rule as the ink baseline with a bold label, an accessible name
 * carrying every column's figures as the tooltip prints them. Large: seven periods a page from the
 * newest between the pagers, every rule in the grid tone, a regular 0.00, and the page's period
 * range in the accessible name.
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
  const frame = isLarge ? BOUNDED_LARGE_FRAME : CARD_FRAME;
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const valueAxisRef = useRef<SVGGElement>(null);
  const percentAxisRef = useRef<SVGGElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const hasPlot = boxWidth > 0;

  // The large chart draws its visible page in the page's seven slots; a card draws every column.
  const pageWindow = isLarge ? resolvePageWindow(columns.length, pageFromNewest) : null;
  const firstSlot = pageWindow ? resolveFirstSlot(pageWindow) : 0;
  const slotCount = pageWindow ? PERIODS_PER_PAGE : columns.length;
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
  const columnCenter = (offset: number) => plot.left + (firstSlot + offset + 0.5) * pitch;
  const zeroGridY = frame.gridRows[valueScale.zeroIndex];
  const readY = (entry: CardChartSeries, value: number) =>
    entry.axis === 'percent'
      ? spanValueToY(frame, percentScale, value)
      : valueToY(frame, valueScale, value);

  const barSeries = valueSeries.filter((entry) => entry.mark === 'bar');
  const lineSeries = visibleSeries.filter((entry) => entry.mark === 'line');
  // The bars, large and card, take TradingView's column gap and spacer floor for the area (Layout,
  // Phone). Category columns (Financial position) abut at every width, as TradingView's do.
  const columnGap = useColumnGap(plotBoxRef, 'stock');
  const barSlots = layoutBarSlots(pitch, barSeries.length, {
    ...resolveBarSlotOptions(columnGap),
    isAbutting: hasCategoryColumns,
  });
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot,
    slotCount,
  });
  const hoveredOffset = hoveredSlot === null ? null : hoveredSlot - firstSlot;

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
              baselineIndex={hasValueAxis && !isLarge ? valueScale.zeroIndex : null}
            />
            {hasValueAxis
              ? visibleColumns.flatMap((column, offset) =>
                  barSeries.map((entry, seriesIndex) => {
                    const value = entry.values[offset];
                    const slot = barSlots[seriesIndex];
                    if (value === null || value === undefined || !slot) return null;
                    const path = buildBarPath(
                      plot.left + (firstSlot + offset) * pitch + slot.x,
                      slot.width,
                      zeroGridY,
                      valueToY(frame, valueScale, value),
                    );
                    return path ? (
                      <path
                        key={`${column.id}:${entry.id}`}
                        className="fin-mark"
                        style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
                        d={path}
                      />
                    ) : null;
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
                  boldIndex={isLarge ? null : valueScale.zeroIndex}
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
        anchor={
          hoveredOffset === null
            ? null
            : { x: columnCenter(hoveredOffset), y: frame.ruleRows[0] - TOOLTIP_OFFSET }
        }
      >
        {hoveredOffset === null
          ? null
          : visibleSeries.map((entry) => {
              const { text, unit } = readSeriesFigure(entry, hoveredOffset, currency);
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
      {pageWindow ? (
        <ChartPager pageWindow={pageWindow} onPageChange={onPageChange}>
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
