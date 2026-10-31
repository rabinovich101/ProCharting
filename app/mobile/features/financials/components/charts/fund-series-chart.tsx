import { useId, useMemo, useState } from 'react';
import { PixelRatio, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import type {
  FundSeriesKind,
  FundSeriesPoint,
  FundSeriesRange,
} from '../../../../../procharts/features/financials/lib/fund/fund-series-chart.ts';
import { colors } from '../../../../theme/tokens';
import { FIN_COLORS } from '../../lib/financials-colors';
import {
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  describeFundSeriesChart,
  findFundPointIndex,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_SERIES_AXIS_PADDING,
  FUND_SERIES_BADGE_HALF_HEIGHT,
  FUND_SERIES_DOT_RADIUS,
  FUND_SERIES_PLOT_HEIGHT,
  FUND_SERIES_TIME_ROW_HEIGHT,
  FUND_SERIES_TIP_GAP,
  FUND_TIME_TICK_SPACING,
  fundValueToY,
  isFundRangeRising,
  isFundTickUnderBadge,
  resolveFundBarSpan,
  resolveFundPointX,
  resolveFundSlotWidth,
  roundCoordinate,
  selectFundRangeWindow,
} from '../../lib/financials-view-models';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { CHART_FONTS, TOOLTIP, type ChartFont } from './chart-style';
import { toChartTextStyle } from './chart-text';
import { useChartContentWidth } from './use-chart-geometry';
import { useTextWidths } from './use-text-widths';

/** The 240 plot over its 28 time row (`.pc-fin-series-chart`, 268 tall). */
const CHART_HEIGHT = FUND_SERIES_PLOT_HEIGHT + FUND_SERIES_TIME_ROW_HEIGHT;
/**
 * Room above the plot for the selected point's 4.5 dot and its 1.5 ring: the range's highest point
 * sits 2.4 under the top, and react-native-svg draws nothing outside its view on iOS.
 */
const DOT_HEADROOM = 6;
/** The time labels centre on the time row's middle, 254. */
const TIME_LABEL_Y = FUND_SERIES_PLOT_HEIGHT + FUND_SERIES_TIME_ROW_HEIGHT / 2;

/** The axis and time labels: 12px tabular (`.pc-fin-series-chart text`), in the large chart's line box. */
const LABEL_FONT = CHART_FONTS.large;
/** A month among days or a year among months: the same label at 600 (`text.is-period`). */
const BOUNDARY_LABEL_FONT: ChartFont = { ...LABEL_FONT, fontWeight: '600' };

/**
 * The box a time label centres in: the labels are at least this far apart, so two boxes never
 * overlap, and the widest label ("2026") fits it many times over.
 */
const TIME_LABEL_BOX = FUND_TIME_TICK_SPACING;

/** The last-value badge (`.pc-fin-value-badge`): 16 tall, padding 0 6, 11/16 tabular, tracked 0.25. */
const BADGE = { height: 2 * FUND_SERIES_BADGE_HALF_HEIGHT, paddingX: 6, fontSize: 11, letterSpacing: 0.25 } as const;

/**
 * The tap's tooltip: the tooltip fill, radius 6, padding 7 12, the value 12/18 at 600 over the date
 * 11/16 in TradingView's flat #b8b8b8, both centred, no gap and no shadow. These are native's own
 * values until G5d: the web recipe (`.pc-fin-series-tip`) is now padding 6 12 with an 11/14 date
 * 4px under the value and a 0 2px 4px shadow, as TradingView's.
 */
const SERIES_TIP = {
  radius: 6,
  paddingY: 7,
  paddingX: 12,
  valueFontSize: 12,
  valueLineHeight: 18,
  dateFontSize: 11,
  dateLineHeight: 16,
  dateInk: FIN_COLORS.seriesTipDate,
} as const;

/** The hovered AUM point's ring (`.pc-fin-series-dot`): 1.5 in the page tone. */
const DOT_RING = 1.5;
/** The AUM line (`.pc-fin-series-line`). */
const LINE_WIDTH = 2;
/** The area's fade (`.pc-fin-area-stop`): 30% at the plot's top to nothing at its foot. */
const AREA_TOP_OPACITY = 0.3;

/** The top of a 17px line box whose glyphs centre on `centreY` (SVG's "central"). */
const toCentredTop = (centreY: number): number => centreY - LABEL_FONT.lineHeight / 2;

/** A selected point: its index into the range's points, and the tap that chose it in the chart box. */
interface FundSeriesSelection {
  key: string;
  index: number;
  x: number;
  y: number;
}

/**
 * One bar per path command (`M x y h w v h h −w Z`), so a range's bars of one sign are one SVG
 * node: 286 sessions of a year draw as two paths.
 */
const appendBar = (path: string, x: number, y: number, width: number, height: number): string =>
  `${path}M${x} ${y}h${width}v${height}h${-width}Z`;

/**
 * The tap's tooltip: the value over its date, 12 right of the tap and centred on it vertically,
 * flipped to the tap's left where it would cross the chart's right edge, kept inside the box
 * (the web's `.fin-series-tip` placement). Hidden until its first layout has measured it; never
 * takes a touch.
 */
function FundSeriesTip({
  value,
  date,
  tapX,
  tapY,
  boxWidth,
}: {
  value: string;
  date: string;
  tapX: number;
  tapY: number;
  boxWidth: number;
}): React.JSX.Element {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  const handleLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    if (size === null || size.width !== width || size.height !== height) setSize({ width, height });
  };

  let placement: { left: number; top: number } | null = null;
  if (size !== null) {
    const right = tapX + FUND_SERIES_TIP_GAP;
    const left = right + size.width > boxWidth ? tapX - FUND_SERIES_TIP_GAP - size.width : right;
    placement = {
      left: roundCoordinate(Math.min(Math.max(left, 0), Math.max(boxWidth - size.width, 0))),
      top: roundCoordinate(Math.min(Math.max(tapY - size.height / 2, 0), CHART_HEIGHT - size.height)),
    };
  }
  return (
    <View
      testID="fund-series-tip"
      onLayout={handleLayout}
      style={[
        styles.tip,
        { left: placement?.left ?? 0, top: placement?.top ?? 0, opacity: placement === null ? 0 : 1 },
      ]}
    >
      <Text allowFontScaling={false} numberOfLines={1} style={styles.tipValue}>
        {value}
      </Text>
      <Text allowFontScaling={false} numberOfLines={1} style={styles.tipDate}>
        {date}
      </Text>
    </View>
  );
}

