import { memo, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { colors, typography } from '../../../theme/tokens';
import { buildChartLayout } from '../lib/chart-geometry';
import { chartLayout } from '../lib/chart-tokens';
import type { Candle, Timeframe } from '../types/chart';

/** The plot measures itself: the chart is whatever height the screen has left. */
export const CandleChart = memo(function CandleChart({
  candles,
  timeframe,
  dimmed,
  label,
}: {
  candles: readonly Candle[];
  timeframe: Timeframe;
  dimmed: boolean;
  label: string;
}): React.JSX.Element {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const layout = useMemo(
    () =>
      buildChartLayout(candles, {
        width: size.width,
        height: size.height,
        axisWidth: chartLayout.axisWidth,
        axisHeight: chartLayout.axisHeight,
        timeframe,
      }),
    [candles, size.width, size.height, timeframe],
  );

  return (
    <View
      testID="candle-chart"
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
    >
      {layout ? (
        <Svg
          width={size.width}
          height={size.height}
          opacity={dimmed ? chartLayout.dimmedOpacity : 1}
          accessibilityRole="image"
          accessibilityLabel={label}
        >
          {layout.priceTicks.map((tick) => (
            <Line
              key={`grid-${tick.y}`}
              x1={0}
              y1={tick.y}
              x2={layout.plotWidth}
              y2={tick.y}
              stroke={colors.divider}
              strokeWidth={1}
            />
          ))}
          {layout.candles.map((shape, index) => {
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
          })}
          {layout.candles.map((shape, index) => (
            <Line
              key={`wick-${index}`}
              x1={shape.centre}
              y1={shape.wickTop}
              x2={shape.centre}
              y2={shape.wickBottom}
              stroke={shape.direction === 'down' ? colors.negative : colors.positive}
              strokeWidth={1}
            />
          ))}
          {layout.priceTicks.map((tick) => (
            <SvgText
              key={`price-${tick.y}`}
              x={layout.plotWidth + chartLayout.axisInset}
              y={tick.y + 4}
              fill={colors.muted}
              fontSize={typography.caption}
            >
              {tick.label}
            </SvgText>
          ))}
          {layout.timeTicks.map((tick) => (
            <SvgText
              key={`time-${tick.x}-${tick.label}`}
              x={tick.x}
              y={size.height - chartLayout.timeLabelBaseline}
              fill={colors.muted}
              fontSize={typography.caption}
              textAnchor={tick.anchor}
            >
              {tick.label}
            </SvgText>
          ))}
        </Svg>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  // The canvas is sized from the measurement of the previous frame, so on a rotation or
  // a resize it is briefly wider than the screen. Clipping keeps that frame from making
  // the document scroll sideways.
  plot: { flex: 1, minHeight: 0, overflow: 'hidden' },
});
