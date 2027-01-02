import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { searchResultAsset, type SymbolSearchResult } from '../../chart/api/search-api';
import { getQuoteRequest } from '../api/watchlist-api';
import { ChartScreen } from '../../chart/components/chart-screen';
import { SymbolScreen } from '../../chart/components/symbol-screen';
import { useSymbolQuote } from '../../chart/lib/use-symbol-quote';
import { colors, layout, typography } from '../../../theme/tokens';
import { buildWatchlistSections } from '../lib/watchlist-selectors';
import { collectionStatus } from '../lib/quote-status';
import type { QuoteBook } from '../lib/quote-book';
import { useReduceMotion } from '../lib/use-reduce-motion';
import { useLiveAsset, useWatchlistQuotes } from '../lib/use-watchlist-quotes';
import { useAccountWatchlists } from '../lib/use-account-watchlists';
import { accountWatchlistAssets, buildAccountWatchlistSections } from '../lib/account-watchlists';
import { DEFAULT_ASSETS, DEFAULT_WATCHLIST } from '../data/default-watchlist';
import type { WatchlistAsset, WatchlistSection, WatchlistSort } from '../types/watchlist';
import { QuoteRow } from './quote-row';
import { WatchlistHeader } from './watchlist-header';
import { WatchlistSheets } from './watchlist-sheets';
import { WatchlistTabs } from './watchlist-tabs';

const SAMPLE_TABS = [DEFAULT_WATCHLIST];

