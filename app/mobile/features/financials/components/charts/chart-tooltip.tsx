import { createContext, useContext, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import type { DotPlotPointInput } from '../../../../../procharts/features/financials/types.ts';
import { placeTooltip } from '../../lib/chart-slots';
import { resolveFinancialsColor, VIZ_COLORS } from '../../lib/financials-colors';
import {
  CHART_COLORS,
  CHART_FONTS,
  TOOLTIP,
  TOOLTIP_LIST_LINE_HEIGHT,
  TOOLTIP_UNIT_TRACKING,
} from './chart-style';

/**
 * Which half of a series row to draw: the tooltip lays its rows out as two stacks, the labels and
 * the right-aligned values 8 apart, as the web's two-column grid (`inline-grid`, `auto auto`).
 */
type TooltipColumn = 'label' | 'value';

const TooltipColumnContext = createContext<TooltipColumn>('label');

/** Where a tooltip's notch points, in px from the chart box's top-left. */
export interface ChartTooltipAnchor {
  x: number;
  y: number;
}

/**
 * The chart tooltip (`.pc-fin-tooltip.has-arrow`, design/DESIGN.md Selection and tooltips): the
 * `--fin-tooltip-bg` box, radius 4, padding 6 8, 13/18 rows, its 12 × 4 notch pointing at
 * `anchor`. Centred on `anchor.x` and clamped inside the chart box (`boxWidth`), the notch kept on
 * the column 6 inside the box's edge (`placeTooltip`); the box ends 4 above `anchor.y` and may
 * cover what lies above the chart. Absolute inside the chart's container, over everything, and
 * never takes a touch. Hidden until its first layout has measured it.
 *
 * `rows`: each child is a `TooltipSeriesRow`, drawn twice (its label in the left stack, its value
 * in the right). `list`: one column of 17px lines, the Earnings list (`TooltipEarningsList`).
 */
export function ChartTooltip({
  anchor,
  boxWidth,
  variant = 'rows',
  children,
  testID,
}: {
  anchor: ChartTooltipAnchor | null;
  boxWidth: number;
  variant?: 'rows' | 'list';
  children: ReactNode;
  testID?: string;
}): React.JSX.Element | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  if (anchor === null) return null;

  const handleLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    if (size === null || size.width !== width || size.height !== height) setSize({ width, height });
  };

  const placement = size === null ? null : placeTooltip(anchor.x, size.width, boxWidth);
  const boxBottom = anchor.y - TOOLTIP.notchHeight;
  return (
    <View
      testID={testID}
      pointerEvents="none"
      onLayout={handleLayout}
      style={[
        styles.box,
        {
          top: boxBottom,
          opacity: placement === null ? 0 : 1,
          transform: [
            { translateX: placement?.left ?? 0 },
            { translateY: -(size?.height ?? 0) },
          ],
        },
      ]}
    >
      {variant === 'rows' ? (
        <View style={styles.columns}>
          <TooltipColumnContext.Provider value="label">
            <View>{children}</View>
          </TooltipColumnContext.Provider>
          <TooltipColumnContext.Provider value="value">
            <View style={styles.values}>{children}</View>
          </TooltipColumnContext.Provider>
        </View>
      ) : (
        <View>{children}</View>
      )}
      <View style={[styles.notch, { left: placement?.notchLeft ?? 0 }]}>
        <Svg width={TOOLTIP.notchWidth} height={TOOLTIP.notchHeight} aria-hidden={true}>
          <Path
            d={`M0 0H${TOOLTIP.notchWidth}L${TOOLTIP.notchWidth / 2} ${TOOLTIP.notchHeight}Z`}
            fill={CHART_COLORS.tooltipBg}
          />
        </Svg>
      </View>
    </View>
  );
}

/** One series row of a two-column tooltip (`SeriesTooltipRowProps` of the web). */
export interface TooltipSeriesRowProps {
  label: string;
  /** The dot's colour; `null` draws no dot (the Earnings tab's Date and Surprise rows). */
  colorVar: string | null;
  /** The printed figure, "—" when missing. */
  text: string;
  /** "USD" after the figure; `null` prints none (ratios, percents, a missing value). */
  unit: string | null;
  /** A share after the figure in brackets ("94.85%"), as a donut segment prints it. */
  shareText?: string | null;
  /** `up` / `down`: the label and the value in the beat or miss colour. */
  tone?: 'up' | 'down' | null;
}

const readToneColor = (tone: 'up' | 'down' | null): string =>
  tone === 'up'
    ? (VIZ_COLORS['--viz-beat'] ?? CHART_COLORS.tooltipInk)
    : tone === 'down'
      ? (VIZ_COLORS['--viz-miss'] ?? CHART_COLORS.tooltipInk)
      : CHART_COLORS.tooltipInk;

/**
 * One series row (the web's `SeriesTooltipRow`): the 8px dot 4 before the label; the tabular
 * figure, its unit 3 after it and its bracketed share. Inside `ChartTooltip`'s `rows` it draws the
 * half of its stack: the label half on the left, the value half on the right, each 18 tall.
 */
