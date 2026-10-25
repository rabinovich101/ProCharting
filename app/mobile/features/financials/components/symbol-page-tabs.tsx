import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import type { SymbolPageTab, SymbolPageTabId } from '../lib/symbol-page-tabs';

/**
 * The page tabs under the symbol page's quote: 16/600 labels 24 apart in 44px rows over a 4px
 * track across the inset; the open tab's 4px ink bar spans its label. The row scrolls sideways if
 * it ever outgrows the screen.
 */
export function SymbolPageTabs({
  tabs,
  selected,
  onTabSelect,
}: {
  tabs: readonly SymbolPageTab[];
  selected: SymbolPageTabId;
  onTabSelect: (tab: SymbolPageTabId) => void;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <View style={styles.track} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.content}
        accessibilityRole="tablist"
        accessibilityLabel="Symbol sections"
      >
        {tabs.map((tab) => {
          const isSelected = tab.id === selected;
          return (
            <Pressable
              key={tab.id}
              testID={`symbol-tab-${tab.id}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: isSelected }}
              aria-selected={isSelected}
              onPress={() => onTabSelect(tab.id)}
              style={styles.tab}
            >
              {({ pressed }) => (
                <>
                  <Text style={styles.label}>{tab.label}</Text>
                  <View
                    style={[
                      styles.bar,
                      isSelected ? styles.barSelected : pressed ? styles.barPressed : null,
                    ]}
                  />
                </>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { marginTop: finLayout.tabRowTop },
  track: {
    position: 'absolute',
    left: layout.inset,
    right: layout.inset,
    bottom: 0,
    height: finLayout.tabBar,
    borderRadius: finLayout.tabBar / 2,
    backgroundColor: FIN_COLORS.rule,
  },
  content: { gap: finLayout.tabGap, paddingHorizontal: layout.inset },
  tab: {
    minHeight: layout.touch,
    paddingTop: finLayout.tabTop,
    paddingBottom: finLayout.tabBottom,
  },
  label: { color: FIN_COLORS.ink, fontWeight: '600', ...finType.tab },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: finLayout.tabBar,
    borderRadius: finLayout.tabBar / 2,
  },
  barSelected: { backgroundColor: FIN_COLORS.ink },
  barPressed: { backgroundColor: FIN_COLORS.ruleStrong },
});
