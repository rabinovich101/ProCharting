import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../../../components/icon';
import { colors, layout } from '../../../theme/tokens';
import { CHART_RANGES } from '../lib/timeframes';
import type { RangeId } from '../types/chart';

/** The symbol page's range row: eight pills and the expand target into the Chart tab. */
export function RangeBar({
  selected,
  onRangeSelect,
  onExpand,
}: {
  selected: RangeId;
  onRangeSelect: (range: RangeId) => void;
  onExpand: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <ScrollView
        testID="symbol-ranges"
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        accessibilityRole="radiogroup"
      >
        {CHART_RANGES.map((range) => {
          const active = range.id === selected;
          return (
            <Pressable
              key={range.id}
              accessibilityRole="radio"
              accessibilityLabel={range.id}
              accessibilityState={{ checked: active }}
              aria-checked={active}
              onPress={() => onRangeSelect(range.id)}
              style={({ pressed }) => [styles.range, (active || pressed) && styles.selected]}
            >
              <Text
                maxFontSizeMultiplier={1.2}
                style={[styles.label, active && styles.selectedLabel]}
              >
                {range.id}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable
        testID="symbol-expand"
        accessibilityRole="button"
        accessibilityLabel="Open full chart"
        onPress={onExpand}
        style={({ pressed }) => [styles.expand, pressed && styles.selected]}
      >
        <Icon name="expand" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    height: layout.tabs,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: layout.inset,
    paddingRight: 6,
  },
  scroll: { flex: 1, flexGrow: 1 },
  content: { alignItems: 'center', gap: 2, minHeight: layout.tabs },
  range: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 9,
    borderRadius: layout.chipRadius,
  },
  selected: { backgroundColor: colors.selected },
  label: { color: colors.muted, fontSize: 15, fontWeight: '600' },
  selectedLabel: { color: colors.foreground },
  expand: {
    width: layout.touch,
    height: layout.touch,
    borderRadius: layout.chipRadius,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
