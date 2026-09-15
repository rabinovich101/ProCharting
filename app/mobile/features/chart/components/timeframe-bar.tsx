import { Platform, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { colors, layout } from '../../../theme/tokens';
import { chartLayout } from '../lib/chart-tokens';
import { TIMEFRAMES } from '../lib/timeframes';
import type { TimeframeId } from '../types/chart';

/** The watchlist collection-tab recipe, carrying chart timeframes. */
export function TimeframeBar({
  selected,
  onTimeframeSelect,
}: {
  selected: TimeframeId;
  onTimeframeSelect: (timeframe: TimeframeId) => void;
}): React.JSX.Element {
  return (
    <ScrollView
      testID="chart-timeframes"
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.bar}
      contentContainerStyle={styles.content}
      accessibilityRole="tablist"
    >
      {TIMEFRAMES.map((timeframe) => {
        const active = timeframe.id === selected;
        return (
          <Pressable
            key={timeframe.id}
            accessibilityRole="tab"
            accessibilityLabel={timeframe.id}
            accessibilityState={{ selected: active }}
            aria-selected={active}
            onPress={() => onTimeframeSelect(timeframe.id)}
            style={({ pressed }) => [
              styles.timeframe,
              (active || pressed) && styles.selected,
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.label, active && styles.selectedLabel]}
            >
              {timeframe.id}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: { flexGrow: 0, flexShrink: 0, height: layout.tabs },
  content: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: layout.inset,
    ...(Platform.OS === 'web' ? {} : { minHeight: layout.tabs }),
  },
  timeframe: {
    minHeight: chartLayout.timeframeHeight,
    justifyContent: 'center',
    paddingHorizontal: chartLayout.timeframePadding,
    borderRadius: chartLayout.timeframeRadius,
  },
  selected: { backgroundColor: colors.selected },
  label: {
    color: colors.muted,
    fontSize: chartLayout.timeframeLabelSize,
    fontWeight: '600',
  },
  selectedLabel: { color: colors.foreground },
});