export interface FundSeriesChartProps {
  kind: FundSeriesKind;
  /** The section's title, the accessible name's start: "Assets under management (AUM)". */
  title: string;
  /** The whole daily series, oldest first; the chart draws `range`'s window of it. */
  points: readonly FundSeriesPoint[];
  range: FundSeriesRange;
  testID?: string;
}

/**
 * The fund Profile's AUM or Fund Flows chart (the web's `FundSeriesChart`, design/gallery/
 * components/native-financials.html `profile`, `profile-vxx`): TradingView's lightweight-charts
 * grammar in a 370 × 268 box, the 240 plot over a 28 time row.
 *
 * - The value axis column is the widest of its labels and the last-value text (measured at 12px),
 *   plus 10 a side; the plot takes the rest. Labels start 10 into the column.
 * - AUM: a 2px line over an area fading from 30% to nothing, in the up colour when the range closes
 *   at or above where it opened, else the down colour; the last value's 16px badge on the axis. An
 *   axis label the badge would cover is not drawn (DESIGN.md, Charts).
 * - Flows: one bar per session from zero, by sign, drawn as one path per sign.
 * - Time labels by weight under the plot, a month or year among days at 600.
 * - A tap on the plot selects the session under it (DESIGN.md Selection and tooltips): the 1px
 *   crosshair at its slot centre, AUM's ringed dot, and the value over its date beside the tap. A
 *   second tap on the same session, or a tap off the plot, drops it.
 *
 * Text is React Native `Text` over the `Svg` (rule R5). Nothing is drawn until the axis labels are
 * measured; the box keeps its height meanwhile.
 */