function EmptyWatchlist({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyHint}>{hint}</Text>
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

/** Hands the open symbol's newest quote to its screen, so a tick does not redraw the list. */
function LiveAsset({
  book,
  asset,
  children,
}: {
  book: QuoteBook;
  asset: WatchlistAsset;
  children: (asset: WatchlistAsset) => React.JSX.Element;
}): React.JSX.Element {
  return children(useLiveAsset(book, asset));
}

function assetKey(asset: WatchlistAsset): string {
  return asset.symbol;
}

export function WatchlistScreen({
  onMenuPress,
  userId,
  authReady,
}: {
  onMenuPress: () => void;
  userId: string | null;
  authReady: boolean;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const listRef = useRef<SectionList<WatchlistAsset, WatchlistSection>>(null);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<WatchlistSort>('default');
  const [optionsOpen, setOptionsOpen] = useState(false);
  // The charted symbol outlives its screens so the bottom bar's Chart cell can reopen it.
  const [chartedSymbol, setChartedSymbol] = useState<string | null>(null);
  // A symbol picked from search that the collection does not carry; quoted on its own.
  const [searchedAsset, setSearchedAsset] = useState<WatchlistAsset | null>(null);
  const [route, setRoute] = useState<'symbol' | 'chart' | null>(null);
  const account = useAccountWatchlists(userId);
  const activeList =
    account.lists.find((list) => list.id === selectedListId) ??
    account.lists.find((list) => list.id === account.activeId) ??
    account.lists[0];
  // Signed out there is one collection, so its members are the seed itself.
  const sourceAssets = useMemo(
    () => (userId ? accountWatchlistAssets(activeList) : authReady ? DEFAULT_ASSETS : []),
    [userId, authReady, activeList],
  );
  const quotes = useWatchlistQuotes(sourceAssets);
  const { assets, ranked, book } = quotes;
  const reduceMotion = useReduceMotion();
  const refreshing = quotes.refreshing || account.refreshing;
  function refresh(): void {
    account.refresh();
    quotes.refresh();
  }
  // Only a pull opens the list's spinner: for any other refresh iOS scrolls the list to show it
  // and never scrolls back.
  const [pulled, setPulled] = useState(false);
  if (pulled && !refreshing) setPulled(false);
  function handlePull(): void {
    setPulled(true);
    refresh();
  }
  const quotedSearch = useSymbolQuote(searchedAsset);
  const chartedAsset =
    assets.find((asset) => asset.symbol === chartedSymbol) ??
    (quotedSearch && quotedSearch.symbol === chartedSymbol ? quotedSearch : null);
  // Chart opens the last charted symbol, or the collection's first row before any was.
  const chartTarget = chartedAsset ?? assets[0] ?? null;
  const sections = useMemo(
    () =>
      userId
        ? buildAccountWatchlistSections(activeList, ranked, query, sort)
        : buildWatchlistSections(ranked, query, sort),
    [userId, activeList, ranked, query, sort],
  );
  const status = !authReady
    ? 'Connecting to your account…'
    : userId
      ? (account.error ??
        (account.loading ? 'Loading your watchlists…' : collectionStatus(assets, refreshing)))
      : `${collectionStatus(assets, refreshing)} · Sample watchlist · Sign in to sync your account`;
  const emptyTitle =
    !authReady || account.loading
      ? 'Loading your watchlists…'
      : account.error && account.lists.length === 0
        ? 'Watchlists unavailable'
        : query.trim()
          ? 'No symbols found'
          : userId && account.lists.length === 0
            ? 'No saved watchlists'
            : 'This watchlist is empty';
  const emptyHint = account.error
    ? 'Tap Refresh to try again.'
    : query.trim()
      ? 'Try another symbol or company name.'
      : userId
        ? 'Save your watchlist on the website, then refresh here.'
        : 'Open Menu to connect to your account.';

  const handleAssetPress = useCallback((asset: WatchlistAsset): void => {
    Keyboard.dismiss();
    setChartedSymbol(asset.symbol);
    setRoute('symbol');
  }, []);
  const handleSymbolSelect = useCallback(
    (result: SymbolSearchResult): void => {
      const member = assets.find((asset) => {
        const request = getQuoteRequest(asset);
        return (
          request !== null &&
          request.venue === result.quoteRequest.venue &&
          request.symbol === result.quoteRequest.symbol
        );
      });
      if (member) {
        setChartedSymbol(member.symbol);
        return;
      }
      const searched = searchResultAsset(result);
      setSearchedAsset(searched);
      setChartedSymbol(searched.symbol);
    },
    [assets],
  );
  function handleChartPress(): void {
    if (!chartTarget) return;
    Keyboard.dismiss();
    setChartedSymbol(chartTarget.symbol);
    setRoute('chart');
  }
  const renderAsset = useCallback(
    ({ item }: { item: WatchlistAsset }): React.JSX.Element => (
      <QuoteRow
        asset={item}
        book={book}
        reduceMotion={reduceMotion}
        onAssetPress={handleAssetPress}
      />
    ),
    [book, reduceMotion, handleAssetPress],
  );

  function handleSearchToggle(): void {
    setSearching((previous) => !previous);
    setQuery('');
    Keyboard.dismiss();
  }

  function handleTabSelect(nextTab: string): void {
    if (userId) setSelectedListId(nextTab);
    setQuery('');
    Keyboard.dismiss();
  }

  function handleWatchlistPress(): void {
    setQuery('');
    setSearching(false);
    Keyboard.dismiss();
    listRef.current?.getScrollResponder()?.scrollTo({ y: 0, animated: true });
  }

  function handleSortChange(nextSort: WatchlistSort): void {
    book.rank();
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
      <WatchlistTabs
        tabs={userId ? account.lists : authReady ? SAMPLE_TABS : []}
        selected={userId ? (activeList?.id ?? null) : DEFAULT_WATCHLIST.id}
        onTabSelect={handleTabSelect}
      />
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
        key={`${userId ? activeList?.id : DEFAULT_WATCHLIST.id}:${sort}:${query}`}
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
        ListEmptyComponent={<EmptyWatchlist title={emptyTitle} hint={emptyHint} />}
        refreshing={pulled && refreshing}
        onRefresh={handlePull}
        ListFooterComponent={sections.length > 0 ? QuoteFooter : null}
      />
      <BottomNavigation
        selected="Watchlist"
        chartEnabled={chartTarget !== null}
        onWatchlistPress={handleWatchlistPress}
        onChartPress={handleChartPress}
        onMenuPress={onMenuPress}
      />
      <Modal
        visible={route !== null && chartedAsset !== null}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setRoute(null)}
      >
        {route !== null && chartedAsset ? (
          <LiveAsset book={book} asset={chartedAsset}>
            {(asset) =>
              route === 'symbol' ? (
                <SymbolScreen
                  asset={asset}
                  onBack={() => setRoute(null)}
                  onOpenChart={() => setRoute('chart')}
                  onMenuPress={() => {
                    setRoute(null);
                    onMenuPress();
                  }}
                />
              ) : (
                <ChartScreen
                  asset={asset}
                  onWatchlistPress={() => setRoute(null)}
                  onMenuPress={() => {
                    setRoute(null);
                    onMenuPress();
                  }}
                  onSymbolSelect={handleSymbolSelect}
                />
              )
            }
          </LiveAsset>
        ) : null}
      </Modal>
      <WatchlistSheets
        optionsOpen={optionsOpen}
        sort={sort}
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
