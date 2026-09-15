import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon } from '../../../components/icon';
import { Sheet } from '../../../components/sheet';
import { colors, layout, typography } from '../../../theme/tokens';
import type { SymbolSearchResult } from '../api/search-api';
import { searchResultAsset } from '../api/search-api';
import { useSymbolSearch, type SearchMarket } from '../lib/use-symbol-search';
import { AssetBadge } from '../../watchlist/components/asset-badge';

const MARKETS: readonly { id: SearchMarket; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'crypto', label: 'Crypto' },
];

const KIND_LABELS = { stock: 'Stock', index: 'Index', crypto: 'Crypto' } as const;

function ResultRow({
  result,
  onResultSelect,
}: {
  result: SymbolSearchResult;
  onResultSelect: (result: SymbolSearchResult) => void;
}): React.JSX.Element {
  const asset = searchResultAsset(result);
  const symbol = asset.displaySymbol ?? asset.symbol;
  return (
    <Pressable
      testID="search-result"
      accessibilityRole="button"
      accessibilityLabel={`${symbol}, ${result.name}, ${result.exchange || KIND_LABELS[result.kind]}`}
      accessibilityHint="Charts this symbol"
      onPress={() => onResultSelect(result)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <AssetBadge asset={asset} />
      <View style={styles.copy}>
        <Text numberOfLines={1} style={styles.symbol}>
          {symbol}
        </Text>
        <Text numberOfLines={1} style={styles.name}>
          {result.name}
        </Text>
      </View>
      <View style={styles.venue}>
        <Text numberOfLines={1} style={styles.exchange}>
          {result.exchange || KIND_LABELS[result.kind]}
        </Text>
        <Text style={styles.kind}>{KIND_LABELS[result.kind]}</Text>
      </View>
    </Pressable>
  );
}

/** Full-height symbol search: the field, the market tabs, then rows from both sources. */
export function SymbolSearchSheet({
  visible,
  onResultSelect,
  onSheetClose,
}: {
  visible: boolean;
  onResultSelect: (result: SymbolSearchResult) => void;
  onSheetClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      visible={visible}
      variant="full"
      scroll={false}
      title="Search symbol"
      closeLabel="Close search"
      onSheetClose={onSheetClose}
      testID="symbol-search-sheet"
      header={null}
    >
      {visible ? <SearchBody onResultSelect={onResultSelect} onSheetClose={onSheetClose} /> : null}
    </Sheet>
  );
}

function SearchBody({
  onResultSelect,
  onSheetClose,
}: {
  onResultSelect: (result: SymbolSearchResult) => void;
  onSheetClose: () => void;
}): React.JSX.Element {
  const search = useSymbolSearch();
  const message =
    search.status === 'idle'
      ? 'Type a symbol or company name.'
      : search.status === 'searching' && search.results.length === 0
        ? 'Searching…'
        : search.status === 'error' && search.results.length === 0
          ? 'Search unavailable. Check your connection and try again.'
          : search.status === 'ready' && search.results.length === 0
            ? 'No symbols found.'
            : null;
  return (
    <View style={styles.body}>
      <View style={styles.bar}>
        <View style={styles.field}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput
            autoFocus
            testID="symbol-search-input"
            accessibilityLabel="Search symbol or name"
            placeholder="Search symbol or name"
            placeholderTextColor={colors.muted}
            value={search.query}
            onChangeText={search.setQuery}
            autoCorrect={false}
            autoCapitalize="characters"
            returnKeyType="search"
            style={styles.input}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close search"
          onPress={onSheetClose}
          style={({ pressed }) => [styles.close, pressed && styles.rowPressed]}
        >
          <Text style={styles.closeLabel}>Close</Text>
        </Pressable>
      </View>
      <View style={styles.tabs} accessibilityRole="tablist">
        {MARKETS.map((market) => {
          const active = market.id === search.market;
          return (
            <Pressable
              key={market.id}
              accessibilityRole="tab"
              accessibilityLabel={market.label}
              accessibilityState={{ selected: active }}
              aria-selected={active}
              onPress={() => search.setMarket(market.id)}
              style={({ pressed }) => [styles.tab, (active || pressed) && styles.tabActive]}
            >
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{market.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {message ? (
        <Text testID="search-message" style={styles.message} accessibilityLiveRegion="polite">
          {message}
        </Text>
      ) : (
        <FlatList
          testID="search-results"
          data={search.results}
          keyExtractor={(result) => result.id}
          renderItem={({ item }) => <ResultRow result={item} onResultSelect={onResultSelect} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          style={styles.list}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, minHeight: 0 },
  bar: { minHeight: layout.topbar, flexDirection: 'row', alignItems: 'center', gap: 4 },
  field: {
    flex: 1,
    minWidth: 0,
    minHeight: layout.touch,
    borderRadius: 10,
    backgroundColor: colors.selected,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 10,
    paddingRight: 10,
    color: colors.foreground,
    fontSize: typography.detail,
  },
  close: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: layout.chipRadius,
  },
  closeLabel: { color: colors.foreground, fontSize: typography.detail, fontWeight: '600' },
  tabs: { height: layout.tabs, flexDirection: 'row', alignItems: 'center', gap: 10 },
  tab: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 14 },
  tabActive: { backgroundColor: colors.selected },
  tabLabel: { color: colors.muted, fontSize: 17, fontWeight: '600' },
  tabLabelActive: { color: colors.foreground },
  list: { flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.row,
    paddingVertical: 8,
    gap: layout.gap,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
  },
  rowPressed: { backgroundColor: colors.selected },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  symbol: { color: colors.foreground, fontSize: typography.label, fontWeight: '500' },
  name: { color: colors.muted, fontSize: typography.detail },
  venue: { alignItems: 'flex-end', flexShrink: 0 },
  exchange: { color: colors.foreground, fontSize: typography.detail },
  kind: { color: colors.muted, fontSize: typography.caption, lineHeight: 16 },
  message: {
    color: colors.muted,
    fontSize: typography.detail,
    textAlign: 'center',
    paddingVertical: 40,
    paddingHorizontal: layout.inset,
  },
});
