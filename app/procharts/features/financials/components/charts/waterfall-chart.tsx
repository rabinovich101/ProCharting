'use client';

import { useRef, type CSSProperties } from 'react';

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
import {
  layoutBarColumns,
  layoutDashedBorder,
  readConnectorWidth,
  resolveWaterfallColumnOptions,
} from '@/features/financials/lib/column-layout';
import {
  buildBarPath,
  buildBoundedValueScale,
  formatScaleTick,
  readBarEnds,
  roundCoordinate,
  snapToDevicePixel,
} from '@/features/financials/lib/scale';
import { WATERFALL_ROLE_COLORS, buildWaterfallSteps } from '@/features/financials/lib/waterfall';

/**
 * The waterfall (financials-charts.html § waterfall). `card`: Revenue to profit conversion, a
 * right value axis, the zero rule bold when TradingView's arithmetic lands it on exactly 0
 * (`boldRuleIndex`, as Capital structure's), and category labels wrapped at the column width less
 * TradingView's 2px a side;
 * a negative subtotal is crossed by the hatch, an HTML box over the bar with TradingView's
 * gradient. `split`: Capital structure, no labels, Debt stacked on Market cap; it fills one column
 * of `.fin-chart-split` beside its `SideLegend`. Dashed connectors carry each column's closing
 * total to the next column, as TradingView's dashed border from the column's centre. The columns,
 * bars and connectors are Chromium's layout of TradingView's (`layoutBarColumns`). A card's
 * accessible name carries every step's figure; a split's caller names its figures in `title`.
 */
export function WaterfallChart({ title, variant, steps, currency }: WaterfallChartProps) {
  const frame = variant === 'card' ? CARD_FRAME : SPLIT_FRAME;
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const labelSampleRef = useRef<SVGTextElement>(null);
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
  const barColumns = layoutBarColumns(
    plot.width,
    layout.columnCount,
    1,
    resolveWaterfallColumnOptions(pixelRatio),
  );
  const connectorWidth = readConnectorWidth(plot.width, layout.columnCount, pixelRatio);
  const toY = (value: number) => valueToY(frame, scale, value);
  // Each bar's box, TradingView's: 1px taller over its upper end (`padding-top: 1px`), except a
  // hatched subtotal's and a bar's with another stacked on it. A level stands on the zero value
  // row; a delta hangs between running totals.
  const barBoxes = layout.bars.map((bar, index) => {
    const slot = barColumns[bar.column]?.bars[0];
    if (!slot) return null;
    const hasTopPadding = !bar.isHatched && layout.bars[index + 1]?.column !== bar.column;
    const options = {
      isZeroAtTop: bar.from === 0 && scale.zeroIndex === 0,
      topPadding: hasTopPadding ? 1 : 0,
    };
    return { bar, x: plot.left + slot.x, width: slot.width, options };
  });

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
              baselineIndex={hasValues ? scale.boldRuleIndex : null}
            />
            {layout.connectors.map((connector) => {
              const column = barColumns[connector.column];
              if (!column) return null;
              // TradingView's connector: a 1px dashed border on the row just above the level, from
              // the column's centre, a column's share of the plot long.
              const line = layoutDashedBorder(
                plot.left + column.center,
                connectorWidth,
                toY(connector.level) - 1,
                pixelRatio,
              );
              return (
                <line
                  key={connector.column}
                  className="fin-connector"
                  x1={line.x1}
                  x2={line.x2}
                  y1={line.y}
                  y2={line.y}
                  strokeDasharray={line.dashArray ?? undefined}
                />
              );
            })}
            {barBoxes.map((box) =>
              box ? (
                <path
                  key={box.bar.id}
                  className="fin-mark"
                  style={{ '--s': `var(${WATERFALL_ROLE_COLORS[box.bar.role]})` } as CSSProperties}
                  d={buildBarPath(box.x, box.width, toY(box.bar.from), toY(box.bar.to), {
                    ...box.options,
                    radius: 0,
                    pixelRatio,
                  })}
                />
              ) : null,
            )}
            {hasAxis ? (
              <g ref={axisRef}>
                <ValueAxis
                  frame={frame}
                  labels={tickLabels}
                  x={boxWidth}
                  boldIndex={scale.boldRuleIndex}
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
      {/* TradingView's hatch is a CSS gradient on the bar's box, which Chromium snaps to device
          pixels before it samples the 1px stripe per row; an SVG pattern would anti-alias it. The
          box is the painted bar's. */}
      {hasPlot
        ? barBoxes.map((box) => {
            if (!box?.bar.isHatched) return null;
            const ends = readBarEnds(toY(box.bar.from), toY(box.bar.to), box.options);
            const snap = (value: number) => snapToDevicePixel(value, pixelRatio);
            const left = snap(box.x);
            const top = snap(Math.min(ends.start, ends.stop));
            return (
              <div
                key={box.bar.id}
                className="fin-hatch"
                aria-hidden="true"
                style={{
                  left,
                  top,
                  width: snap(box.x + box.width) - left,
                  height: snap(Math.max(ends.start, ends.stop)) - top,
                }}
              />
            );
          })
        : null}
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
