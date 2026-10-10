'use client';

import { Fragment, useId, useRef, type CSSProperties } from 'react';

import {
  CategoryAxis,
  ChartGrid,
  ValueAxis,
} from '@/features/financials/components/charts/chart-axes';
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
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import {
  CARD_FRAME,
  SPLIT_FRAME,
  TOOLTIP_OFFSET,
  resolvePlotSpan,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import {
  buildBarPath,
  buildValueScale,
  formatScaleTick,
  layoutBarSlots,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import { WATERFALL_ROLE_COLORS, buildWaterfallSteps } from '@/features/financials/lib/waterfall';
import { NO_VALUE, formatCompactFigure } from '@/lib/financial-number-format';

/** Waterfall columns: 3px padding, one square 40px bar centred. */
const WATERFALL_SLOT = { columnPadding: 3, barCap: 40 };
/** The hatch's 12px period, rotated 45°. */
const HATCH_PERIOD = 12;

/**
 * The waterfall (financials-charts.html § waterfall). `card`: Revenue to profit conversion, a
 * right value axis with the bold zero baseline and category labels wrapped at the column width;
 * a negative subtotal is crossed by the hatch. `split`: Capital structure, no labels, Debt stacked
 * on Market cap; it fills one column of `.fin-chart-split` beside its `SideLegend`. Dashed
 * connectors carry each column's closing total to the next column, centre to centre.
 */
export function WaterfallChart({ title, variant, steps, currency }: WaterfallChartProps) {
  const frame = variant === 'card' ? CARD_FRAME : SPLIT_FRAME;
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const labelSampleRef = useRef<SVGTextElement>(null);
  const hatchId = `fin-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const boxWidth = usePlotBoxWidth(plotBoxRef);
  const hasPlot = boxWidth > 0;

  const layout = buildWaterfallSteps(steps);
  const hasValues = layout.bars.length > 0;
  const scale = buildValueScale(layout.bars.flatMap((bar) => [bar.from, bar.to]));
  const hasAxis = hasValues && variant === 'card';
  const tickLabels = hasAxis ? scale.ticks.map((tick) => formatScaleTick(tick)) : [];
  const axisWidth = useAxisWidth(axisRef, tickLabels.join('|'), hasPlot && hasAxis);
  const plot = resolvePlotSpan(boxWidth, null, hasAxis ? axisWidth : null);
  const pitch = layout.columnCount > 0 ? plot.width / layout.columnCount : 0;
  const columnCenter = (column: number) => plot.left + (column + 0.5) * pitch;
  const slot = layoutBarSlots(pitch, 1, WATERFALL_SLOT)[0];
  const zeroGridY = frame.gridRows[scale.zeroIndex];
  const toY = (value: number) => valueToY(frame, scale, value);

  // One label per column: the column's first step names it.
  const columnSteps = Array.from({ length: layout.columnCount }, (_, column) =>
    steps.filter((_, index) => layout.placements[index]?.column === column),
  );
  const columnLabels = columnSteps.map((entries) => entries[0]?.label ?? '');
  const wrappedLabels = useWrappedAxisLabels(
    columnLabels,
    pitch,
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
        aria-label={title}
      >
        {hasPlot ? (
          <>
            {layout.bars.some((bar) => bar.isHatched) ? (
              <defs>
                <pattern
                  id={hatchId}
                  patternUnits="userSpaceOnUse"
                  width={HATCH_PERIOD}
                  height={HATCH_PERIOD}
                  patternTransform="rotate(45)"
                >
                  <line
                    className="fin-hatch"
                    style={{ '--s': `var(${WATERFALL_ROLE_COLORS.total})` } as CSSProperties}
                    x1={0.5}
                    y1={0}
                    x2={0.5}
                    y2={HATCH_PERIOD}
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
              const y = roundCoordinate(toY(connector.level));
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
              ? layout.bars.map((bar) => {
                  const x = plot.left + bar.column * pitch + slot.x;
                  // A level stands on the baseline's edge; a delta hangs between running totals.
                  const path =
                    bar.from === 0
                      ? buildBarPath(x, slot.width, zeroGridY, toY(bar.to), { radius: 0 })
                      : buildBarPath(x, slot.width, toY(bar.from), toY(bar.to), {
                          radius: 0,
                          zeroGap: 0,
                        });
                  if (!path) return null;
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
        anchor={
          hoveredSlot === null || hoveredSteps.length === 0
            ? null
            : { x: columnCenter(hoveredSlot), y: frame.ruleRows[0] - TOOLTIP_OFFSET }
        }
      >
        {hoveredSteps.map((step) => {
          const index = steps.indexOf(step);
          const role = layout.placements[index]?.role ?? 'start';
          const hasValue = step.value !== null && Number.isFinite(step.value);
          // Revenue to profit prints a decrease signed ("−191.12 M"); Capital structure prints
          // the cash it subtracts as the amount held ("508.76 M").
          const value = hasValue && variant === 'split' ? Math.abs(step.value ?? 0) : step.value;
          return (
            <SeriesTooltipRow
              key={step.id}
              label={step.tooltipLabel}
              colorVar={WATERFALL_ROLE_COLORS[role]}
              text={hasValue ? formatCompactFigure(value, { fixedSmallFigures: true }) : NO_VALUE}
              unit={hasValue ? currency : null}
            />
          );
        })}
      </ChartTooltip>
    </div>
  );
}