export function FundSeriesChart({
  kind,
  title,
  points: allPoints,
  range,
  testID,
}: FundSeriesChartProps): React.JSX.Element {
  const chartId = useId();
  const gradientId = `fundArea${chartId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const boxWidth = useChartContentWidth();
  const isAum = kind === 'aum';

  const { points, previousDay } = useMemo(() => selectFundRangeWindow(allPoints, range), [allPoints, range]);
  const scale = useMemo(
    () =>
      buildFundValueScale(
        points.map((point) => point.value),
        FUND_SERIES_PLOT_HEIGHT,
        { includeZero: !isAum },
      ),
    [points, isAum],
  );
  const ticks = useMemo(() => (scale === null ? [] : buildFundValueTicks(scale)), [scale]);
  const last = points.at(-1) ?? null;
  const badgeText = isAum && last !== null ? formatFundSeriesValue(last.value) : null;
  const axisTexts = useMemo(
    () => [...ticks.map((tick) => tick.label), ...(badgeText === null ? [] : [badgeText])],
    [ticks, badgeText],
  );
  const { widths, measurer } = useTextWidths(scale === null ? [] : axisTexts, LABEL_FONT);
  const axisWidth =
    widths === null || scale === null
      ? null
      : Math.max(0, ...axisTexts.map((text) => widths.get(text) ?? 0)) + 2 * FUND_SERIES_AXIS_PADDING;
  const isLaidOut = scale !== null && axisWidth !== null;

  const plotWidth = Math.max(boxWidth - (axisWidth ?? 0), 0);
  const slot = resolveFundSlotWidth(plotWidth, points.length);
  const seriesColor = isFundRangeRising(points) ? FIN_COLORS.up : FIN_COLORS.down;
  const readY = (value: number): number =>
    scale === null ? 0 : roundCoordinate(fundValueToY(scale, value));
  const badgeY = badgeText !== null && last !== null ? readY(last.value) : null;

  // Everything but the selection, so a tap draws only the crosshair, the dot and the tip again.
  const marks = useMemo(() => {
    if (!isLaidOut || scale === null) return null;
    const toY = (value: number): number => roundCoordinate(fundValueToY(scale, value));
    if (isAum) {
      const linePath = points
        .map(
          (point, index) =>
            `${index === 0 ? 'M' : 'L'}${roundCoordinate(resolveFundPointX(index, slot))} ${toY(point.value)}`,
        )
        .join(' ');
      const firstX = roundCoordinate(resolveFundPointX(0, slot));
      const lastX = roundCoordinate(resolveFundPointX(points.length - 1, slot));
      return {
        under: (
          <>
            <Defs>
              <LinearGradient
                id={gradientId}
                gradientUnits="userSpaceOnUse"
                x1={0}
                y1={0}
                x2={0}
                y2={FUND_SERIES_PLOT_HEIGHT}
              >
                <Stop offset={0} stopColor={seriesColor} stopOpacity={AREA_TOP_OPACITY} />
                <Stop offset={1} stopColor={seriesColor} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Path
              d={`${linePath} L${lastX} ${FUND_SERIES_PLOT_HEIGHT} L${firstX} ${FUND_SERIES_PLOT_HEIGHT} Z`}
              fill={`url(#${gradientId})`}
            />
          </>
        ),
        over: (
          <Path
            d={linePath}
            fill="none"
            stroke={seriesColor}
            strokeWidth={LINE_WIDTH}
            strokeLinejoin="round"
          />
        ),
      };
    }
    const zeroY = toY(0);
    let upPath = '';
    let downPath = '';
    points.forEach((point, index) => {
      const span = resolveFundBarSpan(index, slot, 0);
      const valueY = toY(point.value);
      const top = Math.min(valueY, zeroY);
      const height = roundCoordinate(Math.max(1, Math.abs(zeroY - valueY)));
      if (point.value >= 0) upPath = appendBar(upPath, span.x, top, span.width, height);
      else downPath = appendBar(downPath, span.x, top, span.width, height);
    });
    return {
      under: (
        <>
          {upPath ? <Path d={upPath} fill={FIN_COLORS.up} /> : null}
          {downPath ? <Path d={downPath} fill={FIN_COLORS.down} /> : null}
        </>
      ),
      over: null,
    };
  }, [isLaidOut, scale, isAum, points, slot, gradientId, seriesColor]);

  const overlays = useMemo(() => {
    if (!isLaidOut) return null;
    const timeTicks = buildFundTimeTicks(
      points.map((point) => point.day),
      slot,
      previousDay,
    );
    const labelLeft = roundCoordinate(plotWidth + FUND_SERIES_AXIS_PADDING);
    const labelStyle = toChartTextStyle(LABEL_FONT);
    const boundaryStyle = toChartTextStyle(BOUNDARY_LABEL_FONT);
    return (
      <>
        {ticks.map((tick) =>
          badgeY !== null && isFundTickUnderBadge(tick.y, badgeY) ? null : (
            <Text
              allowFontScaling={false}
              key={tick.value}
              numberOfLines={1}
              style={[
                styles.label,
                labelStyle,
                {
                  top: toCentredTop(roundCoordinate(tick.y)),
                  left: labelLeft,
                  width: Math.max(boxWidth - labelLeft, 0),
                },
              ]}
            >
              {tick.label}
            </Text>
          ),
        )}
        {timeTicks.map((tick) => (
          <Text
            allowFontScaling={false}
            key={tick.index}
            numberOfLines={1}
            style={[
              styles.label,
              tick.isBoundary ? boundaryStyle : labelStyle,
              {
                top: toCentredTop(TIME_LABEL_Y),
                left: roundCoordinate(resolveFundPointX(tick.index, slot) - TIME_LABEL_BOX / 2),
                width: TIME_LABEL_BOX,
                textAlign: 'center',
              },
            ]}
          >
            {tick.label}
          </Text>
        ))}
        {badgeText === null || badgeY === null ? null : (
          <View
            testID="fund-series-badge"
            style={[
              styles.badge,
              {
                left: roundCoordinate(plotWidth),
                top: roundCoordinate(badgeY - FUND_SERIES_BADGE_HALF_HEIGHT),
                backgroundColor: seriesColor,
              },
            ]}
          >
            <Text allowFontScaling={false} numberOfLines={1} style={styles.badgeText}>
              {badgeText}
            </Text>
          </View>
        )}
      </>
    );
  }, [isLaidOut, points, slot, previousDay, plotWidth, ticks, badgeY, boxWidth, badgeText, seriesColor]);

  const selectionKey = `${range}|${points.length}|${last?.day ?? ''}`;
  const [selection, setSelection] = useChartSelection<FundSeriesSelection>(chartId);
  const selected = selection !== null && selection.key === selectionKey ? selection : null;
  const selectedPoint = selected === null ? null : (points[selected.index] ?? null);
  const crosshairX =
    selected === null ? null : roundCoordinate(resolveFundPointX(selected.index, slot));

  const handlePress = (x: number, y: number): void => {
    if (!isLaidOut || x < 0 || x >= plotWidth || points.length === 0) {
      setSelection(null);
      return;
    }
    const index = findFundPointIndex(x, slot, points.length);
    setSelection(selected?.index === index ? null : { key: selectionKey, index, x, y });
  };

  return (
    <View
      testID={testID}
      accessible={true}
      accessibilityRole="image"
      accessibilityLabel={describeFundSeriesChart({ kind, title, range, points })}
      style={{ width: boxWidth, height: CHART_HEIGHT }}
    >
      <Svg
        width={boxWidth}
        height={CHART_HEIGHT + DOT_HEADROOM}
        viewBox={`0 ${-DOT_HEADROOM} ${boxWidth} ${CHART_HEIGHT + DOT_HEADROOM}`}
        style={styles.svg}
      >
        {marks?.under}
        {crosshairX === null ? null : (
          <Rect
            x={PixelRatio.roundToNearestPixel(crosshairX - 0.5)}
            y={0}
            width={1}
            height={FUND_SERIES_PLOT_HEIGHT}
            fill={FIN_COLORS.crosshair}
          />
        )}
        {marks?.over}
        {isAum && crosshairX !== null && selectedPoint !== null ? (
          <Circle
            cx={crosshairX}
            cy={readY(selectedPoint.value)}
            r={FUND_SERIES_DOT_RADIUS}
            fill={seriesColor}
            stroke={FIN_COLORS.bg}
            strokeWidth={DOT_RING}
          />
        ) : null}
      </Svg>
      {overlays}
      {isLaidOut ? (
        <ChartPressLayer left={0} top={0} width={boxWidth} height={CHART_HEIGHT} onPress={handlePress} />
      ) : null}
      {selected === null || selectedPoint === null ? null : (
        <FundSeriesTip
          key={selected.index}
          value={formatFundSeriesValue(selectedPoint.value)}
          date={formatFundSeriesDate(selectedPoint.day)}
          tapX={selected.x}
          tapY={selected.y}
          boxWidth={boxWidth}
        />
      )}
      {measurer}
    </View>
  );
}

