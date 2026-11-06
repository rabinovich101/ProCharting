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
} from '@/features/financials/lib/chart-figure-text';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import {
  ChartTooltip,
  EarningsTooltipList,
} from '@/features/financials/components/charts/chart-tooltip';
import type { DotPlotChartProps } from '@/features/financials/components/charts/chart-types';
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
  DOT_PLOT_DOT_RADIUS,
  DOT_PLOT_LEGEND_ITEMS,
  DOT_PLOT_RING_RADIUS,
} from '@/features/financials/lib/chart-marks';
import {
  buildBoundedValueScale,
  formatScaleTick,
  roundCoordinate,
} from '@/features/financials/lib/scale';

const FRAME = CARD_FRAME;

/**
 * The earnings dot plot (financials-charts.html § dot plot): per quarter a hollow estimate ring
 * and, once reported, the actual as a 16px dot over it, in the beat colour when it reaches the
 * estimate and the miss colour otherwise. The axis is TradingView's (`buildBoundedValueScale`) over
 * every actual and estimate. The zero rule is the ink baseline with a bold label when TradingView's
 * arithmetic lands it on exactly 0 (`boldRuleIndex`): always on the bottom rule, and higher up only
 * for a step without float noise. AAOI's Quarterly EPS (−0.16 … 0.16) bolds its middle rule; its
 * Annual EPS (−1.20 … 1.20) keeps five grid rules and a regular 0.00.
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
  const baselineIndex = hasValues ? scale.boldRuleIndex : null;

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
                baselineIndex={baselineIndex}
              />
              {points.map((point, index) =>
                point.estimate === null || !Number.isFinite(point.estimate) ? null : (
                  <circle
                    key={point.id}
                    className="fin-ring"
                    cx={roundCoordinate(columnCenter(index))}
                    cy={toY(point.estimate)}
                    r={DOT_PLOT_RING_RADIUS}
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
                    r={DOT_PLOT_DOT_RADIUS}
                  />
                );
              })}
              {hasValues ? (
                <g ref={axisRef}>
                  <ValueAxis
                    frame={FRAME}
                    labels={tickLabels}
                    x={boxWidth}
                    boldIndex={baselineIndex}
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
          hoverKey={hoveredSlot}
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
      <ChartLegend items={DOT_PLOT_LEGEND_ITEMS} />
    </>
  );
}
