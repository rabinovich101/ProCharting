import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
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
import { DEFAULT_TIMEFRAME, findTimeframe } from '../lib/timeframes';
import { useCandles } from '../lib/use-candles';
import type { TimeframeId } from '../types/chart';
import { CandleChart } from './candle-chart';
import { TimeframeBar } from './timeframe-bar';

export function ChartScreen({
  asset,
  onBack,
  onMenuPress,
}: {
  asset: WatchlistAsset;
  onBack: () => void;
  onMenuPress: () => void;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [timeframeId, setTimeframeId] = useState<TimeframeId>(DEFAULT_TIMEFRAME);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const timeframe = findTimeframe(timeframeId);
  const request = useMemo(() => getQuoteRequest(asset), [asset]);
  const { candles, status, pending, reload } = useCandles(request, timeframe);

  const symbol = asset.displaySymbol ?? asset.symbol;
  const changeColor =
    asset.changePercent !== null && asset.changePercent < 0
      ? colors.negative
      : asset.changePercent !== null && asset.changePercent > 0
        ? colors.positive
        : colors.muted;
  const unsupported = request === null;
  const message = unsupported
    ? 'No price history for this symbol.'
    : status === 'loading'
      ? 'Loading chart…'
      : status === 'empty'
        ? 'No price history for this timeframe.'
        : status === 'error'
          ? 'Chart unavailable.'
          : null;

  return (
    <View
      testID="chart-screen"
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
          testID="chart-back"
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
        <Text testID="chart-title" style={styles.title} numberOfLines={1}>
          {symbol}
        </Text>
        <Pressable
          testID="chart-details"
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
        <View style={styles.quote}>
          <Text style={styles.company} numberOfLines={1}>
            {asset.name}
          </Text>
          <View style={styles.values}>
            <Text testID="chart-price" style={styles.price} numberOfLines={1}>
              {formatPrice(asset)}
            </Text>
            <Text style={[styles.change, { color: changeColor }]} numberOfLines={1}>
              {asset.price === null
                ? quoteStatusLabel(asset)
                : `${formatChange(asset)} (${formatPercent(asset.changePercent)})`}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.plot}>
        <CandleChart
          candles={candles}
          timeframe={timeframe}
          dimmed={pending}
          label={`Price chart for ${symbol}, ${timeframeId}, ${timeframe.interval} candles`}
        />
        {message ? (
          <View style={styles.message} pointerEvents="box-none">
            {status === 'loading' && !unsupported ? (
              <ActivityIndicator color={colors.muted} />
            ) : null}
            <Text testID="chart-message" style={styles.messageText}>
              {message}
            </Text>
            {status === 'error' && !unsupported ? (
              <Pressable
                testID="chart-retry"
                accessibilityRole="button"
                accessibilityLabel="Retry loading the chart"
                onPress={reload}
                style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
              >
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <TimeframeBar selected={timeframeId} onTimeframeSelect={setTimeframeId} />
      <BottomNavigation
        selected="Chart"
        chartEnabled
        onWatchlistPress={onBack}
        onChartPress={() => undefined}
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
    borderRadius: 12,
  },
  backLabel: { color: colors.icon, fontSize: typography.detail },
  title: { color: colors.foreground, fontSize: typography.label, fontWeight: '600' },
  action: {
    width: layout.touch,
    height: layout.touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.selected },
  identity: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: layout.gap,
    paddingHorizontal: layout.inset,
    paddingBottom: layout.gap,
  },
  quote: { flex: 1, minWidth: 0 },
  company: { color: colors.muted, fontSize: typography.detail },
  // Price and change share a baseline row and wrap only when a long pair needs it,
  // so the header costs the plot two lines instead of three.
  values: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8 },
  price: {
    color: colors.foreground,
    fontSize: chartLayout.priceSize,
    fontWeight: '500',
    lineHeight: 38,
    fontVariant: ['tabular-nums'],
  },
  change: { fontSize: typography.label, lineHeight: 24, fontVariant: ['tabular-nums'] },
  plot: { flex: 1, minHeight: 0 },
  message: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: layout.gap,
    paddingHorizontal: layout.inset,
  },
  messageText: { color: colors.muted, fontSize: typography.detail, textAlign: 'center' },
  retry: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: 14,
  },
  retryText: { color: colors.foreground, fontSize: typography.caption, fontWeight: '600' },
});
