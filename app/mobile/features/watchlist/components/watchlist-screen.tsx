import { useCallback, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { colors, layout, typography } from '../../../theme/tokens';
import { buildWatchlistSections } from '../lib/watchlist-selectors';
import { collectionStatus } from '../lib/quote-status';
import { useWatchlistQuotes } from '../lib/use-watchlist-quotes';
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

function QuoteFooter(): React.JSX.Element {
  return <Text style={styles.footer}>Market data · Prices may be delayed</Text>;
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

export function WatchlistScreen({ onMenuPress }: { onMenuPress: () => void }): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const listRef = useRef<SectionList<WatchlistAsset, WatchlistSection>>(null);
  const [tab, setTab] = useState<WatchlistTab>('Watchlist');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<WatchlistSort>('default');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const { assets, refreshing, refresh } = useWatchlistQuotes(tab);
  const selectedAsset = assets.find((asset) => asset.symbol === selectedSymbol) ?? null;
  const sections = useMemo(
    () => buildWatchlistSections(assets, tab, query, sort),
    [assets, tab, query, sort],
  );
  const status = collectionStatus(
    buildWatchlistSections(assets, tab, '', 'default').flatMap((section) => section.data),
    refreshing,
  );

  const handleAssetPress = useCallback((asset: WatchlistAsset): void => {
    Keyboard.dismiss();
    setSelectedSymbol(asset.symbol);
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
      <View style={styles.quoteStatus}>
        <Text style={styles.statusText} accessibilityLiveRegion="polite">
          {status}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh quotes"
          disabled={refreshing}
          onPress={refresh}
          style={({ pressed }) => [styles.refresh, pressed && styles.refreshPressed]}
        >
          <Text style={[styles.refreshText, refreshing && styles.refreshDisabled]}>Refresh</Text>
        </Pressable>
      </View>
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
        refreshing={refreshing}
        onRefresh={refresh}
        ListFooterComponent={sections.length > 0 ? QuoteFooter : null}
      />
      <BottomNavigation onWatchlistPress={handleWatchlistPress} onMenuPress={onMenuPress} />
      <WatchlistSheets
        selectedAsset={selectedAsset}
        optionsOpen={optionsOpen}
        sort={sort}
        onQuoteClose={() => setSelectedSymbol(null)}
        onOptionsClose={() => setOptionsOpen(false)}
        onSortChange={handleSortChange}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  list: { flex: 1 },
  quoteStatus: {
    minHeight: layout.touch,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: layout.inset,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
  },
  statusText: { flex: 1, color: colors.muted, fontSize: typography.caption, lineHeight: 16 },
  refresh: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: 14,
  },
  refreshPressed: { backgroundColor: colors.selected },
  refreshText: { color: colors.foreground, fontSize: typography.caption, fontWeight: '600' },
  refreshDisabled: { opacity: layout.disabledOpacity },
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
