import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { colors, layout as theme, typography } from '../../../theme/tokens';
import { buildChartLayout, candleIndexAt, formatBarTime } from '../lib/chart-geometry';
import { chartLayout } from '../lib/chart-tokens';
import { signedNumber } from '../lib/quote-presentation';
import type { AxisSide, Candle, ChartStyle, Timeframe } from '../types/chart';

const AREA_FILL_OPACITY = 0.12;

/**
 * The plot measures itself: the chart is whatever height the screen has left. A finger
 * on it scrubs a crosshair across the candles; the symbol page shows the bar in a card
 * over the plot, the Chart tab reads it back through onScrub into its legend.
 */
export const CandleChart = memo(function CandleChart({
  candles,
  timeframe,
  dimmed,
  label,
  style,
  axisSide,
  decimals,
  reference = null,
  showLastPrice = false,
  tooltip = false,
  onScrub,
  testID = 'candle-chart',
}: {
  candles: readonly Candle[];
  timeframe: Timeframe;
  dimmed: boolean;
  label: string;
  style: ChartStyle;
  axisSide: AxisSide;
  decimals: number;
  reference?: number | null;
  showLastPrice?: boolean;
  tooltip?: boolean;
  onScrub?: (candle: Candle | null) => void;
  testID?: string;
}): React.JSX.Element {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrub, setScrub] = useState<number | null>(null);
  const containerRef = useRef<View>(null);
  const originRef = useRef(0);
  const geometry = useMemo(
    () =>
      buildChartLayout(candles, {
        width: size.width,
        height: size.height,
        axisWidth: chartLayout.axisWidth,
        axisHeight: chartLayout.axisHeight,
        timeframe,
        axisSide,
        style,
        reference,
        lastPrice: showLastPrice,
      }),
    [candles, size.width, size.height, timeframe, axisSide, style, reference, showLastPrice],
  );
  // Read by the gesture handlers without re-binding them on every frame.
  const geometryRef = useRef(geometry);
  geometryRef.current = geometry;
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const onScrubRef = useRef(onScrub);
  onScrubRef.current = onScrub;

  useEffect(() => {
    // A new series means the finger's column names a different bar; drop the readout.
    setScrub(null);
    onScrubRef.current?.(null);
  }, [candles]);

  const updateScrub = useCallback((pageX: number): void => {
    const current = geometryRef.current;
    if (!current) return;
    const index = candleIndexAt(current, pageX - originRef.current);
    setScrub(index);
    onScrubRef.current?.(candlesRef.current[index] ?? null);
  }, []);
  const clearScrub = useCallback((): void => {
    setScrub(null);
    onScrubRef.current?.(null);
  }, []);
  const handleGrant = useCallback(
    (event: GestureResponderEvent): void => {
      const { pageX } = event.nativeEvent;
      containerRef.current?.measureInWindow((x) => {
        originRef.current = x;
        updateScrub(pageX);
      });
    },
    [updateScrub],
  );
  const handleMove = useCallback(
    (event: GestureResponderEvent): void => updateScrub(event.nativeEvent.pageX),
    [updateScrub],
  );

  const scrubbed = scrub !== null ? candles[scrub] : undefined;
  const scrubShape = scrub !== null ? geometry?.candles[scrub] : undefined;
  const lineColor = geometry?.direction === 'down' ? colors.negative : colors.positive;

  return (
    <View
      ref={containerRef}
      testID={testID}
      style={styles.plot}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) =>
          Math.round(previous.width) === Math.round(width) &&
          Math.round(previous.height) === Math.round(height)
            ? previous
            : { width, height },
        );
      }}
      onStartShouldSetResponder={() => geometry !== null}
      onMoveShouldSetResponder={() => geometry !== null}
      onResponderTerminationRequest={() => false}
      onResponderGrant={handleGrant}
      onResponderMove={handleMove}
      onResponderRelease={clearScrub}
      onResponderTerminate={clearScrub}
    >
      {geometry ? (
        <Svg
          width={size.width}
          height={size.height}
          opacity={dimmed ? chartLayout.dimmedOpacity : 1}
          accessibilityRole="image"
          accessibilityLabel={label}
        >
          {geometry.priceTicks.map((tick) => (
            <Line
              key={`grid-${tick.y}`}
              x1={geometry.plotLeft}
              y1={tick.y}
              x2={geometry.plotLeft + geometry.plotWidth}
              y2={tick.y}
              stroke={colors.divider}
              strokeWidth={1}
            />
          ))}
          {style === 'area' ? (
            <Path d={geometry.areaPath} fill={lineColor} fillOpacity={AREA_FILL_OPACITY} />
          ) : null}
          {style === 'candles'
            ? geometry.candles.map((shape, index) => {
                const color = shape.direction === 'down' ? colors.negative : colors.positive;
                return (
                  <Rect
                    key={`body-${index}`}
                    x={shape.bodyLeft}
                    y={shape.bodyTop}
                    width={shape.bodyWidth}
                    height={shape.bodyHeight}
                    fill={color}
                  />
                );
              })
            : null}
          {style === 'candles'
            ? geometry.candles.map((shape, index) => (
                <Line
                  key={`wick-${index}`}
                  x1={shape.centre}
                  y1={shape.wickTop}
                  x2={shape.centre}
                  y2={shape.wickBottom}
                  stroke={shape.direction === 'down' ? colors.negative : colors.positive}
                  strokeWidth={1}
                />
              ))
            : (
                <Path
                  d={geometry.linePath}
                  fill="none"
                  stroke={lineColor}
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                />
              )}
          {geometry.reference ? (
            <Line
              x1={geometry.plotLeft}
              y1={geometry.reference.y}
              x2={geometry.plotLeft + geometry.plotWidth}
              y2={geometry.reference.y}
              stroke={colors.muted}
              strokeWidth={1}
              strokeDasharray={[4, 4]}
            />
          ) : null}
          {geometry.lastPrice ? (
            <Line
              x1={0}
              y1={geometry.lastPrice.y}
              x2={geometry.plotWidth}
              y2={geometry.lastPrice.y}
              stroke={geometry.lastPrice.direction === 'down' ? colors.negative : colors.positive}
              strokeWidth={1}
              strokeDasharray={[1, 3]}
            />
          ) : null}
          {scrubShape ? (
            <Line
              x1={scrubShape.centre}
              y1={geometry.topPad}
              x2={scrubShape.centre}
              y2={geometry.topPad + geometry.plotHeight}
              stroke={colors.muted}
              strokeWidth={1}
              strokeDasharray={[4, 4]}
            />
          ) : null}
          {geometry.priceTicks.map((tick) => (
            <SvgText
              key={`price-${tick.y}`}
              x={geometry.axisLabelX}
              y={tick.y + 4}
              fill={colors.muted}
              fontSize={typography.caption}
              fontFamily={chartLayout.axisFontFamily}
            >
              {tick.label}
            </SvgText>
          ))}
          {geometry.lastPrice ? (
            <>
              <Rect
                x={geometry.plotWidth + 2}
                y={geometry.lastPrice.y - 9}
                width={chartLayout.axisWidth - 4}
                height={18}
                rx={3}
                fill={geometry.lastPrice.direction === 'down' ? colors.negative : colors.positive}
              />
              <SvgText
                x={geometry.plotWidth + chartLayout.axisWidth / 2}
                y={geometry.lastPrice.y + 4}
                fill={colors.background}
                fontSize={typography.caption}
              fontFamily={chartLayout.axisFontFamily}
                fontWeight="600"
                textAnchor="middle"
              >
                {geometry.lastPrice.label}
              </SvgText>
            </>
          ) : null}
          {geometry.timeTicks.map((tick) => (
            <SvgText
              key={`time-${tick.x}-${tick.label}`}
              x={tick.x}
              y={size.height - chartLayout.timeLabelBaseline}
              fill={colors.muted}
              fontSize={typography.caption}
              fontFamily={chartLayout.axisFontFamily}
              textAnchor={tick.anchor}
            >
              {tick.label}
            </SvgText>
          ))}
        </Svg>
      ) : null}
      {tooltip && scrubbed && scrubShape && geometry ? (
        <View
          testID="chart-tooltip"
          pointerEvents="none"
          style={[
            styles.tooltip,
            scrubShape.centre < geometry.plotLeft + geometry.plotWidth / 2
              ? styles.tooltipRight
              : styles.tooltipLeft,
          ]}
        >
          <Text style={styles.tooltipLine}>
            <Text style={styles.tooltipKey}>O </Text>
            {scrubbed.open.toFixed(decimals)}
            <Text style={styles.tooltipKey}>{'   H '}</Text>
            {scrubbed.high.toFixed(decimals)}
          </Text>
          <Text style={styles.tooltipLine}>
            <Text style={styles.tooltipKey}>L </Text>
            {scrubbed.low.toFixed(decimals)}
            <Text style={styles.tooltipKey}>{'   C '}</Text>
            {scrubbed.close.toFixed(decimals)}
          </Text>
          <Text
            style={[
              styles.tooltipLine,
              { color: scrubbed.close < scrubbed.open ? colors.negative : colors.positive },
            ]}
          >
            {signedNumber(scrubbed.close - scrubbed.open, decimals)}{' '}
            {signedNumber(((scrubbed.close - scrubbed.open) / scrubbed.open) * 100, 2)}%
          </Text>
          <Text style={[styles.tooltipLine, styles.tooltipKey]}>
            {formatBarTime(scrubbed.time, timeframe.intraday)}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  // The canvas is sized from the measurement of the previous frame, so on a rotation or
  // a resize it is briefly wider than the screen. Clipping keeps that frame from making
  // the document scroll sideways.
  plot: { flex: 1, minHeight: 0, overflow: 'hidden' },
  tooltip: {
    position: 'absolute',
    top: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  tooltipLeft: { left: theme.inset },
  tooltipRight: { right: theme.inset },
  tooltipLine: {
    color: colors.foreground,
    fontSize: typography.caption,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  tooltipKey: { color: colors.muted },
});
