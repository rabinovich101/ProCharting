import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, layout, typography } from '../../../theme/tokens';
import { formatChange, formatPercent, formatPrice } from '../lib/watchlist-selectors';
import type { QuoteRowProps } from '../types/component-props';
import { AssetBadge } from './asset-badge';

export const QuoteRow = memo(function QuoteRow({
  asset,
  onAssetPress,
}: QuoteRowProps): React.JSX.Element {
  const changeColor =
    asset.changePercent < 0
      ? colors.negative
      : asset.changePercent > 0
        ? colors.positive
        : colors.muted;
  return (
    <Pressable
      testID="quote-row"
      accessibilityRole="button"
      accessibilityLabel={`${asset.symbol}, ${asset.name}, ${formatPrice(asset)}, ${formatPercent(asset.changePercent)}${asset.delayed ? ', delayed' : ''}`}
      accessibilityHint="Opens demo quote details"
      onPress={() => onAssetPress(asset)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <AssetBadge asset={asset} />
      <View style={styles.identity}>
        <View style={styles.symbolLine}>
          <Text numberOfLines={1} style={styles.symbol}>
            {asset.symbol}
          </Text>
          {asset.category !== 'crypto' ? <View style={styles.session} /> : null}
          {asset.delayed ? <Text style={styles.delayed}>D</Text> : null}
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
          {formatChange(asset)} {formatPercent(asset.changePercent)}
        </Text>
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
  identity: { flex: 1, minWidth: 0, gap: 2 },
  symbolLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  symbol: {
    flexShrink: 1,
    color: colors.foreground,
    fontSize: typography.label,
    fontWeight: '500',
  },
  session: { width: 9, height: 4, borderRadius: 2, backgroundColor: colors.muted },
  delayed: { color: colors.badge.orange, fontSize: typography.caption, fontWeight: '600' },
  name: { color: colors.muted, fontSize: typography.detail },
  quote: { width: 128, maxWidth: '44%', alignItems: 'flex-end', gap: 3 },
  cryptoQuote: { width: '44%' },
  price: { color: colors.foreground, fontSize: typography.label, fontVariant: ['tabular-nums'] },
  change: { fontSize: typography.detail, fontVariant: ['tabular-nums'] },
});
