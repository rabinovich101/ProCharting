import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, layout, typography } from '../../../theme/tokens';
import { formatChange, formatPercent, formatPrice } from '../lib/watchlist-selectors';
import { quoteStatusLabel } from '../lib/quote-status';
import type { QuoteRowProps } from '../types/component-props';
import { AssetBadge } from './asset-badge';

export const QuoteRow = memo(function QuoteRow({
  asset,
  onAssetPress,
}: QuoteRowProps): React.JSX.Element {
  const changeColor =
    asset.changePercent !== null && asset.changePercent < 0
      ? colors.negative
      : asset.changePercent !== null && asset.changePercent > 0
        ? colors.positive
        : colors.muted;
  const status = quoteStatusLabel(asset);
  return (
    <Pressable
      testID="quote-row"
      accessibilityRole="button"
      accessibilityLabel={`${asset.displaySymbol ?? asset.symbol}, ${asset.name}, ${formatPrice(asset)}, ${formatPercent(asset.changePercent)}${status ? `, ${status}` : ''}`}
      accessibilityHint="Opens quote details"
      onPress={() => onAssetPress(asset)}
      style={({ pressed }) => [
        styles.row,
        asset.quoteStatus === 'stale' && styles.staleRow,
        pressed && styles.pressed,
      ]}
    >
      <AssetBadge asset={asset} />
      <View style={styles.identity}>
        <View style={styles.symbolLine}>
          <Text numberOfLines={1} style={styles.symbol}>
            {asset.displaySymbol ?? asset.symbol}
          </Text>
        </View>
        <Text numberOfLines={1} style={styles.name}>
          {asset.name}
        </Text>
      </View>
      <View style={[styles.quote, asset.category === 'crypto' && styles.cryptoQuote]}>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={styles.price}>
          {formatPrice(asset)}
        </Text>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          style={[styles.change, { color: changeColor }]}
        >
          {asset.price === null
            ? status
            : `${formatChange(asset)} ${formatPercent(asset.changePercent)}`}
        </Text>
        {asset.quoteStatus === 'stale' ? <Text style={styles.status}>Stale</Text> : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.row,
    paddingVertical: 8,
    marginLeft: layout.inset,
    paddingRight: layout.inset,
    gap: layout.gap,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
  },
  pressed: { backgroundColor: colors.selected },
  staleRow: { paddingVertical: 4 },
  identity: { flex: 1, minWidth: 0, gap: 2 },
  symbolLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  symbol: {
    flexShrink: 1,
    color: colors.foreground,
    fontSize: typography.label,
    fontWeight: '500',
  },
  name: { color: colors.muted, fontSize: typography.detail },
  quote: { width: 128, maxWidth: '44%', alignItems: 'flex-end' },
  cryptoQuote: { width: '44%' },
  // Native auto-fit needs natural line heights; a fixed height can shrink a new quote to 4px.
  price: {
    width: '100%',
    textAlign: 'right',
    color: colors.foreground,
    fontSize: typography.label,
    fontVariant: ['tabular-nums'],
  },
  change: {
    width: '100%',
    textAlign: 'right',
    fontSize: typography.detail,
    fontVariant: ['tabular-nums'],
  },
  status: { color: colors.muted, fontSize: typography.caption, lineHeight: 12 },
});
