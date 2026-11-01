import { useId, useMemo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { ClipPath, Defs, G, Line, Path, Rect } from 'react-native-svg';

import type {
  ChartColumn,
  StatementChartSeries,
} from '../../../../../procharts/features/financials/types.ts';
import { listDiagonalStripes } from '../../lib/chart-hatch';
import { findChartSlot, resolveBandSpan, resolveTooltipNotchY } from '../../lib/chart-slots';
import { FIN_COLORS, resolveFinancialsColor } from '../../lib/financials-colors';
import {
  AXIS_GAP,
  buildBarPath,
  buildBoundedValueScale,
  CENTRED_LABEL_FRAME,
  describePeriodRange,
  formatCompactFigure,
  formatScaleTick,
  LARGE_FRAME,
  layoutBarSlots,
  NO_VALUE,
  PERIODS_PER_PAGE,
  resolveBarSlotOptions,
  resolveFirstSlot,
  resolveForecastZone,
  resolvePageWindow,
  roundCoordinate,
  valueToY,
  wrapPeriodLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines } from './chart-grid';
import { PagedChartFooter } from './chart-pager';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import {
  CHART_COLORS,
  CHART_FONTS,
  FORECAST_CHIP,
  FORECAST_HATCH,
} from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartColumnGap, useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

/** The large chart's frame (Statements, Statistics, Earnings): 162 tall with one label line. */
const FRAME = LARGE_FRAME;

/** The box the FORECAST chip centres in, so it centres on the zone without being measured. */
const CHIP_CENTRING_BOX = 200;

/** A statement figure: "455.71 M", "0.69". */
const formatStatementFigure = (value: number): string =>
  formatCompactFigure(value, { fixedSmallFigures: true });

export interface GroupedBarChartProps {
  /** The accessible name before the page's period range: "Income statement, annual". */
  title: string;
  /** Oldest → newest; each series' values are aligned to it. */
  columns: readonly ChartColumn[];
  /** The bars of a column, in order; a bar fills `barColorVar ?? colorVar`, its chip `colorVar`. */
  series: readonly StatementChartSeries[];
  /** ISO 4217, the unit after each tooltip figure unless `unit` says otherwise. */
  currency: string;
  /** 0 is the newest page. */
  pageFromNewest: number;
  onPageChange: (pageFromNewest: number) => void;
  /** Default `formatCompactFigure(value, { fixedSmallFigures: true })`. */
  formatValue?: (value: number) => string;
  /** Default: `currency`. `null` prints no unit (Statistics). */
  unit?: string | null;
  /** Index into `columns` of the first forecast period: the hatch and FORECAST chip from it. */
  forecastFromIndex?: number | null;
  /** The selected column's tooltip rows (index into `columns`), in place of the series rows. */
  renderTooltip?: (columnIndex: number) => ReactNode;
  /** The y labels centred on their rules (Earnings); Statements and Statistics sit 1 under. */
  centreAxisLabels?: boolean;
  testID?: string;
}

/** A selected column, by its index into `columns`, on the page and data it was selected on. */
interface GroupedBarSelection {
  key: string;
  columnIndex: number;
}

/**
 * The paged grouped bar chart (the web's `GroupedBarChart`, design/gallery/components/
 * native-financials.html `statements`): seven period slots a page from the newest, the plot the
 * content width less the y label column (its widest label, measured) and the 16 gap, the bars in
 * TradingView's column gap, the y labels right-aligned to the chart's right edge. The value axis
 * reads every column, so paging never moves it. A period label on a column under 50px wraps at its
 * space and the chart grows 17 (D4). The Earnings options add the forecast hatch and chip and the
 * tooltip rows. A tap on a column selects it: the band and the tooltip (DESIGN.md Selection and
 * tooltips). Under the plot, the pagers and the legend.
 */
export function GroupedBarChart({
  title,
  columns,
  series,
  currency,
  pageFromNewest,
  onPageChange,
  formatValue = formatStatementFigure,
  unit,
  forecastFromIndex = null,
  renderTooltip,
  centreAxisLabels = false,
  testID,
}: GroupedBarChartProps): React.JSX.Element {
  const chartId = useId();
  const clipId = `forecast${chartId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const boxWidth = useChartContentWidth();
  const columnGap = useChartColumnGap('stock');
  const tooltipUnit = unit === undefined ? currency : unit;

  const pageWindow = resolvePageWindow(columns.length, pageFromNewest);
  const { start: pageStart, end: pageEnd } = pageWindow;
  const visibleColumns = useMemo(() => columns.slice(pageStart, pageEnd), [columns, pageStart, pageEnd]);
  const firstSlot = resolveFirstSlot(pageWindow);
  const scale = useMemo(() => buildBoundedValueScale(series.flatMap((entry) => entry.values)), [series]);
  const hasValues = series.some((entry) =>
    entry.values.some((value) => value !== null && Number.isFinite(value)),
  );
  const tickLabels = useMemo(() => scale.ticks.map((tick) => formatScaleTick(tick)), [scale]);
  const { widths, measurer } = useTextWidths(hasValues ? tickLabels : [], CHART_FONTS.large);
  const axisWidth =
    widths === null ? null : Math.max(0, ...tickLabels.map((label) => widths.get(label) ?? 0));
  const isLaidOut = !hasValues || axisWidth !== null;

  const plotWidth = hasValues ? Math.max(boxWidth - AXIS_GAP - (axisWidth ?? 0), 0) : boxWidth;
  const pitch = plotWidth / PERIODS_PER_PAGE;
  const labelLines = useMemo(
    () => visibleColumns.map((column) => wrapPeriodLabel(column.label, pitch)),
    [visibleColumns, pitch],
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = FRAME.height + (isLaidOut ? lineCount - 1 : 0) * FRAME.xLabelLeading;

  const periodRange = describePeriodRange(visibleColumns);
  const accessibilityLabel = periodRange ? `${title}, ${periodRange}` : title;
  const pageKey = `${title}|${columns.map((column) => column.id).join(',')}|${pageWindow.page}`;

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    // Bars of both signs start on the zero value row, as TradingView's.
    const zeroY = valueToY(FRAME, scale, 0);
    const barSlots = layoutBarSlots(pitch, series.length, resolveBarSlotOptions(columnGap));
    return (
      <>
        <ChartGridLines frame={FRAME} x1={0} x2={plotWidth} baselineIndex={null} />
        {hasValues
          ? visibleColumns.flatMap((column, offset) => {
              const columnLeft = (firstSlot + offset) * pitch;
              const columnIndex = pageStart + offset;
              return series.map((entry, seriesIndex) => {
                const value = entry.values[columnIndex];
                const slot = barSlots[seriesIndex];
                if (value === null || value === undefined || !slot) return null;
                return (
                  <Path
                    key={`${column.id}:${entry.rowId}`}
                    d={buildBarPath(
                      columnLeft + slot.x,
                      slot.width,
                      zeroY,
                      valueToY(FRAME, scale, value),
                      { isZeroAtTop: scale.zeroIndex === 0 },
                    )}
                    fill={resolveFinancialsColor(entry.barColorVar ?? entry.colorVar)}
                  />
                );
              });
            })
          : null}
      </>
    );
  }, [isLaidOut, scale, pitch, series, columnGap, plotWidth, hasValues, visibleColumns, firstSlot, pageStart]);

  const forecastZone =
    isLaidOut && hasValues ? resolveForecastZone({ pageWindow, forecastFromIndex, firstSlot, pitch }) : null;
  const hatch = useMemo(() => {
    if (forecastZone === null) return null;
    const zone = {
      x: roundCoordinate(forecastZone.left),
      y: FORECAST_HATCH.top,
      width: roundCoordinate(forecastZone.width),
      height: FORECAST_HATCH.height,
    };
    const stripes = listDiagonalStripes(zone, {
      period: FORECAST_HATCH.period,
      phase: 0.5,
      origin: { x: zone.x + zone.width, y: zone.y + zone.height },
    });
    return (
      <>
        <Defs>
          <ClipPath id={clipId}>
            <Rect x={zone.x} y={zone.y} width={zone.width} height={zone.height} />
          </ClipPath>
        </Defs>
        <G clipPath={`url(#${clipId})`}>
          {stripes.map((stripe, index) => (
            <Line
              key={index}
              x1={stripe.x1}
              y1={stripe.y1}
              x2={stripe.x2}
              y2={stripe.y2}
              stroke={FIN_COLORS.fill}
              strokeWidth={FORECAST_HATCH.stripe}
            />
          ))}
        </G>
      </>
    );
    // The zone's numbers are its identity.
  }, [forecastZone?.left, forecastZone?.width, clipId]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          {hasValues ? (
            <ChartValueLabels
              frame={centreAxisLabels ? CENTRED_LABEL_FRAME : FRAME}
              labels={tickLabels}
              edgeX={boxWidth}
              anchor="right"
              boldIndex={null}
              font={CHART_FONTS.large}
            />
          ) : null}
          <ChartCategoryLabels
            frame={FRAME}
            font={CHART_FONTS.large}
            columns={visibleColumns.map((column, offset) => ({
              id: column.id,
              lines: labelLines[offset] ?? [column.label],
              centreX: (firstSlot + offset + 0.5) * pitch,
            }))}
          />
        </>
      ) : null,
    [isLaidOut, hasValues, centreAxisLabels, tickLabels, boxWidth, pitch, visibleColumns, labelLines, firstSlot],
  );

  const [selection, setSelection] = useChartSelection<GroupedBarSelection>(chartId);
  const selectedIndex =
    selection !== null &&
    selection.key === pageKey &&
    selection.columnIndex >= pageStart &&
    selection.columnIndex < pageEnd
      ? selection.columnIndex
      : null;
  const selectedSlot = selectedIndex === null ? null : firstSlot + selectedIndex - pageStart;

  const handlePress = (x: number): void => {
    const slot = findChartSlot(x, { pitch, firstSlot, slotCount: PERIODS_PER_PAGE, plotWidth });
    const columnIndex = slot === null ? null : pageStart + slot - firstSlot;
    setSelection(
      columnIndex === null || columnIndex === selectedIndex ? null : { key: pageKey, columnIndex },
    );
  };

  const handlePageChange = (page: number): void => {
    setSelection(null);
    onPageChange(page);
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
          {hatch}
          {selectedSlot === null ? null : (
            <Rect
              x={roundCoordinate(selectedSlot * pitch)}
              y={band.top}
              width={roundCoordinate(pitch)}
              height={band.height}
              fill={CHART_COLORS.band}
            />
          )}
          {marks}
        </Svg>
        {overlays}
        {forecastZone === null ? null : (
          <View
            pointerEvents="none"
            style={[styles.chipBox, { left: roundCoordinate(forecastZone.chipLeft - CHIP_CENTRING_BOX / 2) }]}
          >
            <View style={styles.chip}>
              <Text allowFontScaling={false} style={styles.chipLabel}>Forecast</Text>
            </View>
          </View>
        )}
        {isLaidOut ? (
          <ChartPressLayer
            left={0}
            top={0}
            width={plotWidth}
            height={height}
            onPress={handlePress}
          />
        ) : null}
        {selectedIndex === null || selectedSlot === null ? null : (
          <ChartTooltip
            key={selectedIndex}
            testID="chart-tooltip"
            anchor={{ x: (selectedSlot + 0.5) * pitch, y: resolveTooltipNotchY(FRAME) }}
            boxWidth={boxWidth}
          >
            {renderTooltip
              ? renderTooltip(selectedIndex)
              : series.map((entry) => {
                  const value = entry.values[selectedIndex] ?? null;
                  return (
                    <TooltipSeriesRow
                      key={entry.rowId}
                      label={entry.label}
                      colorVar={entry.colorVar}
                      text={value === null ? NO_VALUE : formatValue(value)}
                      unit={value === null ? null : tooltipUnit}
                    />
                  );
                })}
          </ChartTooltip>
        )}
        {measurer}
      </View>
      <PagedChartFooter
        pageWindow={pageWindow}
        onPageChange={handlePageChange}
        legend={series.map((entry) => ({
          id: entry.rowId,
          label: entry.label,
          colorVar: entry.colorVar,
        }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  chipBox: {
    position: 'absolute',
    top: FORECAST_CHIP.top,
    width: CHIP_CENTRING_BOX,
    alignItems: 'center',
    zIndex: 1,
  },
  chip: {
    height: FORECAST_CHIP.height,
    paddingHorizontal: FORECAST_CHIP.paddingX,
    borderRadius: FORECAST_CHIP.radius,
    backgroundColor: FIN_COLORS.bg,
    justifyContent: 'center',
    shadowColor: FIN_COLORS.ruleStrong,
    shadowOpacity: 1,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  chipLabel: {
    color: FIN_COLORS.ink,
    fontSize: FORECAST_CHIP.fontSize,
    fontWeight: FORECAST_CHIP.fontWeight,
    letterSpacing: FORECAST_CHIP.letterSpacing,
    lineHeight: FORECAST_CHIP.height,
    textTransform: 'uppercase',
  },
});
