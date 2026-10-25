import { useId, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';

import type { DotPlotPointInput } from '../../../../../procharts/features/financials/types.ts';
import { findChartSlot, resolveBandSpan, resolveTooltipNotchY } from '../../lib/chart-slots';
import { FIN_COLORS, resolveFinancialsColor } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import {
  buildBoundedValueScale,
  CARD_FRAME,
  describeDotPlotFigures,
  DOT_PLOT_DOT_RADIUS,
  DOT_PLOT_LEGEND_ITEMS,
  DOT_PLOT_RING_RADIUS,
  formatScaleTick,
  labelChartWithFigures,
  resolvePlotSpan,
  roundCoordinate,
  valueToY,
  wrapPeriodLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines } from './chart-grid';
import { ChartLegend } from './chart-legend';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_COLORS, CHART_FONTS } from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip, TooltipEarningsList } from './chart-tooltip';
import { useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

export interface DotPlotChartProps {
  /** The accessible name's start: "Earnings, quarterly, actual against estimate". */
  title: string;
  points: readonly DotPlotPointInput[];
  /** The unit after each tooltip figure ("USD"). */
  unit: string | null;
  testID?: string;
}

/** A selected column, by the points it was selected on. */
interface DotPlotSelection {
  key: string;
  index: number;
}

const FRAME = CARD_FRAME;
const BEAT_COLOR = resolveFinancialsColor('--viz-beat');
const MISS_COLOR = resolveFinancialsColor('--viz-miss');

const isFiniteValue = (value: number | null): value is number =>
  value !== null && Number.isFinite(value);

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

/** Whether a point's tooltip has a line to print. */
const hasTooltipLines = (tooltip: DotPlotPointInput['tooltip']): boolean =>
  [tooltip.dateText, tooltip.actualText, tooltip.estimateText, tooltip.surpriseText].some(
    (text) => text !== null,
  );

/**
 * The earnings dot plot (the web's `DotPlotChart`; financials-charts.html § dot plot) on the card
 * frame: per period a hollow 16px estimate ring (r 7.5, 1px muted ink, nothing inside) and, once
 * reported, the actual as a 16px dot over it, in the beat colour when it reaches the estimate and
 * the miss colour otherwise. The right axis is TradingView's over every actual and estimate, zero
 * the ink baseline with a bold label. Period labels on a column under 50px wrap at their space
 * (D4). A tap on a column selects it: the band and, when the period has a line to print, the
 * Date / Actual / Estimate / Surprise list. The chips sit 8 under the labels; the accessible name
 * carries the same lines for every period.
 */
export function DotPlotChart({
  title,
  points,
  unit,
  testID,
}: DotPlotChartProps): React.JSX.Element {
  const chartId = useId();
  const boxWidth = useChartContentWidth();

  const axis = useMemo(() => {
    const values = points.flatMap((point) => [point.actual, point.estimate]);
    const hasValues = values.some(isFiniteValue);
    const scale = buildBoundedValueScale(values);
    return {
      hasValues,
      scale,
      labels: hasValues ? scale.ticks.map((tick) => formatScaleTick(tick)) : [],
    };
  }, [points]);
  const { hasValues, scale, labels: tickLabels } = axis;
  const boldLabel = hasValues ? (tickLabels[scale.zeroIndex] ?? null) : null;
  const tickWidths = useTextWidths(tickLabels, CHART_FONTS.card);
  const boldWidths = useTextWidths(boldLabel === null ? [] : [boldLabel], CHART_FONTS.cardZero);
  const axisWidth = hasValues
    ? readAxisWidth(tickLabels, tickWidths.widths, scale.zeroIndex, boldWidths.widths)
    : 0;
  const isLaidOut = axisWidth !== null;

  const plot = resolvePlotSpan(boxWidth, null, hasValues ? (axisWidth ?? 0) : null);
  const pitch = points.length > 0 ? plot.width / points.length : 0;
  const labelLines = useMemo(
    () => points.map((point) => wrapPeriodLabel(point.label, pitch)),
    [points, pitch],
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = FRAME.height + (isLaidOut ? lineCount - 1 : 0) * FRAME.xLabelLeading;

  const accessibilityLabel = labelChartWithFigures(title, describeDotPlotFigures(points, unit));
  const dataKey = `${title}|${points.map((point) => point.id).join(',')}`;

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    /** The centre of column `index`. */
    const columnCenter = (index: number): number =>
      roundCoordinate(plot.left + (index + 0.5) * pitch);
    const toY = (value: number): number => roundCoordinate(valueToY(FRAME, scale, value));
    return (
      <>
        <ChartGridLines
          frame={FRAME}
          x1={plot.left}
          x2={plot.left + plot.width}
          baselineIndex={hasValues ? scale.zeroIndex : null}
        />
        {points.map((point, index) =>
          isFiniteValue(point.estimate) ? (
            <Circle
              key={point.id}
              cx={columnCenter(index)}
              cy={toY(point.estimate)}
              r={DOT_PLOT_RING_RADIUS}
              fill="none"
              stroke={FIN_COLORS.inkMuted}
              strokeWidth={1}
            />
          ) : null,
        )}
        {points.map((point, index) => {
          const { actual, estimate } = point;
          if (!point.isReported || !isFiniteValue(actual)) return null;
          const isMiss = estimate !== null && actual < estimate;
          return (
            <Circle
              key={point.id}
              cx={columnCenter(index)}
              cy={toY(actual)}
              r={DOT_PLOT_DOT_RADIUS}
              fill={isMiss ? MISS_COLOR : BEAT_COLOR}
            />
          );
        })}
      </>
    );
  }, [isLaidOut, plot.left, plot.width, pitch, scale, hasValues, points]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          {hasValues ? (
            <ChartValueLabels
              frame={FRAME}
              labels={tickLabels}
              edgeX={boxWidth}
              anchor="right"
              boldIndex={scale.zeroIndex}
              font={CHART_FONTS.card}
            />
          ) : null}
          <ChartCategoryLabels
            frame={FRAME}
            font={CHART_FONTS.card}
            columns={points.map((point, index) => ({
              id: point.id,
              lines: labelLines[index] ?? [point.label],
              centreX: plot.left + (index + 0.5) * pitch,
            }))}
          />
        </>
      ) : null,
    [isLaidOut, hasValues, tickLabels, boxWidth, scale, points, labelLines, plot.left, pitch],
  );

  const [selection, setSelection] = useChartSelection<DotPlotSelection>(chartId);
  const selectedIndex =
    selection !== null && selection.key === dataKey && selection.index < points.length
      ? selection.index
      : null;
  const selectedTooltip = selectedIndex === null ? null : (points[selectedIndex]?.tooltip ?? null);

  const handlePress = (x: number): void => {
    const index = findChartSlot(x, {
      pitch,
      firstSlot: 0,
      slotCount: points.length,
      plotWidth: plot.width,
    });
    setSelection(index === null || index === selectedIndex ? null : { key: dataKey, index });
  };

  const band = resolveBandSpan(FRAME);
  return (
    <View testID={testID}>
      <View
        accessible={true}
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
        style={{ width: boxWidth, height }}
      >
        <Svg width={boxWidth} height={height}>
          {selectedIndex === null ? null : (
            <Rect
              x={roundCoordinate(plot.left + selectedIndex * pitch)}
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
        {selectedIndex === null ||
        selectedTooltip === null ||
        !hasTooltipLines(selectedTooltip) ? null : (
          <ChartTooltip
            key={selectedIndex}
            testID="chart-tooltip"
            variant="list"
            anchor={{
              x: plot.left + (selectedIndex + 0.5) * pitch,
              y: resolveTooltipNotchY(FRAME),
            }}
            boxWidth={boxWidth}
          >
            <TooltipEarningsList tooltip={selectedTooltip} unit={unit} />
          </ChartTooltip>
        )}
        {tickWidths.measurer}
        {boldWidths.measurer}
      </View>
      <View style={styles.legend}>
        <ChartLegend items={DOT_PLOT_LEGEND_ITEMS} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { paddingTop: finLayout.chartLegendTop },
});
