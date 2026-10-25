import { StyleSheet, Text, View } from 'react-native';

import { colors, layout, typography } from '../../../theme/tokens';
import { AssetBadge } from '../../watchlist/components/asset-badge';
import { quoteStatusLabel } from '../../watchlist/lib/quote-status';
import { formatChange, formatPercent, formatPrice } from '../../watchlist/lib/watchlist-selectors';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import { chartLayout } from '../lib/chart-tokens';
import {
  changeSuffix,
  listingLabel,
  marketOpen,
  quoteUnit,
  signedNumber,
} from '../lib/quote-presentation';

/** The drawn series' return and the range it is labelled for ("past month"). */
export interface RangeReturnLine {
  change: number;
  percent: number;
  direction: 'up' | 'down';
  suffix: string;
}

/**
 * The symbol page's identity and hero quote: the badge beside the full name over the listing line
 * and session dot, then the price, the quote change, and on Overview the range return, which says
 * what it measures.
 */
export function SymbolHeader({
  asset,
  rangeReturn,
}: {
  asset: WatchlistAsset;
  rangeReturn: RangeReturnLine | null;
}): React.JSX.Element {
  const symbol = asset.displaySymbol ?? asset.symbol;
  const direction =
    asset.changePercent !== null && asset.changePercent < 0
      ? 'down'
      : asset.changePercent !== null && asset.changePercent > 0
        ? 'up'
        : 'flat';
  const changeColor =
    direction === 'down' ? colors.negative : direction === 'up' ? colors.positive : colors.muted;
  const open = marketOpen(asset);

  return (
    <>
      <View style={styles.identity}>
        <AssetBadge asset={asset} />
        <View style={styles.names}>
          <Text testID="symbol-name" style={styles.name} numberOfLines={1}>
            {asset.name}
          </Text>
          <View style={styles.listing}>
            <Text testID="symbol-ticker" style={styles.listingText}>
              {symbol}
            </Text>
            <Text style={styles.listingText}>·</Text>
            <Text style={styles.listingText} numberOfLines={1}>
              {listingLabel(asset)}
            </Text>
            {open !== null ? (
              <View
                testID="symbol-session"
                accessibilityRole="image"
                accessibilityLabel={open ? 'Market open' : 'Market closed'}
                style={[styles.session, open && styles.sessionOpen]}
              />
            ) : null}
          </View>
        </View>
      </View>

      <View style={styles.quote}>
        <View style={styles.priceRow}>
          <Text testID="symbol-price" style={styles.price} numberOfLines={1}>
            {formatPrice(asset)}
          </Text>
          {asset.price !== null ? <Text style={styles.unit}>{quoteUnit(asset)}</Text> : null}
        </View>
        <View style={styles.changeRow}>
          <Text testID="symbol-change" style={[styles.change, { color: changeColor }]}>
            {asset.price === null
              ? quoteStatusLabel(asset)
              : `${formatChange(asset)} ${formatPercent(asset.changePercent)}`}
          </Text>
          {asset.price !== null ? <Text style={styles.suffix}>{changeSuffix(asset)}</Text> : null}
        </View>
        {rangeReturn ? (
          <View style={styles.changeRow}>
            <Text
              testID="symbol-range-return"
              style={[
                styles.rangeReturn,
                { color: rangeReturn.direction === 'down' ? colors.negative : colors.positive },
              ]}
            >
              {signedNumber(rangeReturn.change, asset.decimals)}{' '}
              {signedNumber(rangeReturn.percent, 2)}%
            </Text>
            <Text style={styles.suffix}>{rangeReturn.suffix}</Text>
          </View>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: layout.gap,
    paddingHorizontal: layout.inset,
    paddingBottom: 8,
  },
  names: { flex: 1, minWidth: 0 },
  name: { color: colors.foreground, fontSize: typography.label, fontWeight: '600', lineHeight: 24 },
  listing: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  listingText: { color: colors.muted, fontSize: typography.detail, lineHeight: 20 },
  session: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.muted },
  sessionOpen: { backgroundColor: colors.positive },
  quote: { paddingHorizontal: layout.inset, paddingBottom: 4 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  price: {
    color: colors.foreground,
    fontSize: chartLayout.priceSize,
    fontWeight: '600',
    lineHeight: 38,
    fontVariant: ['tabular-nums'],
  },
  unit: { color: colors.muted, fontSize: typography.detail, fontWeight: '600' },
  changeRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  change: { fontSize: typography.label, fontWeight: '600', lineHeight: 24, fontVariant: ['tabular-nums'] },
  rangeReturn: { fontSize: typography.detail, fontWeight: '500', lineHeight: 20, fontVariant: ['tabular-nums'] },
  suffix: { color: colors.muted, fontSize: typography.detail },
});
