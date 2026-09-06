import { useCallback, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { colors, layout, typography } from '../../../theme/tokens';
import { DEMO_ASSETS } from '../data/demo-watchlist';
import { buildWatchlistSections } from '../lib/watchlist-selectors';
import type {
  WatchlistAsset,
  WatchlistSection,
  WatchlistSort,
  WatchlistTab,
} from '../types/watchlist';
import { QuoteRow } from './quote-row';
import { WatchlistHeader } from './watchlist-header';
import { WatchlistSheets } from './watchlist-sheets';
import { WatchlistTabs } from './watchlist-tabs';

function EmptyWatchlist(): React.JSX.Element {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>No symbols found</Text>
      <Text style={styles.emptyHint}>Try another symbol or company name.</Text>
    </View>
  );
}

function DemoFooter(): React.JSX.Element {
  return <Text style={styles.footer}>Demo data · Not live market prices</Text>;
}

function SectionHeader({ section }: { section: WatchlistSection }): React.JSX.Element | null {
  return section.title ? (
    <Text style={styles.section} accessibilityRole="header">
      {section.title}
    </Text>
  ) : null;
}

function assetKey(asset: WatchlistAsset): string {
  return asset.symbol;
}

export function WatchlistScreen(): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const listRef = useRef<SectionList<WatchlistAsset, WatchlistSection>>(null);
  const [tab, setTab] = useState<WatchlistTab>('Watchlist');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<WatchlistSort>('default');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<WatchlistAsset | null>(null);
  const sections = useMemo(
    () => buildWatchlistSections(DEMO_ASSETS, tab, query, sort),
    [tab, query, sort],
  );

  const handleAssetPress = useCallback((asset: WatchlistAsset): void => {
    Keyboard.dismiss();
    setSelectedAsset(asset);
  }, []);
  const renderAsset = useCallback(
    ({ item }: { item: WatchlistAsset }): React.JSX.Element => (
      <QuoteRow asset={item} onAssetPress={handleAssetPress} />
    ),
    [handleAssetPress],
  );

  function handleSearchToggle(): void {
    setSearching((previous) => !previous);
    setQuery('');
    Keyboard.dismiss();
  }

  function handleTabSelect(nextTab: WatchlistTab): void {
    setTab(nextTab);
    setQuery('');
    Keyboard.dismiss();
  }

  function handleWatchlistPress(): void {
    setTab('Watchlist');
    setQuery('');
    setSearching(false);
    Keyboard.dismiss();
    listRef.current?.getScrollResponder()?.scrollTo({ y: 0, animated: true });
  }

  function handleSortChange(nextSort: WatchlistSort): void {
    setSort(nextSort);
    setOptionsOpen(false);
  }

  return (
    <View
      testID="watchlist-screen"
      style={[
        styles.screen,
        {
          paddingTop: Math.max(insets.top, 12),
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <WatchlistHeader
        searching={searching}
        query={query}
        onQueryChange={setQuery}
        onSearchToggle={handleSearchToggle}
        onOptionsOpen={() => {
          Keyboard.dismiss();
          setOptionsOpen(true);
        }}
      />
      <WatchlistTabs selected={tab} onTabSelect={handleTabSelect} />
      <SectionList
        ref={listRef}
        key={`${tab}:${sort}:${query}`}
        testID="watchlist-quotes"
        style={styles.list}
        sections={sections}
        keyExtractor={assetKey}
        renderItem={renderAsset}
        renderSectionHeader={SectionHeader}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={Platform.OS !== 'web'}
        initialNumToRender={16}
        maxToRenderPerBatch={12}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={EmptyWatchlist}
        ListFooterComponent={sections.length > 0 ? DemoFooter : null}
      />
      <BottomNavigation onWatchlistPress={handleWatchlistPress} />
      <WatchlistSheets
        selectedAsset={selectedAsset}
        optionsOpen={optionsOpen}
        sort={sort}
        onQuoteClose={() => setSelectedAsset(null)}
        onOptionsClose={() => setOptionsOpen(false)}
        onSortChange={handleSortChange}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  list: { flex: 1 },
  section: {
    color: colors.muted,
    fontSize: typography.group,
    fontWeight: '600',
    paddingHorizontal: layout.inset,
    paddingTop: 12,
    paddingBottom: 8,
  },
  empty: { paddingHorizontal: layout.inset, paddingVertical: 64, alignItems: 'center', gap: 8 },
  emptyTitle: { color: colors.foreground, fontSize: typography.label, fontWeight: '500' },
  emptyHint: { color: colors.muted, fontSize: typography.detail, textAlign: 'center' },
  footer: {
    paddingHorizontal: layout.inset,
    paddingVertical: 24,
    color: colors.muted,
    fontSize: typography.caption,
    textAlign: 'center',
  },
});
