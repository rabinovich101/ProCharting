import { Fragment, useId, useMemo } from 'react';
import { PixelRatio, View } from 'react-native';
import Svg, { ClipPath, Defs, G, Line, Path, Rect } from 'react-native-svg';

import type {
  WaterfallChartStep,
  WaterfallVariant,
} from '../../../../../procharts/features/financials/types.ts';
import { findChartSlot, resolveBandSpan, resolveTooltipNotchY } from '../../lib/chart-slots';
import { listDiagonalStripes } from '../../lib/chart-hatch';
import { FIN_COLORS, mixColors, resolveFinancialsColor } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import {
  buildBarPath,
  buildBoundedValueScale,
  buildWaterfallSteps,
  CARD_FRAME,
  describeWaterfallFigures,
  formatScaleTick,
  labelChartWithFigures,
  layoutBarSlots,
  readWaterfallStepFigure,
  resolvePlotSpan,
  roundCoordinate,
  SPLIT_FRAME,
  valueToY,
  WATERFALL_HATCH_PERIOD,
  WATERFALL_ROLE_COLORS,
  WATERFALL_SLOT,
  wrapAxisLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines, readGridRow, readRuleTop } from './chart-grid';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_COLORS, CHART_FONTS } from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartContentWidth } from './use-chart-geometry';
import { useGlyphMeasure, useTextWidths } from './use-text-widths';

export interface WaterfallChartProps {
  /** `card`: the accessible name's start ("Revenue to profit conversion, 2025"). `split`: the whole name. */
  title: string;
  /**
   * `card`: the content width with a right axis (Revenue to profit conversion). `split`: one of
   * two columns 20 apart, no axis and no labels (Capital structure).
   */
  variant: WaterfallVariant;
  steps: readonly WaterfallChartStep[];
  currency: string | null;
  testID?: string;
}

/** A selected column, by the steps it was selected on. */
interface WaterfallSelection {
  key: string;
  column: number;
}

/** The waterfall hatch (`.pc-fin-hatch`): the total colour at 30% on the page. */
const HATCH_STROKE = mixColors(
  resolveFinancialsColor(WATERFALL_ROLE_COLORS.total),
  FIN_COLORS.bg,
  0.3,
);
/** A hatch line every 12 across the stripes, its centre half a pixel in (B1's waterfall hatch). */
const HATCH_OPTIONS = {
  period: WATERFALL_HATCH_PERIOD,
  phase: 0.5,
  origin: { x: 0, y: 0 },
} as const;

/** The connectors' 1px dash: 3 on, 2 off (`.pc-fin-connector`). */
const CONNECTOR_DASH = '3 2';

/** The widest axis label as drawn, the bold zero in its bold font; `null` until measured. */
const readAxisWidth = (
  labels: readonly string[],
  widths: ReadonlyMap<string, number> | null,
  boldIndex: number,
  boldWidths: ReadonlyMap<string, number> | null,
): number | null => {
  if (widths === null || boldWidths === null) return null;
  return Math.max(
    0,
    ...labels.map(
      (label, index) => (index === boldIndex ? boldWidths.get(label) : widths.get(label)) ?? 0,
    ),
  );
};

/**
 * The waterfall (the web's `WaterfallChart`; financials-charts.html § waterfall). `card`: Revenue
 * to profit conversion at the content width, a right value axis with the bold zero baseline, the
 * category labels wrapped at the column width (`wrapAxisLabel` over measured glyph advances), the
 * chart one 16px line taller for each wrapped line; a negative subtotal is crossed by the 12px
 * hatch, its lines clipped to the bar. `split`: Capital structure, (content − 20) / 2 wide, no
 * labels or axis, Debt stacked on Market cap, the bold-zero baseline kept. Dashed connectors carry
 * each column's closing total to the next column, centre to centre, on a whole pixel row. A tap on
 * a column selects it: the band and a row per step (DESIGN.md Selection and tooltips). A card's
 * accessible name carries every step's figure; a split's caller names its figures in `title`.
 */
