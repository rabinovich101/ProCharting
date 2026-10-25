import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type {
  FinancialsTabId,
  MetricsEntry,
} from '../../../../procharts/features/financials/types.ts';
import { BottomNavigation } from '../../../components/bottom-navigation';
import { Icon } from '../../../components/icon';
import { colors, layout, typography } from '../../../theme/tokens';
import { dismissChartSelection } from '../../financials/components/charts/chart-selection';
import {
  ChartViewportProvider,
  type MeasureViewportTop,
} from '../../financials/components/charts/chart-viewport';
import { FinancialsPage } from '../../financials/components/financials-page';
import { SymbolPageTabs } from '../../financials/components/symbol-page-tabs';
import { FIN_COLORS } from '../../financials/lib/financials-colors';
import { getFinancialsChartKey } from '../../financials/lib/financials-chart-key';
import { isDepositaryReceipt, resolveFinancialsEntry } from '../../financials/lib/financials-entry';
import { finLayout } from '../../financials/lib/financials-layout';
import {
  listSymbolPageTabs,
  readsFinancials,
  resolveSymbolPageTab,
  type SymbolPageTabId,
} from '../../financials/lib/symbol-page-tabs';
import { useFinancialsDocument } from '../../financials/lib/use-financials-document';
import { useStockInstrument } from '../../financials/lib/use-stock-instrument';
import { getQuoteRequest } from '../../watchlist/api/watchlist-api';
import { QuoteDetailsSheet } from '../../watchlist/components/quote-details-sheet';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import { chartLayout } from '../lib/chart-tokens';
import { previousClose, rangeReturn } from '../lib/quote-presentation';
import { DEFAULT_RANGE, findRange, resolveRange } from '../lib/timeframes';
import { useCandles } from '../lib/use-candles';
import type { ChartStyle, RangeId } from '../types/chart';
import { CandleChart } from './candle-chart';
import { PlotMessage } from './plot-message';
import { RangeBar } from './range-bar';
import { SymbolHeader } from './symbol-header';

/**
 * The symbol page a watchlist row opens: identity, the hero quote, then TradingView's page tabs
 * for a stock (Overview | Financials) or a fund (Overview | Profile | Holdings). Overview is the
 * range-driven plot with the previous close marked and the way into the Chart tab; the other tabs
 * scroll as one page with the identity and quote. Header numbers are the quote; only the range
 * line is derived from the drawn series, and it says so.
 *
 * Every data hook sits above the tab branch, so switching tabs refetches nothing. The listing's
 * kind (`/api/asset-details`) names the tabs on open; `/api/financials` is asked only once a
 * Financials, Profile or Holdings tab opens, and kept for the symbol after that.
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

  const chartKey = useMemo(() => getFinancialsChartKey(asset), [asset]);
  const instrument = useStockInstrument(chartKey);
  const [selectedTab, setSelectedTab] = useState<SymbolPageTabId>('overview');
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [pill, setPill] = useState<FinancialsTabId>('overview');
  const { state: financials, retry } = useFinancialsDocument(
    openedKey !== null && openedKey === chartKey ? chartKey : null,
  );
  // An answer's kind holds for the symbol through a retry or a failed poll, as the website's
  // parent keeps it: only the listing's kind is a guess.
  const [answeredKind, setAnsweredKind] = useState<{ key: string; kind: MetricsEntry } | null>(
    null,
  );
  const readyKind: MetricsEntry | null =
    financials.status === 'ready'
      ? financials.response.viewKind === 'fund'
        ? 'profile'
        : 'financials'
      : null;
  if (
    chartKey !== null &&
    readyKind !== null &&
    (answeredKind?.key !== chartKey || answeredKind.kind !== readyKind)
  ) {
    setAnsweredKind({ key: chartKey, kind: readyKind });
  }
  const entry =
    answeredKind !== null && answeredKind.key === chartKey
      ? answeredKind.kind
      : resolveFinancialsEntry(instrument, financials);
  const pageTabs = listSymbolPageTabs(entry);
  const activeTab = resolveSymbolPageTab(selectedTab, pageTabs);

  // One scroller holds Financials, Profile and Holdings: a new tab, or a pill opened from the
  // content (a key fact), starts at the top, as the website's view does.
  const pageScrollRef = useRef<ScrollView>(null);
  const scrollPageToTop = (): void =>
    pageScrollRef.current?.scrollTo({ y: 0, animated: false });
  useEffect(() => {
    pageScrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [activeTab]);
  // The scroller's top edge in the window, which keeps a chart tooltip inside the page.
  const pageViewportRef = useRef<View>(null);
  const measurePageTop = useCallback<MeasureViewportTop>(
    (onTop) => pageViewportRef.current?.measureInWindow((_x, top) => onTop(top)),
    [],
  );

  const handleTabSelect = (tab: SymbolPageTabId): void => {
    setSelectedTab(tab);
    if (readsFinancials(tab)) setOpenedKey(chartKey);
  };

  const handleLinkSelect = (next: FinancialsTabId): void => {
    setPill(next);
    scrollPageToTop();
  };

  const symbol = asset.displaySymbol ?? asset.symbol;
  const period = rangeReturn(candles);
  const suffix = findRange(rangeId).suffix;
  const unsupported = request === null;
  // While the listing's kind loads, the row's room is kept, so the plot does not jump under it.
  const tabRow =
    pageTabs.length > 0 ? (
      <SymbolPageTabs tabs={pageTabs} selected={activeTab} onTabSelect={handleTabSelect} />
    ) : chartKey !== null && entry === 'pending' ? (
      <View style={styles.tabRowSpace} />
    ) : null;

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

      {activeTab === 'overview' ? (
        <>
          <SymbolHeader
            asset={asset}
            rangeReturn={period && suffix ? { ...period, suffix } : null}
          />
          {tabRow}
          <View style={[styles.plot, tabRow !== null && styles.plotUnderTabs]}>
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
                onPress={() =>
                  setStyle((previous) => (previous === 'candles' ? 'area' : 'candles'))
                }
                style={({ pressed }) => [styles.styleToggle, pressed && styles.pressed]}
              >
                <Icon name={style === 'candles' ? 'area' : 'candles'} />
              </Pressable>
            ) : null}
          </View>
          <RangeBar selected={rangeId} onRangeSelect={setRangeId} onExpand={onOpenChart} />
        </>
      ) : (
        <View ref={pageViewportRef} style={styles.page}>
          <ScrollView
            ref={pageScrollRef}
            testID="symbol-page-scroll"
            onScrollBeginDrag={dismissChartSelection}
            style={styles.page}
            contentContainerStyle={styles.pageContent}
          >
            <SymbolHeader asset={asset} rangeReturn={null} />
            {tabRow}
            <ChartViewportProvider value={measurePageTop}>
              <FinancialsPage
                tab={activeTab}
                state={financials}
                displaySymbol={symbol}
                isDepositaryReceipt={isDepositaryReceipt(instrument)}
                pill={pill}
                onPillSelect={setPill}
                onLinkSelect={handleLinkSelect}
                onHoldingsOpen={() => handleTabSelect('holdings')}
                onRetry={retry}
                onSignIn={onMenuPress}
              />
            </ChartViewportProvider>
          </ScrollView>
        </View>
      )}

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
  plot: { flex: 1, minHeight: 0 },
  plotUnderTabs: { marginTop: finLayout.overviewPlotTop },
  tabRowSpace: { height: finLayout.tabRowTop + layout.touch },
  page: { flex: 1, backgroundColor: FIN_COLORS.bg },
  pageContent: { flexGrow: 1 },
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
