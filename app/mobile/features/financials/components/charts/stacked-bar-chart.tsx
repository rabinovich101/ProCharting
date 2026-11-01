import { Fragment, useId, useMemo } from 'react';
import { View } from 'react-native';
import Svg, { ClipPath, Defs, G, Rect } from 'react-native-svg';

import type {
  ChartColumn,
  StatementChartSeries,
} from '../../../../../procharts/features/financials/types.ts';
import { findChartSlot, resolveBandSpan, resolveTooltipNotchY } from '../../lib/chart-slots';
import { resolveFinancialsColor } from '../../lib/financials-colors';
import {
  AXIS_GAP,
  buildBoundedValueScale,
  CENTRED_LABEL_FRAME,
  describeStackedPeriodRange,
  formatCompactFigure,
  formatScaleTick,
  LARGE_FRAME,
  layoutStackedBar,
  layoutStackSegments,
  listPositiveStackTotals,
  resolveChartWindow,
  roundCoordinate,
  STACKED_BAR_RADIUS,
  wrapPeriodLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines } from './chart-grid';
import { PagedChartFooter } from './chart-pager';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_COLORS, CHART_FONTS } from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartColumnGap, useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

/** The large chart's frame: 162 tall with one label line. */
const FRAME = LARGE_FRAME;

export interface StackedBarChartProps {
  /** The block title the accessible name starts with: "By source". */
  title: string;
  /** Oldest → newest; each series' values are aligned to it. */
  columns: readonly ChartColumn[];
  /** Series 1 first: it stacks at the bottom. Values are `null` where nothing is charted. */
  series: readonly StatementChartSeries[];
  /** ISO 4217, the unit after each tooltip figure. */
  currency: string;
  /** 0 is the newest page. */
  pageFromNewest: number;
  onPageChange: (pageFromNewest: number) => void;
  testID?: string;
}

/** A selected column, by its index into `columns`, on the page and data it was selected on. */
interface StackedBarSelection {
  key: string;
  columnIndex: number;
}

/**
 * The paged stacked bar chart of a Segments block (the web's `StackedBarChart`, design/gallery/
 * components/native-financials.html `segments`): one bar per fiscal year, clamp(3, pitch − gap,
 * 116) wide and centred in TradingView's column gap, stacking the year's values above zero
 * bottom-up in series order, square, inside one outline clipped to a 2px top radius. The plot is
 * the content width less the y label column (its widest label, measured) and the 16 gap; the y
 * labels sit on the frame's label rows (`readLabelRow`), right-aligned to the chart's right edge.
 * The axis spans the largest positive column total of every year held, so paging never moves it.
 * More than seven years page seven at a time under the pagers; seven or fewer have no pagers and
 * the years divide the plot.
 * A tap on a column selects it: the band, and the tooltip of every series with a value (DESIGN.md
 * Selection and tooltips). Under the plot, the pagers and the legend.
 */
