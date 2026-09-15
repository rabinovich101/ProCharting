import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { Icon } from '../../../components/icon';
import { colors, layout, typography } from '../../../theme/tokens';
import { getQuoteRequest } from '../../watchlist/api/watchlist-api';
import { AssetBadge } from '../../watchlist/components/asset-badge';
import { QuoteDetailsSheet } from '../../watchlist/components/quote-details-sheet';
import { quoteStatusLabel } from '../../watchlist/lib/quote-status';
import { formatChange, formatPercent, formatPrice } from '../../watchlist/lib/watchlist-selectors';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import { chartLayout } from '../lib/chart-tokens';
import {
  changeSuffix,
  listingLabel,
  marketOpen,
  previousClose,
  quoteUnit,
  rangeReturn,
  signedNumber,
} from '../lib/quote-presentation';
import { DEFAULT_RANGE, findRange, resolveRange } from '../lib/timeframes';
import { useCandles } from '../lib/use-candles';
import type { ChartStyle, RangeId } from '../types/chart';
import { CandleChart } from './candle-chart';
import { PlotMessage } from './plot-message';
import { RangeBar } from './range-bar';

/**
 * The symbol page a watchlist row opens: identity, the hero quote, a range-driven plot
 * with the previous close marked, and the way into the Chart tab. Header numbers are
 * the quote; only the range line is derived from the drawn series, and it says so.
 */
export function SymbolScreen({
  asset,
  onBack,
  onOpenChart,
  onMenuPress,
}: {
  asset: WatchlistAsset;
  onBack: () => void;
  onOpenChart: () => void;
  onMenuPress: () => void;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [rangeId, setRangeId] = useState<RangeId>(DEFAULT_RANGE);
  const [style, setStyle] = useState<ChartStyle>('candles');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const request = useMemo(() => getQuoteRequest(asset), [asset]);
  const timeframe = useMemo(
    () => resolveRange(rangeId, request?.venue ?? 'stocks'),
    [rangeId, request?.venue],
  );
  const { candles, status, pending, reload } = useCandles(request, timeframe);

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
  const period = rangeReturn(candles);
  const suffix = findRange(rangeId).suffix;
  const unsupported = request === null;

  return (
    <View
      testID="symbol-screen"
      style={[
        styles.screen,
        {
          paddingTop: Math.max(insets.top, 12),
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View style={styles.topbar}>
        <Pressable
          testID="symbol-back"
          accessibilityRole="button"
          accessibilityLabel="Back to watchlist"
          onPress={onBack}
          style={({ pressed }) => [styles.back, pressed && styles.pressed]}
        >
          <Icon name="back" size={22} />
          <Text style={styles.backLabel} maxFontSizeMultiplier={1.2}>
            Back
          </Text>
        </Pressable>
        <Pressable
          testID="symbol-details"
          accessibilityRole="button"
          accessibilityLabel="Quote details"
          onPress={() => setDetailsOpen(true)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Icon name="more" />
        </Pressable>
      </View>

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
        {period && suffix ? (
          <View style={styles.changeRow}>
            <Text
              testID="symbol-range-return"
              style={[
                styles.rangeReturn,
                { color: period.direction === 'down' ? colors.negative : colors.positive },
              ]}
            >
              {signedNumber(period.change, asset.decimals)} {signedNumber(period.percent, 2)}%
            </Text>
            <Text style={styles.suffix}>{suffix}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.plot}>
        <CandleChart
          testID="symbol-chart"
          candles={candles}
          timeframe={timeframe}
          dimmed={pending}
          label={`Price chart for ${symbol}, ${rangeId}, ${timeframe.interval} candles`}
          style={style}
          axisSide="left"
          decimals={asset.decimals}
          reference={previousClose(asset)}
          tooltip
        />
        <PlotMessage status={status} unsupported={unsupported} onRetry={reload} />
        {status === 'ready' ? (
          <Pressable
            testID="symbol-style"
            accessibilityRole="button"
            accessibilityLabel={style === 'candles' ? 'Show area chart' : 'Show candles'}
            onPress={() => setStyle((previous) => (previous === 'candles' ? 'area' : 'candles'))}
            style={({ pressed }) => [styles.styleToggle, pressed && styles.pressed]}
          >
            <Icon name={style === 'candles' ? 'area' : 'candles'} />
          </Pressable>
        ) : null}
      </View>

      <RangeBar selected={rangeId} onRangeSelect={setRangeId} onExpand={onOpenChart} />
      <BottomNavigation
        selected="Watchlist"
        chartEnabled
        onWatchlistPress={onBack}
        onChartPress={onOpenChart}
        onMenuPress={onMenuPress}
      />
      <QuoteDetailsSheet
        asset={asset}
        visible={detailsOpen}
        onSheetClose={() => setDetailsOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  topbar: {
    height: layout.topbar,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
  },
  back: {
    minHeight: layout.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    borderRadius: layout.chipRadius,
  },
  backLabel: { color: colors.icon, fontSize: typography.detail },
  action: {
    width: layout.touch,
    height: layout.touch,
    borderRadius: layout.chipRadius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.selected },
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
  plot: { flex: 1, minHeight: 0 },
  styleToggle: {
    position: 'absolute',
    right: layout.inset,
    bottom: chartLayout.axisHeight + 8,
    width: layout.touch,
    height: layout.touch,
    borderRadius: layout.touch / 2,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
