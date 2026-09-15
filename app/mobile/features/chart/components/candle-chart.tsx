import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent, ViewStyle } from 'react-native';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { colors, layout as theme, typography } from '../../../theme/tokens';
import { buildChartLayout, candleIndexAt, formatBarTime, plotFraction } from '../lib/chart-geometry';
import { chartLayout } from '../lib/chart-tokens';
import { signedNumber } from '../lib/quote-presentation';
import {
  clampViewport,
  initialViewport,
  panViewport,
  pinchViewport,
  visibleCandles,
} from '../lib/chart-viewport';
import type { AxisSide, Candle, ChartStyle, ChartViewport, Timeframe } from '../types/chart';

const AREA_FILL_OPACITY = 0.12;
/** A finger held this long without moving turns a pan into the crosshair. */
const LONG_PRESS_MS = 350;
/** Movement under this many points is a hold, not a drag. */
const DRAG_SLOP = 6;
/**
 * On the web the browser's own pinch-zoom would take two fingers before the responder saw
 * them, and it rescales the page under the gesture. `touch-action: none` is a web style
 * react-native-web forwards but React Native's style types do not know, hence the cast.
 */
const WEB_TOUCH_STYLE: ViewStyle | null =
  Platform.OS === 'web' ? ({ touchAction: 'none' } as unknown as ViewStyle) : null;

type Point = { x: number; y: number };

type Gesture =
  | { kind: 'idle' }
  | { kind: 'hold'; start: Point; view: ChartViewport; timer: ReturnType<typeof setTimeout> }
  | { kind: 'pan'; startX: number; view: ChartViewport }
  | { kind: 'pinch'; startDistance: number; view: ChartViewport; focalIndex: number }
  | { kind: 'scrub' };

function touchPoints(event: GestureResponderEvent): Point[] {
  const { touches, pageX, pageY } = event.nativeEvent;
  if (touches && touches.length > 0) return touches.map((touch) => ({ x: touch.pageX, y: touch.pageY }));
  return [{ x: pageX, y: pageY }];
}

function distance(first: Point, second: Point): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