export function StackedBarChart({
  title,
  columns,
  series,
  currency,
  pageFromNewest,
  onPageChange,
  testID,
}: StackedBarChartProps): React.JSX.Element {
  const chartId = useId();
  const clipIdBase = `stack${chartId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const boxWidth = useChartContentWidth();
  const columnGap = useChartColumnGap('stock');

  const { pageWindow, slotCount, isPaged } = resolveChartWindow(
    columns.length,
    pageFromNewest,
  );
  const { start: pageStart, end: pageEnd } = pageWindow;
  const visibleColumns = useMemo(() => columns.slice(pageStart, pageEnd), [columns, pageStart, pageEnd]);
  const scale = useMemo(
    () => buildBoundedValueScale(listPositiveStackTotals(series, columns.length)),
    [series, columns.length],
  );
  const tickLabels = useMemo(() => scale.ticks.map((tick) => formatScaleTick(tick)), [scale]);
  const { widths, measurer } = useTextWidths(tickLabels, CHART_FONTS.large);
  const axisWidth =
    widths === null ? null : Math.max(0, ...tickLabels.map((label) => widths.get(label) ?? 0));
  const isLaidOut = axisWidth !== null;

  const plotWidth = Math.max(boxWidth - AXIS_GAP - (axisWidth ?? 0), 0);
  const pitch = plotWidth / slotCount;
  const labelLines = useMemo(
    () => visibleColumns.map((column) => wrapPeriodLabel(column.label, pitch)),
    [visibleColumns, pitch],
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = FRAME.height + (isLaidOut ? lineCount - 1 : 0) * FRAME.xLabelLeading;

  const periodRange = describeStackedPeriodRange(visibleColumns);
  const accessibilityLabel = `${title} revenue, stacked by segment${periodRange ? `, ${periodRange}` : ''}`;
  const pageKey = `${title}|${columns.map((column) => column.id).join(',')}|${pageWindow.page}`;

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    const bar = layoutStackedBar(pitch, columnGap);
    const width = roundCoordinate(bar.width);
    return (
      <>
        <ChartGridLines frame={FRAME} x1={0} x2={plotWidth} baselineIndex={null} />
        {visibleColumns.map((column, slot) => {
          const columnIndex = pageStart + slot;
          const stack = layoutStackSegments(
            series.map((entry) => entry.values[columnIndex]),
            scale,
            FRAME,
          );
          if (stack.outline === null) return null;
          const x = roundCoordinate(slot * pitch + bar.x);
          const clipId = `${clipIdBase}c${columnIndex}`;
          return (
            <Fragment key={column.id}>
              <Defs>
                <ClipPath id={clipId}>
                  <Rect
                    x={x}
                    y={stack.outline.top}
                    width={width}
                    height={roundCoordinate(stack.outline.bottom - stack.outline.top)}
                    rx={STACKED_BAR_RADIUS}
                    ry={STACKED_BAR_RADIUS}
                  />
                </ClipPath>
              </Defs>
              <G clipPath={`url(#${clipId})`}>
                {stack.segments.map((segment) => {
                  const entry = series[segment.seriesIndex];
                  if (entry === undefined) {
                    throw new RangeError(`No series ${segment.seriesIndex}: a stack reads the chart's series`);
                  }
                  return (
                    <Rect
                      key={entry.rowId}
                      x={x}
                      y={segment.top}
                      width={width}
                      height={roundCoordinate(segment.bottom - segment.top)}
                      fill={resolveFinancialsColor(entry.colorVar)}
                    />
                  );
                })}
              </G>
            </Fragment>
          );
        })}
      </>
    );
  }, [isLaidOut, pitch, columnGap, plotWidth, visibleColumns, pageStart, series, scale, clipIdBase]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          <ChartValueLabels
            frame={CENTRED_LABEL_FRAME}
            labels={tickLabels}
            edgeX={boxWidth}
            anchor="right"
            boldIndex={null}
            font={CHART_FONTS.large}
          />
          <ChartCategoryLabels
            frame={FRAME}
            font={CHART_FONTS.large}
            columns={visibleColumns.map((column, slot) => ({
              id: column.id,
              lines: labelLines[slot] ?? [column.label],
              centreX: (slot + 0.5) * pitch,
            }))}
          />
        </>
      ) : null,
    [isLaidOut, tickLabels, boxWidth, visibleColumns, labelLines, pitch],
  );

  const [selection, setSelection] = useChartSelection<StackedBarSelection>(chartId);
  const selectedIndex =
    selection !== null &&
    selection.key === pageKey &&
    selection.columnIndex >= pageStart &&
    selection.columnIndex < pageEnd
      ? selection.columnIndex
      : null;
  const selectedSlot = selectedIndex === null ? null : selectedIndex - pageStart;
  // The selected year's rows: every series with a value, zero included, in series order.
  const tooltipRows =
    selectedIndex === null
      ? []
      : series.flatMap((entry) => {
          const value = entry.values[selectedIndex];
          return typeof value === 'number' ? [{ entry, value }] : [];
        });

  const handlePress = (x: number): void => {
    const slot = findChartSlot(x, {
      pitch,
      firstSlot: 0,
      slotCount: visibleColumns.length,
      plotWidth,
    });
    const columnIndex = slot === null ? null : pageStart + slot;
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
        {isLaidOut ? (
          <ChartPressLayer left={0} top={0} width={plotWidth} height={height} onPress={handlePress} />
        ) : null}
        {selectedIndex === null || selectedSlot === null || tooltipRows.length === 0 ? null : (
          <ChartTooltip
            key={selectedIndex}
            testID="chart-tooltip"
            anchor={{ x: (selectedSlot + 0.5) * pitch, y: resolveTooltipNotchY(FRAME) }}
            boxWidth={boxWidth}
          >
            {tooltipRows.map(({ entry, value }) => (
              <TooltipSeriesRow
                key={entry.rowId}
                label={entry.label}
                colorVar={entry.colorVar}
                text={formatCompactFigure(value, { fixedSmallFigures: true })}
                unit={currency}
              />
            ))}
          </ChartTooltip>
        )}
        {measurer}
      </View>
      <PagedChartFooter
        pageWindow={isPaged ? pageWindow : null}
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