const styles = StyleSheet.create({
  svg: { position: 'absolute', left: 0, top: -DOT_HEADROOM },
  label: { position: 'absolute', color: FIN_COLORS.ink },
  badge: {
    position: 'absolute',
    pointerEvents: 'none',
    height: BADGE.height,
    paddingHorizontal: BADGE.paddingX,
    justifyContent: 'center',
  },
  badgeText: {
    color: colors.badgeInk,
    fontSize: BADGE.fontSize,
    lineHeight: BADGE.height,
    letterSpacing: BADGE.letterSpacing,
    fontVariant: ['tabular-nums'],
  },
  tip: {
    position: 'absolute',
    pointerEvents: 'none',
    zIndex: TOOLTIP.zIndex,
    elevation: TOOLTIP.zIndex,
    alignItems: 'center',
    paddingVertical: SERIES_TIP.paddingY,
    paddingHorizontal: SERIES_TIP.paddingX,
    borderRadius: SERIES_TIP.radius,
    backgroundColor: FIN_COLORS.tooltipBg,
  },
  tipValue: {
    color: FIN_COLORS.tooltipInk,
    fontSize: SERIES_TIP.valueFontSize,
    lineHeight: SERIES_TIP.valueLineHeight,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  tipDate: {
    color: SERIES_TIP.dateInk,
    fontSize: SERIES_TIP.dateFontSize,
    lineHeight: SERIES_TIP.dateLineHeight,
  },
});
