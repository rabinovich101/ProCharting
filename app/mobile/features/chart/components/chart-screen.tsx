import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { Icon } from '../../../components/icon';
import { colors, layout, typography } from '../../../theme/tokens';
import { getQuoteRequest } from '../../watchlist/api/watchlist-api';
import { QuoteDetailsSheet } from '../../watchlist/components/quote-details-sheet';
import { quoteStatusLabel } from '../../watchlist/lib/quote-status';
import { formatChange, formatPercent, formatPrice } from '../../watchlist/lib/watchlist-selectors';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import type { SymbolSearchResult } from '../api/search-api';
import {
  CHART_VISIBLE_BARS,
  DEFAULT_INTERVAL,
  resolveSelection,
  selectionIntervalLabel,
} from '../lib/timeframes';
import { useCandles } from '../lib/use-candles';
import type { Candle, ChartSelection, ChartStyle } from '../types/chart';
import { CandleChart } from './candle-chart';
import { ChartToolsSheet } from './chart-tools-sheet';
import { IntervalSheet } from './interval-sheet';
import { PlotMessage } from './plot-message';
import { SymbolSearchSheet } from './symbol-search-sheet';

type OpenSheet = 'interval' | 'search' | 'tools' | 'details' | null;

/**
 * The Chart tab: the plot to every edge, a legend in its corner, and the toolbar that
 * opens the symbol, interval and tools sheets. Fullscreen only hides the bottom bar.
 */