export function TooltipSeriesRow({
  label,
  colorVar,
  text,
  unit,
  shareText = null,
  tone = null,
}: TooltipSeriesRowProps): React.JSX.Element {
  const column = useContext(TooltipColumnContext);
  const color = readToneColor(tone);
  if (column === 'label') {
    return (
      <View style={styles.labelRow}>
        {colorVar === null ? null : (
          <View style={[styles.dot, { backgroundColor: resolveFinancialsColor(colorVar) }]} />
        )}
        <Text style={[styles.text, { color }]} numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.valueRow}>
      <Text style={[styles.text, styles.figure, { color }]} numberOfLines={1}>
        {text}
      </Text>
      {unit === null ? null : <Text style={[styles.unit, { color }]}>{unit}</Text>}
      {shareText === null ? null : (
        <Text style={[styles.text, styles.figure, { color }]}>
          {' '}
          <Text style={styles.paren}>(</Text>
          {shareText}
          <Text style={styles.paren}>)</Text>
        </Text>
      )}
    </View>
  );
}

/**
 * The Earnings list (the web's `EarningsTooltipList`, `.is-list`): Date / Actual / Estimate /
 * Surprise lines 17 apart in the dimmer list ink, Surprise in the beat or miss colour with its
 * percent in brackets; a missing line is left out. Draw it in a `variant="list"` tooltip.
 */
export function TooltipEarningsList({
  tooltip,
  unit,
}: {
  tooltip: DotPlotPointInput['tooltip'];
  unit: string | null;
}): React.JSX.Element {
  const surpriseTone = tooltip.isBeat === null ? null : tooltip.isBeat ? 'up' : 'down';
  const unitMark = unit === null ? null : <Text style={styles.listUnit}>{` ${unit}`}</Text>;
  return (
    <>
      {tooltip.dateText === null ? null : (
        <Text style={styles.listLine}>
          Date <Text style={styles.figure}>{tooltip.dateText}</Text>
        </Text>
      )}
      {tooltip.actualText === null ? null : (
        <Text style={styles.listLine}>
          Actual <Text style={styles.figure}>{tooltip.actualText}</Text>
          {unitMark}
        </Text>
      )}
      {tooltip.estimateText === null ? null : (
        <Text style={styles.listLine}>
          Estimate <Text style={styles.figure}>{tooltip.estimateText}</Text>
          {unitMark}
        </Text>
      )}
      {tooltip.surpriseText === null ? null : (
        <Text style={[styles.listLine, { color: readToneColor(surpriseTone) }]}>
          Surprise <Text style={styles.figure}>{tooltip.surpriseText}</Text>
          {unitMark}
          {tooltip.surprisePercentText === null ? null : (
            <Text style={styles.figure}>
              {' '}
              <Text style={styles.paren}>(</Text>
              {tooltip.surprisePercentText}
              <Text style={styles.paren}>)</Text>
            </Text>
          )}
        </Text>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  box: {
    position: 'absolute',
    left: 0,
    zIndex: TOOLTIP.zIndex,
    elevation: TOOLTIP.zIndex,
    paddingVertical: TOOLTIP.paddingY,
    paddingHorizontal: TOOLTIP.paddingX,
    borderRadius: TOOLTIP.radius,
    backgroundColor: CHART_COLORS.tooltipBg,
  },
  columns: { flexDirection: 'row', columnGap: TOOLTIP.columnGap },
  values: { alignItems: 'flex-end' },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: TOOLTIP.dotGap,
    height: CHART_FONTS.tooltip.lineHeight,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'flex-end',
    height: CHART_FONTS.tooltip.lineHeight,
  },
  dot: { width: TOOLTIP.dot, height: TOOLTIP.dot, borderRadius: TOOLTIP.dot / 2 },
  text: {
    color: CHART_COLORS.tooltipInk,
    fontSize: CHART_FONTS.tooltip.fontSize,
    lineHeight: CHART_FONTS.tooltip.lineHeight,
  },
  figure: { fontVariant: ['tabular-nums'] },
  paren: { fontVariant: ['proportional-nums'] },
  unit: {
    marginLeft: 3,
    fontSize: CHART_FONTS.tooltipUnit.fontSize,
    lineHeight: CHART_FONTS.tooltipUnit.lineHeight,
    letterSpacing: TOOLTIP_UNIT_TRACKING,
    textTransform: 'uppercase',
  },
  listLine: {
    color: CHART_COLORS.listInk,
    fontSize: CHART_FONTS.tooltip.fontSize,
    lineHeight: TOOLTIP_LIST_LINE_HEIGHT,
  },
  listUnit: {
    fontSize: CHART_FONTS.tooltipUnit.fontSize,
    letterSpacing: TOOLTIP_UNIT_TRACKING,
    textTransform: 'uppercase',
  },
  notch: { position: 'absolute', bottom: -TOOLTIP.notchHeight },
});
