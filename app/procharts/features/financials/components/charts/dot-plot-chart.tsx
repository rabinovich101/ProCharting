'use client';

import { useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import {
  describeDotPlotFigures,
  labelChartWithFigures,
} from '@/features/financials/components/charts/chart-figure-text';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import {
  ChartTooltip,
  EarningsTooltipList,
} from '@/features/financials/components/charts/chart-tooltip';
import type {
  ChartLegendItem,
  DotPlotChartProps,
} from '@/features/financials/components/charts/chart-types';
import { useAxisWidth } from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import {
  CARD_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import {
  buildBoundedValueScale,
  formatScaleTick,
  roundCoordinate,
} from '@/features/financials/lib/scale';

const FRAME = CARD_FRAME;
/** The estimate ring: 16 outer, a 1px stroke with nothing inside, so the rules show through. */
const RING_RADIUS = 7.5;
/** The actual dot: 16 across, covering the ring. */
const DOT_RADIUS = 8;

const LEGEND_ITEMS: readonly ChartLegendItem[] = [
  { id: 'actual', label: 'Actual', colorVar: '--viz-beat' },
  { id: 'estimate', label: 'Estimate', colorVar: null },
];

/**
 * The earnings dot plot (financials-charts.html § dot plot): per quarter a hollow estimate ring
 * and, once reported, the actual as a 16px dot over it, in the beat colour when it reaches the
 * estimate and the miss colour otherwise. The axis is TradingView's (`buildBoundedValueScale`) over
 * every actual and estimate; zero is the ink baseline with a bold label wherever it falls (tv-08).
 * Hover shows the Date / Actual / Estimate / Surprise list; the accessible name carries the same
 * lines for every quarter.
 */
export function DotPlotChart({ title, points, unit }: DotPlotChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const hasPlot = boxWidth > 0;

  const values = points.flatMap((point) => [point.actual, point.estimate]);
  const hasValues = values.some((value) => value !== null && Number.isFinite(value));
  const scale = buildBoundedValueScale(values);
  const tickLabels = hasValues ? scale.ticks.map((tick) => formatScaleTick(tick)) : [];
  const axisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasPlot && hasValues);
  const plot = resolvePlotSpan(boxWidth, null, hasValues ? axisWidth : null);
  const pitch = points.length > 0 ? plot.width / points.length : 0;
  const columnCenter = (index: number) => plot.left + (index + 0.5) * pitch;
  const toY = (value: number) => roundCoordinate(valueToY(FRAME, scale, value));

  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot: 0,
    slotCount: points.length,
  });
  const hoveredTooltip = hoveredSlot === null ? null : points[hoveredSlot]?.tooltip;
  const hasTooltipLines =
    hoveredTooltip !== null &&
    hoveredTooltip !== undefined &&
    [
      hoveredTooltip.dateText,
      hoveredTooltip.actualText,
      hoveredTooltip.estimateText,
      hoveredTooltip.surpriseText,
    ].some((text) => text !== null);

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
          aria-label={labelChartWithFigures(title, describeDotPlotFigures(points, unit))}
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
                baselineIndex={hasValues ? scale.zeroIndex : null}
              />
              {points.map((point, index) =>
                point.estimate === null || !Number.isFinite(point.estimate) ? null : (
                  <circle
                    key={point.id}
                    className="fin-ring"
                    cx={roundCoordinate(columnCenter(index))}
                    cy={toY(point.estimate)}
                    r={RING_RADIUS}
                  />
                ),
              )}
              {points.map((point, index) => {
                const { actual, estimate } = point;
                if (!point.isReported || actual === null || !Number.isFinite(actual)) return null;
                const isMiss = estimate !== null && actual < estimate;
                return (
                  <circle
                    key={point.id}
                    className="fin-mark"
                    style={
                      { '--s': isMiss ? 'var(--viz-miss)' : 'var(--viz-beat)' } as CSSProperties
                    }
                    cx={roundCoordinate(columnCenter(index))}
                    cy={toY(actual)}
                    r={DOT_RADIUS}
                  />
                );
              })}
              {hasValues ? (
                <g ref={axisRef}>
                  <ValueAxis
                    frame={FRAME}
                    labels={tickLabels}
                    x={boxWidth}
                    boldIndex={scale.zeroIndex}
                  />
                </g>
              ) : null}
              <CategoryAxis
                frame={FRAME}
                labels={points.map((point, index) => ({
                  id: point.id,
                  lines: [point.label],
                  x: columnCenter(index),
                }))}
              />
            </>
          ) : null}
        </svg>
        <ChartTooltip
          boxRef={plotBoxRef}
          isList
          anchor={
            hoveredSlot === null || !hasTooltipLines
              ? null
              : { x: columnCenter(hoveredSlot), y: FRAME.ruleRows[0] - TOOLTIP_OFFSET }
          }
        >
          {hoveredTooltip && hasTooltipLines ? (
            <EarningsTooltipList tooltip={hoveredTooltip} unit={unit} />
          ) : null}
        </ChartTooltip>
      </div>
      <ChartLegend items={LEGEND_ITEMS} />
    </>
  );
}
