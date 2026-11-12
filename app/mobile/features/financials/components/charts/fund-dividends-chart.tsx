import { useId, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import type { FundDividendColumn } from '../../../../../procharts/features/financials/lib/fund/fund-payouts.ts';
import type { ChartLegendItem } from '../../../../../procharts/features/financials/types.ts';
import { findChartSlot, resolveTooltipNotchY } from '../../lib/chart-slots';
import { resolveFinancialsColor } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import {
  buildBarPath,
  buildBoundedValueScale,
  formatScaleTick,
  FUND_DIVIDENDS_FRAME,
  layoutBarSlots,
  resolveBarSlotOptions,
  resolvePlotSpan,
  roundCoordinate,
  valueToY,
  wrapPeriodLabel,
} from '../../lib/financials-view-models';
import { ChartGridLines, readGridRow } from './chart-grid';
import { ChartLegend } from './chart-legend';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_COLORS, CHART_FONTS, TOOLTIP, TOOLTIP_UNIT_TRACKING } from './chart-style';
import { ChartCategoryLabels, ChartValueLabels } from './chart-text';
import { ChartTooltip } from './chart-tooltip';
import { useChartColumnGap, useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

/** The fund dividends frame, a large chart's: 162 tall with one label line, rules on 7 … 137. */
const FRAME = FUND_DIVIDENDS_FRAME;
const SERIES_LABEL = 'Dividend amount';
const COLOR_VAR = '--viz-series-1';
const BAR_COLOR = resolveFinancialsColor(COLOR_VAR);
const LEGEND_ITEMS: readonly ChartLegendItem[] = [
  { id: 'dividend-amount', label: SERIES_LABEL, colorVar: COLOR_VAR },
];

/** A selected distribution, by its index into `columns`, on the columns it was selected on. */
interface FundDividendSelection {
  key: string;
  columnIndex: number;
}

/**
 * The selected distribution's tooltip, the web's grammar (`fund-dividends-section.tsx`): the
 * "Ex-date" heading across the box, then the dot, "Dividend amount" and, right-aligned 8 or more
 * after it, the amount and its currency. The kit's two-column rows have no full-width line, so the
 * row is laid out here on the kit's tooltip measures.
 */
function FundDividendTooltipContent({
  column,
  currency,
}: {
  column: FundDividendColumn;
  currency: string | null;
}): React.JSX.Element {
  return (
    <>
      <Text allowFontScaling={false} style={styles.tooltipText} numberOfLines={1}>
        {`Ex-date ${column.exDateText}`}
      </Text>
      <View style={styles.tooltipRow}>
        <View style={styles.tooltipLabel}>
          <View style={styles.tooltipDot} />
          <Text allowFontScaling={false} style={styles.tooltipText} numberOfLines={1}>
            {SERIES_LABEL}
          </Text>
        </View>
        <View style={styles.tooltipValue}>
          <Text allowFontScaling={false} style={[styles.tooltipText, styles.tooltipFigure]} numberOfLines={1}>
            {column.amountText}
          </Text>
          {currency === null ? null : <Text allowFontScaling={false} style={styles.tooltipUnit}>{currency}</Text>}
        </View>
      </View>
    </>
  );
}

/**
 * The fund Profile's amount per distribution chart (the web's `FundDividendsChart`, gallery
 * `?view=profile`): the newest seven distributions as bars in `--viz-series-1` on the zero-based
 * ratio axis, its labels right-aligned to the chart's right edge and measured, the plot the
 * content width less that column and the 16 gap, the bars in TradingView's fund column gap. A month
 * label on a column under 50px wraps at its space and the chart grows 17 (D4): SPY's is 179 tall.
 * A tap on a column selects it (DESIGN.md Selection and tooltips): the band from the chart's top to
 * the bottom rule, as the web draws it, and the tooltip on the column. The legend 8 under it.
 */
export function FundDividendsChart({
  columns,
  currency,
  testID,
}: {
  /** Oldest → newest, at most seven. */
  columns: readonly FundDividendColumn[];
  /** The unit after the tooltip's amount; `null` prints none. */
  currency: string | null;
  testID?: string;
}): React.JSX.Element {
  const chartId = useId();
  const boxWidth = useChartContentWidth();
  const columnGap = useChartColumnGap('fund');

  const scale = useMemo(() => buildBoundedValueScale(columns.map((column) => column.amount)), [columns]);
  const tickLabels = useMemo(
    () => scale.ticks.map((tick) => formatScaleTick(tick, 'ratio', scale.step)),
    [scale],
  );
  const { widths, measurer } = useTextWidths(tickLabels, CHART_FONTS.large);
  const axisWidth =
    widths === null ? null : Math.max(0, ...tickLabels.map((label) => widths.get(label) ?? 0));
  const isLaidOut = axisWidth !== null;

  const plot = resolvePlotSpan(boxWidth, null, axisWidth ?? 0);
  const pitch = columns.length > 0 ? plot.width / columns.length : 0;
  const categoryLabels = useMemo(
    () =>
      columns.map((column, index) => ({
        id: column.id,
        lines: wrapPeriodLabel(column.label, pitch),
        centreX: plot.left + (index + 0.5) * pitch,
      })),
    [columns, pitch, plot.left],
  );
  const lineCount = Math.max(1, ...categoryLabels.map((label) => label.lines.length));
  const height = FRAME.height + (isLaidOut ? lineCount - 1 : 0) * FRAME.xLabelLeading;

  const first = columns[0];
  const last = columns[columns.length - 1];
  const accessibilityLabel =
    first && last
      ? `${SERIES_LABEL} per distribution, ${first.exDateText} to ${last.exDateText}`
      : SERIES_LABEL;
  const selectionKey = columns.map((column) => column.id).join(',');

  // Everything but the selection, so a tap draws only the band and the tooltip again.
  const marks = useMemo(() => {
    if (!isLaidOut) return null;
    const zeroY = valueToY(FRAME, scale, 0);
    const [slot] = layoutBarSlots(pitch, 1, resolveBarSlotOptions(columnGap));
    return (
      <>
        <ChartGridLines frame={FRAME} x1={plot.left} x2={plot.left + plot.width} baselineIndex={null} />
        {slot
          ? columns.map((column, index) => (
              <Path
                key={column.id}
                d={buildBarPath(
                  plot.left + index * pitch + slot.x,
                  slot.width,
                  zeroY,
                  valueToY(FRAME, scale, column.amount),
                )}
                fill={BAR_COLOR}
              />
            ))
          : null}
      </>
    );
  }, [isLaidOut, scale, pitch, columnGap, plot.left, plot.width, columns]);

  const overlays = useMemo(
    () =>
      isLaidOut ? (
        <>
          <ChartValueLabels
            frame={FRAME}
            labels={tickLabels}
            edgeX={boxWidth}
            anchor="right"
            boldIndex={null}
            font={CHART_FONTS.large}
          />
          <ChartCategoryLabels frame={FRAME} columns={categoryLabels} font={CHART_FONTS.large} />
        </>
      ) : null,
    [isLaidOut, tickLabels, boxWidth, categoryLabels],
  );

  const [selection, setSelection] = useChartSelection<FundDividendSelection>(chartId);
  const selectedIndex =
    selection !== null && selection.key === selectionKey && selection.columnIndex < columns.length
      ? selection.columnIndex
      : null;
  const selectedColumn = selectedIndex === null ? null : (columns[selectedIndex] ?? null);

  const handlePress = (x: number): void => {
    const slot = findChartSlot(x, {
      pitch,
      firstSlot: 0,
      slotCount: columns.length,
      plotWidth: plot.width,
    });
    setSelection(
      slot === null || slot === selectedIndex ? null : { key: selectionKey, columnIndex: slot },
    );
  };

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
              y={0}
              width={roundCoordinate(pitch)}
              height={readGridRow(FRAME, 4) + 0.5}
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
        {selectedIndex === null || selectedColumn === null ? null : (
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
            <FundDividendTooltipContent column={selectedColumn} currency={currency} />
          </ChartTooltip>
        )}
        {measurer}
      </View>
      <View style={styles.legend}>
        <ChartLegend items={LEGEND_ITEMS} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { marginTop: finLayout.chartLegendTop },
  tooltipText: {
    color: CHART_COLORS.tooltipInk,
    fontSize: CHART_FONTS.tooltip.fontSize,
    lineHeight: CHART_FONTS.tooltip.lineHeight,
  },
  tooltipRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    columnGap: TOOLTIP.columnGap,
    height: CHART_FONTS.tooltip.lineHeight,
  },
  tooltipLabel: { flexDirection: 'row', alignItems: 'center', columnGap: TOOLTIP.dotGap },
  tooltipDot: {
    width: TOOLTIP.dot,
    height: TOOLTIP.dot,
    borderRadius: TOOLTIP.dot / 2,
    backgroundColor: BAR_COLOR,
  },
  tooltipValue: { flexDirection: 'row', alignItems: 'baseline' },
  tooltipFigure: { fontVariant: ['tabular-nums'] },
  tooltipUnit: {
    marginLeft: 3,
    color: CHART_COLORS.tooltipInk,
    fontSize: CHART_FONTS.tooltipUnit.fontSize,
    lineHeight: CHART_FONTS.tooltipUnit.lineHeight,
    letterSpacing: TOOLTIP_UNIT_TRACKING,
    textTransform: 'uppercase',
  },
});
