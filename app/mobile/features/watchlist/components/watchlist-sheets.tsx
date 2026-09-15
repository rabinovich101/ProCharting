import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../../../components/icon';
import { Sheet } from '../../../components/sheet';
import { colors, typography } from '../../../theme/tokens';
import type { WatchlistSheetsProps } from '../types/component-props';
import type { WatchlistSort } from '../types/watchlist';

const sortOptions: { value: WatchlistSort; label: string }[] = [
  { value: 'default', label: 'Original order' },
  { value: 'symbol', label: 'Symbol A–Z' },
  { value: 'change', label: 'Biggest gainers' },
];

export function WatchlistSheets({
  optionsOpen,
  sort,
  onOptionsClose,
  onSortChange,
}: WatchlistSheetsProps): React.JSX.Element {
  return (
    <Sheet
      visible={optionsOpen}
      title="Sort watchlist"
      closeLabel="Close watchlist options"
      onSheetClose={onOptionsClose}
    >
      <Text style={styles.description}>Choose the order within each section.</Text>
      <View accessibilityRole="radiogroup">
        {sortOptions.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: sort === option.value }}
            aria-checked={sort === option.value}
            onPress={() => onSortChange(option.value)}
            style={[styles.option, sort === option.value && styles.selected]}
          >
            <Text style={styles.optionLabel}>{option.label}</Text>
            {sort === option.value ? <Icon name="check" size={20} /> : null}
          </Pressable>
        ))}
      </View>
      <Text style={styles.note}>Changes last for this session.</Text>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  description: { color: colors.muted, fontSize: typography.detail, marginBottom: 16 },
  option: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    borderRadius: 8,
    marginBottom: 4,
  },
  selected: { backgroundColor: colors.selected },
  optionLabel: { color: colors.foreground, fontSize: typography.label },
  note: { color: colors.muted, fontSize: typography.caption, lineHeight: 18, marginVertical: 20 },
});