export function ChartScreen({
  asset,
  onWatchlistPress,
  onMenuPress,
  onSymbolSelect,
}: {
  asset: WatchlistAsset;
  onWatchlistPress: () => void;
  onMenuPress: () => void;
  onSymbolSelect: (result: SymbolSearchResult) => void;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [selection, setSelection] = useState<ChartSelection>({ kind: 'interval', id: DEFAULT_INTERVAL });
  const [style, setStyle] = useState<ChartStyle>('candles');
  const [fullscreen, setFullscreen] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [scrubbed, setScrubbed] = useState<Candle | null>(null);
  const request = useMemo(() => getQuoteRequest(asset), [asset]);
  const timeframe = useMemo(
    () => resolveSelection(selection, request?.venue ?? 'stocks'),
    [selection, request?.venue],
  );
  const { candles, status, pending, reload } = useCandles(request, timeframe);
  const handleScrub = useCallback((candle: Candle | null) => setScrubbed(candle), []);

  const symbol = asset.displaySymbol ?? asset.symbol;
  const intervalLabel = selectionIntervalLabel(selection);
  const quoteColor =
    asset.changePercent !== null && asset.changePercent < 0
      ? colors.negative
      : asset.changePercent !== null && asset.changePercent > 0
        ? colors.positive
        : colors.muted;
  const legendValue = scrubbed
    ? `O ${scrubbed.open.toFixed(asset.decimals)}  H ${scrubbed.high.toFixed(asset.decimals)}  L ${scrubbed.low.toFixed(asset.decimals)}  C ${scrubbed.close.toFixed(asset.decimals)}`
    : asset.price === null
      ? quoteStatusLabel(asset)
      : `${formatPrice(asset)} ${formatChange(asset)} (${formatPercent(asset.changePercent)})`;
  const legendColor = scrubbed
    ? scrubbed.close < scrubbed.open
      ? colors.negative
      : colors.positive
    : quoteColor;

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
      <View style={styles.plot}>
        <CandleChart
          candles={candles}
          timeframe={timeframe}
          dimmed={pending}
          label={`Price chart for ${symbol}, ${intervalLabel} candles`}
          style={style}
          axisSide="right"
          decimals={asset.decimals}
          showLastPrice
          interaction="navigate"
          visibleBars={CHART_VISIBLE_BARS}
          onScrub={handleScrub}
        />
        <View style={styles.legend} pointerEvents="none">
          <Text testID="chart-legend-title" style={styles.legendTitle}>
            {symbol}
            <Text style={styles.legendDot}> · </Text>
            {intervalLabel}
          </Text>
          <Text testID="chart-legend-value" style={[styles.legendValue, { color: legendColor }]}>
            {legendValue}
          </Text>
        </View>
        <PlotMessage status={status} unsupported={request === null} onRetry={reload} />
      </View>

      <View
        style={[styles.toolbar, fullscreen && { paddingBottom: Math.max(insets.bottom - 8, 0) }]}
        accessibilityRole="toolbar"
      >
        <Pressable
          testID="chart-symbol"
          accessibilityRole="button"
          accessibilityLabel={`Change symbol, ${symbol}`}
          onPress={() => setSheet('search')}
          style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
        >
          <Text style={styles.toolSymbol} numberOfLines={1}>
            {symbol}
          </Text>
        </Pressable>
        <Pressable
          testID="chart-interval"
          accessibilityRole="button"
          accessibilityLabel={`Interval, ${intervalLabel}`}
          onPress={() => setSheet('interval')}
          style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
        >
          <Text style={styles.toolLabel}>{intervalLabel}</Text>
        </Pressable>
        <View style={styles.space} />
        <Pressable
          testID="chart-tools"
          accessibilityRole="button"
          accessibilityLabel="Chart tools"
          onPress={() => setSheet('tools')}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Icon name="more" />
        </Pressable>
        <Pressable
          testID="chart-fullscreen"
          accessibilityRole="button"
          accessibilityLabel={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          onPress={() => setFullscreen((previous) => !previous)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Icon name={fullscreen ? 'collapse' : 'expand'} />
        </Pressable>
      </View>

      {fullscreen ? null : (
        <BottomNavigation
          selected="Chart"
          chartEnabled
          onWatchlistPress={onWatchlistPress}
          onChartPress={() => undefined}
          onMenuPress={onMenuPress}
        />
      )}

      <IntervalSheet
        visible={sheet === 'interval'}
        selection={selection}
        onRangeSelect={(id) => {
          setSelection({ kind: 'range', id });
          setSheet(null);
        }}
        onIntervalSelect={(id) => {
          setSelection({ kind: 'interval', id });
          setSheet(null);
        }}
        onSheetClose={() => setSheet(null)}
      />
      <SymbolSearchSheet
        visible={sheet === 'search'}
        onResultSelect={(result) => {
          setSheet(null);
          onSymbolSelect(result);
        }}
        onSheetClose={() => setSheet(null)}
      />
      <ChartToolsSheet
        visible={sheet === 'tools'}
        style={style}
        onStyleSelect={(next) => {
          setStyle(next);
          setSheet(null);
        }}
        onDetailsPress={() => setSheet('details')}
        onSymbolPress={() => setSheet('search')}
        onIntervalPress={() => setSheet('interval')}
        onSheetClose={() => setSheet(null)}
      />
      <QuoteDetailsSheet
        asset={asset}
        visible={sheet === 'details'}
        onSheetClose={() => setSheet(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  plot: { flex: 1, minHeight: 0 },
  legend: { position: 'absolute', top: 8, left: 8 },
  legendTitle: { color: colors.foreground, fontSize: typography.group, fontWeight: '600', lineHeight: 20 },
  legendDot: { color: colors.muted },
  legendValue: { fontSize: typography.group, fontWeight: '500', lineHeight: 20, fontVariant: ['tabular-nums'] },
  toolbar: {
    minHeight: layout.tabs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
  },
  tool: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: layout.chipRadius,
    maxWidth: '40%',
  },
  toolSymbol: { color: colors.foreground, fontSize: typography.label, fontWeight: '600' },
  toolLabel: { color: colors.foreground, fontSize: typography.label, fontWeight: '500' },
  space: { flex: 1 },
  action: {
    width: layout.touch,
    height: layout.touch,
    borderRadius: layout.chipRadius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.selected },
});
