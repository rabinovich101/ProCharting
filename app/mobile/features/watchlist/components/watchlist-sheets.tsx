import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../../../components/icon';
import { Sheet } from '../../../components/sheet';
import { colors, layout, typography } from '../../../theme/tokens';
import { formatChange, formatPercent, formatPrice } from '../lib/watchlist-selectors';
import { marketSessionLabel, quoteStatusLabel } from '../lib/quote-status';
import type { WatchlistSheetsProps } from '../types/component-props';
import type { WatchlistSort } from '../types/watchlist';
import { AssetBadge } from './asset-badge';

const sortOptions: { value: WatchlistSort; label: string }[] = [
  { value: 'default', label: 'Original order' },
  { value: 'symbol', label: 'Symbol A–Z' },
  { value: 'change', label: 'Biggest gainers' },
];

export function WatchlistSheets({
  selectedAsset,
  optionsOpen,
  sort,
  onQuoteClose,
  onOptionsClose,
  onSortChange,
}: WatchlistSheetsProps): React.JSX.Element {
  return (
    <>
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
      <Sheet
        visible={selectedAsset !== null}
        title={selectedAsset?.displaySymbol ?? selectedAsset?.symbol ?? 'Quote details'}
        closeLabel="Close quote details"
        onSheetClose={onQuoteClose}
      >
        {selectedAsset ? (
          <View style={styles.details}>
            <View style={styles.identity}>
              <AssetBadge asset={selectedAsset} />
              <Text style={styles.company}>{selectedAsset.name}</Text>
            </View>
            <Text selectable style={styles.price}>
              {formatPrice(selectedAsset)}
            </Text>
            <Text
              style={[
                styles.change,
                {
                  color:
                    selectedAsset.changePercent !== null && selectedAsset.changePercent < 0
                      ? colors.negative
                      : selectedAsset.changePercent !== null && selectedAsset.changePercent > 0
                        ? colors.positive
                        : colors.muted,
                },
              ]}
            >
              {selectedAsset.price === null
                ? quoteStatusLabel(selectedAsset)
                : `${formatChange(selectedAsset)} (${formatPercent(selectedAsset.changePercent)})`}
            </Text>
            {selectedAsset.quoteStatus === 'stale' ? (
              <Text style={styles.note}>Last received quote · Stale</Text>
            ) : null}
            {selectedAsset.source ? <Text style={styles.note}>{selectedAsset.source}</Text> : null}
            {selectedAsset.marketSession ? (
              <Text style={styles.description}>
                {marketSessionLabel(selectedAsset.marketSession)}
              </Text>
            ) : null}
            {selectedAsset.receivedAt !== undefined ? (
              <Text style={styles.description}>
                Fetched {new Date(selectedAsset.receivedAt).toLocaleString()}
              </Text>
            ) : null}
            {selectedAsset.quoteTime !== undefined ? (
              <Text style={styles.description}>
                Quote time {new Date(selectedAsset.quoteTime).toLocaleString()}
              </Text>
            ) : null}
            <Text style={styles.note}>Prices may be delayed.</Text>
          </View>
        ) : null}
      </Sheet>
    </>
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
  details: { paddingTop: 4 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: layout.gap, marginBottom: 20 },
  company: { flex: 1, color: colors.muted, fontSize: typography.detail },
  price: {
    color: colors.foreground,
    fontSize: 36,
    fontVariant: ['tabular-nums'],
    fontWeight: '500',
  },
  change: { fontSize: typography.label, fontVariant: ['tabular-nums'], marginTop: 8 },
});
