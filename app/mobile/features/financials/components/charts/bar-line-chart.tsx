import { Fragment, useId, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import type {
  CardChartSeries,
  ChartColumn,
} from '../../../../../procharts/features/financials/types.ts';
import { findChartSlot, resolveBandSpan, resolveTooltipNotchY } from '../../lib/chart-slots';
import { FIN_COLORS, resolveFinancialsColor } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import {
  buildBarPath,
  buildBoundedSpanScale,
  buildBoundedValueScale,
  buildLinePath,
  CARD_FRAME,
  CARD_POINT_RADIUS,
  CENTRED_LABEL_FRAME,
  describeBarLineFigures,
  describePeriodRange,
  formatPercentTicks,
  formatScaleTick,
  labelChartWithFigures,
  LARGE_POINT_RADIUS,
  layoutBarSlots,
  PERIODS_PER_PAGE,
  readSeriesFigure,
  resolveAxisValueKind,
  resolveBarSlotOptions,
  resolveFirstSlot,
  resolvePageWindow,
  resolvePlotSpan,
  roundCoordinate,
  spanValueToY,
  valueToY,
  wrapPeriodLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines } from './chart-grid';
import { ChartLegend } from './chart-legend';
import { PagedChartFooter } from './chart-pager';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_COLORS, CHART_FONTS, type ChartFont } from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartColumnGap, useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

export interface BarLineChartProps {
  /** The accessible name's start: "Performance, annual". */
  title: string;
  columns: readonly ChartColumn[];
  series: readonly CardChartSeries[];
  /** The unit after money and per-share tooltip figures ("USD"). */
  currency: string | null;
  /** Category columns (Financial position): proportional labels, never wrapped, abutting bars. */
  hasCategoryColumns?: boolean;
  /**
   * `card` (default): every column on the card frame. `large` (the Dividends tab): the large frame
   * paged seven periods from the newest, with the pagers.
   */
  variant?: 'card' | 'large';
  /** `large` only: 0 is the newest page. */
  pageFromNewest?: number;
  /** `large` only. */
  onPageChange?: (pageFromNewest: number) => void;
  testID?: string;
}

/** A selected column, by its offset on the page and data it was selected on. */
interface BarLineSelection {
  key: string;
  offset: number;
}

const isFiniteValue = (value: number | null): boolean => value !== null && Number.isFinite(value);

/** The widest label as drawn, the bold one in its bold font. */
const readAxisWidth = (
  labels: readonly string[],
  widths: ReadonlyMap<string, number> | null,
  boldIndex: number | null,
  boldWidths: ReadonlyMap<string, number> | null,
): number | null => {
  if (widths === null || (boldIndex !== null && boldWidths === null)) return null;
  return Math.max(
    0,
    ...labels.map((label, index) =>
      (index === boldIndex ? boldWidths?.get(label) : widths.get(label)) ?? 0,
    ),
  );
};

/**
 * The bar/line chart (the web's `BarLineChart`): Debt level and coverage, Financial position,
 * Valuation ratios, Performance and Dividend history on the Overview cards, and the Dividends
 * tab's large chart. `value` series share the right, zero-based axis and the bars stand on its zero
 * grid row; `percent` series read the left span axis, its labels right-aligned to its measured
 * width. Both axes read every column, so paging never moves them. Lines break at a missing value
 * and carry hollow points. A card draws every column, the zero rule as the ink baseline with a bold
 * label, and names every figure in its accessible name; the large chart pages seven periods and
 * names the page's range. Period labels on a column under 50px wrap at their space (D4). A tap on a
 * column selects it: the band and the tooltip (DESIGN.md Selection and tooltips).
 */
