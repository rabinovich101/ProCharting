import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { colors, layout } from '../../../theme/tokens';
import { WATCHLIST_TABS } from '../data/default-watchlist';
import type { WatchlistTabsProps } from '../types/component-props';

export function WatchlistTabs({ selected, onTabSelect }: WatchlistTabsProps): React.JSX.Element {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.content}
      accessibilityLabel="Watchlist collections"
    >
      {WATCHLIST_TABS.map((tab) => (
        <Pressable
          key={tab}
          accessibilityRole="button"
          accessibilityLabel={`${tab} list`}
          accessibilityState={{ selected: tab === selected }}
          aria-pressed={tab === selected}
          onPress={() => onTabSelect(tab)}
          style={({ pressed }) => [styles.tab, (tab === selected || pressed) && styles.selected]}
        >
          <Text style={[styles.label, tab === selected && styles.selectedLabel]}>{tab}</Text>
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
