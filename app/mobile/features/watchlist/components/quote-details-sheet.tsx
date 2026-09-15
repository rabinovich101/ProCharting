import { StyleSheet, Text, View } from 'react-native';
import { Sheet } from '../../../components/sheet';
import { colors, layout, typography } from '../../../theme/tokens';
import { marketSessionLabel, quoteStatusLabel } from '../lib/quote-status';
import { formatChange, formatPercent, formatPrice } from '../lib/watchlist-selectors';
import type { WatchlistAsset } from '../types/watchlist';
import { AssetBadge } from './asset-badge';

/**
 * The asset's market quote with its provenance: source, receipt time, the provider's
 * own timestamp when one is supplied, and the explicit status. Opened from the chart
 * screen's overflow control, which is where the row's tap used to lead.
 */
export function QuoteDetailsSheet({
  asset,
  visible,
  onSheetClose,
}: {
  asset: WatchlistAsset | null;
  visible: boolean;
  onSheetClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      visible={visible && asset !== null}
      title={asset?.displaySymbol ?? asset?.symbol ?? 'Quote details'}
      closeLabel="Close quote details"
      onSheetClose={onSheetClose}
    >
      {asset ? (
        <View style={styles.details}>
          <View style={styles.identity}>
            <AssetBadge asset={asset} />
            <Text style={styles.company}>{asset.name}</Text>
          </View>
          <Text selectable style={styles.price}>
            {formatPrice(asset)}
          </Text>
          <Text
            style={[
              styles.change,
              {
                color:
                  asset.changePercent !== null && asset.changePercent < 0
                    ? colors.negative
                    : asset.changePercent !== null && asset.changePercent > 0
                      ? colors.positive
                      : colors.muted,
              },
            ]}
          >
            {asset.price === null
              ? quoteStatusLabel(asset)
              : `${formatChange(asset)} (${formatPercent(asset.changePercent)})`}
          </Text>
          {asset.quoteStatus === 'stale' ? (
            <Text style={styles.note}>Last received quote · Stale</Text>
          ) : null}
          {asset.source ? <Text style={styles.note}>{asset.source}</Text> : null}
          {asset.marketSession ? (
            <Text style={styles.description}>{marketSessionLabel(asset.marketSession)}</Text>
          ) : null}
          {asset.receivedAt !== undefined ? (
            <Text style={styles.description}>
              Fetched {new Date(asset.receivedAt).toLocaleString()}
            </Text>
          ) : null}
          {asset.quoteTime !== undefined ? (
            <Text style={styles.description}>
              Quote time {new Date(asset.quoteTime).toLocaleString()}
            </Text>
          ) : null}
          <Text style={styles.note}>Prices may be delayed.</Text>
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  description: { color: colors.muted, fontSize: typography.detail, marginBottom: 16 },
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