export function BarLineChart({
  title,
  columns,
  series,
  currency,
  hasCategoryColumns = false,
  variant = 'card',
  pageFromNewest = 0,
  onPageChange,
  testID,
}: BarLineChartProps): React.JSX.Element {
  const chartId = useId();
  const isLarge = variant === 'large';
  const frame = isLarge ? CENTRED_LABEL_FRAME : CARD_FRAME;
  const font: ChartFont = isLarge ? CHART_FONTS.large : CHART_FONTS.card;
  const boxWidth = useChartContentWidth();
  const columnGap = useChartColumnGap('stock');

  const pageWindow = isLarge ? resolvePageWindow(columns.length, pageFromNewest) : null;
  const pageStart = pageWindow?.start ?? 0;
  const pageEnd = pageWindow?.end ?? columns.length;
  const firstSlot = pageWindow ? resolveFirstSlot(pageWindow) : 0;
  const slotCount = pageWindow ? PERIODS_PER_PAGE : columns.length;
  const visibleColumns = useMemo(() => columns.slice(pageStart, pageEnd), [columns, pageStart, pageEnd]);
  const visibleSeries = useMemo(
    () =>
      isLarge
        ? series.map((entry) => ({ ...entry, values: entry.values.slice(pageStart, pageEnd) }))
        : series,
    [isLarge, series, pageStart, pageEnd],
  );

  // The axes read every column: a card draws them all, and the large chart's hold across pages.
  const axes = useMemo(() => {
    const valueValues = series.flatMap((entry) => (entry.axis === 'value' ? entry.values : []));
    const percentValues = series.flatMap((entry) => (entry.axis === 'percent' ? entry.values : []));
    const hasValueAxis = valueValues.some(isFiniteValue);
    const hasPercentAxis = percentValues.some(isFiniteValue);
    const valueScale = buildBoundedValueScale(valueValues);
    const percentScale = buildBoundedSpanScale(percentValues);
    const valueKind = resolveAxisValueKind(
      series.find((entry) => entry.axis === 'value')?.valueKind,
    );
    return {
      hasValueAxis,
      hasPercentAxis,
      valueScale,
      percentScale,
      valueLabels: hasValueAxis
        ? valueScale.ticks.map((tick) => formatScaleTick(tick, valueKind, valueScale.step))
        : [],
      percentLabels: hasPercentAxis ? formatPercentTicks(percentScale.ticks) : [],
    };
  }, [series]);
  const { hasValueAxis, hasPercentAxis, valueScale, percentScale, valueLabels, percentLabels } = axes;
  const boldIndex = hasValueAxis && !isLarge ? valueScale.zeroIndex : null;
  const boldLabel = boldIndex === null ? null : (valueLabels[boldIndex] ?? null);

  const valueWidths = useTextWidths(valueLabels, font);
  const boldWidths = useTextWidths(boldLabel === null ? [] : [boldLabel], CHART_FONTS.cardZero);
  const percentWidths = useTextWidths(percentLabels, font);
  const valueAxisWidth = hasValueAxis
    ? readAxisWidth(valueLabels, valueWidths.widths, boldIndex, boldWidths.widths)
    : 0;
  const percentAxisWidth = hasPercentAxis
    ? readAxisWidth(percentLabels, percentWidths.widths, null, null)
    : 0;
  const isLaidOut = valueAxisWidth !== null && percentAxisWidth !== null;

  const plot = resolvePlotSpan(
    boxWidth,
    hasPercentAxis ? (percentAxisWidth ?? 0) : null,
    hasValueAxis ? (valueAxisWidth ?? 0) : null,
  );
  const pitch = slotCount > 0 ? plot.width / slotCount : 0;
  const labelLines = useMemo(
    () =>
      visibleColumns.map((column) =>
        hasCategoryColumns ? [column.label] : wrapPeriodLabel(column.label, pitch),
      ),
    [visibleColumns, hasCategoryColumns, pitch],
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = frame.height + (isLaidOut ? lineCount - 1 : 0) * frame.xLabelLeading;

  const periodRange = isLarge ? describePeriodRange(visibleColumns) : null;
  const accessibilityLabel = isLarge
    ? periodRange
      ? `${title}, ${periodRange}`
      : title
    : labelChartWithFigures(title, describeBarLineFigures(columns, series, currency));
  const pageKey = `${title}|${columns.map((column) => column.id).join(',')}|${pageWindow?.page ?? 0}`;

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    /** The centre of the visible column at `offset`. */
    const columnCenter = (offset: number): number => plot.left + (firstSlot + offset + 0.5) * pitch;
    // Bars of both signs start on the zero value row, as TradingView's.
    const zeroY = valueToY(frame, valueScale, 0);
    const readY = (entry: CardChartSeries, value: number): number =>
      entry.axis === 'percent'
        ? spanValueToY(frame, percentScale, value)
        : valueToY(frame, valueScale, value);
    const barSeries = visibleSeries.filter((entry) => entry.axis === 'value' && entry.mark === 'bar');
    const lineSeries = visibleSeries.filter((entry) => entry.mark === 'line');
    // Category columns (Financial position) abut at every width, as TradingView's do.
    const barSlots = layoutBarSlots(pitch, barSeries.length, {
      ...resolveBarSlotOptions(columnGap),
      isAbutting: hasCategoryColumns,
    });
    const pointRadius = isLarge ? LARGE_POINT_RADIUS : CARD_POINT_RADIUS;
    return (
      <>
        <ChartGridLines
          frame={frame}
          x1={plot.left}
          x2={plot.left + plot.width}
          baselineIndex={boldIndex}
        />
        {hasValueAxis
          ? visibleColumns.flatMap((column, offset) =>
              barSeries.map((entry, seriesIndex) => {
                const value = entry.values[offset];
                const slot = barSlots[seriesIndex];
                if (value === null || value === undefined || !slot) return null;
                return (
                  <Path
                    key={`${column.id}:${entry.id}`}
                    d={buildBarPath(
                      plot.left + (firstSlot + offset) * pitch + slot.x,
                      slot.width,
                      zeroY,
                      valueToY(frame, valueScale, value),
                      { isZeroAtTop: valueScale.zeroIndex === 0 },
                    )}
                    fill={resolveFinancialsColor(entry.colorVar)}
                  />
                );
              }),
            )
          : null}
        {lineSeries.map((entry) => {
          const color = resolveFinancialsColor(entry.colorVar);
          const points = entry.values.map((value, offset) =>
            value === null || !Number.isFinite(value)
              ? null
              : { x: columnCenter(offset), y: readY(entry, value) },
          );
          const path = buildLinePath(points);
          return (
            <Fragment key={entry.id}>
              {path ? (
                <Path
                  d={path}
                  fill="none"
                  stroke={color}
                  strokeWidth={isLarge ? 3 : 2}
                  strokeLinejoin="round"
                />
              ) : null}
              {points.map((point, offset) =>
                point ? (
                  <Circle
                    key={visibleColumns[offset]?.id ?? offset}
                    cx={roundCoordinate(point.x)}
                    cy={roundCoordinate(point.y)}
                    r={pointRadius}
                    fill={FIN_COLORS.bg}
                    stroke={color}
                    strokeWidth={isLarge ? 3 : 1.5}
                  />
                ) : null,
              )}
            </Fragment>
          );
        })}
      </>
    );
  }, [isLaidOut, plot.left, plot.width, firstSlot, pitch, frame, valueScale, percentScale, visibleSeries, columnGap, hasCategoryColumns, isLarge, boldIndex, hasValueAxis, visibleColumns]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          {hasValueAxis ? (
            <ChartValueLabels
              frame={frame}
              labels={valueLabels}
              edgeX={boxWidth}
              anchor="right"
              boldIndex={boldIndex}
              font={font}
            />
          ) : null}
          {hasPercentAxis ? (
            <ChartValueLabels
              frame={frame}
              labels={percentLabels}
              edgeX={percentAxisWidth ?? 0}
              anchor="right"
              boldIndex={null}
              font={font}
            />
          ) : null}
          <ChartCategoryLabels
            frame={frame}
            font={hasCategoryColumns ? CHART_FONTS.category : font}
            columns={visibleColumns.map((column, offset) => ({
              id: column.id,
              lines: labelLines[offset] ?? [column.label],
              centreX: plot.left + (firstSlot + offset + 0.5) * pitch,
            }))}
          />
        </>
      ) : null,
    [isLaidOut, hasValueAxis, hasPercentAxis, frame, valueLabels, percentLabels, boxWidth, boldIndex, font, percentAxisWidth, hasCategoryColumns, pitch, visibleColumns, labelLines, plot.left, firstSlot],
  );

  const [selection, setSelection] = useChartSelection<BarLineSelection>(chartId);
  const selectedOffset =
    selection !== null && selection.key === pageKey && selection.offset < visibleColumns.length
      ? selection.offset
      : null;
  const selectedSlot = selectedOffset === null ? null : firstSlot + selectedOffset;

  const handlePress = (x: number): void => {
    const slot = findChartSlot(x, { pitch, firstSlot, slotCount, plotWidth: plot.width });
    const offset = slot === null ? null : slot - firstSlot;
    setSelection(offset === null || offset === selectedOffset ? null : { key: pageKey, offset });
  };

  const handlePageChange = (page: number): void => {
    setSelection(null);
    onPageChange?.(page);
  };

  const band = resolveBandSpan(frame);
  const legend = series.map((entry) => ({
    id: entry.id,
    label: entry.legendLabel,
    colorVar: entry.colorVar,
  }));
  return (
    <View testID={testID}>
      <View
        accessible={true}
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
        style={{ width: boxWidth, height }}
      >
        <Svg width={boxWidth} height={height}>
          {selectedSlot === null ? null : (
            <Rect
              x={roundCoordinate(plot.left + selectedSlot * pitch)}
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
        {selectedOffset === null || selectedSlot === null ? null : (
          <ChartTooltip
            key={selectedOffset}
            testID="chart-tooltip"
            anchor={{
              x: plot.left + (selectedSlot + 0.5) * pitch,
              y: resolveTooltipNotchY(frame),
            }}
            boxWidth={boxWidth}
          >
            {visibleSeries.map((entry) => {
              const { text, unit } = readSeriesFigure(entry, selectedOffset, currency);
              return (
                <TooltipSeriesRow
                  key={entry.id}
                  label={entry.tooltipLabel}
                  colorVar={entry.colorVar}
                  text={text}
                  unit={unit}
                />
              );
            })}
          </ChartTooltip>
        )}
        {valueWidths.measurer}
        {boldWidths.measurer}
        {percentWidths.measurer}
      </View>
      {isLarge ? (
        <PagedChartFooter pageWindow={pageWindow} onPageChange={handlePageChange} legend={legend} />
      ) : (
        <View style={styles.cardLegend}>
          <ChartLegend items={legend} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cardLegend: { paddingTop: finLayout.chartLegendTop },
});
