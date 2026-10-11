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
import {
  CARD_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  spanValueToY,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import {
  buildBarPath,
  buildLinePath,
  buildSpanScale,
  buildValueScale,
  formatScaleTick,
  layoutBarSlots,
  resolveAxisValueKind,
  roundCoordinate,
} from '@/features/financials/lib/scale';

const FRAME = CARD_FRAME;
/** Card line points: r 2.5 with a 1.5 stroke on the page tone (tv-04). */
const POINT_RADIUS = 2.5;

const hasFiniteValue = (entry: CardChartSeries) =>
  entry.values.some((value) => value !== null && Number.isFinite(value));

/**
 * The card bar/line chart (financials-charts.html "grouped bars — card", "line with points",
 * "bar + line on dual axes"): Debt level and coverage, Financial position analysis, Valuation
 * ratios, Performance and Dividend history. `value` series share the right, zero-anchored axis,
 * whose zero is the ink baseline with a bold label; `percent` series read the left span axis,
 * which has no zero. Bars stand on the value axis' zero. With no value on either axis the rules
 * run across the full width with no labels. The accessible name carries every column's figures as
 * the tooltip prints them.
 */
export function BarLineChart({
  title,
  columns,
  series,
  currency,
  hasCategoryColumns = false,
}: BarLineChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const valueAxisRef = useRef<SVGGElement>(null);
  const percentAxisRef = useRef<SVGGElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const hasPlot = boxWidth > 0;

  const valueSeries = series.filter((entry) => entry.axis === 'value');
  const percentSeries = series.filter((entry) => entry.axis === 'percent');
  const hasValueAxis = valueSeries.some(hasFiniteValue);
  const hasPercentAxis = percentSeries.some(hasFiniteValue);
  const valueScale = buildValueScale(valueSeries.flatMap((entry) => entry.values));
  const spanScale = buildSpanScale(percentSeries.flatMap((entry) => entry.values));
  const valueAxisKind = resolveAxisValueKind(valueSeries[0]?.valueKind);
  const valueLabels = hasValueAxis
    ? valueScale.ticks.map((tick) => formatScaleTick(tick, valueAxisKind, valueScale.step))
    : [];
  const percentLabels = hasPercentAxis
    ? spanScale.ticks.map((tick) => formatScaleTick(tick, 'percent', spanScale.step))
    : [];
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
  const pitch = columns.length > 0 ? plot.width / columns.length : 0;
  const columnCenter = (index: number) => plot.left + (index + 0.5) * pitch;
  const zeroGridY = FRAME.gridRows[valueScale.zeroIndex];
  const readY = (entry: CardChartSeries, value: number) =>
    entry.axis === 'percent'
      ? spanValueToY(FRAME, spanScale, value)
      : valueToY(FRAME, valueScale, value);

  const barSeries = valueSeries.filter((entry) => entry.mark === 'bar');
  const lineSeries = series.filter((entry) => entry.mark === 'line');
  const barSlots = layoutBarSlots(pitch, barSeries.length);
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot: 0,
    slotCount: columns.length,
  });

  return (
    <>
      <div
        ref={plotBoxRef}
        className="fin-plot"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        <svg
          className="fin-chart"
          width={hasPlot ? roundCoordinate(boxWidth) : undefined}
          height={FRAME.height}
          viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${FRAME.height}` : undefined}
          role="img"
          aria-label={labelChartWithFigures(
            title,
            describeBarLineFigures(columns, series, currency),
          )}
        >
          {hasPlot ? (
            <>
              {hoveredSlot === null ? null : (
                <rect
                  className="fin-band"
                  x={roundCoordinate(plot.left + hoveredSlot * pitch)}
                  y={FRAME.gridRows[0]}
                  width={roundCoordinate(pitch)}
                  height={FRAME.gridRows[4] - FRAME.gridRows[0]}
                />
              )}
              <ChartGrid
                frame={FRAME}
                x1={plot.left}
                x2={plot.left + plot.width}
                baselineIndex={hasValueAxis ? valueScale.zeroIndex : null}
              />
              {hasValueAxis
                ? columns.flatMap((column, columnIndex) =>
                    barSeries.map((entry, seriesIndex) => {
                      const value = entry.values[columnIndex];
                      const slot = barSlots[seriesIndex];
                      if (value === null || value === undefined || !slot) return null;
                      const path = buildBarPath(
                        plot.left + columnIndex * pitch + slot.x,
                        slot.width,
                        zeroGridY,
                        valueToY(FRAME, valueScale, value),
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
                const points = entry.values.map((value, index) =>
                  value === null || !Number.isFinite(value)
                    ? null
                    : { x: columnCenter(index), y: readY(entry, value) },
                );
                const style = { '--s': `var(${entry.colorVar})` } as CSSProperties;
                const path = buildLinePath(points);
                return (
                  <Fragment key={entry.id}>
                    {path ? <path className="fin-line" style={style} d={path} /> : null}
                    {points.map((point, index) =>
                      point ? (
                        <circle
                          key={columns[index]?.id ?? index}
                          className="fin-point"
                          style={style}
                          cx={roundCoordinate(point.x)}
                          cy={roundCoordinate(point.y)}
                          r={POINT_RADIUS}
                        />
                      ) : null,
                    )}
                  </Fragment>
                );
              })}
              {hasValueAxis ? (
                <g ref={valueAxisRef}>
                  <ValueAxis
                    frame={FRAME}
                    labels={valueLabels}
                    x={boxWidth}
                    boldIndex={valueScale.zeroIndex}
                  />
                </g>
              ) : null}
              {hasPercentAxis ? (
                <g ref={percentAxisRef}>
                  <ValueAxis
                    frame={FRAME}
                    labels={percentLabels}
                    x={percentAxisWidth}
                    boldIndex={null}
                  />
                </g>
              ) : null}
              <CategoryAxis
                frame={FRAME}
                isCategory={hasCategoryColumns}
                labels={columns.map((column, index) => ({
                  id: column.id,
                  lines: [column.label],
                  x: columnCenter(index),
                }))}
              />
            </>
          ) : null}
        </svg>
        <ChartTooltip
          boxRef={plotBoxRef}
          anchor={
            hoveredSlot === null
              ? null
              : { x: columnCenter(hoveredSlot), y: FRAME.ruleRows[0] - TOOLTIP_OFFSET }
          }
        >
          {hoveredSlot === null
            ? null
            : series.map((entry) => {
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
