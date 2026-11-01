'use client';

import { Fragment, useId, useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
import {
  describeWaterfallFigures,
  labelChartWithFigures,
  readWaterfallStepFigure,
} from '@/features/financials/lib/chart-figure-text';
import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import type { WaterfallChartProps } from '@/features/financials/components/charts/chart-types';
import {
  useAxisWidth,
  useWrappedAxisLabels,
} from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import {
  CARD_FRAME,
  CATEGORY_LABEL_INSET,
  SPLIT_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import { WATERFALL_HATCH_PERIOD, WATERFALL_SLOT } from '@/features/financials/lib/chart-marks';
import {
  buildBarPath,
  buildBoundedValueScale,
  formatScaleTick,
  layoutBarSlots,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import { WATERFALL_ROLE_COLORS, buildWaterfallSteps } from '@/features/financials/lib/waterfall';

/**
 * The waterfall (financials-charts.html § waterfall). `card`: Revenue to profit conversion, a
 * right value axis with the bold zero baseline and category labels wrapped at the column width
 * less TradingView's 2px a side;
 * a negative subtotal is crossed by the hatch. `split`: Capital structure, no labels, Debt stacked
 * on Market cap; it fills one column of `.fin-chart-split` beside its `SideLegend`. Dashed
 * connectors carry each column's closing total to the next column, centre to centre. A card's
 * accessible name carries every step's figure; a split's caller names its figures in `title`.
 */
export function WaterfallChart({ title, variant, steps, currency }: WaterfallChartProps) {
  const frame = variant === 'card' ? CARD_FRAME : SPLIT_FRAME;
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const labelSampleRef = useRef<SVGTextElement>(null);
  const hatchId = `fin-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const pixelRatio = useDevicePixelRatio();
  const hasPlot = boxWidth > 0;

  const layout = buildWaterfallSteps(steps);
  const hasValues = layout.bars.length > 0;
  const scale = buildBoundedValueScale(layout.bars.flatMap((bar) => [bar.from, bar.to]));
  const hasAxis = hasValues && variant === 'card';
  const tickLabels = hasAxis ? scale.ticks.map((tick) => formatScaleTick(tick)) : [];
  const axisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasPlot && hasAxis);
  const plot = resolvePlotSpan(boxWidth, null, hasAxis ? axisWidth : null);
  const pitch = layout.columnCount > 0 ? plot.width / layout.columnCount : 0;
  const columnCenter = (column: number) => plot.left + (column + 0.5) * pitch;
  const slot = layoutBarSlots(pitch, 1, WATERFALL_SLOT)[0];
  const toY = (value: number) => valueToY(frame, scale, value);

  // One label per column: the column's first step names it.
  const columnSteps = Array.from({ length: layout.columnCount }, (_, column) =>
    steps.filter((_, index) => layout.placements[index]?.column === column),
  );
  const columnLabels = columnSteps.map((entries) => entries[0]?.label ?? '');
  const wrappedLabels = useWrappedAxisLabels(
    columnLabels,
    pitch - 2 * CATEGORY_LABEL_INSET,
    labelSampleRef,
    hasPlot && frame.xLabelRow !== null,
  );
  const lineCount = Math.max(1, ...wrappedLabels.map((lines) => lines.length));
  const height = frame.height + (lineCount - 1) * frame.xLabelLeading;

  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot: 0,
    slotCount: layout.columnCount,
  });
  const hoveredSteps = hoveredSlot === null ? [] : (columnSteps[hoveredSlot] ?? []);

  return (
    <div
      ref={plotBoxRef}
      className="fin-plot"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <svg
        className="fin-chart"
        width={hasPlot ? roundCoordinate(boxWidth) : undefined}
        height={height}
        viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${height}` : undefined}
        role="img"
        aria-label={
          variant === 'card'
            ? labelChartWithFigures(title, describeWaterfallFigures(steps, variant, currency))
            : title
        }
      >
        {hasPlot ? (
          <>
            {layout.bars.some((bar) => bar.isHatched) ? (
              <defs>
                <pattern
                  id={hatchId}
                  patternUnits="userSpaceOnUse"
                  width={WATERFALL_HATCH_PERIOD}
                  height={WATERFALL_HATCH_PERIOD}
                  patternTransform="rotate(45)"
                >
                  <line
                    className="fin-hatch"
                    style={{ '--s': `var(${WATERFALL_ROLE_COLORS.total})` } as CSSProperties}
                    x1={0.5}
                    y1={0}
                    x2={0.5}
                    y2={WATERFALL_HATCH_PERIOD}
                  />
                </pattern>
              </defs>
            ) : null}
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
              baselineIndex={hasValues ? scale.zeroIndex : null}
            />
            {layout.connectors.map((connector) => {
              // TradingView's connector is a 1px border on the row just above the level.
              const y = roundCoordinate(toY(connector.level) - 0.5);
              return (
                <line
                  key={connector.column}
                  className="fin-connector"
                  x1={roundCoordinate(columnCenter(connector.column))}
                  x2={roundCoordinate(columnCenter(connector.column + 1))}
                  y1={y}
                  y2={y}
                />
              );
            })}
            {slot
              ? layout.bars.map((bar, index) => {
                  const x = plot.left + bar.column * pitch + slot.x;
                  // TradingView's bar box is 1px taller over its upper end (`padding-top: 1px`),
                  // except a hatched subtotal's and a bar's with another stacked on it.
                  const hasTopPadding =
                    !bar.isHatched && layout.bars[index + 1]?.column !== bar.column;
                  // A level stands on the zero value row; a delta hangs between running totals.
                  const path = buildBarPath(x, slot.width, toY(bar.from), toY(bar.to), {
                    radius: 0,
                    isZeroAtTop: bar.from === 0 && scale.zeroIndex === 0,
                    topPadding: hasTopPadding ? 1 : 0,
                    pixelRatio,
                  });
                  return (
                    <Fragment key={bar.id}>
                      <path
                        className="fin-mark"
                        style={
                          { '--s': `var(${WATERFALL_ROLE_COLORS[bar.role]})` } as CSSProperties
                        }
                        d={path}
                      />
                      {bar.isHatched ? <path fill={`url(#${hatchId})`} d={path} /> : null}
                    </Fragment>
                  );
                })
              : null}
            {hasAxis ? (
              <g ref={axisRef}>
                <ValueAxis
                  frame={frame}
                  labels={tickLabels}
                  x={boxWidth}
                  boldIndex={scale.zeroIndex}
                />
              </g>
            ) : null}
            <CategoryAxis
              frame={frame}
              isCategory
              sampleRef={labelSampleRef}
              labels={columnLabels.map((label, column) => ({
                id: columnSteps[column][0]?.id ?? String(column),
                lines: wrappedLabels[column] ?? [label],
                x: columnCenter(column),
              }))}
            />
          </>
        ) : null}
      </svg>
      <ChartTooltip
        boxRef={plotBoxRef}
        hoverKey={hoveredSlot}
        anchor={
          hoveredSlot === null || hoveredSteps.length === 0
            ? null
            : { x: columnCenter(hoveredSlot), y: frame.ruleRows[0] - TOOLTIP_OFFSET }
        }
      >
        {hoveredSteps.map((step) => {
          const index = steps.indexOf(step);
          const role = layout.placements[index]?.role ?? 'start';
          const { text, unit } = readWaterfallStepFigure(step, variant, currency);
          return (
            <SeriesTooltipRow
              key={step.id}
              label={step.tooltipLabel}
              colorVar={WATERFALL_ROLE_COLORS[role]}
              text={text}
              unit={unit}
            />
          );
        })}
      </ChartTooltip>
    </div>
  );
}
