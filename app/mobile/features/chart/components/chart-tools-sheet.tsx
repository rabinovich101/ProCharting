import { StyleSheet, View } from 'react-native';
import { Sheet } from '../../../components/sheet';
import type { ChartStyle } from '../types/chart';
import { SheetCaption, SheetTile } from './chart-sheet-controls';

const STYLES: readonly { id: ChartStyle; label: string; icon: 'candles' | 'line' | 'area' }[] = [
  { id: 'candles', label: 'Candles', icon: 'candles' },
  { id: 'line', label: 'Line', icon: 'line' },
  { id: 'area', label: 'Area', icon: 'area' },
];

/**
 * The Chart tab's tools: the recording's Analysis hub, holding only what the app has.
 * Chart type first; then the symbol's own sheets.
 */
export function ChartToolsSheet({
  visible,
  style,
  onStyleSelect,
  onDetailsPress,
  onSymbolPress,
  onIntervalPress,
  onSheetClose,
}: {
  visible: boolean;
  style: ChartStyle;
  onStyleSelect: (style: ChartStyle) => void;
  onDetailsPress: () => void;
  onSymbolPress: () => void;
  onIntervalPress: () => void;
  onSheetClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      visible={visible}
      title="Chart tools"
      closeLabel="Close chart tools"
      onSheetClose={onSheetClose}
      testID="chart-tools-sheet"
    >
      <SheetCaption>Chart type</SheetCaption>
      <View style={styles.tiles} accessibilityRole="radiogroup" accessibilityLabel="Chart type">
        {STYLES.map((entry) => (
          <SheetTile
            key={entry.id}
            testID={`chart-style-${entry.id}`}
            icon={entry.icon}
            label={entry.label}
            checked={style === entry.id}
            onPress={() => onStyleSelect(entry.id)}
          />
        ))}
      </View>
      <SheetCaption>Symbol</SheetCaption>
      <View style={styles.tiles}>
        <SheetTile testID="chart-tools-details" icon="info" label="Symbol details" onPress={onDetailsPress} />
        <SheetTile testID="chart-tools-symbol" icon="swap" label="Change symbol" onPress={onSymbolPress} />
        <SheetTile testID="chart-tools-interval" icon="clock" label="Interval" onPress={onIntervalPress} />
      </View>
      <View style={styles.footer} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', gap: 8 },
  footer: { height: 8 },
});
