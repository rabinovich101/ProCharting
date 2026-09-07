import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { colors, layout } from '../../../theme/tokens';
import type { WatchlistTabsProps } from '../types/component-props';

export function WatchlistTabs({
  tabs,
  selected,
  onTabSelect,
}: WatchlistTabsProps): React.JSX.Element {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.content}
      accessibilityLabel="Watchlist collections"
    >
      {tabs.map((tab) => (
        <Pressable
          key={tab.id}
          accessibilityRole="button"
          accessibilityLabel={`${tab.name} list`}
          accessibilityState={{ selected: tab.id === selected }}
          aria-pressed={tab.id === selected}
          onPress={() => onTabSelect(tab.id)}
          style={({ pressed }) => [styles.tab, (tab.id === selected || pressed) && styles.selected]}
        >
          <Text style={[styles.label, tab.id === selected && styles.selectedLabel]}>
            {tab.name}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, minHeight: layout.tabs, maxHeight: layout.tabs + 10 },
  content: { alignItems: 'center', gap: 10, paddingHorizontal: layout.inset, paddingVertical: 4 },
  tab: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 13,
    borderRadius: 14,
  },
  selected: { backgroundColor: colors.selected },
  label: { color: colors.muted, fontWeight: '600', fontSize: 17 },
  selectedLabel: { color: colors.icon },
});