export function WaterfallChart({
  title,
  variant,
  steps,
  currency,
  testID,
}: WaterfallChartProps): React.JSX.Element {
  const chartId = useId();
  const hatchId = `fin-hatch-${chartId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const isCard = variant === 'card';
  const frame = isCard ? CARD_FRAME : SPLIT_FRAME;
  const contentWidth = useChartContentWidth();
  const boxWidth = isCard ? contentWidth : (contentWidth - finLayout.splitGap) / 2;

  const layout = useMemo(() => buildWaterfallSteps(steps), [steps]);
  const hasValues = layout.bars.length > 0;
  const scale = useMemo(
    () => buildBoundedValueScale(layout.bars.flatMap((bar) => [bar.from, bar.to])),
    [layout],
  );
  const hasAxis = hasValues && isCard;
  const tickLabels = useMemo(
    () => (hasAxis ? scale.ticks.map((tick) => formatScaleTick(tick)) : []),
    [hasAxis, scale],
  );
  const boldLabel = hasAxis ? (tickLabels[scale.zeroIndex] ?? null) : null;
  const tickWidths = useTextWidths(tickLabels, CHART_FONTS.card);
  const boldWidths = useTextWidths(boldLabel === null ? [] : [boldLabel], CHART_FONTS.cardZero);
  const axisWidth = hasAxis
    ? readAxisWidth(tickLabels, tickWidths.widths, scale.zeroIndex, boldWidths.widths)
    : 0;

  // One label per column: the column's first step names it.
  const columnSteps = useMemo(
    () =>
      Array.from({ length: layout.columnCount }, (_, column) =>
        steps.filter((_, index) => layout.placements[index]?.column === column),
      ),
    [layout, steps],
  );
  const columnLabels = useMemo(
    () => (frame.xLabelRow === null ? [] : columnSteps.map((entries) => entries[0]?.label ?? '')),
    [frame, columnSteps],
  );
  const glyphs = useGlyphMeasure(columnLabels, CHART_FONTS.category);
  const isLaidOut = axisWidth !== null && (columnLabels.length === 0 || glyphs.measure !== null);

  const plot = resolvePlotSpan(boxWidth, null, hasAxis ? (axisWidth ?? 0) : null);
  const pitch = layout.columnCount > 0 ? plot.width / layout.columnCount : 0;
  const { measure } = glyphs;
  const labelLines = useMemo(
    () =>
      columnLabels.map((label) =>
        measure !== null && pitch > 0 ? wrapAxisLabel(label, pitch, measure) : [label],
      ),
    [columnLabels, measure, pitch],
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = frame.height + (isLaidOut ? lineCount - 1 : 0) * frame.xLabelLeading;

  const accessibilityLabel = isCard
    ? labelChartWithFigures(title, describeWaterfallFigures(steps, variant, currency))
    : title;
  const dataKey = `${title}|${steps.map((step) => step.id).join(',')}`;

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    /** The centre of column `column`. */
    const columnCenter = (column: number): number => plot.left + (column + 0.5) * pitch;
    const toY = (value: number): number => valueToY(frame, scale, value);
    const zeroGridY = readGridRow(frame, scale.zeroIndex);
    const slot = layoutBarSlots(pitch, 1, WATERFALL_SLOT)[0];
    const bars =
      slot === undefined
        ? []
        : layout.bars.flatMap((bar, index) => {
            const x = plot.left + bar.column * pitch + slot.x;
            const fromY = bar.from === 0 ? zeroGridY : toY(bar.from);
            const toBarY = toY(bar.to);
            // A level stands on the baseline's edge; a delta hangs between running totals.
            const path =
              bar.from === 0
                ? buildBarPath(x, slot.width, zeroGridY, toBarY, { radius: 0 })
                : buildBarPath(x, slot.width, fromY, toBarY, { radius: 0, zeroGap: 0 });
            if (!path) return [];
            const top = Math.min(fromY, toBarY);
            return [
              {
                bar,
                path,
                clipId: `${hatchId}-${index}`,
                hatchBox: { x, y: top, width: slot.width, height: Math.max(fromY, toBarY) - top },
              },
            ];
          });
    const hatched = bars.filter((entry) => entry.bar.isHatched);
    return (
      <>
        {hatched.length > 0 ? (
          <Defs>
            {hatched.map((entry) => (
              <ClipPath key={entry.bar.id} id={entry.clipId}>
                <Path d={entry.path} />
              </ClipPath>
            ))}
          </Defs>
        ) : null}
        <ChartGridLines
          frame={frame}
          x1={plot.left}
          x2={plot.left + plot.width}
          baselineIndex={hasValues ? scale.zeroIndex : null}
        />
        {layout.connectors.map((connector) => {
          // The web's crisp 1px dash (`shape-rendering: crispEdges`): its centre on the pixel row
          // the level falls in, its ends and so every dash on whole pixels.
          const y = readRuleTop(roundCoordinate(toY(connector.level))) + 0.5;
          return (
            <Line
              key={connector.column}
              x1={PixelRatio.roundToNearestPixel(columnCenter(connector.column))}
              x2={PixelRatio.roundToNearestPixel(columnCenter(connector.column + 1))}
              y1={y}
              y2={y}
              stroke={CHART_COLORS.connector}
              strokeWidth={1}
              strokeDasharray={CONNECTOR_DASH}
            />
          );
        })}
        {bars.map(({ bar, path, clipId, hatchBox }) => (
          <Fragment key={bar.id}>
            <Path d={path} fill={resolveFinancialsColor(WATERFALL_ROLE_COLORS[bar.role])} />
            {bar.isHatched ? (
              <G clipPath={`url(#${clipId})`}>
                {listDiagonalStripes(hatchBox, HATCH_OPTIONS).map((stripe, index) => (
                  <Line
                    key={index}
                    x1={roundCoordinate(stripe.x1)}
                    y1={roundCoordinate(stripe.y1)}
                    x2={roundCoordinate(stripe.x2)}
                    y2={roundCoordinate(stripe.y2)}
                    stroke={HATCH_STROKE}
                    strokeWidth={1}
                  />
                ))}
              </G>
            ) : null}
          </Fragment>
        ))}
      </>
    );
  }, [isLaidOut, plot.left, plot.width, pitch, frame, scale, layout, hatchId, hasValues]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          {hasAxis ? (
            <ChartValueLabels
              frame={frame}
              labels={tickLabels}
              edgeX={boxWidth}
              anchor="right"
              boldIndex={scale.zeroIndex}
              font={CHART_FONTS.card}
            />
          ) : null}
          <ChartCategoryLabels
            frame={frame}
            font={CHART_FONTS.category}
            columns={labelLines.map((lines, column) => ({
              id: columnSteps[column]?.[0]?.id ?? String(column),
              lines,
              centreX: plot.left + (column + 0.5) * pitch,
            }))}
          />
        </>
      ) : null,
    [
      isLaidOut,
      hasAxis,
      frame,
      tickLabels,
      boxWidth,
      scale,
      labelLines,
      columnSteps,
      plot.left,
      pitch,
    ],
  );

  const [selection, setSelection] = useChartSelection<WaterfallSelection>(chartId);
  const selectedColumn =
    selection !== null && selection.key === dataKey && selection.column < layout.columnCount
      ? selection.column
      : null;
  const selectedSteps = selectedColumn === null ? [] : (columnSteps[selectedColumn] ?? []);

  const handlePress = (x: number): void => {
    const column = findChartSlot(x, {
      pitch,
      firstSlot: 0,
      slotCount: layout.columnCount,
      plotWidth: plot.width,
    });
    setSelection(column === null || column === selectedColumn ? null : { key: dataKey, column });
  };

  const band = resolveBandSpan(frame);
  return (
    <View
      testID={testID}
      accessible={true}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={{ width: boxWidth, height }}
    >
      <Svg width={boxWidth} height={height}>
        {selectedColumn === null ? null : (
          <Rect
            x={roundCoordinate(plot.left + selectedColumn * pitch)}
            y={band.top}
            width={roundCoordinate(pitch)}
            height={band.height}
            fill={CHART_COLORS.band}
          />
        )}
        {marks}
      </Svg>
      {overlays}
      {isLaidOut ? (
        <ChartPressLayer
          left={plot.left}
          top={0}
          width={plot.width}
          height={height}
          onPress={handlePress}
        />
      ) : null}
      {selectedColumn === null || selectedSteps.length === 0 ? null : (
        <ChartTooltip
          key={selectedColumn}
          testID="chart-tooltip"
          anchor={{
            x: plot.left + (selectedColumn + 0.5) * pitch,
            y: resolveTooltipNotchY(frame),
          }}
          boxWidth={contentWidth}
        >
          {selectedSteps.map((step) => {
            const role = layout.placements[steps.indexOf(step)]?.role ?? 'start';
            const { text, unit } = readWaterfallStepFigure(step, variant, currency);
            return (
              <TooltipSeriesRow
                key={step.id}
                label={step.tooltipLabel}
                colorVar={WATERFALL_ROLE_COLORS[role]}
                text={text}
                unit={unit}
              />
            );
          })}
        </ChartTooltip>
      )}
      {tickWidths.measurer}
      {boldWidths.measurer}
      {glyphs.measurer}
    </View>
  );
}
