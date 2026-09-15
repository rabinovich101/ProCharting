import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Sheet } from '../../../components/sheet';
import { colors, layout, typography } from '../../../theme/tokens';
import { CHART_RANGES, INTERVAL_GROUPS } from '../lib/timeframes';
import type { ChartSelection, IntervalId, RangeId } from '../types/chart';
import { SheetCaption, SheetChip } from './chart-sheet-controls';

/** Date ranges, then the intervals both history endpoints accept, grouped by unit. */
export function IntervalSheet({
  visible,
  selection,
  onRangeSelect,
  onIntervalSelect,
  onSheetClose,
}: {
  visible: boolean;
  selection: ChartSelection;
  onRangeSelect: (range: RangeId) => void;
  onIntervalSelect: (interval: IntervalId) => void;
  onSheetClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      visible={visible}
      title="Date range"
      closeLabel="Close date range"
      onSheetClose={onSheetClose}
      testID="interval-sheet"
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.ranges}
        contentContainerStyle={styles.rangeContent}
        accessibilityRole="radiogroup"
        accessibilityLabel="Date range"
      >
        {CHART_RANGES.map((range) => (
          <SheetChip
            key={range.id}
            label={range.id}
            checked={selection.kind === 'range' && selection.id === range.id}
            onPress={() => onRangeSelect(range.id)}
          />
        ))}
      </ScrollView>
      <Text style={styles.heading} accessibilityRole="header">
        Interval
      </Text>
      {INTERVAL_GROUPS.map((group) => (
        <View key={group.title}>
          <SheetCaption>{group.title}</SheetCaption>
          <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={group.title}>
            {group.ids.map((id) => (
              <SheetChip
                key={id}
                label={id}
                checked={selection.kind === 'interval' && selection.id === id}
                onPress={() => onIntervalSelect(id)}
              />
            ))}
          </View>
        </View>
      ))}
      <View style={styles.footer} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  ranges: { marginHorizontal: -layout.inset, flexGrow: 0 },
  rangeContent: { gap: 8, paddingHorizontal: layout.inset },
  heading: {
    color: colors.foreground,
    fontSize: typography.sheetTitle,
    fontWeight: '600',
    paddingTop: 16,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  footer: { height: 8 },
});