/**
 * The plot measures itself: the chart is whatever height the screen has left.
 *
 * Two interactions. `scrub` (the symbol page) turns any drag into a crosshair over the
 * bar under the finger, shown in a card here or read back through onScrub. `navigate`
 * (the Chart tab) keeps a window over the loaded series: one finger pans it, two pinch it
 * around the focal column, and a finger held still becomes the crosshair.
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
  interaction = 'scrub',
  visibleBars = candles.length,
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
  interaction?: 'scrub' | 'navigate';
  /** The window a navigable chart opens with; the whole series otherwise. */
  visibleBars?: number;
  onScrub?: (candle: Candle | null) => void;
  testID?: string;
}): React.JSX.Element {
  const navigate = interaction === 'navigate';
  const total = candles.length;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrub, setScrub] = useState<number | null>(null);
  const [view, setView] = useState<ChartViewport | null>(null);
  const containerRef = useRef<View>(null);
  const originRef = useRef(0);
  const gestureRef = useRef<Gesture>({ kind: 'idle' });

  // A new series or window size reopens on the newest bars.
  useEffect(() => {
    setView(null);
  }, [candles, visibleBars]);

  const activeView = useMemo(
    () =>
      navigate && total > 0
        ? clampViewport(view ?? initialViewport(total, visibleBars), total, true)
        : null,
    [navigate, total, view, visibleBars],
  );
  const drawn = useMemo(
    () => (activeView ? visibleCandles(candles, activeView) : candles),
    [candles, activeView],
  );
  const lastClose = navigate ? candles[total - 1]?.close : undefined;
  const geometry = useMemo(
    () =>
      buildChartLayout(drawn, {
        width: size.width,
        height: size.height,
        axisWidth: chartLayout.axisWidth,
        axisHeight: chartLayout.axisHeight,
        timeframe,
        axisSide,
        style,
        reference,
        lastPrice: showLastPrice,
        lastClose,
        columns: activeView?.count,
      }),
    [drawn, size.width, size.height, timeframe, axisSide, style, reference, showLastPrice, lastClose, activeView],
  );
  // Read by the gesture handlers without re-binding them on every frame.
  const geometryRef = useRef(geometry);
  geometryRef.current = geometry;
  const drawnRef = useRef(drawn);
  drawnRef.current = drawn;
  const viewRef = useRef(activeView);
  viewRef.current = activeView;
  const totalRef = useRef(total);
  totalRef.current = total;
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
    onScrubRef.current?.(drawnRef.current[index] ?? null);
  }, []);
  const clearScrub = useCallback((): void => {
    setScrub(null);
    onScrubRef.current?.(null);
  }, []);
  const clearHold = useCallback((): void => {
    const gesture = gestureRef.current;
    if (gesture.kind === 'hold') clearTimeout(gesture.timer);
  }, []);
  const beginPinch = useCallback((points: Point[]): void => {
    const current = geometryRef.current;
    const currentView = viewRef.current;
    const [first, second] = points;
    if (!current || !currentView || !first || !second) return;
    const fraction = plotFraction(current, (first.x + second.x) / 2 - originRef.current);
    gestureRef.current = {
      kind: 'pinch',
      startDistance: Math.max(1, distance(first, second)),
      view: currentView,
      focalIndex: currentView.start + fraction * currentView.count,
    };
  }, []);

  // The plot's window x, so a finger's pageX becomes a plot x. Measured when the plot lays
  // out and again on every touch; the gesture itself never waits on the measurement.
  const measureOrigin = useCallback((): void => {
    containerRef.current?.measureInWindow((x) => {
      originRef.current = x;
    });
  }, []);

  const handleGrant = useCallback(
    (event: GestureResponderEvent): void => {
      const points = touchPoints(event);
      const first = points[0];
      if (!first) return;
      measureOrigin();
      if (!navigate) {
        gestureRef.current = { kind: 'scrub' };
        updateScrub(first.x);
        return;
      }
      if (points.length >= 2) {
        beginPinch(points);
        return;
      }
      const currentView = viewRef.current;
      if (!currentView) return;
      const timer = setTimeout(() => {
        gestureRef.current = { kind: 'scrub' };
        updateScrub(first.x);
      }, LONG_PRESS_MS);
      gestureRef.current = { kind: 'hold', start: first, view: currentView, timer };
    },
    [navigate, beginPinch, measureOrigin, updateScrub],
  );

  // A second finger landing while the first is held: the pinch starts at their real spread.
  const handleStart = useCallback(
    (event: GestureResponderEvent): void => {
      if (!navigate) return;
      const points = touchPoints(event);
      if (points.length < 2 || gestureRef.current.kind === 'pinch') return;
      clearHold();
      beginPinch(points);
    },
    [navigate, beginPinch, clearHold],
  );

  const handleMove = useCallback(
    (event: GestureResponderEvent): void => {
      const points = touchPoints(event);
      const first = points[0];
      const current = geometryRef.current;
      if (!first || !current) return;
      let gesture = gestureRef.current;
      if (!navigate) {
        if (gesture.kind === 'scrub') updateScrub(first.x);
        return;
      }
      if (points.length >= 2) {
        if (gesture.kind !== 'pinch') {
          clearHold();
          beginPinch(points);
          gesture = gestureRef.current;
        }
        const second = points[1];
        if (gesture.kind !== 'pinch' || !second) return;
        const scale = distance(first, second) / gesture.startDistance;
        const fraction = plotFraction(current, (first.x + second.x) / 2 - originRef.current);
        setView(pinchViewport(gesture.view, scale, gesture.focalIndex, fraction, totalRef.current));
        return;
      }
      if (gesture.kind === 'pinch') {
        // The second finger lifted: carry on panning from where the pinch left the window.
        const currentView = viewRef.current;
        if (!currentView) return;
        gesture = { kind: 'pan', startX: first.x, view: currentView };
        gestureRef.current = gesture;
      }
      if (gesture.kind === 'scrub') {
        updateScrub(first.x);
        return;
      }
      if (gesture.kind === 'hold') {
        if (Math.abs(first.x - gesture.start.x) < DRAG_SLOP && Math.abs(first.y - gesture.start.y) < DRAG_SLOP) {
          return;
        }
        clearTimeout(gesture.timer);
        gesture = { kind: 'pan', startX: gesture.start.x, view: gesture.view };
        gestureRef.current = gesture;
      }
      if (gesture.kind === 'pan') {
        const draggedBars = Math.round((first.x - gesture.startX) / current.pitch);
        setView(panViewport(gesture.view, draggedBars, totalRef.current));
      }
    },
    [navigate, beginPinch, clearHold, updateScrub],
  );

  const handleEnd = useCallback((): void => {
    clearHold();
    if (gestureRef.current.kind === 'scrub') clearScrub();
    gestureRef.current = { kind: 'idle' };
  }, [clearHold, clearScrub]);

  useEffect(() => clearHold, [clearHold]);

  const scrubbed = scrub !== null ? drawn[scrub] : undefined;
  const scrubShape = scrub !== null ? geometry?.candles[scrub] : undefined;
  const lineColor = geometry?.direction === 'down' ? colors.negative : colors.positive;
  const lastPriceColor =
    geometry?.lastPrice?.direction === 'down' ? colors.negative : colors.positive;

  return (
    <View
      ref={containerRef}
      testID={testID}
      style={[styles.plot, WEB_TOUCH_STYLE]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        measureOrigin();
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
      onResponderStart={handleStart}
      onResponderMove={handleMove}
      onResponderRelease={handleEnd}
      onResponderTerminate={handleEnd}
    >
      {activeView ? (
        <View
          testID="chart-viewport"
          accessibilityLabel={`Showing bars ${activeView.start + 1} to ${Math.min(total, activeView.start + activeView.count)} of ${total}`}
          style={styles.marker}
        />
      ) : null}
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
          {geometry.lastPrice?.inRange ? (
            <Line
              x1={0}
              y1={geometry.lastPrice.y}
              x2={geometry.plotWidth}
              y2={geometry.lastPrice.y}
              stroke={lastPriceColor}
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
                fill={lastPriceColor}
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
  marker: { position: 'absolute', width: 0, height: 0, overflow: 'hidden' },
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
