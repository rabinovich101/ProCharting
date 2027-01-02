'use client';

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import dynamic from 'next/dynamic';
import { type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
  INDICATOR_DEFINITIONS,
  computeIndicatorSeries,
  getIndicatorComputedValueIndex,
  getIndicatorDefinition,
  getIndicatorLegendSuffix,
  getIndicatorLegendTitle,
  getIndicatorPane,
  hasIndicatorDefinition,
  isVwapEventAnchor,
  migrateActiveIndicatorSettings,
  PMC_BENCHMARK_SYMBOL,
  PROSCRIPT_INDICATOR_DEFINITION_ID,
  resolveVwapSettings,
  type ActiveIndicator,
  type IndicatorComputedSeries,
  type IndicatorDefinition,
  type IndicatorSettings,
} from '@/lib/indicators';
import {
  fetchSharedProScriptIndicators,
  deleteSharedProScriptIndicator,
  publishSharedProScriptIndicator,
  updateSharedProScriptIndicator,
  type PublishIndicatorRequest,
  type SharedProScriptIndicator,
} from '@/lib/sharedIndicators';
import {
  buildKagiSegments,
  buildLineBreakBricks,
  buildPointFigureColumns,
  buildRangeBars,
  buildRenkoBricks,
  computeAutoBoxSize,
  toHeikinAshi,
  type Brick,
  type KagiPoint,
  type PFColumn,
} from '@/lib/chartTypes';
import {
  advanceReplay,
  createReplayState,
  findReplayCursorIndex,
  getReplayCandles,
  getReplaySubBarKey,
  getReplaySubStepCount,
  isReplayTruncating,
  isSavedReplay,
  REPLAY_STORAGE_KEY,
  type ReplayStartPointMode,
  type ReplayState,
  type SavedReplay,
} from '@/lib/replay';
import {
  computeSessionVolumeProfiles,
  createSessionKeyResolver,
  findSessionVolumeProfileRowIndex,
  getSessionVolumeProfileSourceTimeframe,
  isSessionVolumeProfileTimeframe,
  type SessionVolumeProfile,
} from '@/lib/sessionVolumeProfile';
import { parseSymbolExpression } from '@/lib/symbolExpressions';
import {
  clearDrawingMetadata,
  DRAWING_DELETIONS_STORAGE_KEY,
  DRAWING_METADATA_STORAGE_KEY,
  type DrawingMetadata,
  dropMissingImports,
  fillDrawingMetadata,
  type FoundDrawingMetadata,
  hasLocalDrawingEdits,
  identifyStoredDrawings,
  markDeletedContent,
  mergeDrawingMetadata,
  parseDrawingDeletions,
  parseDrawingMetadata,
  reconcileDrawingStorage,
  removeDuplicateDrawings,
  type StoredDrawingIdentity,
} from '@/features/chart/lib/drawing-storage';
import {
  getAssetIconUrl,
} from '@/lib/assetIcons';
import {
  isStockLogoIdentityMatch,
  stockCompanyNamesMatch,
  stockSymbolsMatch,
} from '@/lib/stockIdentity';
import { MARKET_BREADTH_SYMBOLS, MARKET_BREADTH_SYMBOL_PREFIX } from '@/lib/market-breadth';
import { INDEX_SEEDS, STOCK_SEEDS, YAHOO_INSTRUMENT_SEEDS } from '@/lib/marketCatalog';
import {
  applyCanonicalStockCandle,
  applyLegacyStockMinuteCandle,
  createStockStreamSearchParams,
  parseCanonicalStockCandles,
  stockCandleRevision,
  stockSeriesKey,
  type StockStreamSubscription,
} from '@/lib/stock-stream';
import type { TradingHours } from '@/lib/trading-hours';
import { connectStockStream } from '@/features/chart/lib/stock-stream-connection';
import {
  ASSET_DETAIL_STANDARDS,
  ASSET_DETAILS_VENUES,
  getAssetTypeForVenue,
  type AssetDetails,
  type AssetType,
} from '@/lib/assetDetails';
// The auth dialog is interaction-only and remains gated at its render site, so
// its chunk is fetched only when a visitor opens the corresponding surface.
const AuthDialog = dynamic(
  () => import('@/features/auth/components/AuthDialog').then((module) => module.AuthDialog),
  { ssr: false }
);
const ChartAlertDialog = dynamic(
  () => import('@/features/chart/components/chart-alert-dialog').then((module) => module.ChartAlertDialog),
  { ssr: false }
);
// The generated picker catalogs stay behind the rail's existing `icon-tools`
// render guard, so neither the component nor its catalog chunk loads initially.
const IconToolMenu = dynamic(
  () => import('./icon-tool-menu').then((module) => module.IconToolMenu),
  { ssr: false }
);
// These surfaces are already guarded by their open state below. Keep their
// controls out of the bundle that must finish before the first chart can paint.
const ChartSettingsDialog = dynamic(
  () => import('./chart-settings-dialog').then((module) => module.ChartSettingsDialog),
  { ssr: false },
);
const IndicatorSettingsFields = dynamic(
  () => import('./indicator-settings-fields').then((module) => module.IndicatorSettingsFields),
  { ssr: false },
);
import { getSupabaseBrowserClient } from '@/features/auth/lib/supabaseBrowserClient';
import {
  DEFAULT_LAYOUT_ID,
  MAX_DRAWING_STORAGE_PANE_COUNT,
  getLayoutOptionById,
  type ChartLayoutOption,
  type LayoutSyncKey,
} from '@/features/chart/lib/chart-layout-options';
import { LAST_PRICE_LINE_WIDTHS, PRICE_SCALE_MODE_OPTIONS } from '@/features/chart/data/price-scale-options';
import {
  DRAWING_TIMEFRAME_VALUES,
  TIMEFRAME_OPTIONS,
} from '@/features/chart/data/timeframe-options';
import {
  ASSET_DETAILS_ENDPOINT,
  BINANCE_COINM_TICKERS_ENDPOINT,
  BINANCE_FUTURES_TICKERS_ENDPOINT,
  BINANCE_TICKERS_ENDPOINT,
  BYBIT_FUTURES_TICKERS_ENDPOINT,
  BYBIT_INVERSE_TICKERS_ENDPOINT,
  BYBIT_SYMBOL_PREFIX,
  BYBIT_TICKERS_ENDPOINT,
  FINNHUB_PROFILE_ENDPOINT,
  INDEX_SYMBOL_PREFIX,
  FOREX_SYMBOL_PREFIX,
  COMMODITY_SYMBOL_PREFIX,
  BOND_SYMBOL_PREFIX,
  STOCK_SEARCH_ENDPOINT,
  STOCK_SNAPSHOTS_ENDPOINT,
  STOCK_STREAM_ENDPOINT,
  STOCK_SYMBOL_PREFIX,
  SYMBOL_SEARCH_ENDPOINT,
  VENUE_EXCHANGE_LABEL,
  VENUE_PREFIXES,
  getSymbolExchangeTimeZone,
  getSymbolVenue,
  isDerivedVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
  type Venue,
} from '@/features/chart/lib/symbol-venue';
import {
  SYMBOL_SEARCH_RESULT_LIMIT,
  hasExactNonEquityMatch,
  marketCapPopularity,
  rankSymbolOptions,
  type RankedSymbolOptions,
} from '@/features/chart/lib/symbol-search-ranking';
import { addRecentSymbol, sanitizeRecentSymbols } from '@/features/chart/lib/symbol-search-recents';
import {
  SYMBOL_SEARCH_DEBOUNCE_MS,
  coversLongTail,
  fetchSymbolSearchResults,
  isSymbolSearchResolved,
  rememberSymbolSearch,
  type RemoteSymbolResult,
} from '@/features/chart/lib/symbol-search-request';
import {
  DEFAULT_WATCHLIST_COLUMN_WIDTHS,
  clampWatchlistColumnWidth,
  visibleWatchlistColumns,
} from '@/features/chart/lib/watchlist-columns';
import {
  addWatchlistSymbol,
  moveWatchlistSymbol,
  reorderWatchlistSection,
  removeWatchlistSymbol,
  resolveWatchlistImportSymbols,
  sanitizeWatchlistSymbolMeta,
  upsertWatchlistSymbolMeta,
  watchlistSymbolSet,
  type WatchlistDropPosition,
} from '@/features/chart/lib/watchlist-symbols';
import {
  getCandleCloseTime,
  TIMELINE_STEPS,
  timeframeToMilliseconds,
} from '@/features/chart/lib/timeframes';
import {
  DEFAULT_CHART_TIMEZONE,
  isSupportedChartTimezone,
  normalizeChartTimezone,
  persistChartTimezone,
  readStoredChartTimezone,
  resolveChartTimeZone,
} from '@/features/chart/lib/timezones';
import {
  formatAxisTimeLabel,
  formatTimelineTickLabel,
  getTimelineTickBucket,
  getTimelineTickEmphasis,
  isTimelineMajorTick,
} from '@/features/chart/lib/time-format';
import { CHART_STYLE_OPTIONS } from '@/features/chart/data/chart-style-options';
import { CandleRequestPool } from '@/features/chart/lib/candle-request-pool';
import {
  DEFAULT_CHART_PANE_WIDTH_PX,
  MAX_CRYPTO_REQUEST_BARS,
  MAX_STOCK_REQUEST_BARS,
  MAX_VISIBLE_BARS,
  MIN_VISIBLE_BARS,
  TV_HISTORY_PAGE_BARS,
  TV_RIGHT_MARGIN_BARS,
  TV_MIN_LOAD_BARS,
  defaultViewRangeNeedsRefit,
  getInitialCandleLoadBars,
  getMaxVisibleBarsForWidth,
  getRequiredLoadedBars,
  planDefaultViewRange,
} from '@/features/chart/lib/bar-density';
import { getIndicatorsWarmupBars } from '@/features/chart/lib/indicator-warmup';
import {
  canRequestHistoryBackfill,
  failHistoryBackfillPage,
  markHistoryBackfillLoading,
  resolveHistoryBackfillPage,
  type HistoryBackfillState,
} from '@/features/chart/lib/history-backfill';
import {
  createSeriesRepairRegistry,
  type SeriesRepairRegistry,
} from '@/features/chart/lib/series-repair-registry';
import { startVisibilityAwareInterval } from '@/features/chart/lib/visibility-aware-interval';
import {
  MAX_CANDLE_SERIES_LENGTH,
  canEvaluateCandleAlerts,
  createCandleSeriesAuthorityTracker,
  mergeOrderedCandleSeries,
  reconcileFeedUnconfirmedSince,
  reconcileSettledHorizon,
  reviseFormingCandleFromQuote,
  selectOpenBarClose,
  settledHorizonThrough,
  type FeedUnconfirmedSince,
  type PaneFeedStatus,
  type SettledHorizon,
  planCandleTailUpdate,
  preserveCandleViewRangeOnReplacement,
  replaceCanonicalCandleSeriesSuffix,
  updateOrderedCandleTail,
} from '@/features/chart/lib/candle-series';
import {
  CRYPTO_WEBSOCKET_VENUES,
  createCryptoWebSocketCoordinator,
  type CryptoCandleEvent,
  type CryptoCandleSubscription,
  type CryptoVenueState,
  type CryptoWebSocketCoordinator,
  type CryptoWebSocketVenue,
} from '@/features/chart/lib/crypto-websocket-coordinator';
import { getCanvasFont, getUiFontStack } from '@/features/chart/lib/canvas-text';
import { formatChartDocumentTitle } from '@/features/chart/lib/document-title';
import {
  createDrawingImageCache,
  CONTENT_IMAGE_MAX_DATA_URL_LENGTH,
  CONTENT_IMAGE_MAX_DIMENSION,
  CONTENT_IMAGE_MAX_PLACED_WIDTH,
  createDefaultDrawingStats,
  createDefaultDrawingStatsForKind,
  createDefaultDrawingTimeframeVisibility,
  createDefaultFibLevels,
  createDefaultTableCells,
  DEFAULT_DRAWING_STYLE_PRESET,
  DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY,
  DRAWING_DEFAULT_COLOR,
  DRAWING_DEFAULT_LINE_STYLE,
  DRAWING_DEFAULT_TEXT_COLOR,
  DRAWING_FLOATING_TOOLBAR_HEIGHT,
  DRAWING_FLOATING_TOOLBAR_MARGIN,
  DRAWING_HIT_TOLERANCE,
  formatFibLevelValue,
  FREEHAND_DRAWING_MAX_ANCHORS,
  FREEHAND_DRAWING_MIN_SAMPLE_DISTANCE,
  getDefaultDrawingBackgroundTransparency,
  getDefaultDrawingColor,
  getDefaultDrawingLeftEnd,
  getDefaultDrawingLineWidth,
  getDefaultDrawingOpacity,
  getDefaultDrawingRightEnd,
  getDefaultDrawingShowMidline,
  getDrawingAnchorIndexForHitTarget,
  getDrawingHitTargetForAnchorIndex,
  getFibLevelColor,
  getMaxDrawingAnchorCount,
  getMaxDrawingLineWidth,
  getRequiredDrawingAnchorCount,
  hasInlineTextEditor,
  isAutoControlCurveDrawingTool,
  isAutoLabelTextDrawingTool,
  isChannelDrawingTool,
  isClassicLineDrawingTool,
  isContentDrawingTool,
  isDrawingAlertCondition,
  isDrawingAlertFrequency,
  isDrawingArrowEnd,
  isDrawingExtendMode,
  isDrawingLineStyle,
  isDrawingMagnetMode,
  isDrawingStatsPosition,
  isDrawingTextAlignment,
  isDrawingTextVerticalAlignment,
  isDrawingToolId,
  isDrawingVisibilityMode,
  isFibDrawingTool,
  isForecastDrawingTool,
  isFreehandDrawingTool,
  isHorizontalDrawingTool,
  isIconDrawingTool,
  isInlineEditTextDrawingTool,
  isMeasureDrawingTool,
  isMultiAnchorDrawingTool,
  isPatternDrawingTool,
  isPositionDrawingTool,
  isShapeDrawingTool,
  isTextDrawingTool,
  isTextMenuDrawingTool,
  isTwoAnchorDrawingTool,
  isVariableAnchorShapeDrawingTool,
  migratePathRightEnd,
  POSITION_PRICE_TICK,
  PRICE_PANE_ONLY_DRAWING_TOOLS,
  REGRESSION_TREND_DEVIATION,
  resizeTableCells,
  shouldRenderDrawingForSymbol,
  shouldRenderDrawingForTimeframe,
  type DrawingStylePreset,
} from '@/features/chart/lib/drawing-tools';
import {
  getChannelFillSegments,
  getDefaultShapeCurveControls,
  getDistanceToSegment,
  getDrawingRenderedSegments,
  getParallelChannelHandles,
  getRegressionTrendScreenModel,
  hitTestPolygonBody,
  hitTestShapeDrawingAt,
  isPointInPolygon,
} from '@/features/chart/lib/drawing-geometry';
import {
  buildProjectionSectorPolygon,
  captureBarsPatternData,
  computeAnchoredVwap,
  computeRegressionTrend,
  computeVolumeProfile,
  createPositionDrawingAnchors,
  normalizePositionDrawingAnchors,
  sampleForecastCurve,
  snapRegressionTrendLogicalIndex,
} from '@/features/chart/lib/drawing-analytics';
import {
  buildDrawingStatsRows,
  DRAWING_STATS_CARD_FONT_SIZE,
  getDrawingStatsCardLayout,
} from '@/features/chart/lib/drawing-stats';
import {
  dragParallelChannelHandle,
  normalizeParallelChannelAnchors,
  type ChannelScale,
} from '@/features/chart/lib/parallel-channel';
import {
  getDrawingAnchorLogicalIndex,
  getTimeAtVirtualIndex,
} from '@/features/chart/lib/drawing-anchors';
import {
  getAlertDrawings,
  getDrawingAlertLineOptions,
  refreshAlertLines,
  type DrawingAlertLineOption,
} from '@/features/chart/lib/drawing-alert-lines';
import {
  appendScenarioBar,
  applyCandleScenario,
  createCandleScenario,
  followsCandleScenario,
  getScenarioStartIndex,
  isCandleScenarioTarget,
  padIndicatorSeries,
  removeScenarioBar,
  resetCandleScenario,
  settleScenarioBar,
  updateScenarioBar,
  type CandleScenario,
  type ScenarioPriceField,
} from '@/features/chart/lib/candle-scenario';
import { PALETTES } from '@/features/chart/lib/palettes';
import { clamp, maxOf, minOf } from '@/features/chart/lib/math';
import {
  createChartAlertIndicatorSourceId,
  type ChartAlert,
  type ChartAlertDraft,
  type ChartAlertSource,
} from '@/features/chart/lib/chart-alerts';
import { useChartAlerts, type ChartAlertRuntimeSnapshot } from '@/features/chart/lib/use-chart-alerts';
import { usePriceScaleSettingsMenuController } from '@/features/chart/lib/use-price-scale-settings-menu-controller';
import {
  useWidgetbarResizeController,
  type WatchlistResizableColumn,
} from '@/features/chart/lib/use-widgetbar-resize-controller';
import {
  DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS,
  createDefaultIndicatorVisibilityControls,
} from '@/features/chart/lib/indicator-settings-defaults';
import {
  drawBars,
  drawCandleBodies,
  drawSessionVolumeProfile,
  drawTimePriceOpportunity,
  drawVolumeFootprints,
  drawVolumeScaledCandles,
  type ChartCandlePaintEnv,
} from '@/features/chart/lib/painters/candles';
import {
  AXIS_BADGE_HEIGHT,
  AXIS_BADGE_TALL_HEIGHT,
  AXIS_FONT_SIZE,
  AXIS_FONT_SIZE_COMPACT,
  drawAxisBadge,
} from '@/features/chart/lib/painters/axis-badge';
import {
  drawAxisFrameAndTicks,
  drawChartGrid,
  drawCrosshair,
  drawPriceAxisLabels,
  drawPriceReferenceLines,
  drawReplayMarks,
  type ChartChromePaintEnv,
  type ChartGridPaintEnv,
} from '@/features/chart/lib/painters/chrome';
import {
  drawIndicatorFills,
  drawIndicatorMarkers,
  drawIndicatorSegments,
  drawIndicatorSeriesLine,
  drawOscillatorPanes,
  drawVolumeBars,
  formatIndicatorNumber,
  getIndicatorPaneValueBounds,
  lastDrawableIndex,
  type ChartIndicatorPaintEnv,
} from '@/features/chart/lib/painters/indicators';
import {
  drawEarningsMarkers,
  findEarningsMarkerHit,
  type EarningsMarkerHitBox,
  type EarningsMarkerPaint,
} from '@/features/chart/lib/painters/earnings';
import {
  CHART_EARNINGS_SHAPES,
  buildChartEarningsCard,
  getChartEarningsKey,
  getChartEarningsTone,
  placeChartEarnings,
  type ChartEarningsEvent,
  type ChartEarningsPlacement,
} from '@/features/chart/lib/chart-earnings';
import { retainRecentSymbols } from '@/features/chart/lib/recent-symbols';
import { useChartEarnings, type ChartEarningsBySymbol } from '@/features/chart/lib/use-chart-earnings';
import {
  drawAreaFill,
  drawBaseline,
  drawBrickSeries,
  drawColumns,
  drawHighLow,
  drawHlcArea,
  drawKagiLine,
  drawLinePath,
  drawPointFigureColumns,
  drawSteppedOrMarkerLine,
} from '@/features/chart/lib/painters/series';
import {
  doesLayoutOwnDrawing,
  getDefaultIndicatorScope,
  getIndicatorScope,
  hasDrawingPane,
  isDrawingInIndicatorScope,
  isIndicatorAssignedToPane,
  resolveIndicatorIds,
} from '@/features/chart/lib/indicator-drawing-scope';
import { paintDrawingsOnSurface } from '@/features/chart/lib/painters/drawings';
import { drawSessionBands } from '@/features/chart/lib/painters/session-bands';
import { drawCandleScenarioBand } from '@/features/chart/lib/painters/candle-scenario-band';
import {
  getEffectiveTradingHours,
  getExtendedHoursCandleCloseTime,
  getPaneSessionOpenMinutes,
  getPreviousRegularSessionClose,
  isRegularSessionBar,
  paneCanShowExtendedHours,
  symbolHasExtendedTradingHours,
  type PaneSeries,
} from '@/features/chart/lib/extended-hours';
import {
  collectIndicatorGuideLines,
  collectIndicatorLineSegments,
  collectIndicatorSegmentLines,
  probeLineSegments,
} from '@/features/chart/lib/line-probe';
import type { LineProbeHit } from '@/features/chart/lib/line-probe';
import { LINE_PROBE_TRANSITION_MS, drawLineProbe } from '@/features/chart/lib/painters/line-probe';
import { clipToPlotArea, isVerticalPlotStrokeVisible } from '@/features/chart/lib/plot-geometry';
import { getFibRenderModel, hitTestFibRenderModel } from '@/features/chart/lib/painters/fib-model';
import {
  getPatternRenderModel,
  hitTestPatternRenderModel,
} from '@/features/chart/lib/painters/pattern-model';
import {
  createPriceTicks,
  getDynamicPriceAxisWidth,
  getPriceAxisRenderMetrics,
  getRenderedPriceAxisWidth,
  LAST_PRICE_TEXT_COLOR,
  PRICE_AXIS_MIN_WIDTH,
  PRICE_AXIS_TEXT_INSET,
  PRICE_SCALE_FONT_WEIGHT,
  PRICE_SCALE_TEXT_COLORS,
} from '@/features/chart/lib/price-axis';
import {
  formatPrice,
  formatPriceForScale,
  formatPriceScaleValue,
  getPriceDecimals,
} from '@/features/chart/lib/price-format';
import {
  chartYToPrice,
  DEFAULT_PRICE_SCALE_MODE,
  getPriceScaleBase,
  getPriceToBarRatio,
  isLatestCandleVisible,
  priceToChartY,
  priceToScaleValue,
  resizePriceRangeToBarRatio,
  scalePriceRange,
  scaleValueToPrice,
  translatePriceByScaleDelta,
} from '@/features/chart/lib/price-scale';
import {
  fetchMarketCandleBatch,
  fetchMarketCandles,
  type MarketCandleBatch,
} from '@/features/chart/services/market-data';
import { getBenchmarkSeriesKey, useBenchmarkCandles } from '@/features/chart/lib/use-benchmark-candles';
import { useSessionVolumeProfileSources } from '@/features/chart/lib/use-session-volume-profile-sources';
import { useSupportResistanceSources } from '@/features/chart/lib/use-support-resistance-sources';
import { useVwapEventDates } from '@/features/chart/lib/use-vwap-event-dates';
import {
  sendUserTrackingEvent,
  type UserTrackingEventType,
} from '@/features/chart/services/user-tracking';
import {
  type ChartStyle,
  type CursorToolId,
  type StateUpdate,
  type WidgetbarPageId,
} from '@/features/chart/state/chart-workspace-store';
import { createChartHistory, type ChartHistory } from '@/features/chart/state/chart-history';
import {
  ChartWorkspaceStoreProvider,
  useChartWorkspaceStore,
} from '@/features/chart/state/chart-workspace-store-provider';
import type {
  DrawingMenuId,
  DrawingToolId,
  IconDrawingToolId,
  IconToolTab,
} from '@/features/chart/types/drawing-tools';
import {
  TEXT_DRAWING_CARD_TEXT,
  TEXT_TABLE_DEFAULT_COLS,
  TEXT_TABLE_DEFAULT_ROWS,
  TEXT_TABLE_MAX_COLS,
  TEXT_TABLE_MAX_ROWS,
  getTextDrawingRenderModel,
} from '@/features/chart/lib/text-drawing-model';
import type {
  ChartDrawing,
  ChartDrawingAnchor,
  ContentToolDialogState,
  DrawingFibLevel,
  DrawingMagnetMode,
  DrawingPatternBar,
  DrawingSettingsTab,
  DrawingStatsSelectValue,
  DrawingStatsState,
  DrawingTextEditorState,
  DrawingToolbarMenuId,
  PendingDrawing,
} from '@/features/chart/types/drawings';
import type {
  Candle,
  SymbolSearchCategory,
  SymbolSearchMode,
  SymbolSearchOption,
} from '@/features/chart/types/market';
import type {
  StockSessionQuote,
  WatchlistColumnSettings,
  WatchlistColumnWidths,
  WatchlistDisplaySettings,
  WatchlistList,
  WatchlistQuote,
  WatchlistSection,
  WatchlistAdvancedSort,
  WatchlistNameDialogState,
  WatchlistSortColumn,
} from '@/features/chart/types/watchlist';
import type {
  IndicatorSettingsTab,
  IndicatorStyleDialogOptions,
  IndicatorVisibilityControls,
} from '@/features/chart/types/indicator-settings';
import type {
  CanvasDrawSize,
  ChartCanvasArea,
  ChartInteractionBounds,
  ChartPointerArea,
  ChartSettingsState,
  ChartVisualLayout,
  DrawingDragMode,
  DrawingHitTarget,
  DrawingHoverTarget,
  HeaderPanelKey,
  IndicatorLegendTarget,
  IndicatorLegendValue,
  MousePosition,
  PaneHoverState,
  PriceRange,
  PriceScaleAppearance,
  PriceScaleAppearanceToggle,
  PriceScaleMode,
  PriceScalePosition,
  RailZoomMarquee,
  ReplayDateDraft,
  ReplayMenuKey,
  SettingsTab,
  QuickAction,
  QuickActionId,
  ThemeName,
  ViewRange,
} from '@/features/chart/types/rendering';
import {
  createSavedPaneStackState,
  MIN_INDICATOR_PANE_PERCENT,
  MIN_PRICE_PANE_PERCENT,
  PRICE_PANE_STACK_ID,
  normalizePaneStackSizes,
  paneStackSizesFromPercents,
  restoreSavedPaneStackState,
  type ChartPaneStackSize,
} from '@/lib/paneStackSizes';
import {
  getWidgetbarColumnWidth,
  persistWorkspaceUiState,
  readWorkspaceUiState,
} from '@/features/chart/lib/workspace-ui-state';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { useChartLayoutPersistence } from '@/features/chart/lib/use-chart-layout-persistence';
import { useWatchlistPersistence } from '@/features/chart/lib/use-watchlist-persistence';
import { useLiveQuoteStream } from '@/features/chart/lib/use-live-quotes';
import {
  readStockSnapshots,
  type StockSnapshotAnswer,
  type StockSnapshotRequest,
} from '@/features/chart/lib/stock-snapshot-answer';
import { createSnapshotBatches, takeQuotedStocks } from '@/features/chart/lib/stock-snapshot-batches';
import { useRecentWatchlistIds } from '@/features/chart/lib/use-recent-watchlist-ids';
import { resolveRecentWatchlists } from '@/features/chart/lib/watchlist-recents';
import { readChartLayoutPresentation } from '@/features/chart/lib/chart-layout-presentation';
import type { ChartLayoutPresentation } from '@/features/chart/types/chart-layout-presentation';
import { DEFAULT_CHART_THEME } from '@/features/chart/lib/use-chart-theme';
import type {
  SavedChartLayout,
  SavedChartPaneSnapshot,
} from '@/features/chart/types/saved-chart-layouts';
import type { AuthMode } from '@/features/auth/lib/authProviders';
import { FinancialsHeader } from '@/features/financials/components/financials-header';
import { getMetricsEntry } from '@/features/financials/lib/metrics-entry';
import type {
  FinancialsAccessTokenReader,
  FinancialsTabId,
  FinancialsViewProps,
  MetricsEntry,
} from '@/features/financials/types';
import {
  DEFAULT_EMOJI_DRAWING_VALUE,
  CURSOR_TOOL_LABELS,
  DRAWING_TOOL_LABELS,
  DRAWING_TOOL_SHORTCUTS,
} from '../data/drawing-tool-catalog';
import { DEFAULT_EMOJI_CATEGORY_ID } from '../data/emoji-data';
import {
  DEFAULT_ICON_CATEGORY_ID,
  ICON_TOKEN_PREFIX,
} from '../data/icon-data';
import { AuthenticatedChartCommands } from './authenticated-chart-commands';
import { ChartAccountControls } from './chart-account-controls';
import { HeaderIcon } from './header-icon';
import { ChartPrimaryControls } from './chart-primary-controls';
import { ChartStage } from './chart-stage';
import { QuickSearchPanel, SymbolSearchPanel } from './symbol-search-panel';
import { BrokerDialog } from './header-misc-dialogs';
import {
  WatchlistAdvancedView,
  WatchlistNameDialog,
  WatchlistOpenPicker,
} from './watchlist-dialogs';
import { EarningsCard } from './earnings-card';
import { PaneOverlays } from './pane-overlays';
import { SelectedDrawingToolbar } from './selected-drawing-toolbar';
import { WatchlistPage } from './watchlist-page';
import { DrawingTextEditor } from './drawing-text-editor';
import { DrawingToolRail } from './drawing-tool-rail';
import { LayoutSaveDialog, TemplateSaveDialog } from './header-save-dialogs';
import { IndicatorSettingsDialog } from './indicator-settings-dialog';
import { IndicatorLegend } from './indicator-legend';
import { InstrumentLegend, LegendContextMenu } from './instrument-legend';
import {
  type MarketSession,
} from './market-session';
import { ReplayDialogs } from './replay-dialogs';
import { CandleScenarioPanel } from './candle-scenario-panel';
import { ReplayToolbar } from './replay-toolbar';
import { Widgetbar } from './widgetbar';
import { SymbolLogo } from './symbol-logo';
import { ContentToolDialog } from './content-tool-dialog';
import { ChartAlertToast } from './chart-alert-toast';
import { WidgetbarAlertsPage, type WidgetbarAlertsTab } from './widgetbar-alerts';
import { WidgetbarDataWindow } from './widgetbar-data-window';
import {
  WidgetbarObjectTreePage,
  WidgetbarObjectTreeRows,
  type WidgetbarObjectTreeTab,
} from './widgetbar-object-tree';
import { focusMenuItem, type MenuKey } from './toolbar-dropdown';

import type { MobileDestination } from './account-menu';

const AccountMenu = dynamic(() => import('./account-menu').then((module) => module.AccountMenu), {
  ssr: false,
});

const NON_STANDARD_CHART_STYLES: ReadonlySet<ChartStyle> = new Set([
  'renko',
  'line-break',
  'kagi',
  'point-figure',
  'range',
]);
type FeedStatus = PaneFeedStatus;
type ChartDragMode = 'none' | 'chart-pan' | 'price-scale';
type ChartTouchGestureMode = 'none' | 'pan' | 'pinch' | 'crosshair' | 'drawing';
interface ChartDragState {
  mode: ChartDragMode;
  paneIndex: number;
  startX: number;
  startY: number;
  startViewRange: ViewRange;
  startPriceRange: PriceRange | null;
  anchorPrice: number;
}

/**
 * Everything `handleMouseDown` and `handleMouseMove` read off their event. Naming the
 * subset is what lets a touch gesture replay itself through them: `React.MouseEvent`
 * is assignable to this, and a synthesized touch point can be built to match it
 * without casting away the rest of the synthetic-event surface.
 */
type ChartPointerMouseEvent = Pick<
  React.MouseEvent<HTMLCanvasElement>,
  | 'button'
  | 'clientX'
  | 'clientY'
  | 'ctrlKey'
  | 'currentTarget'
  | 'detail'
  | 'metaKey'
  | 'preventDefault'
>;

interface ChartTouchPoint {
  x: number;
  y: number;
}

interface ChartTouchGestureState {
  mode: ChartTouchGestureMode;
  paneIndex: number;
  startX: number;
  startY: number;
  startViewRange: ViewRange;
  startDistance: number;
  startMidX: number;
  startCrosshairX: number;
  startCrosshairY: number;
  hasMoved: boolean;
  exitTrackingOnTap: boolean;
}

interface ChartTouchCrosshairState {
  paneIndex: number;
  x: number;
  y: number;
}


interface DrawingDragState {
  mode: DrawingDragMode;
  paneIndex: number;
  indicatorId: string | null;
  drawingId: string | null;
  startX: number;
  startY: number;
  startAnchors: ChartDrawingAnchor[];
}

interface FreehandDrawingState {
  tool: DrawingToolId;
  paneIndex: number;
  indicatorId: string | null;
  anchors: ChartDrawingAnchor[];
  lastPoint: { x: number; y: number };
}

interface MeasureDrawingDragState {
  paneIndex: number;
  indicatorId: string | null;
  startAnchor: ChartDrawingAnchor;
  previewAnchor: ChartDrawingAnchor;
  startClientX: number;
  startClientY: number;
  hasMoved: boolean;
}

interface DrawingHitResult {
  drawing: ChartDrawing;
  target: DrawingHitTarget;
}

// Pointer-event target when interacting with a separate indicator sub-pane canvas.
interface IndicatorSurfaceTarget {
  indicatorId: string;
  isLast: boolean;
}

interface DrawingToolbarPosition {
  paneIndex: number;
  left: number;
  top: number;
}

interface DrawingToolbarDragState extends DrawingToolbarPosition {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  toolbarWidth: number;
  toolbarHeight: number;
}


interface PaneIndicatorSeriesCache {
  candles: Candle[];
  indicators: ActiveIndicator[];
  seriesById: Record<string, IndicatorComputedSeries>;
  supportResistanceSources?: ReturnType<typeof useSupportResistanceSources>[string];
  vwapEventDates?: ReturnType<typeof useVwapEventDates>[string];
  benchmarkCandles?: readonly Candle[];
  live?: boolean;
  replayCutoff?: number;
}

/** Persons Market Catcher reads the benchmark's bars; nothing else on a pane does. */
const hasVisibleBenchmarkIndicator = (indicators: readonly ActiveIndicator[]) =>
  indicators.some(
    (indicator) => indicator.visible && getIndicatorDefinition(indicator.definitionId).formula === 'pmc',
  );

interface IndicatorTemplate {
  id: string;
  name: string;
  createdAt: number;
  indicators: ActiveIndicator[];
}

interface ChartHistorySnapshot {
  drawings: ChartDrawing[];
  indicators: ActiveIndicator[];
  paneSymbols: string[];
  chartStyle: ChartStyle;
  theme: ThemeName;
  chartSettings: ChartSettingsState;
  priceScaleAppearances: PriceScaleAppearance[];
}

interface ChartHistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

interface PendingChartHistoryTransaction {
  drawingId: string;
  label: string;
  snapshot: ChartHistorySnapshot;
}

interface ChartHistoryCoalesceInput {
  key: string;
  beforeFingerprint: string;
  nextFingerprint: string;
}

interface ChartHistoryCoalesceGroup {
  key: string;
  recordedAt: number;
  historyBefore: ChartHistory<ChartHistorySnapshot>;
  snapshot: ChartHistorySnapshot;
  label: string;
  initialFingerprint: string;
  recorded: boolean;
}

const hasPendingIndicatorSettingsMigration = (indicators: ActiveIndicator[]) =>
  indicators.some(
    (indicator) =>
      indicator.definitionId === 'auto-trend-lines' &&
      (indicator.settings.automaticTrendLineVersion ?? 1) <
        AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
  );
const copyActiveIndicatorsWithMigrations = (indicators: ActiveIndicator[]) =>
  indicators
    .filter((indicator) => hasIndicatorDefinition(indicator.definitionId))
    .map(migrateActiveIndicatorSettings);
const copyIndicatorTemplateWithMigrations = (template: IndicatorTemplate): IndicatorTemplate => ({
  ...template,
  indicators: copyActiveIndicatorsWithMigrations(template.indicators),
});
const copySavedChartLayoutWithMigrations = (layout: SavedChartLayout): SavedChartLayout => ({
  ...layout,
  indicators: copyActiveIndicatorsWithMigrations(layout.indicators),
});

interface ChartPaneState {
  symbol: string;
  timeframe: string;
  /**
   * The session the pane asked for. Its bars are extended only where `getEffectiveTradingHours`
   * says so (a US stock on an intraday timeframe); anywhere else the pane reads regular bars, so
   * the choice survives a switch to a daily timeframe or a crypto symbol and back.
   */
  tradingHours: TradingHours;
  candles: Candle[];
  /** Cached display data cannot drive alerts until this series is reconciled. */
  candlesConfirmed: boolean;
  /** Latest candle timestamp covered by an authoritative reconciliation. */
  confirmedThrough: number | null;
  /**
   * Where history ends and the bar in progress begins.
   *
   * `confirmedThrough` answers whether the feed has authority *now*, so it is
   * cleared the moment a socket drops -- which also destroys the only record of
   * which bars had already closed. This survives that, so persistence and
   * repair anchoring keep a boundary to work from. Maintained centrally by
   * `setChartPanes`; no writer sets it directly.
   */
  settledHorizon: SettledHorizon | null;
  loading: boolean;
  error: string | null;
  feedStatus: FeedStatus;
  /**
   * Did the relay's last status carry an unverified lake tail -- a live refresh whose
   * upstream answered and held no bars? Not authority (`candlesConfirmed` keeps that), and
   * not a rendering input on its own: `setChartPanes` folds it into `feedUnconfirmedSince`.
   */
  tailUnverified: boolean;
  /**
   * Since when the feed has stopped vouching for this series. Maintained centrally by
   * `setChartPanes` from `feedStatus` and `tailUnverified`; no writer sets it directly.
   */
  feedUnconfirmedSince: FeedUnconfirmedSince | null;
  refreshNonce: number;
  mousePos: MousePosition | null;
  dragMode: ChartDragMode;
  pointerArea: ChartPointerArea;
  priceScaleMode: PriceScaleMode;
  priceScaleAppearance: PriceScaleAppearance;
  lockedPriceToBarRatio: number | null;
  scalePriceChartOnly: boolean;
  invertPriceScale: boolean;
  manualPriceRange: PriceRange | null;
  viewRange: ViewRange;
}

interface PaneCandleLoad {
  signature: string;
  requestLimit: number;
  generation: number;
  authorityGeneration: number;
  controller: AbortController;
}

interface CryptoSeriesRepair {
  seriesKey: string;
  subscription: CryptoCandleSubscription;
  generation: number;
  startedAt: number;
  controller: AbortController;
  bufferedCandles: Candle[];
  bufferedConfirmedThrough: number | null;
}

interface PendingCryptoCandleFrame {
  subscription: CryptoCandleSubscription;
  candleByTime: Map<number, Candle>;
  confirmedThrough: number | null;
}

interface CryptoCandleFrameBatch {
  subscription: CryptoCandleSubscription;
  candles: Candle[];
  confirmedThrough: number | null;
}

interface BinanceTickerOption {
  symbol: string;
  base: string;
  quote: string;
  iconUrl?: string;
}

interface BybitTickerOption {
  symbol: string;
  base: string;
  quote: string;
}

const INDICATOR_TEMPLATE_STORAGE_KEY = 'procharting.indicatorTemplates';
const CHART_LAYOUT_STORAGE_KEY = 'procharting.chartLayouts';
const ACTIVE_CHART_LAYOUT_STORAGE_KEY = 'procharting.activeChartLayoutId';
/**
 * Schema version for `procharting.chartLayouts`, held in its own key rather than
 * wrapped around the payload.
 *
 * A `{ v, data }` envelope was the original plan and was rejected on inspection:
 * the bare-array shape is a contract with six e2e specs that read and write this
 * key directly (indicator-pane-sizes, stock-symbols, bar-replay,
 * drawing-timeframe-anchors, custom-indicators, signed-out-auth), and the value
 * is up to 12 of the user's saved workspaces. Re-shaping it buys nothing at
 * runtime while risking real data on a mishandled read path.
 *
 * A counter gets the part that actually mattered — migrations keyed on a version
 * instead of one stray `procharting.migrations.*` boolean per migration. Bump it
 * and add a branch in `migrateStoredChartLayouts`.
 *
 * v1: strips `showCountdown` from layouts saved while the bar-close timer still
 *     defaulted on. Supersedes `procharting.migrations.countdownDefaultOff`.
 * v2: adds optional positional pane-stack chrome (order/collapse/maximize). Older
 *     layouts need no rewrite because omission intentionally restores expanded defaults.
 */
const CHART_LAYOUT_SCHEMA_VERSION_STORAGE_KEY = 'procharting.chartLayouts.schemaVersion';
const LEGACY_COUNTDOWN_MIGRATION_STORAGE_KEY = 'procharting.migrations.countdownDefaultOff';
const CHART_DRAWINGS_STORAGE_KEY = 'procharting.drawings';
const MAX_SAVED_CHART_LAYOUTS = 12;
const DEFAULT_ACCOUNT_LAYOUT_ID = 'layout-default';
const DEFAULT_ACCOUNT_LAYOUT_NAME = 'Default';
const DEFAULT_ACCOUNT_LAYOUT_SYMBOL = 'BTCUSDT';
const DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME = '1d';
// The free tier is the daily chart: a signed-out visitor can browse any symbol
// on 1D and draw on it, and every other interval prompts for an account.
const GUEST_TIMEFRAME = '1d';
const DEFAULT_ACCOUNT_LAYOUT_THEME: ThemeName = DEFAULT_CHART_THEME;

const DEFAULT_LAYOUT_SYNC: Record<LayoutSyncKey, boolean> = {
  symbol: false,
  interval: false,
  crosshair: true,
  time: false,
  dateRange: false,
};
const DEFAULT_CHART_SETTINGS: ChartSettingsState = {
  showStatusLine: true,
  showIndicatorLegend: true,
  showGridLines: true,
  showCurrentPriceLine: true,
  showVolumePane: true,
  showCrosshair: true,
  showSymbolTitle: true,
  showBarChangeValues: true,
  showVolumeValue: false,
  showLastDayChange: false,
  showChartLogo: true,
  showIndicatorLegendTitles: true,
  showIndicatorLegendInputs: true,
  showEarnings: true,
};
const normalizePersistedChartSettings = (
  settings?: Partial<ChartSettingsState> & { showBuySellButtons?: boolean }
): ChartSettingsState => {
  const { showBuySellButtons, ...currentSettings } = settings ?? {};

  return {
    ...DEFAULT_CHART_SETTINGS,
    ...currentSettings,
    showChartLogo: settings?.showChartLogo ?? showBuySellButtons ?? DEFAULT_CHART_SETTINGS.showChartLogo,
  };
};
const isPriceScaleMode = (value: unknown): value is PriceScaleMode =>
  PRICE_SCALE_MODE_OPTIONS.some((option) => option.value === value);
const DEFAULT_PRICE_SCALE_APPEARANCE: PriceScaleAppearance = {
  position: 'right',
  showSymbolNameLabel: false,
  showLastPriceLabel: true,
  showPreviousCloseLabel: false,
  showHighLowLabels: false,
  // Off by default, like TradingView — the bar-close timer under the last-price
  // label reads as unexplained clutter until you go looking for it. The
  // "Countdown to bar close" checkbox in Price scale settings still enables it.
  showCountdown: false,
  avoidLabelOverlap: true,
  showLastPriceLine: true,
  showPreviousCloseLine: false,
  showHighLowLines: false,
  // Null follows the last bar's direction, which is what the line has always done.
  lastPriceLineColor: null,
  lastPriceLineWidth: 1,
};
const createPriceScaleAppearance = (
  value?: Partial<PriceScaleAppearance>
): PriceScaleAppearance => ({
  position: value?.position === 'left' ? 'left' : DEFAULT_PRICE_SCALE_APPEARANCE.position,
  showSymbolNameLabel:
    typeof value?.showSymbolNameLabel === 'boolean'
      ? value.showSymbolNameLabel
      : DEFAULT_PRICE_SCALE_APPEARANCE.showSymbolNameLabel,
  showLastPriceLabel:
    typeof value?.showLastPriceLabel === 'boolean'
      ? value.showLastPriceLabel
      : DEFAULT_PRICE_SCALE_APPEARANCE.showLastPriceLabel,
  showPreviousCloseLabel:
    typeof value?.showPreviousCloseLabel === 'boolean'
      ? value.showPreviousCloseLabel
      : DEFAULT_PRICE_SCALE_APPEARANCE.showPreviousCloseLabel,
  showHighLowLabels:
    typeof value?.showHighLowLabels === 'boolean'
      ? value.showHighLowLabels
      : DEFAULT_PRICE_SCALE_APPEARANCE.showHighLowLabels,
  showCountdown:
    typeof value?.showCountdown === 'boolean'
      ? value.showCountdown
      : DEFAULT_PRICE_SCALE_APPEARANCE.showCountdown,
  avoidLabelOverlap:
    typeof value?.avoidLabelOverlap === 'boolean'
      ? value.avoidLabelOverlap
      : DEFAULT_PRICE_SCALE_APPEARANCE.avoidLabelOverlap,
  showLastPriceLine:
    typeof value?.showLastPriceLine === 'boolean'
      ? value.showLastPriceLine
      : DEFAULT_PRICE_SCALE_APPEARANCE.showLastPriceLine,
  showPreviousCloseLine:
    typeof value?.showPreviousCloseLine === 'boolean'
      ? value.showPreviousCloseLine
      : DEFAULT_PRICE_SCALE_APPEARANCE.showPreviousCloseLine,
  showHighLowLines:
    typeof value?.showHighLowLines === 'boolean'
      ? value.showHighLowLines
      : DEFAULT_PRICE_SCALE_APPEARANCE.showHighLowLines,
  lastPriceLineColor:
    typeof value?.lastPriceLineColor === 'string' && value.lastPriceLineColor.trim() !== ''
      ? value.lastPriceLineColor
      : DEFAULT_PRICE_SCALE_APPEARANCE.lastPriceLineColor,
  // Clamped rather than trusted: the width reaches the canvas as `ctx.lineWidth`, where a
  // persisted 0 or NaN from an older layout would erase the line instead of thinning it.
  lastPriceLineWidth:
    typeof value?.lastPriceLineWidth === 'number' &&
    LAST_PRICE_LINE_WIDTHS.includes(value.lastPriceLineWidth)
      ? value.lastPriceLineWidth
      : DEFAULT_PRICE_SCALE_APPEARANCE.lastPriceLineWidth,
});
const CURSOR_TOOL_CANVAS_CURSORS: Record<CursorToolId, string> = {
  cross: 'crosshair',
  dot: "url('/cursors/dot.cur'), default",
  arrow: 'default',
  demonstration: 'default',
  magic: "url('/cursors/magic.svg'), default",
  eraser: "url('/cursors/eraser.cur'), default",
};
const CURSOR_TOOLS_WITHOUT_CROSSHAIR: ReadonlySet<CursorToolId> = new Set(['arrow']);
const CURSOR_FAVORITES_STORAGE_KEY = 'procharting.cursorToolFavorites';
const INDICATOR_FAVORITES_STORAGE_KEY = 'procharting.indicatorFavorites';
const VALUES_TOOLTIP_LONG_PRESS_STORAGE_KEY = 'procharting.valuesTooltipOnLongPress';
const CHART_TOUCH_LONG_PRESS_MS = 333;
const CHART_TOUCH_MOVE_TOLERANCE_PX = 5;
const CHART_TOUCH_MIN_PINCH_DISTANCE_PX = 24;
const CHART_TOUCH_COMPAT_MOUSE_GRACE_MS = 750;
const CHART_TOUCH_DOUBLE_TAP_MS = 300;
const CHART_TOUCH_DOUBLE_TAP_SLOP_PX = 24;
const DRAWING_MAGNET_MODE_STORAGE_KEY = 'procharting.drawingMagnetMode';
const DRAWING_MAGNET_WEAK_TOLERANCE_PX = 18;
const isEditableKeyboardTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
};
const isNativeTextUndoTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true;
  if (!(target instanceof HTMLInputElement)) return false;

  return ![
    'button',
    'checkbox',
    'color',
    'file',
    'hidden',
    'image',
    'radio',
    'range',
    'reset',
    'submit',
  ].includes(target.type);
};

const QUICK_ACTIONS: QuickAction[] = [
  { id: 'symbol', label: 'Symbol search', description: 'Change market symbol' },
  { id: 'timeframe', label: 'Change interval', description: 'Open timeframe menu' },
  { id: 'chartStyle', label: 'Chart type', description: 'Switch candles, bars, profiles, or line' },
  { id: 'indicators', label: 'Indicators', description: 'Open indicators and strategies' },
  { id: 'templates', label: 'Indicator templates', description: 'Save or apply indicator sets' },
  { id: 'layout', label: 'Layout setup', description: 'Change layout and sync options' },
  { id: 'manageLayouts', label: 'Manage layouts', description: 'Open, copy, or rename saved layouts' },
  { id: 'alert', label: 'Create alert', description: 'Set a market alert' },
  { id: 'replay', label: 'Bar replay', description: 'Replay historical candles' },
  { id: 'undo', label: 'Undo chart change', description: 'Undo the latest chart edit' },
  { id: 'redo', label: 'Redo chart change', description: 'Restore the latest undone chart edit' },
  { id: 'save', label: 'Save chart', description: 'Save the current chart layout' },
  { id: 'settings', label: 'Settings', description: 'Open chart settings' },
  { id: 'snapshot', label: 'Chart snapshot', description: 'Download, copy, or open image' },
  { id: 'trade', label: 'Trade', description: 'Choose a broker connection' },
  { id: 'publish', label: 'Publish idea', description: 'Share analysis with the community' },
  { id: 'fullscreen', label: 'Fullscreen mode', description: 'Toggle fullscreen chart' },
  { id: 'watchlist', label: 'Watchlist', description: 'Open watchlist, details, and news' },
  { id: 'alerts', label: 'Alerts panel', description: 'Open saved alerts and trigger log' },
  { id: 'objectTree', label: 'Object tree', description: 'Open object tree and data window' },
  { id: 'scanner', label: 'Screeners', description: 'Open the market scanner' },
  { id: 'strategy', label: 'Strategy tester', description: 'Open Strategy Lab' },
  { id: 'calendars', label: 'Calendars', description: 'Open the calendar availability page' },
  { id: 'community', label: 'Community', description: 'Open the community availability page' },
  { id: 'notifications', label: 'Notifications', description: 'Open the notification availability page' },
  { id: 'products', label: 'Products', description: 'Open the product availability page' },
  { id: 'help', label: 'Help', description: 'Open TradingVoo documentation' },
  { id: 'signOut', label: 'Sign out', description: 'End this account session' },
  { id: 'reset', label: 'Reset chart view', description: 'Restore automatic view' },
];
const QUICK_ACTION_WIDGETBAR_PAGES: Partial<Record<QuickActionId, WidgetbarPageId>> = {
  watchlist: 'watchlist',
  alerts: 'alerts',
  objectTree: 'objectTree',
  calendars: 'calendars',
  community: 'community',
  notifications: 'notifications',
  products: 'products',
};
const ACCOUNT_ONLY_HEADER_PANELS = new Set<HeaderPanelKey>([
  'templates',
  'templateSave',
  'templateOpen',
  'layout',
  'manageLayouts',
  'quickSearch',
  'settings',
  'snapshot',
  'alert',
  'replay',
  'save',
  'trade',
  'publish',
]);
const ACCOUNT_ONLY_QUICK_ACTIONS = new Set<QuickActionId>([
  'templates',
  'layout',
  'manageLayouts',
  'settings',
  'snapshot',
  'alert',
  'replay',
  'undo',
  'redo',
  'save',
  'trade',
  'publish',
  'watchlist',
  'alerts',
  'objectTree',
  'scanner',
  'strategy',
  'calendars',
  'community',
  'notifications',
  'products',
  'help',
  'signOut',
]);
const AUTH_ACTION_LABELS: Partial<Record<HeaderPanelKey | QuickActionId, string>> = {
  templates: 'indicator templates',
  templateSave: 'indicator templates',
  templateOpen: 'indicator templates',
  layout: 'multi-chart layouts',
  manageLayouts: 'saved layouts',
  quickSearch: 'quick search',
  settings: 'chart settings',
  snapshot: 'snapshots',
  alert: 'alerts',
  replay: 'bar replay',
  save: 'saved layouts',
  trade: 'broker trading',
  publish: 'publishing',
};
const PRICE_CLOSE_ALERT_SOURCE: ChartAlertSource = {
  id: 'price.close',
  label: 'Price',
  kind: 'price',
};
const VOLUME_ALERT_SOURCE: ChartAlertSource = { id: 'volume', label: 'Volume', kind: 'volume' };
const EMPTY_CHART_ALERT_SNAPSHOTS: readonly ChartAlertRuntimeSnapshot[] = [];
// How long after a line stops moving its alerts are rewritten: one write per gesture, not per frame.
const DRAWING_ALERT_FOLLOW_DELAY_MS = 400;

const formatTimeframeLabel = (timeframe: string) =>
  TIMEFRAME_OPTIONS.find((option) => option.value === timeframe)?.label ?? timeframe;
/**
 * `YYYY-MM-DD` in UTC for the replay date picker. Candle times are UTC, so building the
 * string from local getters would shift the picked bar by the viewer's offset.
 */
const formatReplayDateInput = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
/**
 * Curated seed lists are already ordered by prominence, so their index *is* the popularity signal
 * until the directory supplies a real market cap. The values sit in the same log band as
 * `marketCapPopularity` so one comparator orders every asset class: a top crypto pair ranks
 * alongside a mega cap, the tail of the list alongside a large cap.
 */
const SEED_POPULARITY_TOP = 12.5;
const seedPopularity = (index: number) => SEED_POPULARITY_TOP - index * 0.05;

const withSymbolIcon = (option: SymbolSearchOption, index: number): SymbolSearchOption => ({
  ...option,
  iconUrl: option.iconUrl ?? getAssetIconUrl(option.base),
  popularity: seedPopularity(index),
});

const SYMBOL_SEARCH_OPTIONS: SymbolSearchOption[] = ([
  {
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    name: 'Bitcoin / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto', 'defi'],
    categories: ['crypto'],
    color: '#f7931a',
  },
  {
    symbol: 'ETHUSDT',
    base: 'ETH',
    quote: 'USDT',
    name: 'Ethereum / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto', 'defi'],
    categories: ['crypto'],
    color: '#627eea',
  },
  {
    symbol: 'SOLUSDT',
    base: 'SOL',
    quote: 'USDT',
    name: 'Solana / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#14f195',
  },
  {
    symbol: 'BNBUSDT',
    base: 'BNB',
    quote: 'USDT',
    name: 'BNB / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#f3ba2f',
  },
  {
    symbol: 'XRPUSDT',
    base: 'XRP',
    quote: 'USDT',
    name: 'XRP / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#23292f',
  },
  {
    symbol: 'ADAUSDT',
    base: 'ADA',
    quote: 'USDT',
    name: 'Cardano / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#3468d1',
  },
  {
    symbol: 'DOGEUSDT',
    base: 'DOGE',
    quote: 'USDT',
    name: 'Dogecoin / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#c2a633',
  },
  {
    symbol: 'AVAXUSDT',
    base: 'AVAX',
    quote: 'USDT',
    name: 'Avalanche / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto', 'defi'],
    categories: ['crypto'],
    color: '#e84142',
  },
  {
    symbol: 'LINKUSDT',
    base: 'LINK',
    quote: 'USDT',
    name: 'Chainlink / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto', 'oracle'],
    categories: ['crypto'],
    color: '#2a5ada',
  },
  {
    symbol: 'DOTUSDT',
    base: 'DOT',
    quote: 'USDT',
    name: 'Polkadot / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#e6007a',
  },
  {
    symbol: 'LTCUSDT',
    base: 'LTC',
    quote: 'USDT',
    name: 'Litecoin / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#345d9d',
  },
  {
    symbol: 'TRXUSDT',
    base: 'TRX',
    quote: 'USDT',
    name: 'TRON / TetherUS',
    exchange: 'Binance',
    tags: ['spot', 'crypto'],
    categories: ['crypto'],
    color: '#ff0013',
  },
] satisfies SymbolSearchOption[]).map(withSymbolIcon);

// Curated large-cap seed list for the Stocks tab. Kept separate from
// SYMBOL_SEARCH_OPTIONS (which feeds WATCHLIST_DEFAULT_SYMBOLS into a section labeled
// "Crypto") so stocks never leak into that default watchlist. No iconUrl here — the active
// stock is identity-checked against exact search data before a search or profile logo is used,
// so SymbolLogo's stock fallback renders until a trusted company image is available.
const STOCK_SEED_OPTIONS: SymbolSearchOption[] = STOCK_SEEDS.map((entry, index) => ({
  symbol: `${STOCK_SYMBOL_PREFIX}${entry.symbol}`,
  base: entry.symbol,
  quote: '',
  name: entry.name,
  exchange: entry.exchange,
  tags: ['stocks', 'equity'],
  categories: ['stocks'] as SymbolSearchCategory[],
  color: entry.color,
  popularity: seedPopularity(index),
}));

const INDEX_SYMBOL_COLORS = ['#2962ff', '#ff6d00', '#00a67e', '#8e24aa', '#d81b60', '#546e7a'];

const INDEX_SEED_SYMBOL_OPTIONS: SymbolSearchOption[] = INDEX_SEEDS.map(([symbol, name, exchange], index) => ({
  symbol: `${INDEX_SYMBOL_PREFIX}${symbol}`,
  base: symbol,
  quote: '',
  name,
  exchange,
  tags: ['index', 'indices', 'market'],
  categories: ['indices'],
  color: INDEX_SYMBOL_COLORS[index % INDEX_SYMBOL_COLORS.length]!,
}));

// TradingView's breadth symbols (INDEX:S5FI and siblings), filed under Indices as TradingView
// files them. Every row is known up front, so a pane or deep link always resolves to one.
// Popularity -1 ranks them below unranked real instruments in the same match tier, so
// "Nasdaq" still lists ^IXIC before NDFI; the index name tag lets "Dow Jones" reach "Dow Indu".
const MARKET_BREADTH_SEARCH_OPTIONS: SymbolSearchOption[] = MARKET_BREADTH_SYMBOLS.map(
  (breadth, index) => ({
    symbol: `${MARKET_BREADTH_SYMBOL_PREFIX}${breadth.ticker}`,
    base: breadth.ticker,
    quote: '',
    name: breadth.name,
    exchange: 'INDEX',
    tags: ['index', 'indices', 'breadth', 'market breadth', breadth.indexName.toLowerCase()],
    categories: ['indices'],
    color: INDEX_SYMBOL_COLORS[index % INDEX_SYMBOL_COLORS.length]!,
    popularity: -1,
  }),
);
const MARKET_BREADTH_SEARCH_OPTION_BY_SYMBOL = new Map(
  MARKET_BREADTH_SEARCH_OPTIONS.map((option) => [option.symbol, option]),
);

/**
 * Forex, commodities and bond instruments. `commodities` maps to the `futures` search tab
 * because SymbolSearchCategory has no `commodities` member -- TradingView files them the same
 * way. This is what lights up the Forex, Bonds and Futures tabs, which shipped with no data
 * behind them.
 */
const YAHOO_INSTRUMENT_CATEGORY: Record<string, SymbolSearchCategory> = {
  forex: 'forex',
  commodities: 'futures',
  bonds: 'bonds',
};

const YAHOO_INSTRUMENT_PREFIX: Record<string, string> = {
  forex: FOREX_SYMBOL_PREFIX,
  commodities: COMMODITY_SYMBOL_PREFIX,
  bonds: BOND_SYMBOL_PREFIX,
};

/** Search synonyms per class. Kept distinct from the class name so a row never tags itself twice. */
const YAHOO_INSTRUMENT_TAGS: Record<string, string[]> = {
  forex: ['forex', 'currency', 'fx'],
  commodities: ['commodities', 'futures'],
  bonds: ['bonds', 'rates', 'treasury'],
};

const YAHOO_INSTRUMENT_SEED_OPTIONS: SymbolSearchOption[] = YAHOO_INSTRUMENT_SEEDS.map(
  (seed, index) => ({
    symbol: `${YAHOO_INSTRUMENT_PREFIX[seed.assetClass]}${seed.symbol}`,
    base: seed.symbol,
    quote: '',
    name: seed.name,
    exchange: seed.exchange,
    tags: YAHOO_INSTRUMENT_TAGS[seed.assetClass] ?? [seed.assetClass],
    categories: [YAHOO_INSTRUMENT_CATEGORY[seed.assetClass]!],
    color: seed.color,
    popularity: seedPopularity(index),
  }),
);

const BINANCE_QUOTE_SUFFIXES = [
  'FDUSD',
  'USDT',
  'USDC',
  'TUSD',
  'BUSD',
  'USDP',
  'DAI',
  'BTC',
  'ETH',
  'BNB',
  'TRY',
  'EUR',
  'BRL',
  'AUD',
  'BIDR',
  'IDRT',
  'NGN',
  'RUB',
  'UAH',
  'ZAR',
  'GBP',
  'JPY',
  'ARS',
  'MXN',
  'PLN',
  'RON',
  'VAI',
] as const;
const BYBIT_QUOTE_SUFFIXES = ['USDT', 'USDC', 'DAI', 'BTC', 'ETH', 'EUR'] as const;
const COIN_MARGINED_QUOTE_SUFFIXES = ['USD'] as const;
const VENUE_QUOTE_SUFFIXES: Record<Venue, readonly string[]> = {
  'binance-spot': BINANCE_QUOTE_SUFFIXES,
  'bybit-spot': BYBIT_QUOTE_SUFFIXES,
  'binance-futures': BINANCE_QUOTE_SUFFIXES,
  'binance-coinm': COIN_MARGINED_QUOTE_SUFFIXES,
  'bybit-futures': BYBIT_QUOTE_SUFFIXES,
  'bybit-inverse': COIN_MARGINED_QUOTE_SUFFIXES,
  stocks: [],
  indices: [],
  // Yahoo instruments carry no quote-asset suffix to strip: 'EURUSD=X' and 'GC=F' are whole
  // tickers, not base+quote pairs the way 'BTCUSDT' is.
  forex: [],
  commodities: [],
  bonds: [],
  breadth: [],
  expression: [],
};

const DEFAULT_LATEST_CANDLE_POSITION_RATIO = 0.8;
const MIN_NAVIGATION_FUTURE_BARS = 120;
const MAX_DEFAULT_FUTURE_BARS = Math.round(
  MAX_VISIBLE_BARS * (1 - DEFAULT_LATEST_CANDLE_POSITION_RATIO)
);
const CHART_NAVIGATION_SCROLL_FRACTION = 0.1;
const Y_AXIS_SCALE_SPEED = 1.7;
const CHART_LEFT_PLOT_GUTTER = 18;
const COMPACT_CHART_LEFT_PLOT_GUTTER = 12;
const CHART_RIGHT_PLOT_INSET = 0;
const COMPACT_CHART_RIGHT_PLOT_INSET = 0;
const getChartLeftPlotGutter = (compactChart: boolean) =>
  compactChart ? COMPACT_CHART_LEFT_PLOT_GUTTER : CHART_LEFT_PLOT_GUTTER;

const getChartRightPlotInset = (compactChart: boolean) =>
  compactChart ? COMPACT_CHART_RIGHT_PLOT_INSET : CHART_RIGHT_PLOT_INSET;

const getPreviousSessionClose = (candles: Candle[], timeframe: string): number | null => {
  if (timeframe.includes('w') || timeframe.includes('M')) return null;

  const latest = candles[candles.length - 1];
  if (!latest) return null;

  const latestDate = new Date(latest.time);
  const latestDay = Date.UTC(
    latestDate.getUTCFullYear(),
    latestDate.getUTCMonth(),
    latestDate.getUTCDate()
  );

  for (let index = candles.length - 2; index >= 0; index -= 1) {
    const candle = candles[index];
    if (!candle) continue;
    const date = new Date(candle.time);
    const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    if (day < latestDay) return candle.close;
  }

  return null;
};

/**
 * The close a pane's previous-close line, its label and the price-scale menu's previous-close
 * options all read: on an extended-hours pane the previous regular close, never a post-market
 * print, and none when its bars do not hold one.
 */
const getPanePreviousClose = (pane: PaneSeries & { candles: Candle[] }): number | null =>
  getEffectiveTradingHours(pane) === 'extended'
    ? getPreviousRegularSessionClose(
        pane.candles,
        pane.candles.length - 1,
        timeframeToMilliseconds(pane.timeframe),
      )
    : getPreviousSessionClose(pane.candles, pane.timeframe);

const prepareCanvasForDraw = (canvas: HTMLCanvasElement, rect: DOMRect): CanvasDrawSize => {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const widthPixels = Math.max(1, Math.ceil(rect.width * dpr));
  const heightPixels = Math.max(1, Math.ceil(rect.height * dpr));

  if (canvas.width !== widthPixels) {
    canvas.width = widthPixels;
  }

  if (canvas.height !== heightPixels) {
    canvas.height = heightPixels;
  }

  return {
    width: widthPixels / dpr,
    height: heightPixels / dpr,
    dpr,
  };
};

const getChartVisualLayout = ({
  width,
  height,
  showVolume,
  oscillatorIndicators,
  priceScalePosition,
  priceAxisWidth,
}: {
  width: number;
  height: number;
  showVolume: boolean;
  oscillatorIndicators: ActiveIndicator[];
  priceScalePosition: PriceScalePosition;
  priceAxisWidth: number;
}): ChartVisualLayout => {
  const compactChart = width < 520;
  const narrowChart = width < 620;
  const rightAxisWidth = priceAxisWidth;
  const bottomAxisHeight = compactChart ? 31 : 38;
  const topPlotInset = 0;
  const leftPlotGutter = getChartLeftPlotGutter(compactChart);
  const rightPlotInset = getChartRightPlotInset(compactChart);
  const oscillatorCount = oscillatorIndicators.length;
  const requestedVolumeHeight = showVolume ? clamp(height * 0.15, 46, 96) : 0;
  const minMainChartHeight = width < 520 ? 176 : 220;
  const availableAuxHeight = Math.max(0, height - bottomAxisHeight - topPlotInset - minMainChartHeight);
  const paneGap = 10;
  const availablePaneHeight = availableAuxHeight;
  const oscillatorPaneHeight =
    oscillatorCount > 0
      ? clamp(
          (availablePaneHeight - paneGap * Math.max(0, oscillatorCount - 1)) / oscillatorCount,
          58,
          104
        )
      : 0;
  const oscillatorTotalHeight =
    oscillatorCount > 0
      ? oscillatorPaneHeight * oscillatorCount + paneGap * Math.max(0, oscillatorCount - 1)
      : 0;
  const chartArea = {
    left: priceScalePosition === 'left' ? rightAxisWidth + rightPlotInset : leftPlotGutter,
    top: topPlotInset,
    width: Math.max(80, width - rightAxisWidth - leftPlotGutter - rightPlotInset),
    height: Math.max(
      120,
        height -
          bottomAxisHeight -
          topPlotInset -
          oscillatorTotalHeight -
          (oscillatorCount > 0 ? paneGap : 0)
      ),
  };
  const volumeHeight = showVolume
    ? Math.min(requestedVolumeHeight, Math.max(42, chartArea.height * 0.28))
    : 0;
  const volumeArea = {
    left: chartArea.left,
    top: chartArea.top + Math.max(0, chartArea.height - volumeHeight),
    width: chartArea.width,
    height: volumeHeight,
  };
  const oscillatorStartTop =
    chartArea.top +
    chartArea.height +
    (oscillatorCount > 0 ? paneGap : 0);
  const oscillatorPaneAreas = oscillatorIndicators.map((indicator, index) => ({
    indicator,
    left: chartArea.left,
    top: oscillatorStartTop + index * (oscillatorPaneHeight + paneGap),
    width: chartArea.width,
    height: oscillatorPaneHeight,
  }));
  const crosshairAreas: ChartCanvasArea[] = [
    chartArea,
    ...oscillatorPaneAreas
      .filter((area) => area.height > 0)
      .map(({ left, top, width: areaWidth, height: areaHeight }) => ({
        left,
        top,
        width: areaWidth,
        height: areaHeight,
      })),
  ];
  const timeScaleArea = {
    left: chartArea.left,
    top: Math.max(chartArea.top, height - bottomAxisHeight),
    width: chartArea.width,
    height: bottomAxisHeight,
  };

  return {
    chartArea,
    volumeArea,
    oscillatorPaneAreas,
    crosshairAreas,
    timeScaleArea,
    rightAxisWidth,
    bottomAxisHeight,
    compactChart,
    narrowChart,
  };
};
const createDefaultViewRange = (): ViewRange => ({
  startIndex: 0,
  endIndex: 100,
  candlesPerView: 100,
});
const createDefaultChartBounds = (): ChartInteractionBounds => ({
  minPrice: 0,
  maxPrice: 0,
  priceScaleBase: 1,
  chartArea: { left: 12, top: 34, width: 0, height: 0 },
  crosshairAreas: [],
  timeScaleArea: { left: 12, top: 34, width: 0, height: 0 },
});
const createDragState = (paneIndex = 0): ChartDragState => ({
  mode: 'none',
  paneIndex,
  startX: 0,
  startY: 0,
  startViewRange: createDefaultViewRange(),
  startPriceRange: null,
  anchorPrice: 0,
});
const createTouchGestureState = (paneIndex = 0): ChartTouchGestureState => ({
  mode: 'none',
  paneIndex,
  startX: 0,
  startY: 0,
  startViewRange: createDefaultViewRange(),
  startDistance: 0,
  startMidX: 0,
  startCrosshairX: 0,
  startCrosshairY: 0,
  hasMoved: false,
  exitTrackingOnTap: false,
});
const createDrawingDragState = (paneIndex = 0): DrawingDragState => ({
  mode: 'none',
  paneIndex,
  indicatorId: null,
  drawingId: null,
  startX: 0,
  startY: 0,
  startAnchors: [],
});
const createDrawingId = (kind: DrawingToolId) =>
  `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const cloneDrawingAnchors = (anchors: ChartDrawingAnchor[]) =>
  anchors.map((anchor) => ({
    logicalIndex: anchor.logicalIndex,
    price: anchor.price,
    ...(Number.isFinite(anchor.time) ? { time: anchor.time } : {}),
  }));
const cloneDrawing = (drawing: ChartDrawing): ChartDrawing => ({
  ...drawing,
  anchors: cloneDrawingAnchors(drawing.anchors),
  fibLevels: drawing.fibLevels.map((level) => ({ ...level })),
  stats: { ...drawing.stats },
  timeframeVisibility: { ...drawing.timeframeVisibility },
  patternBars: drawing.patternBars?.map((bar) => ({ ...bar })),
  tableCells: drawing.tableCells?.map((row) => [...row]),
});
const cloneChartHistorySnapshot = (snapshot: ChartHistorySnapshot): ChartHistorySnapshot => ({
  drawings: snapshot.drawings.map(cloneDrawing),
  indicators: copyActiveIndicatorsWithMigrations(snapshot.indicators),
  paneSymbols: [...snapshot.paneSymbols],
  chartStyle: snapshot.chartStyle,
  theme: snapshot.theme,
  chartSettings: { ...snapshot.chartSettings },
  priceScaleAppearances: snapshot.priceScaleAppearances.map((appearance) => ({ ...appearance })),
});
// Measures stats-card text for hit testing in the painter's font, off any visible canvas.
let drawingStatsMeasureContext: CanvasRenderingContext2D | null = null;
const measureDrawingStatsText = (text: string) => {
  drawingStatsMeasureContext ??= document.createElement('canvas').getContext('2d');
  if (!drawingStatsMeasureContext) return text.length * 7;
  drawingStatsMeasureContext.font = getCanvasFont(DRAWING_STATS_CARD_FONT_SIZE);
  return drawingStatsMeasureContext.measureText(text).width;
};
const getDrawingHistoryLabel = (action: string, drawing: ChartDrawing) =>
  `${action} ${(DRAWING_TOOL_LABELS[drawing.kind] ?? 'drawing').toLowerCase()}`;
const CHART_HISTORY_COALESCE_MS = 450;
const sanitizeDrawingStats = (stats: unknown): DrawingStatsState => {
  const defaults = createDefaultDrawingStats();
  if (!stats || typeof stats !== 'object') return defaults;

  const candidate = stats as Partial<DrawingStatsState>;
  return {
    priceRange: candidate.priceRange === true,
    percentChange: candidate.percentChange === true,
    change: candidate.change === true,
    barsRange: candidate.barsRange === true,
    dateTimeRange: candidate.dateTimeRange === true,
    distance: candidate.distance === true,
    angle: candidate.angle === true,
    alwaysShow: candidate.alwaysShow === true,
    position: isDrawingStatsPosition(candidate.position) ? candidate.position : defaults.position,
  };
};
// Info lines last saved before TradingView's stats card shipped carry the old default position,
// 'right', which would now put the card over the line; they take TradingView's 'center'. A
// position chosen after that date is kept.
const INFO_LINE_CENTER_STATS_SINCE = Date.UTC(2026, 8, 24);
const migrateInfoLineStatsPosition = (
  kind: DrawingToolId,
  stats: DrawingStatsState,
  updatedAt: number | undefined
): DrawingStatsState =>
  kind === 'info-line' &&
  stats.position === 'right' &&
  !(Number.isFinite(updatedAt) && updatedAt! >= INFO_LINE_CENTER_STATS_SINCE)
    ? { ...stats, position: 'center' }
    : stats;
const DRAWING_STATS_SELECT_KEYS: Array<Exclude<DrawingStatsSelectValue, 'hidden' | 'all'>> = [
  'priceRange',
  'percentChange',
  'change',
  'barsRange',
  'dateTimeRange',
  'distance',
  'angle',
];
const getDrawingStatsSelectValue = (stats: DrawingStatsState): DrawingStatsSelectValue => {
  const activeKeys = DRAWING_STATS_SELECT_KEYS.filter((key) => stats[key]);
  if (activeKeys.length === 0) return 'hidden';
  if (activeKeys.length === DRAWING_STATS_SELECT_KEYS.length) return 'all';

  return activeKeys[0] ?? 'hidden';
};
const createDrawingStatsFromSelectValue = (
  currentStats: DrawingStatsState,
  value: DrawingStatsSelectValue
): DrawingStatsState => {
  const nextStats = { ...currentStats };
  DRAWING_STATS_SELECT_KEYS.forEach((key) => {
    nextStats[key] = value === 'all' || value === key;
  });
  return nextStats;
};
const sanitizeDrawingTimeframeVisibility = (visibility: unknown) => {
  const defaults = createDefaultDrawingTimeframeVisibility();
  if (!visibility || typeof visibility !== 'object') return defaults;

  return DRAWING_TIMEFRAME_VALUES.reduce<Record<string, boolean>>((nextVisibility, timeframe) => {
    nextVisibility[timeframe] = (visibility as Record<string, unknown>)[timeframe] !== false;
    return nextVisibility;
  }, {});
};
const sanitizeFibLevels = (levels: unknown, kind: DrawingToolId): DrawingFibLevel[] => {
  if (!isFibDrawingTool(kind)) return [];
  if (!Array.isArray(levels)) return createDefaultFibLevels(kind);

  const sanitized = levels
    .filter((level): level is Partial<DrawingFibLevel> => level !== null && typeof level === 'object')
    .filter((level) => Number.isFinite(level.value))
    .slice(0, 24)
    .map((level) => ({
      value: level.value as number,
      enabled: level.enabled !== false,
      color: typeof level.color === 'string' ? level.color : getFibLevelColor(level.value as number),
    }));

  return sanitized.length > 0 ? sanitized : createDefaultFibLevels(kind);
};
const sanitizeSavedDrawings = (
  drawings: unknown,
  paneCount: number,
  identity: StoredDrawingIdentity,
): ChartDrawing[] => {
  if (!Array.isArray(drawings)) return [];

  const readable = drawings.filter(
      (drawing): drawing is Partial<ChartDrawing> & {
        kind: DrawingToolId;
        paneIndex: number;
        anchors: ChartDrawingAnchor[];
      } => {
        if (!drawing || typeof drawing !== 'object') return false;

        const candidate = drawing as Partial<ChartDrawing>;
        if (!isDrawingToolId(candidate.kind)) return false;
        if (!Array.isArray(candidate.anchors)) return false;
        if (typeof candidate.paneIndex !== 'number' || candidate.paneIndex < 0 || candidate.paneIndex >= paneCount) {
          return false;
        }

        const requiredAnchors = getRequiredDrawingAnchorCount(candidate.kind);
        return candidate.anchors.length >= requiredAnchors;
      }
  );
  const ids = identifyStoredDrawings(readable, identity);

  const sanitized = readable
    .map((drawing, index): ChartDrawing | null => {
      const requiredAnchors = getRequiredDrawingAnchorCount(drawing.kind);
      const anchors = drawing.anchors
        .slice(0, getMaxDrawingAnchorCount(drawing.kind))
        .filter(
          (anchor) =>
            Number.isFinite(anchor.logicalIndex) &&
            Number.isFinite(anchor.price)
        )
        .map((anchor) => ({
          logicalIndex: anchor.logicalIndex,
          price: anchor.price,
          ...(Number.isFinite(anchor.time) ? { time: anchor.time } : {}),
        }));

      if (anchors.length < requiredAnchors) return null;

      const timestamp = Number.isFinite(drawing.createdAt) ? drawing.createdAt! : Date.now();
      const textValue =
        typeof drawing.text === 'string' ? drawing.text.slice(0, isTextDrawingTool(drawing.kind) ? 500 : 120) : '';
      return {
        id: ids[index]!,
        kind: drawing.kind,
        paneIndex: drawing.paneIndex,
        symbol: typeof drawing.symbol === 'string' ? drawing.symbol : '',
        // A candle-reading tool saved on an indicator pane before it was restricted to the price
        // pane (the regression trend) moves there, instead of fitting prices onto the
        // indicator's scale.
        ...(typeof drawing.indicatorId === 'string' &&
        drawing.indicatorId.length > 0 &&
        !PRICE_PANE_ONLY_DRAWING_TOOLS.has(drawing.kind)
          ? {
              indicatorId: drawing.indicatorId,
              ...(typeof drawing.indicatorScope === 'string'
                ? { indicatorScope: drawing.indicatorScope }
                : {}),
            }
          : {}),
        anchors,
        locked: drawing.locked === true,
        visible: drawing.visible !== false,
        color: typeof drawing.color === 'string' ? drawing.color : getDefaultDrawingColor(drawing.kind),
        opacity: Number.isFinite(drawing.opacity) ? clamp(drawing.opacity!, 0.1, 1) : getDefaultDrawingOpacity(drawing.kind),
        lineWidth: Number.isFinite(drawing.lineWidth)
          ? clamp(drawing.lineWidth!, 1, getMaxDrawingLineWidth(drawing.kind))
          : getDefaultDrawingLineWidth(drawing.kind),
        lineStyle: isDrawingLineStyle(drawing.lineStyle) ? drawing.lineStyle : DRAWING_DEFAULT_LINE_STYLE,
        extend: isDrawingExtendMode(drawing.extend) ? drawing.extend : 'none',
        leftEnd: isDrawingArrowEnd(drawing.leftEnd) ? drawing.leftEnd : getDefaultDrawingLeftEnd(drawing.kind),
        rightEnd: migratePathRightEnd(
          drawing.kind,
          isDrawingArrowEnd(drawing.rightEnd) ? drawing.rightEnd : getDefaultDrawingRightEnd(drawing.kind),
          drawing.updatedAt
        ),
        text: drawing.kind === 'emoji' && textValue.trim().length === 0 ? DEFAULT_EMOJI_DRAWING_VALUE : textValue,
        showText: drawing.showText === true || isTextDrawingTool(drawing.kind),
        textColor: typeof drawing.textColor === 'string' ? drawing.textColor : DRAWING_DEFAULT_TEXT_COLOR,
        textSize: Number.isFinite(drawing.textSize)
          ? clamp(drawing.textSize!, 10, drawing.kind === 'emoji' ? 200 : 40)
          : drawing.kind === 'emoji'
            ? 28
            : isTextDrawingTool(drawing.kind)
              ? 14
              : 12,
        textBold: drawing.textBold === true,
        textItalic: drawing.textItalic === true,
        textAlignment: isDrawingTextAlignment(drawing.textAlignment) ? drawing.textAlignment : 'center',
        textVerticalAlignment: isDrawingTextVerticalAlignment(drawing.textVerticalAlignment)
          ? drawing.textVerticalAlignment
          : 'top',
        showMiddlePoint: drawing.showMiddlePoint === true,
        showMidline: drawing.showMidline === true,
        fillBackground: drawing.fillBackground !== false,
        backgroundTransparency: Number.isFinite(drawing.backgroundTransparency)
          ? clamp(drawing.backgroundTransparency!, 0, 100)
          : DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY,
        showPriceLabels: drawing.showPriceLabels === true,
        fibLevels: sanitizeFibLevels(drawing.fibLevels, drawing.kind),
        fibShowLevelLabels: drawing.fibShowLevelLabels !== false,
        fibShowPriceLabels: drawing.fibShowPriceLabels !== false,
        fibBackground: drawing.fibBackground !== false,
        fibReverse: drawing.fibReverse === true,
        stats: migrateInfoLineStatsPosition(drawing.kind, sanitizeDrawingStats(drawing.stats), drawing.updatedAt),
        timeframeVisibility: sanitizeDrawingTimeframeVisibility(drawing.timeframeVisibility),
        alertEnabled: drawing.alertEnabled === true,
        alertCondition: isDrawingAlertCondition(drawing.alertCondition) ? drawing.alertCondition : 'crossing',
        alertFrequency: isDrawingAlertFrequency(drawing.alertFrequency) ? drawing.alertFrequency : 'only-once',
        alertMessage: typeof drawing.alertMessage === 'string' ? drawing.alertMessage.slice(0, 160) : '',
        visibility: isDrawingVisibilityMode(drawing.visibility) ? drawing.visibility : 'all',
        syncInLayout: drawing.syncInLayout === true,
        syncGlobally: drawing.syncGlobally === true,
        patternBars: Array.isArray(drawing.patternBars)
          ? drawing.patternBars
              .filter(
                (bar): bar is DrawingPatternBar =>
                  bar !== null &&
                  typeof bar === 'object' &&
                  Number.isFinite(bar.open) &&
                  Number.isFinite(bar.high) &&
                  Number.isFinite(bar.low) &&
                  Number.isFinite(bar.close)
              )
              .slice(0, 500)
              .map((bar) => ({ open: bar.open, high: bar.high, low: bar.low, close: bar.close }))
          : undefined,
        seed: Number.isFinite(drawing.seed) ? drawing.seed : undefined,
        tableRows:
          drawing.kind === 'table'
            ? Number.isFinite(drawing.tableRows)
              ? clamp(Math.round(drawing.tableRows!), 1, TEXT_TABLE_MAX_ROWS)
              : TEXT_TABLE_DEFAULT_ROWS
            : undefined,
        tableCols:
          drawing.kind === 'table'
            ? Number.isFinite(drawing.tableCols)
              ? clamp(Math.round(drawing.tableCols!), 1, TEXT_TABLE_MAX_COLS)
              : TEXT_TABLE_DEFAULT_COLS
            : undefined,
        tableCells:
          drawing.kind === 'table'
            ? resizeTableCells(
                Array.isArray(drawing.tableCells)
                  ? drawing.tableCells.map((row) =>
                      Array.isArray(row) ? row.map((cell) => (typeof cell === 'string' ? cell.slice(0, 200) : '')) : []
                    )
                  : undefined,
                Number.isFinite(drawing.tableRows)
                  ? clamp(Math.round(drawing.tableRows!), 1, TEXT_TABLE_MAX_ROWS)
                  : TEXT_TABLE_DEFAULT_ROWS,
                Number.isFinite(drawing.tableCols)
                  ? clamp(Math.round(drawing.tableCols!), 1, TEXT_TABLE_MAX_COLS)
                  : TEXT_TABLE_DEFAULT_COLS
              )
            : undefined,
        imageSrc:
          drawing.kind === 'image' &&
          typeof drawing.imageSrc === 'string' &&
          drawing.imageSrc.startsWith('data:image/') &&
          drawing.imageSrc.length <= CONTENT_IMAGE_MAX_DATA_URL_LENGTH
            ? drawing.imageSrc
            : undefined,
        contentUrl:
          isContentDrawingTool(drawing.kind) && typeof drawing.contentUrl === 'string'
            ? drawing.contentUrl.slice(0, 300)
            : undefined,
        contentMeta:
          isContentDrawingTool(drawing.kind) && typeof drawing.contentMeta === 'string'
            ? drawing.contentMeta.slice(0, 120)
            : undefined,
        createdAt: timestamp,
        updatedAt: Number.isFinite(drawing.updatedAt) ? drawing.updatedAt! : timestamp,
      };
    })
    .filter((drawing): drawing is ChartDrawing => drawing !== null);
  return removeDuplicateDrawings(sanitized);
};
const extractLegacyLayoutDrawings = (
  layouts: unknown,
  identity: StoredDrawingIdentity,
): ChartDrawing[] => {
  if (!Array.isArray(layouts)) return [];

  const drawingsById = new Map<string, ChartDrawing>();

  layouts.forEach((layout) => {
    if (!layout || typeof layout !== 'object') return;

    const legacyDrawings = sanitizeSavedDrawings(
      (layout as { drawings?: unknown }).drawings,
      MAX_DRAWING_STORAGE_PANE_COUNT,
      identity,
    );

    legacyDrawings.forEach((drawing) => {
      const existing = drawingsById.get(drawing.id);
      if (!existing || drawing.updatedAt >= existing.updatedAt) {
        drawingsById.set(drawing.id, drawing);
      }
    });
  });

  return Array.from(drawingsById.values()).sort((left, right) => left.createdAt - right.createdAt);
};
const createPaneHoverState = (): PaneHoverState => ({
  mousePos: null,
  pointerArea: 'outside',
  pointerX: null,
  pointerY: null,
  drawingHoverTarget: null,
  hoveredDrawingId: null,
  indicatorId: null,
});
const KNOWN_VENUE_PREFIXES = new Set(Object.values(VENUE_PREFIXES));
const DEEP_LINKABLE_SYMBOL_PATTERN = /^(?:([A-Z_]+):)?[\^A-Z0-9\p{Lo}._=-]{1,40}$/u;
/**
 * The `?symbol=` values the chart can round-trip: exactly the shape a pane stores, carrying
 * a venue prefix this build knows. An unknown prefix is not harmless — `getSymbolVenue`
 * falls back to `binance-spot`, so `FOO:AAPL` would quietly be charted as a Binance pair
 * named `FOO:AAPL`. Symbol expressions are out of scope: they carry characters the pattern
 * rejects, so they are dropped from the URL rather than written back unreadably. `\p{Lo}`
 * admits Binance's CJK listings (`BINANCE_FUTURES:牛来USDT`); those letters are caseless.
 */
const asDeepLinkableSymbol = (value: string) => {
  const symbol = value.trim().toUpperCase();
  const match = DEEP_LINKABLE_SYMBOL_PATTERN.exec(symbol);
  if (!match) return null;
  const prefix = match[1];
  return !prefix || KNOWN_VENUE_PREFIXES.has(`${prefix}:`) ? symbol : null;
};
/**
 * `useLayoutEffect`, minus the server warning.
 *
 * Next renders client components on the server too, where no effect of either
 * kind runs; picking once at module scope keeps hook order stable inside each
 * environment.
 */
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const getRequestedChartSymbol = () => {
  if (typeof window === 'undefined') return null;
  return asDeepLinkableSymbol(new URLSearchParams(window.location.search).get('symbol') ?? '');
};

interface StoredChartPresentation {
  /** `null` where storage held nothing usable, so the current default stands. */
  theme: ThemeName | null;
  chartStyle: ChartStyle | null;
  timezone: string | null;
  panes: ChartLayoutPresentation['panes'];
}

const isStoredChartStyle = (value: unknown): value is ChartStyle =>
  CHART_STYLE_OPTIONS.some((option) => option.value === value);

/**
 * The parts of the stored active layout that do not depend on who is signed in.
 *
 * The full restore cannot run until Supabase resolves the session, because
 * `projectSavedChartLayoutForGuest` has to know whether to strip account
 * indicators and force the free interval. Nothing here is an entitlement,
 * though: symbol, interval, theme and chart style read the same either way, and
 * they are what makes a first paint recognisably the reader's own workspace
 * instead of the BTCUSDT light-theme factory default the recording caught.
 *
 * Layout selection mirrors the full restore exactly, so the two never disagree.
 * Read-only and defensive throughout: absent, malformed or partial storage
 * returns `null` and leaves every default untouched.
 */
const readStoredChartPresentation = (): StoredChartPresentation | null => {
  if (typeof window === 'undefined') return null;
  const presentation = readChartLayoutPresentation();
  if (presentation) return presentation;

  try {
    const raw = window.localStorage.getItem(CHART_LAYOUT_STORAGE_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;

    const layouts = (parsed as SavedChartLayout[]).filter(
      (layout) =>
        typeof layout?.id === 'string' &&
        typeof layout.name === 'string' &&
        typeof layout.selectedLayoutId === 'string' &&
        Array.isArray(layout.panes) &&
        Array.isArray(layout.indicators),
    );
    if (layouts.length === 0) return null;

    const activeId = window.localStorage.getItem(ACTIVE_CHART_LAYOUT_STORAGE_KEY);
    const layout =
      layouts.find((candidate) => candidate.id === activeId) ??
      layouts.find((candidate) => candidate.id === DEFAULT_ACCOUNT_LAYOUT_ID) ??
      layouts[0]!;

    const panes = layout.panes.flatMap((pane) =>
      typeof pane?.symbol === 'string' && typeof pane.timeframe === 'string'
        ? [
            pane.tradingHours === 'extended'
              ? { symbol: pane.symbol, timeframe: pane.timeframe, tradingHours: 'extended' as const }
              : { symbol: pane.symbol, timeframe: pane.timeframe },
          ]
        : [],
    );
    if (panes.length === 0) return null;

    return {
      theme: layout.theme === 'dark' || layout.theme === 'light' ? layout.theme : null,
      chartStyle: isStoredChartStyle(layout.chartStyle) ? layout.chartStyle : null,
      timezone: isSupportedChartTimezone(layout.timezone) ? layout.timezone : null,
      panes,
    };
  } catch {
    return null;
  }
};
const createChartPaneState = (
  symbol = DEFAULT_ACCOUNT_LAYOUT_SYMBOL,
  timeframe = DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME
): ChartPaneState => ({
  symbol,
  timeframe,
  tradingHours: 'regular',
  candles: [],
  candlesConfirmed: false,
  confirmedThrough: null,
  settledHorizon: null,
  loading: true,
  error: null,
  feedStatus: 'connecting',
  tailUnverified: false,
  feedUnconfirmedSince: null,
  refreshNonce: 0,
  mousePos: null,
  dragMode: 'none',
  pointerArea: 'outside',
  priceScaleMode: DEFAULT_PRICE_SCALE_MODE,
  priceScaleAppearance: createPriceScaleAppearance(),
  lockedPriceToBarRatio: null,
  scalePriceChartOnly: false,
  invertPriceScale: false,
  manualPriceRange: null,
  viewRange: createDefaultViewRange(),
});
const createSavedPaneSnapshot = (pane: ChartPaneState): SavedChartPaneSnapshot => ({
  symbol: pane.symbol,
  timeframe: pane.timeframe,
  // Written only when set, so a regular pane saves exactly what it always did.
  ...(pane.tradingHours === 'extended' ? { tradingHours: 'extended' as const } : {}),
  priceScaleMode: pane.priceScaleMode,
  priceScaleAppearance: { ...pane.priceScaleAppearance },
  lockedPriceToBarRatio: pane.lockedPriceToBarRatio,
  scalePriceChartOnly: pane.scalePriceChartOnly,
  invertPriceScale: pane.invertPriceScale,
  manualPriceRange: pane.manualPriceRange ? { ...pane.manualPriceRange } : null,
  viewRange: { ...pane.viewRange },
});
// `createSavedPaneSnapshot` persists the whole `priceScaleAppearance`, so every layout
// saved while "Countdown to bar close" still defaulted on carries `showCountdown: true`
// and keeps drawing the timer no matter what the default becomes. Drop that key once so
// those panes fall back to the current default; a deliberate re-enable after this
// migration is a real boolean again and persists normally.
const stripLegacySavedCountdownPreference = (layouts: SavedChartLayout[]): boolean => {
  let changed = false;
  for (const layout of layouts) {
    for (const pane of layout.panes ?? []) {
      const appearance = pane?.priceScaleAppearance as Partial<PriceScaleAppearance> | undefined;
      if (appearance && 'showCountdown' in appearance) {
        delete appearance.showCountdown;
        changed = true;
      }
    }
  }
  return changed;
};
/**
 * Migrate legacy browser layouts, returning true when
 * the caller must write them back. Steps are ordered and each is idempotent, so
 * a browser that missed several releases replays them in sequence.
 */
const migrateStoredChartLayouts = (layouts: SavedChartLayout[], fromVersion: number): boolean => {
  let changed = false;
  if (fromVersion < 1 && stripLegacySavedCountdownPreference(layouts)) changed = true;
  return changed;
};

/** Reads the stored schema version, treating anything unparseable as pre-v1. */
const readChartLayoutSchemaVersion = (): number => {
  const raw = window.localStorage.getItem(CHART_LAYOUT_SCHEMA_VERSION_STORAGE_KEY);
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (Number.isFinite(parsed)) return parsed;
  // Browsers that already ran the standalone countdown migration are at v1 even
  // though they predate the counter; re-running it would be harmless anyway.
  return window.localStorage.getItem(LEGACY_COUNTDOWN_MIGRATION_STORAGE_KEY) === 'done' ? 1 : 0;
};

const createChartPaneStateFromSnapshot = (
  snapshot: SavedChartPaneSnapshot | undefined,
  refreshNonce = Date.now()
): ChartPaneState => {
  const symbol =
    typeof snapshot?.symbol === 'string' && snapshot.symbol.length > 0
      ? snapshot.symbol
      : DEFAULT_ACCOUNT_LAYOUT_SYMBOL;
  const timeframe =
    typeof snapshot?.timeframe === 'string' && snapshot.timeframe.length > 0
      ? snapshot.timeframe
      : DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME;

  return {
    ...createChartPaneState(symbol, timeframe),
    tradingHours: snapshot?.tradingHours === 'extended' ? 'extended' : 'regular',
    refreshNonce,
    priceScaleMode: isPriceScaleMode(snapshot?.priceScaleMode)
      ? snapshot.priceScaleMode
      : DEFAULT_PRICE_SCALE_MODE,
    priceScaleAppearance: createPriceScaleAppearance(snapshot?.priceScaleAppearance),
    lockedPriceToBarRatio:
      typeof snapshot?.lockedPriceToBarRatio === 'number' && snapshot.lockedPriceToBarRatio > 0
        ? snapshot.lockedPriceToBarRatio
        : null,
    scalePriceChartOnly: snapshot?.scalePriceChartOnly === true,
    invertPriceScale: snapshot?.invertPriceScale === true,
    manualPriceRange: snapshot?.manualPriceRange ? { ...snapshot.manualPriceRange } : null,
    viewRange: snapshot?.viewRange ? { ...snapshot.viewRange } : createDefaultViewRange(),
  };
};
const cloneChartPaneState = (source: ChartPaneState): ChartPaneState => ({
  ...source,
  candles: [...source.candles],
  priceScaleAppearance: { ...source.priceScaleAppearance },
  mousePos: null,
  dragMode: 'none',
  pointerArea: 'outside',
});

/** Names a series. A regular key is what it always was; an extended series adds a fourth part. */
const paneCandleSeriesKey = (series: PaneSeries) => {
  const key = `${getSymbolVenue(series.symbol)}\u0000${stripExchangePrefix(series.symbol).toUpperCase()}\u0000${series.timeframe}`;
  return getEffectiveTradingHours(series) === 'extended' ? `${key}\u0000extended` : key;
};

/** The read one pane is currently making: its series, plus the refresh that asked for it. */
const paneCandleLoadSignature = (pane: PaneSeries & { refreshNonce: number }) =>
  `${paneCandleSeriesKey(pane)}\u0000${pane.refreshNonce}`;

/**
 * Whether `pane` still shows the read `requested` was made for: the same symbol, timeframe and
 * refresh, and the same effective session. A session change is a new read but not a refresh, so
 * the session is compared itself rather than bumping `refreshNonce`, which every source keyed by
 * the refresh (S/R, the session volume profile) would reload for.
 */
const isSamePaneRead = (
  pane: PaneSeries & { refreshNonce: number },
  requested: PaneSeries & { refreshNonce: number },
) =>
  pane.symbol === requested.symbol &&
  pane.timeframe === requested.timeframe &&
  pane.refreshNonce === requested.refreshNonce &&
  getEffectiveTradingHours(pane) === getEffectiveTradingHours(requested);

/**
 * The RTH/ETH switch's box in the time-scale strip, restated from `.chart-session-switch`: its
 * width, its gap to the price-scale column (and the last tick label's gap to it), and its inset
 * from the pane's right edge when the scale is on the left.
 */
const SESSION_SWITCH_WIDTH_PX = 44;
const SESSION_SWITCH_GAP_PX = 6;
const SESSION_SWITCH_LEFT_SCALE_INSET_PX = 8;

/** Where a pane's time-axis labels end so they stop short of its RTH/ETH switch; null without one. */
const getTimeLabelLimitX = (
  pane: PaneSeries & { priceScaleAppearance: PriceScaleAppearance },
  canvasWidth: number,
  priceAxisWidth: number,
): number | null => {
  if (!paneCanShowExtendedHours(pane)) return null;
  const switchRight =
    pane.priceScaleAppearance.position === 'left'
      ? canvasWidth - SESSION_SWITCH_LEFT_SCALE_INSET_PX
      : canvasWidth - priceAxisWidth - SESSION_SWITCH_GAP_PX;
  return switchRight - SESSION_SWITCH_WIDTH_PX - SESSION_SWITCH_GAP_PX;
};

/** The history pager's key for a series: `SYMBOL|TF`, with `|extended` for extended hours. */
const paneHistoryBackfillKey = (series: PaneSeries) =>
  getEffectiveTradingHours(series) === 'extended'
    ? `${series.symbol}|${series.timeframe}|extended`
    : `${series.symbol}|${series.timeframe}`;

/** The relay series a stock pane subscribes to. Only an extended one names its session. */
const getPaneStockSubscription = (pane: PaneSeries): StockStreamSubscription => {
  const subscription = { symbol: stripExchangePrefix(pane.symbol), timeframe: pane.timeframe };
  return getEffectiveTradingHours(pane) === 'extended'
    ? { ...subscription, tradingHours: 'extended' }
    : subscription;
};

/**
 * Identity of the series a settled horizon describes.
 *
 * `refreshNonce` is part of it because an explicit refresh re-bootstraps the
 * pane: until that lands, nothing about the new read is proven, so the old
 * horizon must not vouch for it.
 */
const paneSettledSeriesKey = (pane: PaneSeries & { refreshNonce: number }) =>
  `${paneCandleSeriesKey(pane)}\u0000${pane.refreshNonce}`;

/** The newest bar of this pane proven closed, or `null` if none is. */
const getPaneSettledThrough = (pane: ChartPaneState): number | null =>
  settledHorizonThrough(pane.settledHorizon, paneSettledSeriesKey(pane));

const getLastClosedCandleTime = (
  candles: readonly Candle[],
  timeframe: string,
  tradingHours: TradingHours = 'regular',
  now = Date.now(),
): number | null => {
  const intervalMs = timeframeToMilliseconds(timeframe);
  for (let index = candles.length - 1; index >= 0; index -= 1) {
    const candle = candles[index]!;
    // An extended bar ends at the session close when that comes first: the 16:00 12h bar
    // closes at 20:00, not at 04:00 the next morning.
    const closeTime =
      tradingHours === 'extended'
        ? getExtendedHoursCandleCloseTime(candle.time, intervalMs)
        : getCandleCloseTime(candle.time, timeframe);
    if (closeTime <= now) return candle.time;
  }
  return null;
};

const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError';

const CRYPTO_REPAIR_PROVIDER_LIMIT = 1_000;
const CRYPTO_REPAIR_OVERLAP_BARS = 3;
const STOCK_REPAIR_MAX_BARS = 1_000;
// Calendar months are 28-31 days; a fixed 30-day successor check invents gaps.
const getCryptoExpectedIntervalMs = (timeframe: string) =>
  timeframe === '1M' ? undefined : timeframeToMilliseconds(timeframe);
const CRYPTO_WEBSOCKET_VENUE_SET = new Set<Venue>(CRYPTO_WEBSOCKET_VENUES);
const isCryptoWebSocketVenue = (venue: Venue): venue is CryptoWebSocketVenue =>
  CRYPTO_WEBSOCKET_VENUE_SET.has(venue);


const getLockedPriceRangeForView = (pane: ChartPaneState, viewRange: ViewRange) =>
  pane.lockedPriceToBarRatio && pane.manualPriceRange
    ? resizePriceRangeToBarRatio(pane.manualPriceRange, viewRange, pane.lockedPriceToBarRatio)
    : pane.manualPriceRange;



const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBinanceTickerOption = (value: unknown): value is BinanceTickerOption =>
  isObjectRecord(value) &&
  typeof value.symbol === 'string' &&
  typeof value.base === 'string' &&
  typeof value.quote === 'string' &&
  value.symbol.length > 0 &&
  value.base.length > 0 &&
  value.quote.length > 0 &&
  (value.iconUrl === undefined || (typeof value.iconUrl === 'string' && value.iconUrl.length > 0));

const getTickerIconUrl = (ticker: BinanceTickerOption, iconsByBase: ReadonlyMap<string, string>) =>
  iconsByBase.get(ticker.base) ?? getAssetIconUrl(ticker.base);

const isBybitTickerOption = (value: unknown): value is BybitTickerOption =>
  isObjectRecord(value) &&
  typeof value.symbol === 'string' &&
  typeof value.base === 'string' &&
  typeof value.quote === 'string' &&
  value.symbol.length > 0 &&
  value.base.length > 0 &&
  value.quote.length > 0;

const findSymbolQuote = (symbol: string, suffixes: readonly string[] = BINANCE_QUOTE_SUFFIXES) =>
  suffixes.find((quote) => symbol.endsWith(quote) && symbol.length > quote.length);

const getGeneratedSymbolColor = (symbol: string) => {
  let hash = 0;

  for (const character of symbol) {
    hash = (hash * 31 + character.charCodeAt(0)) % 360;
  }

  return `hsl(${hash}, 68%, 48%)`;
};

const createFallbackSymbolSearchOption = (symbol: string): SymbolSearchOption => {
  const expression = parseSymbolExpression(symbol);
  if (expression) {
    return {
      symbol: expression.symbol,
      base: expression.display,
      quote: '',
      name: `${expression.left.display} / ${expression.right.display}`,
      exchange: VENUE_EXCHANGE_LABEL.expression,
      tags: ['ratio', 'expression'],
      categories: ['crypto'],
      color: getGeneratedSymbolColor(expression.symbol),
    };
  }

  const breadthOption = MARKET_BREADTH_SEARCH_OPTION_BY_SYMBOL.get(symbol);
  if (breadthOption) return breadthOption;

  const venue = getSymbolVenue(symbol);
  const ticker = stripExchangePrefix(symbol);
  const quote = findSymbolQuote(ticker, VENUE_QUOTE_SUFFIXES[venue]);
  const base = quote ? ticker.slice(0, -quote.length) : ticker;
  const isFutures = venue !== 'binance-spot' && venue !== 'bybit-spot';

  if (venue === 'indices') {
    return {
      symbol,
      base: ticker,
      quote: '',
      name: ticker,
      exchange: VENUE_EXCHANGE_LABEL.indices,
      tags: ['index', 'indices', 'market'],
      categories: ['indices'],
      color: getGeneratedSymbolColor(symbol),
    };
  }

  if (venue === 'stocks') {
    return {
      symbol,
      base: ticker,
      quote: '',
      name: ticker,
      exchange: VENUE_EXCHANGE_LABEL.stocks,
      tags: ['stocks', 'equity'],
      categories: ['stocks'],
      color: getGeneratedSymbolColor(symbol),
    };
  }

  // Yahoo tickers are whole symbols, so they must not reach the crypto tail below: it would
  // split 'EURUSD=X' into a base/quote pair and hang a crypto icon on it.
  const yahooCategory = YAHOO_INSTRUMENT_CATEGORY[venue];
  if (yahooCategory) {
    return {
      symbol,
      base: ticker,
      quote: '',
      name: ticker,
      exchange: VENUE_EXCHANGE_LABEL[venue],
      tags: YAHOO_INSTRUMENT_TAGS[venue] ?? [venue],
      categories: [yahooCategory],
      color: getGeneratedSymbolColor(symbol),
    };
  }

  return {
    symbol,
    base,
    quote: quote ?? '',
    name: quote ? `${base} / ${quote}` : ticker,
    exchange: VENUE_EXCHANGE_LABEL[venue],
    tags: [isFutures ? 'futures' : 'spot', 'crypto'],
    categories: ['crypto'],
    color: getGeneratedSymbolColor(symbol),
    iconUrl: getAssetIconUrl(base),
  };
};

const normalizeBinanceSymbolOptions = (payload: unknown): SymbolSearchOption[] => {
  if (!isObjectRecord(payload) || !Array.isArray(payload.tickers)) {
    return [];
  }

  const curatedBySymbol = new Map(SYMBOL_SEARCH_OPTIONS.map((option) => [option.symbol, option]));
  const iconsByBase = new Map<string, string>();
  const seenSymbols = new Set<string>();

  payload.tickers.forEach((ticker) => {
    if (
      isObjectRecord(ticker) &&
      typeof ticker.base === 'string' &&
      typeof ticker.iconUrl === 'string' &&
      ticker.iconUrl.length > 0
    ) {
      iconsByBase.set(ticker.base, ticker.iconUrl);
    }
  });

  return payload.tickers.reduce<SymbolSearchOption[]>((options, ticker) => {
    if (!isBinanceTickerOption(ticker) || seenSymbols.has(ticker.symbol)) {
      return options;
    }

    seenSymbols.add(ticker.symbol);

    const curated = curatedBySymbol.get(ticker.symbol);
    if (curated) {
      options.push({
        ...curated,
        base: ticker.base,
        quote: ticker.quote,
        iconUrl: getTickerIconUrl(ticker, iconsByBase),
      });
      return options;
    }

    options.push({
      symbol: ticker.symbol,
      base: ticker.base,
      quote: ticker.quote,
      name: `${ticker.base} / ${ticker.quote}`,
      exchange: 'Binance',
      tags: ['spot', 'crypto', ticker.quote.toLowerCase()],
      categories: ['crypto'],
      color: getGeneratedSymbolColor(ticker.symbol),
      iconUrl: getTickerIconUrl(ticker, iconsByBase),
    });

    return options;
  }, []);
};

const normalizeBybitSymbolOptions = (payload: unknown): SymbolSearchOption[] => {
  if (!isObjectRecord(payload) || !Array.isArray(payload.tickers)) {
    return [];
  }

  const seenSymbols = new Set<string>();

  return payload.tickers.reduce<SymbolSearchOption[]>((options, ticker) => {
    if (!isBybitTickerOption(ticker) || seenSymbols.has(ticker.symbol)) {
      return options;
    }

    seenSymbols.add(ticker.symbol);

    const symbol = `${BYBIT_SYMBOL_PREFIX}${ticker.symbol}`;

    options.push({
      symbol,
      base: ticker.base,
      quote: ticker.quote,
      name: `${ticker.base} / ${ticker.quote}`,
      exchange: 'Bybit',
      tags: ['spot', 'crypto', ticker.quote.toLowerCase()],
      categories: ['crypto'],
      color: getGeneratedSymbolColor(symbol),
      iconUrl: getAssetIconUrl(ticker.base),
    });

    return options;
  }, []);
};

const normalizeFuturesTickerOptions = (
  payload: unknown,
  venue: Venue,
  nameSuffix: string
): SymbolSearchOption[] => {
  if (!isObjectRecord(payload) || !Array.isArray(payload.tickers)) {
    return [];
  }

  const prefix = VENUE_PREFIXES[venue] ?? '';
  const exchange = VENUE_EXCHANGE_LABEL[venue];
  const seenSymbols = new Set<string>();

  return payload.tickers.reduce<SymbolSearchOption[]>((options, ticker) => {
    if (!isBybitTickerOption(ticker) || seenSymbols.has(ticker.symbol)) {
      return options;
    }

    seenSymbols.add(ticker.symbol);

    const symbol = `${prefix}${ticker.symbol}`;

    options.push({
      symbol,
      base: ticker.base,
      quote: ticker.quote,
      name: `${ticker.base} / ${ticker.quote} ${nameSuffix}`,
      exchange,
      tags: ['futures', 'crypto', ticker.quote.toLowerCase()],
      categories: ['futures', 'crypto'],
      color: getGeneratedSymbolColor(symbol),
      iconUrl: getAssetIconUrl(ticker.base),
    });

    return options;
  }, []);
};

const formatSymbol = (symbol: string, options: readonly SymbolSearchOption[] = SYMBOL_SEARCH_OPTIONS) => {
  const expression = parseSymbolExpression(symbol);
  if (expression) return expression.display;

  const option = options.find((searchOption) => searchOption.symbol === symbol);

  if (option) {
    const base = option.base || stripExchangePrefix(option.symbol);
    return option.quote ? `${base}/${option.quote}` : base;
  }

  const ticker = stripExchangePrefix(symbol);
  const quote = findSymbolQuote(ticker, VENUE_QUOTE_SUFFIXES[getSymbolVenue(symbol)]);
  return quote ? `${ticker.slice(0, -quote.length)}/${quote}` : ticker;
};

const getSymbolAssetType = (symbol: string): AssetType =>
  getSymbolVenue(symbol) === 'expression' ? 'crypto' : getAssetTypeForVenue(getSymbolVenue(symbol));

const VENUE_MARKET_DESCRIPTION: Partial<Record<Venue, string>> = {
  indices: 'Indices · Market',
  breadth: 'Indices · Market breadth',
  forex: 'Forex · Spot',
  commodities: 'Commodities · Futures',
  bonds: 'Bonds · Rates',
};

const getSymbolMarketDescription = (symbol: string) =>
  VENUE_MARKET_DESCRIPTION[getSymbolVenue(symbol)] ??
  ASSET_DETAIL_STANDARDS[getSymbolAssetType(symbol)].marketDescription;

const getSymbolSearchOption = (
  symbol: string,
  options: readonly SymbolSearchOption[] = SYMBOL_SEARCH_OPTIONS
) => options.find((option) => option.symbol === symbol) ?? createFallbackSymbolSearchOption(symbol);

/**
 * Index a symbol catalog by symbol, keeping the FIRST entry for a repeated key so
 * the lookup matches the `.find()` it replaces. Several `setSymbolSearchOptions`
 * sites concatenate catalogs without deduping, so last-wins would silently change
 * which row the watchlist resolves.
 */
const indexSymbolOptions = (options: readonly SymbolSearchOption[]) => {
  const bySymbol = new Map<string, SymbolSearchOption>();
  for (const option of options) {
    if (!bySymbol.has(option.symbol)) bySymbol.set(option.symbol, option);
  }
  return bySymbol;
};

/** Static fallback catalog — safe to index once at module scope. */
const SYMBOL_SEARCH_OPTION_BY_SYMBOL = indexSymbolOptions(SYMBOL_SEARCH_OPTIONS);

const getRightOffsetBars = (chartWidth: number) =>
  Math.round(clamp(chartWidth / 140, 5, 12));

/** Binance and Bybit reject a klines limit above 1000; `/api/stocks` clamps at 5000. */
const getVenueRequestBarCeiling = (venue: Venue) =>
  isYahooFinanceVenue(venue) ? MAX_STOCK_REQUEST_BARS : MAX_CRYPTO_REQUEST_BARS;

const getDefaultRightOffsetBars = (candleCount: number) =>
  Math.round(
    clamp(
      candleCount * ((1 - DEFAULT_LATEST_CANDLE_POSITION_RATIO) / DEFAULT_LATEST_CANDLE_POSITION_RATIO),
      0,
      MAX_DEFAULT_FUTURE_BARS
    )
  );

const getFutureBarCapacity = (candleCount: number) =>
  Math.max(MIN_NAVIGATION_FUTURE_BARS, getDefaultRightOffsetBars(candleCount));

const normalizeViewRange = (
  startIndex: number,
  candlesPerView: number,
  candleCount: number,
  futureBars = getFutureBarCapacity(candleCount),
  roundVisibleBars = true
): ViewRange => {
  const maxVisibleBars = Math.max(MIN_VISIBLE_BARS, Math.min(MAX_VISIBLE_BARS, candleCount + futureBars));
  const clampedVisibleBars = clamp(candlesPerView, MIN_VISIBLE_BARS, maxVisibleBars);
  const visibleBars = roundVisibleBars ? Math.round(clampedVisibleBars) : clampedVisibleBars;
  const nextStartIndex = Number.isFinite(startIndex) ? startIndex : 0;

  return {
    startIndex: nextStartIndex,
    endIndex: nextStartIndex + visibleBars,
    candlesPerView: visibleBars,
  };
};

const getWheelZoomStartIndex = (
  viewRange: ViewRange,
  newCandlesPerView: number,
  candleCount: number,
) => {
  const visibleBars = Math.max(1, viewRange.endIndex - viewRange.startIndex);
  const latestCandleIndex = candleCount - 0.5;
  const latestCandlePosition = (latestCandleIndex - viewRange.startIndex) / visibleBars;

  if (latestCandlePosition >= 0 && latestCandlePosition <= 1) {
    return latestCandleIndex - newCandlesPerView * latestCandlePosition;
  }

  return viewRange.endIndex - newCandlesPerView;
};

const positionLatestCandleInView = (viewRange: ViewRange, candleCount: number): ViewRange => {
  if (candleCount <= 0) return viewRange;

  const startIndex = candleCount - 0.5 - viewRange.candlesPerView * DEFAULT_LATEST_CANDLE_POSITION_RATIO;

  return {
    startIndex,
    endIndex: startIndex + viewRange.candlesPerView,
    candlesPerView: viewRange.candlesPerView,
  };
};


const chooseTimelineStep = (visibleTimeRange: number, chartWidth: number) => {
  const targetTickCount = Math.max(3, Math.floor(chartWidth / 80));
  const targetDuration = visibleTimeRange / targetTickCount;

  return TIMELINE_STEPS.find((step) => step.durationMs >= targetDuration) ?? TIMELINE_STEPS[TIMELINE_STEPS.length - 1];
};

const createTimelineTicks = (
  viewRange: ViewRange,
  candles: Candle[],
  timeframe: string,
  chartWidth: number,
  compact: boolean,
  timeZone: string
) => {
  const intervalMs = timeframeToMilliseconds(timeframe);
  const startTime = getTimeAtVirtualIndex(viewRange.startIndex, candles, intervalMs);
  const endTime = getTimeAtVirtualIndex(viewRange.endIndex - 1, candles, intervalMs);
  const step = chooseTimelineStep(Math.max(intervalMs, endTime - startTime), chartWidth);
  const minLabelSpacing = compact ? 56 : 72;
  const ticks: Array<{ index: number; time: number; label: string; major: boolean; emphasis: 'none' | 'month' | 'year' }> = [];
  let lastBucket: number | null = null;
  let lastX = -Infinity;

  for (let index = Math.floor(viewRange.startIndex); index < viewRange.endIndex; index += 1) {
    const time = getTimeAtVirtualIndex(index, candles, intervalMs);
    const bucket = getTimelineTickBucket(time, step, timeZone);
    const x = ((index - viewRange.startIndex) / viewRange.candlesPerView) * chartWidth;

    if (bucket !== lastBucket && x - lastX >= minLabelSpacing) {
      ticks.push({
        index,
        time,
        label: formatTimelineTickLabel(time, step, timeZone),
        major: isTimelineMajorTick(time, timeZone),
        emphasis: getTimelineTickEmphasis(time, step, timeZone),
      });
      lastX = x;
    }

    lastBucket = bucket;
  }

  return ticks;
};

/**
 * How often the render loop repaints purely to advance the bar-close countdown. The
 * readout has one-second resolution, so 250ms keeps it honest without pinning the loop
 * to the display refresh rate.
 */
const COUNTDOWN_FRAME_INTERVAL_MS = 250;

const createActiveIndicator = (
  definitionId: string,
  suffix = `${Date.now()}`,
  paneIndex?: number
): ActiveIndicator => {
  const definition = getIndicatorDefinition(definitionId);

  return {
    id: `${definition.id}-${suffix}`,
    definitionId: definition.id,
    ...(paneIndex !== undefined ? { paneIndex } : {}),
    visible: true,
    settings: { ...definition.defaults },
  };
};

const DEFAULT_VOLUME_INDICATOR = createActiveIndicator('volume', 'default');
const DEFAULT_ACTIVE_INDICATORS: ActiveIndicator[] = [
  DEFAULT_VOLUME_INDICATOR,
  {
    ...createActiveIndicator('sma', 'default'),
    settings: { period: 20, source: 'close', color: '#f5c84b' },
  },
];
const cloneActiveIndicators = (indicators: readonly ActiveIndicator[]) =>
  indicators.map((indicator) => ({
    ...indicator,
    settings: { ...indicator.settings },
  }));
const createDefaultActiveIndicators = () => cloneActiveIndicators(DEFAULT_ACTIVE_INDICATORS);
const createGuestActiveIndicators = () => cloneActiveIndicators([DEFAULT_VOLUME_INDICATOR]);
const getOscillatorIndicatorIds = (
  indicators: readonly ActiveIndicator[],
  paneIndex: number,
) =>
  indicators
    .filter(
      (indicator) =>
        isIndicatorAssignedToPane(indicator, paneIndex) &&
        getIndicatorPane(indicator) === 'oscillator',
    )
    .map((indicator) => indicator.id);
const getVisibleOscillatorIndicatorIds = (
  indicators: readonly ActiveIndicator[],
  paneIndex: number,
) =>
  indicators
    .filter(
      (indicator) =>
        isIndicatorAssignedToPane(indicator, paneIndex) &&
        indicator.visible &&
        getIndicatorPane(indicator) === 'oscillator',
    )
    .map((indicator) => indicator.id);
// Rehydrate the pane-stack row heights a layout saved. `paneStackPercents` is positional,
// so it is zipped back onto the freshly regenerated indicator ids of THIS restore. A pane
// whose indicator count changed since the save (a different machine, a removed oscillator)
// simply keeps the percentages that still line up; `normalizePaneStackSizes` supplies
// defaults for the rest and rescales the stack back to 100.
const readSavedPaneStackSizes = (
  layoutOption: ChartLayoutOption,
  paneSnapshots: SavedChartPaneSnapshot[],
  restoredIndicators: ActiveIndicator[]
): Record<number, ChartPaneStackSize[]> => {
  const sizesByPane: Record<number, ChartPaneStackSize[]> = {};

  layoutOption.cells.forEach((_cell, paneIndex) => {
    const oscillatorIds = getVisibleOscillatorIndicatorIds(restoredIndicators, paneIndex);
    const sizes = paneStackSizesFromPercents(paneSnapshots[paneIndex]?.paneStackPercents, oscillatorIds);
    if (sizes) sizesByPane[paneIndex] = sizes;
  });

  return sizesByPane;
};
const readSavedPaneStackStates = (
  layoutOption: ChartLayoutOption,
  paneSnapshots: SavedChartPaneSnapshot[],
  restoredIndicators: ActiveIndicator[],
) => {
  const priceRowIndexes: Record<number, number> = {};
  const collapsedRowIds: Record<number, Set<string>> = {};
  const maximizedRowIds: Record<number, string | null> = {};

  layoutOption.cells.forEach((_cell, paneIndex) => {
    const oscillatorIds = getOscillatorIndicatorIds(restoredIndicators, paneIndex);
    const restored = restoreSavedPaneStackState(
      paneSnapshots[paneIndex]?.paneStackState,
      oscillatorIds,
    );
    priceRowIndexes[paneIndex] = restored.priceRowIndex;
    if (restored.collapsedRowIds.size > 0) {
      collapsedRowIds[paneIndex] = restored.collapsedRowIds;
    }
    if (restored.maximizedRowId !== null) {
      maximizedRowIds[paneIndex] = restored.maximizedRowId;
    }
  });

  return { priceRowIndexes, collapsedRowIds, maximizedRowIds };
};
const createDefaultSavedChartLayout = (timestamp = Date.now()): SavedChartLayout => {
  const pane = createChartPaneState(DEFAULT_ACCOUNT_LAYOUT_SYMBOL, DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME);

  return {
    id: DEFAULT_ACCOUNT_LAYOUT_ID,
    name: DEFAULT_ACCOUNT_LAYOUT_NAME,
    createdAt: timestamp,
    updatedAt: timestamp,
    selectedLayoutId: DEFAULT_LAYOUT_ID,
    activePaneIndex: 0,
    chartStyle: 'candles',
    theme: DEFAULT_ACCOUNT_LAYOUT_THEME,
    layoutSync: { ...DEFAULT_LAYOUT_SYNC },
    chartSettings: { ...DEFAULT_CHART_SETTINGS },
    // Deliberately no `timezone`: the factory layout has no opinion about the clock, and
    // stamping UTC here would make every load of it overwrite the zone the reader picked
    // on this device. `buildSavedChartLayout` writes the real value the first time
    // anything autosaves.
    indicators: createDefaultActiveIndicators(),
    panes: [createSavedPaneSnapshot(pane)],
  };
};
const projectSavedChartLayoutForGuest = (layout: SavedChartLayout): SavedChartLayout => ({
  ...layout,
  indicators: createGuestActiveIndicators(),
  panes: layout.panes.map((pane) => ({ ...pane, timeframe: GUEST_TIMEFRAME })),
});

const getIndicatorLegendName = (indicator: ActiveIndicator, symbol: string, chartTimeframe?: string) => {
  if (indicator.proScript) return indicator.proScript.title;

  const definition = getIndicatorDefinition(indicator.definitionId);

  if (definition.formula === 'volume') return `Vol · ${formatSymbol(symbol).split('/')[0]}`;

  const title = getIndicatorLegendTitle(
    definition,
    indicator.settings,
    formatTimeframeLabel,
    chartTimeframe,
  );
  const suffix = getIndicatorLegendSuffix(definition, indicator.settings);
  return suffix ? `${title} ${suffix}` : title;
};

// Title and inputs (parameter suffix) as separate pieces so the legend can
// toggle them independently like TradingView's "Indicator titles"/"Indicator inputs".
const getIndicatorLegendParts = (indicator: ActiveIndicator, symbol: string, chartTimeframe?: string) => {
  if (indicator.proScript) return { title: indicator.proScript.title, inputs: '' };

  const definition = getIndicatorDefinition(indicator.definitionId);

  if (definition.formula === 'volume') return { title: `Vol · ${formatSymbol(symbol).split('/')[0]}`, inputs: '' };

  return {
    title: getIndicatorLegendTitle(definition, indicator.settings, formatTimeframeLabel, chartTimeframe),
    inputs: getIndicatorLegendSuffix(definition, indicator.settings),
  };
};

const getIndicatorLegendValues = ({
  indicator,
  definition,
  computed,
  legendIndex,
  isHoveringBar,
  legendCandle,
  defaultColor,
  positiveColor,
  negativeColor,
}: {
  indicator: ActiveIndicator;
  definition: IndicatorDefinition;
  computed: IndicatorComputedSeries | undefined;
  legendIndex: number;
  isHoveringBar: boolean;
  legendCandle: Candle | null;
  defaultColor: string;
  positiveColor: string;
  negativeColor: string;
}): IndicatorLegendValue[] => {
  if (definition.formula === 'volume') {
    const isPositiveVolume = !legendCandle || legendCandle.close >= legendCandle.open;

    return [
      {
        label: 'Volume',
        color: isPositiveVolume
          ? indicator.settings.color ?? definition.defaults.color ?? defaultColor
          : indicator.settings.secondaryColor ?? definition.defaults.secondaryColor ?? negativeColor,
        value: legendCandle?.volume ?? null,
      },
    ];
  }

  // A hovered bar shows the value drawn on it; with no crosshair a plot Offset still shows the
  // latest computed value, as TradingView's legend does.
  const valueIndex =
    legendIndex >= 0 && !isHoveringBar
      ? getIndicatorComputedValueIndex(computed, legendIndex)
      : legendIndex;
  // A value takes its plot's colour on that bar, so a plot coloured per bar (PMC's average,
  // MACD's four-shade histogram) reads in the colour drawn there.
  const values: IndicatorLegendValue[] =
    computed?.lines
      .filter((line) => !line.hidden || line.legendOnly)
      .map((line) => ({
        label: line.label,
        color: (valueIndex >= 0 ? line.colors?.[valueIndex] : null) ?? line.color,
        value: valueIndex >= 0 ? line.values[valueIndex] : null,
        suffix: line.valueSuffix,
      })) ?? [];
  const histogramValue = valueIndex >= 0 ? computed?.histogram?.[valueIndex] : null;

  if (computed?.histogram) {
    values.push({
      label: 'Histogram',
      color:
        (valueIndex >= 0 ? computed.histogramColors?.[valueIndex] : null) ??
        (histogramValue !== null && histogramValue !== undefined && histogramValue < 0
          ? computed.histogramNegative ?? negativeColor
          : computed.histogramPositive ?? positiveColor),
      value: histogramValue,
    });
  }

  return values;
};

// ===== TradingView right widget bar (watchlist / alerts / object tree / data window) =====

const WIDGETBAR_QUOTE_POLL_MS = 5000;
/** `/api/crypto/quotes` answers the first 60 symbols of a request. */
const CRYPTO_QUOTES_PER_REQUEST = 60;
const WATCHLIST_DEFAULT_SYMBOLS = SYMBOL_SEARCH_OPTIONS.map((option) => option.symbol);
// The catalog row (name, exchange, logo) behind every symbol added from search. Remote
// search results only ever live in memory, so without this a reload turns an added
// stock back into a bare ticker. See `watchlist-symbols.ts`.
const WATCHLIST_SYMBOL_META_STORAGE_KEY = 'procharting:watchlist-symbol-meta:v1';
// The last symbols picked in the Symbol search dialog. See `symbol-search-recents.ts`.
const RECENT_SYMBOLS_STORAGE_KEY = 'procharting:symbol-search-recents:v1';
const DEFAULT_WATCHLIST_ID = 'default';

const createDefaultWatchlistList = (): WatchlistList => {
  const now = Date.now();
  return {
    id: DEFAULT_WATCHLIST_ID,
    name: 'Watchlist',
    shared: false,
    createdAt: now,
    updatedAt: now,
    sections: [{ id: 'default-section', name: 'Crypto', collapsed: false, symbols: WATCHLIST_DEFAULT_SYMBOLS }],
  };
};

const EMPTY_WATCHLIST_LIST: WatchlistList = { ...createDefaultWatchlistList(), sections: [] };

const sanitizeWatchlistColumnWidths = (raw: unknown): WatchlistColumnWidths => {
  const candidate = (raw ?? {}) as Partial<WatchlistColumnWidths>;
  const read = (key: keyof WatchlistColumnWidths) =>
    clampWatchlistColumnWidth(
      typeof candidate[key] === 'number' && Number.isFinite(candidate[key])
        ? (candidate[key] as number)
        : DEFAULT_WATCHLIST_COLUMN_WIDTHS[key]
    );
  return {
    last: read('last'),
    change: read('change'),
    changePercent: read('changePercent'),
    extendedChangePercent: read('extendedChangePercent'),
    volume: read('volume'),
  };
};

const DEFAULT_WATCHLIST_DISPLAY_SETTINGS: WatchlistDisplaySettings = {
  tableView: true,
  columns: {
    last: true,
    change: true,
    changePercent: true,
    // Extended hours is opt-in — it costs an intraday request per pre/post symbol.
    extendedChangePercent: false,
    volume: false,
  },
  columnWidths: { ...DEFAULT_WATCHLIST_COLUMN_WIDTHS },
  showLogo: true,
  symbolDisplay: 'symbol',
};

const WATCHLIST_DISPLAY_SETTINGS_STORAGE_KEY = 'procharting:watchlist-display:v1';

const sanitizeWatchlistDisplaySettings = (raw: unknown): WatchlistDisplaySettings => {
  if (!raw || typeof raw !== 'object') return DEFAULT_WATCHLIST_DISPLAY_SETTINGS;
  const candidate = raw as Partial<WatchlistDisplaySettings>;
  const rawColumns = (candidate.columns ?? {}) as Partial<WatchlistColumnSettings>;
  return {
    tableView:
      typeof candidate.tableView === 'boolean' ? candidate.tableView : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.tableView,
    columns: {
      last: typeof rawColumns.last === 'boolean' ? rawColumns.last : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.last,
      change:
        typeof rawColumns.change === 'boolean' ? rawColumns.change : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.change,
      changePercent:
        typeof rawColumns.changePercent === 'boolean'
          ? rawColumns.changePercent
          : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.changePercent,
      extendedChangePercent:
        typeof rawColumns.extendedChangePercent === 'boolean'
          ? rawColumns.extendedChangePercent
          : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.extendedChangePercent,
      volume:
        typeof rawColumns.volume === 'boolean' ? rawColumns.volume : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.volume,
    },
    columnWidths: sanitizeWatchlistColumnWidths(candidate.columnWidths),
    showLogo: typeof candidate.showLogo === 'boolean' ? candidate.showLogo : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.showLogo,
    symbolDisplay: candidate.symbolDisplay === 'name' ? 'name' : 'symbol',
  };
};

export function ChartWorkspace() {
  return (
    <ChartWorkspaceStoreProvider>
      <ChartWorkspaceContent />
    </ChartWorkspaceStoreProvider>
  );
}

/** The earnings marker whose card is open (design/DESIGN.md § Chart earnings markers). */
interface SelectedChartEarnings {
  paneIndex: number;
  symbol: string;
  timeframe: string;
  /** The pane's view when the card opened: a pan or zoom replaces it, which closes the card. */
  viewRange: ViewRange;
  key: string;
  /** The marker's box on the pane's canvas. */
  box: EarningsMarkerHitBox;
}

/** One pane's earnings placements, kept while its bars and earnings stay the same objects. */
interface EarningsPlacementCache {
  candles: Candle[];
  events: readonly ChartEarningsEvent[];
  timeframe: string;
  placements: ChartEarningsPlacement[];
}

/** The card hangs this far above its marker, centred on it, at least this far inside the plot. */
const EARNINGS_CARD_GAP = 11;
const EARNINGS_CARD_HALF_WIDTH = 150;
const EARNINGS_CARD_PLOT_INSET = 4;

function ChartWorkspaceContent() {
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const indicatorCanvasRefs = useRef<Array<Record<string, HTMLCanvasElement | null>>>([]);
  const indicatorPaneStackRefs = useRef<Array<HTMLDivElement | null>>([]);
  // Per-oscillator-pane row nodes, so each oscillator legend can be portalled to
  // the top-left of its OWN pane (the indicator panes render in a separate stack
  // row below the price pane, outside the price pane's clipped legend layer).
  const indicatorPaneRowRefs = useRef<Array<Record<string, HTMLDivElement | null>>>([]);
  const animationRef = useRef<number | undefined>(undefined);
  /**
   * Whether the canvases need repainting. The render loop below is the only caller of
   * drawChart, and it used to repaint every pane on every frame forever, so an idle
   * chart burned a core for nothing.
   *
   * Two things can change what a canvas should show:
   *   1. a React render (state, replay steps, live bars, indicator recomputes) — the
   *      component body marks dirty unconditionally, which is why this is correct even
   *      for inputs the loop's dep array never listed, like `replay`;
   *   2. a pointer move, which writes paneHoverStatesRef without any render at all.
   * Anything that repaints without either of those must call markChartDirty() itself —
   * see the countdown tick in the loop.
   */
  /**
   * Per-surface arrival clock for the hovered-line value probe, keyed `paneIndex:indicatorId`.
   * See `getLineProbeProgress`.
   */
  const lineProbeTransitionsRef = useRef<Map<string, { color: string; startedAt: number }>>(new Map());
  const chartDirtyRef = useRef(true);
  const [drawingImages] = useState(() => createDrawingImageCache(chartDirtyRef));
  const markChartDirty = () => {
    chartDirtyRef.current = true;
  };
  /** Wall-clock of the last countdown-driven repaint; see COUNTDOWN_FRAME_INTERVAL_MS. */
  const countdownFrameAtRef = useRef(0);
  const cryptoCoordinatorRef = useRef<CryptoWebSocketCoordinator | null>(null);
  const cryptoVenueStatesRef = useRef<Map<CryptoWebSocketVenue, CryptoVenueState>>(new Map());
  const cryptoRepairsRef = useRef<SeriesRepairRegistry<CryptoSeriesRepair>>(
    createSeriesRepairRegistry<CryptoSeriesRepair>(),
  );
  const pendingCryptoCandleFramesRef = useRef<Map<string, PendingCryptoCandleFrame>>(new Map());
  const cryptoCandleFlushFrameRef = useRef<number | undefined>(undefined);
  // Yahoo Finance has no supported public stock WebSocket for this app, so the
  // browser consumes the server-side polling relay instead (see app/api/stocks/stream).
  const stockStreamRetryRef = useRef({ retryAfter: 0 });
  const legacyStockBarBySymbolRef = useRef<Map<string, Candle>>(new Map());
  const controlRackRef = useRef<HTMLDivElement>(null);
  const drawingToolsRef = useRef<HTMLDivElement>(null);
  const selectedDrawingToolbarRef = useRef<HTMLDivElement>(null);
  const symbolSearchInputRef = useRef<HTMLInputElement>(null);
  const indicatorLegendRef = useRef<HTMLDivElement>(null);
  const paneStatesRef = useRef<ChartPaneState[]>([]);
  /** Untruncated panes, for the few callers that must see past the replay cursor. */
  const livePaneStatesRef = useRef<ChartPaneState[]>([]);
  const replayActiveRef = useRef(false);
  /** The what-if scenario the chart is drawing, or null. Mirrors `activeCandleScenario`. */
  const candleScenarioRef = useRef<CandleScenario | null>(null);
  /**
   * Whether an arriving live bar should scroll the view to keep the newest candle in
   * frame. During replay the view is pinned to the replay cursor instead, so a bar
   * closing in the real market must not drag the chart forward under the trader. A what-if
   * scenario pins it the same way: the feed's bars arrive behind the frozen one.
   */
  const shouldFollowLatestCandle = (viewRange: ViewRange, candleCount: number) =>
    !replayActiveRef.current &&
    !candleScenarioRef.current &&
    isLatestCandleVisible(viewRange, candleCount);
  const historyBackfillRef = useRef<Map<string, HistoryBackfillState>>(new Map());
  const paneCandleLoadsRef = useRef<Map<number, PaneCandleLoad>>(new Map());
  const paneCandleLoadGenerationRef = useRef(0);
  const [candleSeriesAuthorityTracker] = useState(() => createCandleSeriesAuthorityTracker());
  const candleRequestPoolRef = useRef(new CandleRequestPool<MarketCandleBatch>());
  const chartBoundsRefs = useRef<ChartInteractionBounds[]>([createDefaultChartBounds()]);
  /**
   * The last default view this component applied per pane, with the width it was computed
   * from. Lets the settle pass tell an untouched default from a view the trader has moved.
   */
  const defaultViewRangeRefs = useRef<Array<{ viewRange: ViewRange; chartWidth: number } | null>>([]);
  const priceAxisWidthRefs = useRef<number[]>([]);
  const renderedPriceAxisWidthRefs = useRef<number[]>([]);
  const dragStateRef = useRef<ChartDragState>(createDragState());
  const touchGestureRef = useRef<ChartTouchGestureState>(createTouchGestureState());
  const touchCrosshairTrackingRef = useRef<ChartTouchCrosshairState | null>(null);
  const touchLongPressTimerRef = useRef<number | null>(null);
  /**
   * `active` while a touch gesture is replaying itself through the mouse handlers, so
   * their compatibility-mouse guard lets the replay past. `endedAt` closes the door
   * behind it: the mouse events a real tap emits afterwards must not place a second
   * anchor on top of the one the touch already placed.
   */
  const touchDrawingReplayRef = useRef({ active: false, endedAt: Number.NEGATIVE_INFINITY });
  /** Last drawing tap, so a double tap can finish a polyline the way a double click does. */
  const touchDrawingTapRef = useRef({ at: Number.NEGATIVE_INFINITY, x: 0, y: 0 });
  const drawingDragRef = useRef<DrawingDragState>(createDrawingDragState());
  const freehandDrawingRef = useRef<FreehandDrawingState | null>(null);
  const measureDrawingDragRef = useRef<MeasureDrawingDragState | null>(null);
  const drawingToolbarDragRef = useRef<DrawingToolbarDragState | null>(null);
  const paneDoubleClickSuppressRef = useRef(Number.NEGATIVE_INFINITY);
  // Earnings markers: each pane's painted boxes for the pointer handlers, and for the paint loop
  // (which does not re-subscribe on them) the panes' earnings and the open card.
  const earningsHitBoxesRef = useRef<EarningsMarkerHitBox[][]>([]);
  const earningsPlacementsRef = useRef<Array<EarningsPlacementCache | undefined>>([]);
  const earningsBySymbolRef = useRef<ChartEarningsBySymbol>({});
  const openEarningsRef = useRef<SelectedChartEarnings | null>(null);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  // Latest geometry of each separate indicator sub-pane, written every painted frame.
  // Keyed by [paneIndex][indicatorId]; drawings on indicator panes convert between
  // pointer pixels and indicator values through these bounds.
  const indicatorPaneBoundsRefs = useRef<
    Array<Record<string, { chartArea: ChartCanvasArea; minValue: number; maxValue: number }>>
  >([]);
  /** Mirrors activeIndicators so setAndPersistActiveIndicators can resolve updaters. */
  const activeIndicatorsRef = useRef<ActiveIndicator[]>([]);
  /** The scope of the layout on the chart, for the drawings on its indicator panes. */
  const indicatorScopeRef = useRef<string | null>(null);
  /** Drawings of removed indicator panes, with their account, until its layouts are known. */
  const unresolvedPaneDrawingsRef = useRef(new Map<string, string>());
  const selectedDrawingIdRef = useRef<string | null>(null);
  const pendingDrawingRef = useRef<PendingDrawing | null>(null);
  const drawingTextEditorRef = useRef<DrawingTextEditorState | null>(null);
  const drawingTextEditorInputRef = useRef<HTMLTextAreaElement | null>(null);
  const activePaneIndexRef = useRef(0);
  const indicatorSeriesCacheRef = useRef<PaneIndicatorSeriesCache[]>([]);
  const paneHoverStatesRef = useRef<PaneHoverState[]>([createPaneHoverState()]);
  const legendRenderFrameRef = useRef<number | undefined>(undefined);
  const authSessionRef = useRef<Session | null>(null);
  const [authUser, setAuthUser] = useState<User | null>(null);
  // True once getSession() has settled. Guest-only state normalization (forcing
  // 1D, closing the widget bar) must wait for it, or a signed-in reload would
  // clobber the restored layout during the pre-session tick.
  const [authResolved, setAuthResolved] = useState(false);
  const pendingAuthTrackingEventRef = useRef<UserTrackingEventType | null>(null);
  const trackedAuthEventsRef = useRef<Set<string>>(new Set());
  const drawingsStorageLoadedRef = useRef(false);
  const drawingsStorageSnapshotRef = useRef<ChartDrawing[]>([]);
  const drawingsStorageValueRef = useRef<string | null>(null);
  const drawingDeletionsValueRef = useRef<string | null>(null);
  const restoredDrawingIdsRef = useRef(new Set<string>());
  const drawingContentIdsRef = useRef(new Map<string, string>());
  /** Deletion markers found while reading old drawings, until the journal has them. */
  const pendingDeletedDrawingIdsRef = useRef(new Set<string>());
  /** Metadata the drawings are filled in with that storage does not have yet. */
  const unsavedDrawingMetadataRef = useRef(new Map<string, FoundDrawingMetadata>());
  /** The drawings come from old layouts and no list has been saved yet, here or in another tab. */
  const isDrawingImportPendingRef = useRef(false);
  /** An edit that a storage event has merged before it was saved. */
  const hasMergedDrawingEditsRef = useRef(false);

  useEffect(
    () => () => {
      if (touchLongPressTimerRef.current !== null) {
        window.clearTimeout(touchLongPressTimerRef.current);
        touchLongPressTimerRef.current = null;
      }
    },
    [],
  );

  const [chartPanes, setChartPanesState] = useState<ChartPaneState[]>(() => [
    createChartPaneState(DEFAULT_ACCOUNT_LAYOUT_SYMBOL, DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME),
  ]);

  /**
   * Every pane transition, from all of the transports, passes through here so
   * the settled horizon is maintained in exactly one place.
   *
   * Writers keep producing `{ ...pane, candles, confirmedThrough }` as before
   * and never mention the horizon: the spread carries it, and this fold advances
   * it, clamps it to rows that survived, and drops it when the series identity
   * changes. Doing it per call site instead would mean getting it right at
   * twenty of them, including the twenty-one that clear `confirmedThrough`.
   *
   * The feed lapse stamp rides the same fold for the same reason. Writers produce
   * `feedStatus` (and the relay's `tailUnverified`) and never mention the stamp; the
   * fold starts it on the first tick the feed stops vouching, carries it through
   * `connecting`, clears it on a verified `live`, and drops it with the series identity.
   * Twenty-odd `feedStatus` writers is exactly the count that made per-site stamping
   * the wrong shape.
   */
  const setChartPanes: typeof setChartPanesState = (update) => {
    // Captured outside the updater, which React may run twice in development: both runs
    // must stamp the same instant, or the second silently wins with a later one.
    const now = Date.now();
    setChartPanesState((current) => {
      const next = typeof update === 'function' ? update(current) : update;
      if (next === current) return current;

      let changed = false;
      const reconciled = next.map((pane) => {
        const seriesKey = paneSettledSeriesKey(pane);
        const settledHorizon = reconcileSettledHorizon(
          pane.settledHorizon,
          seriesKey,
          pane.confirmedThrough,
          pane.candles,
        );
        const feedUnconfirmedSince = reconcileFeedUnconfirmedSince(
          pane.feedUnconfirmedSince,
          seriesKey,
          pane.feedStatus,
          pane.tailUnverified,
          now,
        );
        if (
          settledHorizon === pane.settledHorizon &&
          feedUnconfirmedSince === pane.feedUnconfirmedSince
        ) {
          return pane;
        }
        changed = true;
        return { ...pane, settledHorizon, feedUnconfirmedSince };
      });
      return changed ? reconciled : next;
    });
  };
  // The `?symbol=` a deep link arrived with, read once and kept for the whole page session.
  // It has to be a snapshot: the chart writes the symbol back into the URL as the user moves
  // around, so re-reading the param later would just return whatever is on screen — and the
  // layout restores that this outranks land long after mount, when that is already true.
  const [requestedChartSymbol] = useState(getRequestedChartSymbol);
  // Bar replay. `null` = off. Replay never writes to `chartPanes`: the live array stays
  // whole and a truncated copy is derived for the renderer, so the live feed, the history
  // backfill and every drawing anchor keep working untouched. See lib/replay.ts.
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const replayRef = useRef<ReplayState | null>(null);
  replayRef.current = replay;
  replayActiveRef.current = replay !== null;
  /** Sub-bars of the forming chart bar, keyed by getReplaySubBarKey. */
  const [replaySubBars, setReplaySubBars] = useState<Record<string, Candle[]>>({});
  const replaySubBarsRef = useRef<Record<string, Candle[]>>({});
  replaySubBarsRef.current = replaySubBars;
  const replayPendingSubBarsRef = useRef<Set<string>>(new Set());
  const [replayLeaveOpen, setReplayLeaveOpen] = useState(false);
  const [replaySaveOnLeave, setReplaySaveOnLeave] = useState(true);
  const [replayMenu, setReplayMenu] = useState<ReplayMenuKey | null>(null);
  const [replayDateDraft, setReplayDateDraft] = useState<ReplayDateDraft | null>(null);

  // Whether the panes below are actually cut short — not merely whether the transport bar
  // is up. Shared with the legend so the two can never disagree about what is on screen.
  const replayTruncated = isReplayTruncating(replay);

  // What-if candles. `null` = off. Like replay it never writes to `chartPanes`: the frozen and
  // added bars are laid over a copy below. See features/chart/lib/candle-scenario.ts.
  const [candleScenario, setCandleScenario] = useState<CandleScenario | null>(null);
  const candleScenarioPane = candleScenario ? chartPanes[candleScenario.paneIndex] : undefined;
  // Applied only to the series it was started on, and never under a replay.
  const activeCandleScenario =
    candleScenario &&
    candleScenarioPane &&
    replay === null &&
    isCandleScenarioTarget(candleScenario, {
      paneIndex: candleScenario.paneIndex,
      symbol: candleScenarioPane.symbol,
      timeframe: candleScenarioPane.timeframe,
      tradingHours: getEffectiveTradingHours(candleScenarioPane),
    })
      ? candleScenario
      : null;
  candleScenarioRef.current = activeCandleScenario;

  // The single seam between live state and everything that draws. Truncating from the
  // right preserves index space, so view ranges, drawing anchors and indicator series all
  // stay valid — no consumer below this line needs to know replay exists. A what-if scenario
  // goes through the same seam: it truncates at the frozen bar, then adds its own bars.
  const displayPanes = useMemo(() => {
    if (activeCandleScenario) {
      return chartPanes.map((pane, paneIndex) =>
        paneIndex === activeCandleScenario.paneIndex
          ? {
              ...pane,
              candles: applyCandleScenario(
                pane.candles,
                activeCandleScenario,
                timeframeToMilliseconds(pane.timeframe),
              ),
            }
          : pane,
      );
    }
    if (!replay || !replayTruncated) return chartPanes;

    return chartPanes.map((pane) => {
      // Keyed by the bar the cursor falls in, as the sub-bar fetch keys it. After the series is
      // read again on another grid (a session switch), the cursor time is no longer a bar time.
      const cursorBar = pane.candles[findReplayCursorIndex(pane.candles, replay.cursorTime!)];
      const subBarKey =
        replay.updateInterval && cursorBar
          ? getReplaySubBarKey(
              pane.symbol,
              pane.timeframe,
              replay.updateInterval,
              cursorBar.time,
              getEffectiveTradingHours(pane),
            )
          : null;
      const candles = getReplayCandles(
        pane.candles,
        replay,
        subBarKey ? replaySubBars[subBarKey] : undefined
      );

      return candles === pane.candles ? pane : { ...pane, candles };
    });
  }, [chartPanes, replay, replayTruncated, replaySubBars, activeCandleScenario]);

  const [legendRenderVersion, setLegendRenderVersion] = useState(0);
  /**
   * Bumped when a pane's measured plot width changes. Interaction bounds are written from
   * the rAF paint, which runs after every effect for that render, so without this the
   * settle pass would never see a freshly measured pane and would instead fire on the
   * next unrelated state change — in the middle of whatever the trader was doing.
   */
  const [chartBoundsVersion, setChartBoundsVersion] = useState(0);
  const activePaneIndex = useChartWorkspaceStore((state) => state.activePaneIndex);
  const setActivePaneIndex = useChartWorkspaceStore((state) => state.setActivePaneIndex);
  const chartStyle = useChartWorkspaceStore((state) => state.chartStyle);
  const setChartStyle = useChartWorkspaceStore((state) => state.setChartStyle);
  const [theme, setTheme] = useState<ThemeName>(DEFAULT_ACCOUNT_LAYOUT_THEME);
  const cursorTool = useChartWorkspaceStore((state) => state.cursorTool);
  const setCursorTool = useChartWorkspaceStore((state) => state.setCursorTool);
  const [favoriteCursorTools, setFavoriteCursorTools] = useState<Partial<Record<CursorToolId, boolean>>>({});
  const [favoriteIndicatorIds, setFavoriteIndicatorIds] = useState<string[]>([]);
  const [valuesTooltipOnLongPress, setValuesTooltipOnLongPress] = useState(true);
  const [lastDrawingTool, setLastDrawingTool] = useState<DrawingToolId>('trend-line');
  const [lastFibTool, setLastFibTool] = useState<DrawingToolId>('fib-retracement');
  const [lastPatternTool, setLastPatternTool] = useState<DrawingToolId>('xabcd-pattern');
  const [lastForecastTool, setLastForecastTool] = useState<DrawingToolId>('long-position');
  const [lastShapeTool, setLastShapeTool] = useState<DrawingToolId>('brush');
  const [lastTextTool, setLastTextTool] = useState<DrawingToolId>('text');
  const [lastIconTool, setLastIconTool] = useState<IconDrawingToolId>('emoji');
  const [activeIconToolTab, setActiveIconToolTab] = useState<IconToolTab>('emojis');
  const [activeEmojiCategory, setActiveEmojiCategory] = useState<string>(DEFAULT_EMOJI_CATEGORY_ID);
  const [activeIconCategory, setActiveIconCategory] = useState<string>(DEFAULT_ICON_CATEGORY_ID);
  const [selectedIconDrawingValue, setSelectedIconDrawingValue] = useState(DEFAULT_EMOJI_DRAWING_VALUE);
  const [selectedIconDrawingSize, setSelectedIconDrawingSize] = useState(28);
  const iconToolScrollRef = useRef<HTMLDivElement | null>(null);
  const [drawingTextEditor, setDrawingTextEditor] = useState<DrawingTextEditorState | null>(null);
  const [contentToolDialog, setContentToolDialog] = useState<ContentToolDialogState | null>(null);
  /** Mirrors `contentToolDialog`, so a finished image read can tell that its dialog is gone. */
  const contentToolDialogRef = useRef<ContentToolDialogState | null>(null);
  const [contentToolDialogValue, setContentToolDialogValue] = useState('');
  const [contentToolDialogError, setContentToolDialogError] = useState('');
  const [activeDrawingTool, setActiveDrawingTool] = useState<DrawingToolId | null>(null);
  const [drawingMagnetMode, setDrawingMagnetMode] = useState<DrawingMagnetMode>('off');
  const [activeDrawingMenu, setActiveDrawingMenu] = useState<DrawingMenuId | null>(null);
  const [drawingToolbarPosition, setDrawingToolbarPosition] = useState<DrawingToolbarPosition | null>(null);
  const [activeDrawingToolbarMenu, setActiveDrawingToolbarMenu] = useState<DrawingToolbarMenuId | null>(null);
  const [activeDrawingSettingsTab, setActiveDrawingSettingsTab] = useState<DrawingSettingsTab>('style');
  const [drawingStylePreset, setDrawingStylePreset] = useState<DrawingStylePreset>(DEFAULT_DRAWING_STYLE_PRESET);
  const [drawingToolbarStatus, setDrawingToolbarStatus] = useState('');
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [selectedEarnings, setSelectedEarnings] = useState<SelectedChartEarnings | null>(null);
  // TradingView right widget bar (watchlist / alerts / object tree + data window).
  const widgetbarPage = useChartWorkspaceStore((state) => state.widgetbarPage);
  const storeSetWidgetbarPage = useChartWorkspaceStore((state) => state.setWidgetbarPage);
  const widgetbarPageRef = useRef(widgetbarPage);
  widgetbarPageRef.current = widgetbarPage;
  // Chart or the Financials view over it. This component is the only subscriber: the topbar, the
  // stage and the details header get it as props. The ref serves the mount-once keydown handler and
  // the rAF paint loop.
  const workspaceView = useChartWorkspaceStore((state) => state.workspaceView);
  const setWorkspaceView = useChartWorkspaceStore((state) => state.setWorkspaceView);
  const workspaceViewRef = useRef(workspaceView);
  workspaceViewRef.current = workspaceView;
  // Stable: FinancialsView is memoized and takes it as Back.
  const closeFinancialsView = useCallback(() => {
    workspaceViewRef.current = 'chart';
    setWorkspaceView('chart');
    // The paint loop skipped every frame while the view covered the panes.
    chartDirtyRef.current = true;
  }, [setWorkspaceView]);
  // The tab the Financials view opens on: Earnings from an earnings card, else its default.
  const [financialsInitialTab, setFinancialsInitialTab] = useState<FinancialsTabId | null>(null);
  // The kind the Financials view's last ready answer settled (its `viewKind`), per symbol: it
  // overrides the Metrics entry's reading of the listing, so the header follows the answer.
  const [financialsAnswerKind, setFinancialsAnswerKind] = useState<{
    symbol: string;
    kind: MetricsEntry;
  } | null>(null);
  const handleFinancialsAnswerKindChange = useCallback(
    (symbol: string, kind: MetricsEntry | null) => {
      if (kind === null) return;
      setFinancialsAnswerKind((current) =>
        current?.symbol === symbol && current.kind === kind ? current : { symbol, kind }
      );
    },
    []
  );
  const [mobileWidgetDrawerOpen, setMobileWidgetDrawerOpen] = useState(false);
  const mobileMoreActionsButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileWidgetReturnFocusRef = useRef<HTMLButtonElement>(null);
  /* Closed on every load: the canvas is the reason the page exists, and the tab
     is one tap away (design/DESIGN.md § The mobile chart shell). */
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const setWidgetbarPage = useCallback(
    (update: StateUpdate<WidgetbarPageId | null>) => {
      const nextPage =
        typeof update === 'function' ? update(widgetbarPageRef.current) : update;
      widgetbarPageRef.current = nextPage;
      if (nextPage === null) setMobileWidgetDrawerOpen(false);
      storeSetWidgetbarPage(nextPage);
      persistWorkspaceUiState({ widgetbarPage: nextPage });
    },
    [storeSetWidgetbarPage],
  );
  const [widgetbarAlertsTab, setWidgetbarAlertsTab] = useState<WidgetbarAlertsTab>('alerts');
  const [alertDialogOpen, setAlertDialogOpen] = useState(false);
  const [alertDialogPriceOverride, setAlertDialogPriceOverride] = useState<number | null>(null);
  const [alertDialogInitialLine, setAlertDialogInitialLine] = useState<DrawingAlertLineOption | null>(null);
  const [editingAlert, setEditingAlert] = useState<ChartAlert | null>(null);
  const [widgetbarObjectTreeTab, setWidgetbarObjectTreeTab] = useState<WidgetbarObjectTreeTab>('tree');
  const [strategyLabOpen, setStrategyLabOpen] = useState(false);
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, WatchlistQuote>>({});
  // `watchlistQuotes` starts empty and a missing key means two different things —
  // "the poll has not answered yet" and "this venue returned nothing". The panel has
  // to tell them apart to know whether to draw a skeleton or an em dash, so each
  // poll reports when its first round trip has settled. One flag per poll, not per
  // symbol: the two venues answer independently, and that is the only distinction
  // a row actually needs (design/DESIGN.md § States).
  const [watchlistStockQuotesSettled, setWatchlistStockQuotesSettled] = useState(false);
  const [watchlistCryptoQuotesSettled, setWatchlistCryptoQuotesSettled] = useState(false);
  // Session + extended-hours quote per Yahoo ticker (no exchange prefix), pushed by
  // the stock relay every poll so the legend can show the pre/post-market price.
  const [stockSessions, setStockSessions] = useState<Record<string, StockSessionQuote>>({});
  const [assetDetailsBySymbol, setAssetDetailsBySymbol] = useState<Record<string, AssetDetails>>({});
  // Same problem as the quote polls: an absent entry means "not fetched yet" on the
  // first paint and "this provider has nothing" afterwards.
  const [assetDetailsLoading, setAssetDetailsLoading] = useState(true);
  /** The symbol whose last asset-details request finished, answered or not (Financials' kind). */
  const [assetDetailsSettledSymbol, setAssetDetailsSettledSymbol] = useState<string | null>(null);
  // Multiple named/sectioned watchlists behind the "Watchlist ⌄" dropdown menu.
  if (supabaseRef.current === null) {
    supabaseRef.current = getSupabaseBrowserClient();
  }
  const supabase = supabaseRef.current;
  const getFinancialsAccessToken = useCallback<FinancialsAccessTokenReader>(
    async (options) => {
      // After a 401 the cached session is the token the server refused: ask Supabase for a new one.
      if (options?.forceRefresh && supabase) {
        const { data } = await supabase.auth.refreshSession();
        return data.session?.access_token ?? null;
      }
      return (
        (authSessionRef.current ?? (supabase ? (await supabase.auth.getSession()).data.session : null))
          ?.access_token ?? null
      );
    },
    [supabase],
  );
  const watchlistPersistence = useWatchlistPersistence({
    userId: authUser?.id ?? null,
    authResolved,
    client: supabase,
    isCurrentUser: () => (authSessionRef.current?.user.id ?? null) === (authUser?.id ?? null),
    createDefault: createDefaultWatchlistList,
  });
  const watchlistLists = watchlistPersistence.lists;
  const activeWatchlistId = watchlistPersistence.activeId ?? DEFAULT_WATCHLIST_ID;
  const {
    recentIds: recentWatchlistIds,
    recordActivation: recordRecentWatchlist,
    forget: forgetRecentWatchlist,
  } = useRecentWatchlistIds(authUser?.id ?? null);
  const recentWatchlists = useMemo(
    () => resolveRecentWatchlists(recentWatchlistIds, watchlistLists),
    [recentWatchlistIds, watchlistLists]
  );
  const [watchlistMenuOpen, setWatchlistMenuOpen] = useState(false);
  const [watchlistNameDialog, setWatchlistNameDialog] = useState<WatchlistNameDialogState | null>(null);
  const [watchlistOpenPickerOpen, setWatchlistOpenPickerOpen] = useState(false);
  const [watchlistShareStatus, setWatchlistShareStatus] = useState('');
  const [watchlistSectionRenamingId, setWatchlistSectionRenamingId] = useState<string | null>(null);
  // Catalog rows for the symbols the user added by hand, persisted so their names and
  // logos survive a reload (the live search catalog does not). A ref, not state: the
  // rows render off `symbolSearchOptions`, so nothing re-renders when this changes.
  const watchlistSymbolMetaRef = useRef<SymbolSearchOption[]>([]);
  const watchlistUploadInputRef = useRef<HTMLInputElement | null>(null);
  // The scrolling half of the list. Adds append to the end, so it is also where a
  // newly added row lands — off-screen, unless we follow it down.
  const watchlistBodyRef = useRef<HTMLDivElement | null>(null);
  // "Settings" (⋯) dropdown — table view, per-column visibility, symbol/name + logo.
  const [watchlistDisplaySettings, setWatchlistDisplaySettings] = useState<WatchlistDisplaySettings>(
    DEFAULT_WATCHLIST_DISPLAY_SETTINGS
  );
  const [watchlistSettingsMenuOpen, setWatchlistSettingsMenuOpen] = useState(false);
  // "Advanced view" — full-screen sortable table across every section of the active list.
  const [watchlistAdvancedViewOpen, setWatchlistAdvancedViewOpen] = useState(false);
  const [watchlistAdvancedSort, setWatchlistAdvancedSort] = useState<WatchlistAdvancedSort | null>(null);
  const {
    watchlistSplit,
    watchlistResizingColumn,
    widgetbarWidth,
    widgetbarPagesRef,
    beginWatchlistColumnResize,
    handleWidgetbarResizeDrag,
    handleWatchlistSplitDrag,
  } = useWidgetbarResizeController();

  // ----- "Watchlist ⌄" dropdown menu: create/rename/copy/clear/share/open lists -----
  const activeWatchlistList = watchlistLists.find((list) => list.id === activeWatchlistId) ?? watchlistLists[0] ?? EMPTY_WATCHLIST_LIST;

  // The stock rows that get quotes, in list order; the poll and the tick stream take the same ones.
  const watchlistStockSymbols = useMemo(
    () =>
      takeQuotedStocks(
        activeWatchlistList.sections
          .flatMap((section) => section.symbols)
          .filter((symbol) => isYahooFinanceVenue(getSymbolVenue(symbol)))
      ),
    [activeWatchlistList]
  );
  const [hasStockTicks, setHasStockTicks] = useState(false);

  // The list's rows tick from the streams; the polls below fill the first paint, stand in for a
  // dead stream and feed the chart's quiet-stream fallback.
  const { liveQuotes, stockTicks } = useLiveQuoteStream(
    useMemo(
      () =>
        JSON.stringify(
          authUser !== null && widgetbarPage === 'watchlist'
            ? Array.from(
                new Set([
                  ...activeWatchlistList.sections
                    .flatMap((section) => section.symbols)
                    .filter((symbol) => !isYahooFinanceVenue(getSymbolVenue(symbol))),
                  ...watchlistStockSymbols,
                ])
              ).sort()
            : []
        ),
      [activeWatchlistList, authUser, watchlistStockSymbols, widgetbarPage]
    ),
    hasStockTicks,
    getFinancialsAccessToken
  );

  /** Shows one answer of the snapshot route; an older answer than the last one changes nothing. */
  const showStockSnapshots = useCallback(
    (data: StockSnapshotAnswer, symbolByTicker: ReadonlyMap<string, string>, request: StockSnapshotRequest) => {
      const snapshots = readStockSnapshots(data, symbolByTicker, request);
      const quotes = stockTicks.applySnapshots(snapshots);
      setWatchlistQuotes((current) => ({ ...current, ...Object.fromEntries(quotes) }));
    },
    [stockTicks]
  );

  // Stock rows: unlike the crypto poll above (which only ever refreshes a hardcoded
  // default symbol list), there's no fixed default list for stocks, so this recomputes
  // which stock symbols are actually present in the active watchlist on every change.

  // The extended print is opt-in on the wire too: with the columns off the poll never
  // asks for it, so nobody pays for an intraday request they are not going to see.
  const watchlistExtendedHours = watchlistDisplaySettings.columns.extendedChangePercent;

  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;

    if (watchlistStockSymbols.length === 0) {
      // Nothing to wait for, so no row may sit on a skeleton.
      setWatchlistStockQuotesSettled(true);
      return;
    }

    let cancelled = false;
    const batches = createSnapshotBatches(watchlistStockSymbols);
    const loadStockQuotes = async (symbols: readonly string[]) => {
      try {
        const requestedAt = Date.now();
        const symbolByTicker = new Map(symbols.map((symbol) => [stripExchangePrefix(symbol), symbol]));
        const tickers = Array.from(symbolByTicker.keys()).join(',');
        const response = await fetch(
          `${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${tickers}${watchlistExtendedHours ? '&extended=1' : ''}`
        );
        if (!response.ok) return;
        const data = await response.json();
        if (cancelled || !Array.isArray(data?.tickers)) return;

        setHasStockTicks(data.ticks === true);
        showStockSnapshots(data, symbolByTicker, { requestedAt, hasExtended: watchlistExtendedHours });
      } catch {
        // Keep the previous quotes on transient network errors.
      }
    };

    const loadAllStockQuotes = async () => {
      // One after another: together they would be a burst of up to 400 provider requests.
      for (const batch of batches) {
        if (cancelled) return;
        await loadStockQuotes(batch);
      }
      // Settled means answered, not answered well: a failed poll must still retire
      // the skeletons, or a dead venue shimmers forever.
      if (!cancelled) setWatchlistStockQuotesSettled(true);
    };
    void loadAllStockQuotes();
    // A longer list takes turns, so it does not poll the provider harder than a short one.
    let turn = 0;
    const stopPolling = startVisibilityAwareInterval(() => {
      const batch = batches[turn % batches.length];
      turn += 1;
      if (batch) void loadStockQuotes(batch);
    }, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
    // Turning the switch on refetches immediately rather than waiting out a poll tick.
  }, [widgetbarPage, watchlistStockSymbols, watchlistExtendedHours, showStockSnapshots]);

  const persistWatchlistLists = watchlistPersistence.controller.replaceLists;
  const setPersistedActiveWatchlistId = watchlistPersistence.controller.setActiveId;
  /** Open a list because the user asked for it; only these moves count as "recently used". */
  const activateWatchlist = (id: string, previousId: string | null = activeWatchlistId) => {
    recordRecentWatchlist(id, previousId, new Set(watchlistLists.map((list) => list.id)));
    setPersistedActiveWatchlistId(id);
  };

  // Watchlist management mirrors TV: browsing the menu is free, but every
  // mutating action (rename, create, copy, clear, share, upload, open) requires
  // an account — same gate TV shows when you click these while signed out.
  const requireWatchlistAuth = () => {
    if (isAuthenticated) return watchlistPersistence.ready;
    openAuthPanel('signup', 'watchlists');
    return false;
  };

  /**
   * Remember the catalog row behind a symbol the user just added. Live search results
   * are merged into `symbolSearchOptions` in memory only, and the bundled catalog
   * carries just a seed of tickers, so without this the row would come back after a
   * reload as a bare ticker with a generated letter badge instead of its name and logo.
   */
  const rememberWatchlistSymbolMeta = (symbol: string) => {
    const option = symbolSearchOptionsRef.current.find((entry) => entry.symbol === symbol);
    if (!option) return;

    const nextMeta = upsertWatchlistSymbolMeta(watchlistSymbolMetaRef.current, option);
    watchlistSymbolMetaRef.current = nextMeta;
    try {
      window.localStorage.setItem(WATCHLIST_SYMBOL_META_STORAGE_KEY, JSON.stringify(nextMeta));
    } catch {
      // ignore storage failures (private browsing, quota, etc.)
    }
  };

  const addSymbolToActiveWatchlist = (symbol: string) => {
    if (!requireWatchlistAuth()) return;
    rememberWatchlistSymbolMeta(symbol);
    persistWatchlistLists(addWatchlistSymbol(watchlistLists, activeWatchlistId, symbol));
    // The row is appended, so on any list long enough to scroll it lands below the
    // fold — and a symbol you added but cannot see reads as another add that did
    // nothing. Next frame, so the row exists to scroll to.
    requestAnimationFrame(() => {
      const body = watchlistBodyRef.current;
      if (body) body.scrollTop = body.scrollHeight;
    });
  };

  const removeSymbolFromActiveWatchlist = (symbol: string) => {
    if (!requireWatchlistAuth()) return;
    persistWatchlistLists(removeWatchlistSymbol(watchlistLists, activeWatchlistId, symbol));
  };

  const moveActiveWatchlistSection = (
    sourceSectionId: string,
    targetSectionId: string,
    position: WatchlistDropPosition
  ) => {
    if (!requireWatchlistAuth()) return false;
    const nextLists = reorderWatchlistSection(
      watchlistLists,
      activeWatchlistId,
      sourceSectionId,
      targetSectionId,
      position
    );
    if (nextLists.every((list, index) => list === watchlistLists[index])) return false;
    persistWatchlistLists(nextLists);
    return true;
  };

  const moveActiveWatchlistSymbol = (
    sourceSectionId: string,
    symbol: string,
    targetSectionId: string,
    targetSymbol: string | null,
    position: WatchlistDropPosition
  ) => {
    if (!requireWatchlistAuth()) return false;
    const nextLists = moveWatchlistSymbol(
      watchlistLists,
      activeWatchlistId,
      sourceSectionId,
      symbol,
      targetSectionId,
      targetSymbol,
      position
    );
    if (nextLists.every((list, index) => list === watchlistLists[index])) return false;
    persistWatchlistLists(nextLists);
    return true;
  };

  const toggleWatchlistMenu = () => {
    setWatchlistMenuOpen((current) => !current);
  };

  const closeWatchlistMenu = () => setWatchlistMenuOpen(false);

  const persistWatchlistDisplaySettings = (settings: WatchlistDisplaySettings) => {
    setWatchlistDisplaySettings(settings);
    try {
      window.localStorage.setItem(WATCHLIST_DISPLAY_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage failures (private browsing, quota, etc.)
    }
  };

  // Column widths are viewport layout, not an account setting: they take the same
  // ungated path as the panel's own `.wb-resizer`, so a divider drag never trips the
  // sign-in wall the ⋯ menu's options do.
  const startWatchlistColumnResize = (
    event: ReactPointerEvent<HTMLElement>,
    column: WatchlistResizableColumn
  ) => {
    const visible = visibleWatchlistColumns(watchlistDisplaySettings.columns);
    const firstVisibleColumn = visible[0];
    const lastVisibleColumn = visible[visible.length - 1];
    if (!firstVisibleColumn || !lastVisibleColumn) return;
    // Symbol has no stored width. Trading space with the adjacent numeric column
    // closes the gap before its value while every later column stays anchored.
    const counterweightColumn =
      column === 'symbol' ? firstVisibleColumn : lastVisibleColumn;
    const symbolCell =
      column === 'symbol'
        ? event.currentTarget.closest<HTMLElement>('.wb-col-symbol')
        : null;
    const firstNumericCell = symbolCell?.nextElementSibling as HTMLElement | null;
    const firstNumericClass = Array.from(firstNumericCell?.classList ?? []).find(
      (className) => className.startsWith('wb-col-') && className !== 'wb-col-num'
    );
    const table = symbolCell?.closest<HTMLElement>('.wb-watchlist-table');
    const counterweightMinWidth =
      table && firstNumericClass
        ? Math.max(
            ...Array.from(table.getElementsByClassName(firstNumericClass), (cell) => {
              const element = cell as HTMLElement;
              // A price that has ticked is two runs of text, so its wrapper is measured whole.
              const textNode =
                element.querySelector('.price-flash') ??
                Array.from(element.childNodes).find(
                  (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
                );
              if (!textNode) return 0;
              const range = document.createRange();
              range.selectNodeContents(textNode);
              const style = window.getComputedStyle(element);
              return Math.ceil(
                range.getBoundingClientRect().width +
                  Number.parseFloat(style.paddingLeft) +
                  Number.parseFloat(style.paddingRight)
              );
            })
          )
        : undefined;
    beginWatchlistColumnResize(event, {
      column,
      counterweightColumn,
      counterweightMinWidth,
      widths: watchlistDisplaySettings.columnWidths,
      onResize: (columnWidths, phase) => {
        if (phase === 'move') {
          setWatchlistDisplaySettings((current) => ({ ...current, columnWidths }));
          return;
        }
        persistWatchlistDisplaySettings({ ...watchlistDisplaySettings, columnWidths });
      },
    });
  };

  const toggleWatchlistSettingsMenu = () => setWatchlistSettingsMenuOpen((current) => !current);
  const closeWatchlistSettingsMenu = () => setWatchlistSettingsMenuOpen(false);

  // Every option here persists to the account on TV, so — like the rest of the
  // "Watchlist ⌄" menu — browsing is free but changing a setting requires sign-in.
  const updateWatchlistDisplaySettings = (patch: Partial<WatchlistDisplaySettings>) => {
    if (!requireWatchlistAuth()) return;
    persistWatchlistDisplaySettings({ ...watchlistDisplaySettings, ...patch });
  };

  const toggleWatchlistTableView = () =>
    updateWatchlistDisplaySettings({ tableView: !watchlistDisplaySettings.tableView });

  const toggleWatchlistColumn = (column: keyof WatchlistColumnSettings) =>
    updateWatchlistDisplaySettings({
      columns: { ...watchlistDisplaySettings.columns, [column]: !watchlistDisplaySettings.columns[column] },
    });

  const toggleWatchlistShowLogo = () => updateWatchlistDisplaySettings({ showLogo: !watchlistDisplaySettings.showLogo });

  const setWatchlistSymbolDisplay = (symbolDisplay: 'symbol' | 'name') =>
    updateWatchlistDisplaySettings({ symbolDisplay });

  const openWatchlistAdvancedView = () => setWatchlistAdvancedViewOpen(true);
  const closeWatchlistAdvancedView = () => setWatchlistAdvancedViewOpen(false);

  const toggleWatchlistAdvancedSort = (column: WatchlistSortColumn) => {
    setWatchlistAdvancedSort((current) => {
      if (!current || current.column !== column) return { column, direction: 'asc' };
      return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' };
    });
  };

  const openWatchlistNameDialog = (mode: 'rename' | 'create' | 'copy') => {
    if (!requireWatchlistAuth()) return;
    setWatchlistMenuOpen(false);
    const suggested =
      mode === 'rename'
        ? activeWatchlistList.name
        : mode === 'copy'
          ? `${activeWatchlistList.name} copy`
          : `List ${watchlistLists.length + 1}`;
    setWatchlistNameDialog({ mode, value: suggested });
  };

  const confirmWatchlistNameDialog = () => {
    if (!watchlistNameDialog) return;
    const trimmed = watchlistNameDialog.value.trim();
    const now = Date.now();

    if (watchlistNameDialog.mode === 'rename') {
      const name = trimmed.length > 0 ? trimmed : activeWatchlistList.name;
      persistWatchlistLists(
        watchlistLists.map((list) => (list.id === activeWatchlistId ? { ...list, name, updatedAt: now } : list))
      );
    } else if (watchlistNameDialog.mode === 'copy') {
      const name = trimmed.length > 0 ? trimmed : `${activeWatchlistList.name} copy`;
      const clone: WatchlistList = {
        id: `list-${now}`,
        name,
        shared: false,
        createdAt: now,
        updatedAt: now,
        sections: activeWatchlistList.sections.map((section) => ({
          ...section,
          id: `${section.id}-${now}`,
          symbols: [...section.symbols],
        })),
      };
      persistWatchlistLists([clone, ...watchlistLists]);
      activateWatchlist(clone.id);
    } else {
      const name = trimmed.length > 0 ? trimmed : `List ${watchlistLists.length + 1}`;
      const created: WatchlistList = {
        id: `list-${now}`,
        name,
        shared: false,
        createdAt: now,
        updatedAt: now,
        sections: [],
      };
      persistWatchlistLists([created, ...watchlistLists]);
      activateWatchlist(created.id);
    }
    setWatchlistNameDialog(null);
  };

  const handleClearActiveWatchlist = () => {
    if (!requireWatchlistAuth()) return;
    const now = Date.now();
    persistWatchlistLists(
      watchlistLists.map((list) =>
        list.id === activeWatchlistId
          ? { ...list, updatedAt: now, sections: list.sections.map((section) => ({ ...section, symbols: [] })) }
          : list
      )
    );
    setWatchlistMenuOpen(false);
  };

  const handleAddWatchlistSection = () => {
    if (!requireWatchlistAuth()) return;
    const now = Date.now();
    const newSection: WatchlistSection = { id: `section-${now}`, name: 'New section', collapsed: false, symbols: [] };
    persistWatchlistLists(
      watchlistLists.map((list) =>
        list.id === activeWatchlistId ? { ...list, updatedAt: now, sections: [...list.sections, newSection] } : list
      )
    );
    setWatchlistSectionRenamingId(newSection.id);
    setWatchlistMenuOpen(false);
  };

  const commitWatchlistSectionRename = (sectionId: string, rawName: string) => {
    const name = rawName.trim() || 'New section';
    const now = Date.now();
    persistWatchlistLists(
      watchlistLists.map((list) =>
        list.id === activeWatchlistId
          ? {
              ...list,
              updatedAt: now,
              sections: list.sections.map((section) => (section.id === sectionId ? { ...section, name } : section)),
            }
          : list
      )
    );
    setWatchlistSectionRenamingId(null);
  };

  // Collapse is stored with the list so it survives a reload. Deliberately ungated and
  // without an `updatedAt` bump: like the column-width drag (see `startWatchlistColumnResize`)
  // this is viewport layout, not an edit to the list's contents.
  const toggleWatchlistSectionCollapsed = (sectionId: string) => {
    persistWatchlistLists(
      watchlistLists.map((list) =>
        list.id === activeWatchlistId
          ? {
              ...list,
              sections: list.sections.map((section) =>
                section.id === sectionId ? { ...section, collapsed: !section.collapsed } : section
              ),
            }
          : list
      )
    );
  };

  const toggleWatchlistShare = () => {
    if (!requireWatchlistAuth()) return;
    const now = Date.now();
    const nextShared = !activeWatchlistList.shared;
    persistWatchlistLists(
      watchlistLists.map((list) =>
        list.id === activeWatchlistId ? { ...list, shared: nextShared, updatedAt: now } : list
      )
    );
    if (nextShared && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      const url = `${window.location.origin}${window.location.pathname}?watchlist=${activeWatchlistId}`;
      navigator.clipboard.writeText(url).then(
        () => setWatchlistShareStatus('Link copied'),
        () => setWatchlistShareStatus('')
      );
      window.setTimeout(() => setWatchlistShareStatus(''), 2000);
    }
  };

  const openWatchlistPicker = () => {
    if (!requireWatchlistAuth()) return;
    setWatchlistMenuOpen(false);
    setWatchlistOpenPickerOpen(true);
  };

  const switchActiveWatchlist = (id: string) => {
    activateWatchlist(id);
    setWatchlistOpenPickerOpen(false);
  };

  const selectRecentWatchlist = (id: string) => {
    setWatchlistMenuOpen(false);
    if (id !== activeWatchlistId) activateWatchlist(id);
  };

  const deleteWatchlistList = (id: string) => {
    if (watchlistLists.length <= 1) return;
    const next = watchlistLists.filter((list) => list.id !== id);
    persistWatchlistLists(next);
    forgetRecentWatchlist(id);
    if (activeWatchlistId === id) {
      activateWatchlist(next[0].id, null);
    }
  };

  const triggerWatchlistUpload = () => {
    if (!requireWatchlistAuth()) return;
    setWatchlistMenuOpen(false);
    watchlistUploadInputRef.current?.click();
  };

  const handleWatchlistUploadFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    file.text().then((text) => {
      const tokens = text
        .split(/[\s,;]+/)
        .map((token) => token.trim().toUpperCase())
        .filter(Boolean);
      const catalog = symbolSearchOptions.length > 0 ? symbolSearchOptions : SYMBOL_SEARCH_OPTIONS;
      const symbols = resolveWatchlistImportSymbols(tokens, catalog);
      const now = Date.now();
      const created: WatchlistList = {
        id: `list-${now}`,
        name: file.name.replace(/\.[^.]+$/, '') || `List ${watchlistLists.length + 1}`,
        shared: false,
        createdAt: now,
        updatedAt: now,
        sections: [{ id: `section-${now}`, name: 'Imported', collapsed: false, symbols }],
      };
      persistWatchlistLists([created, ...watchlistLists]);
      activateWatchlist(created.id);
    });
  };

  const [pendingDrawing, setPendingDrawing] = useState<PendingDrawing | null>(null);
  // TradingView-style marquee "Zoom in" tool: click the rail button, drag a
  // rectangle on the chart, then zoom both axes (time + price) into that box.
  const [railZoomActive, setRailZoomActive] = useState(false);
  const railZoomDragRef = useRef<{
    paneIndex: number;
    startAnchor: ChartDrawingAnchor;
    previewAnchor: ChartDrawingAnchor;
    startX: number;
    startY: number;
    startClientX: number;
    startClientY: number;
    hasMoved: boolean;
  } | null>(null);
  const [railZoomMarquee, setRailZoomMarquee] = useState<RailZoomMarquee | null>(null);
  const railZoomMarqueeFrameRef = useRef<number | undefined>(undefined);
  const pendingRailZoomMarqueeRef = useRef<RailZoomMarquee | null>(null);
  /**
   * The zoom marquee is a DOM overlay redrawn from state, and the pointer can move many
   * times per frame, so setting it straight from the move handler re-rendered the whole
   * workspace faster than the screen could show it. Coalesce to one update per frame,
   * the same shape as requestLegendRender.
   *
   * Clearing is synchronous and cancels any queued frame — otherwise a frame queued by
   * the last move could land after the drag ended and flash the marquee back.
   */
  const updateRailZoomMarquee = (marquee: RailZoomMarquee | null) => {
    if (marquee === null) {
      if (railZoomMarqueeFrameRef.current !== undefined) {
        window.cancelAnimationFrame(railZoomMarqueeFrameRef.current);
        railZoomMarqueeFrameRef.current = undefined;
      }
      pendingRailZoomMarqueeRef.current = null;
      setRailZoomMarquee(null);
      return;
    }

    pendingRailZoomMarqueeRef.current = marquee;
    if (railZoomMarqueeFrameRef.current !== undefined) return;

    railZoomMarqueeFrameRef.current = window.requestAnimationFrame(() => {
      railZoomMarqueeFrameRef.current = undefined;
      const pending = pendingRailZoomMarqueeRef.current;
      if (pending) setRailZoomMarquee(pending);
    });
  };
  const [railZoomHistory, setRailZoomHistory] = useState<
    Array<{
      paneIndex: number;
      viewRange: ViewRange;
      lockedPriceToBarRatio: number | null;
      manualPriceRange: PriceRange | null;
    }>
  >([]);
  // Picking a drawing tool exits zoom mode (the two are mutually exclusive, like TV).
  useEffect(() => {
    if (activeDrawingTool) setRailZoomActive(false);
  }, [activeDrawingTool]);
  // Deny by default while the asynchronous session lookup is unresolved. A confirmed
  // account restores its full saved layout; every other render starts with guest Volume.
  const [activeIndicators, setActiveIndicators] =
    useState<ActiveIndicator[]>(createGuestActiveIndicators);
  const [savedProScriptIndicators, setSavedProScriptIndicators] = useState<SharedProScriptIndicator[]>([]);
  const [sharedIndicatorCatalogStatus, setSharedIndicatorCatalogStatus] = useState<
    'loading' | 'ready' | 'error'
  >('loading');
  const sharedIndicatorRequestIdRef = useRef(0);
  const [indicatorEditorOpen, setIndicatorEditorOpen] = useState(false);
  // The published study the editor is rewriting; null means it is publishing a new one.
  const [editingProScriptIndicator, setEditingProScriptIndicator] =
    useState<SharedProScriptIndicator | null>(null);
  // The published study awaiting a delete confirmation; null while none is pending.
  const [deletingProScriptIndicator, setDeletingProScriptIndicator] =
    useState<SharedProScriptIndicator | null>(null);
  const [indicatorPaneSizesByPane, setIndicatorPaneSizesByPane] = useState<Record<number, ChartPaneStackSize[]>>({});
  const [pricePaneRowIndexByPane, setPricePaneRowIndexByPane] = useState<Record<number, number>>({});
  const [collapsedPaneRowIdsByPane, setCollapsedPaneRowIdsByPane] = useState<
    Record<number, Set<string>>
  >({});
  const [maximizedPaneRowIdByPane, setMaximizedPaneRowIdByPane] = useState<
    Record<number, string | null>
  >({});
  // Bumped after pane chrome changes, so the saved layout is written from a fresh closure
  // instead of the stale one an event or pointer handler captured.
  const [paneStackCommitToken, setPaneStackCommitToken] = useState(0);
  const [settingsTarget, setSettingsTarget] = useState<IndicatorLegendTarget | null>(null);
  const [indicatorSettingsTab, setIndicatorSettingsTab] = useState<IndicatorSettingsTab>('inputs');
  const [indicatorVisibilityControls, setIndicatorVisibilityControls] =
    useState<IndicatorVisibilityControls>(createDefaultIndicatorVisibilityControls);
  const [indicatorStyleDialogOptions, setIndicatorStyleDialogOptions] =
    useState<IndicatorStyleDialogOptions>(DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS);
  const [indicatorStyleRowsEnabled, setIndicatorStyleRowsEnabled] = useState<Record<string, boolean>>({});
  const indicatorSettingsSnapshotRef = useRef<{
    indicatorId: string;
    settings: IndicatorSettings;
  } | null>(null);
  const indicatorSettingsTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const closeIndicatorSettingsRef = useRef<(commit: boolean) => void>(() => undefined);
  const [moreTarget, setMoreTarget] = useState<IndicatorLegendTarget | null>(null);
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const {
    closeScaleSettingsMenu,
    closeScaleSettingsSubmenu,
    handleScaleSettingsMenuKeyDown,
    handleScaleSettingsSubmenuKeyDown,
    openScaleSettingsSubmenu,
    scaleSettingsMenuPlacement,
    scaleSettingsMenuRefs,
    scaleSettingsPaneIndex,
    scaleSettingsSubmenu,
    scaleSettingsSubmenuMenuRefs,
    scaleSettingsSubmenuPlacement,
    scaleSettingsSubmenuTriggerRefs,
    scaleSettingsTriggerRefs,
    setScaleSettingsMenuPlacement,
    setScaleSettingsPaneIndex,
    setScaleSettingsSubmenu,
    setScaleSettingsSubmenuPlacement,
  } = usePriceScaleSettingsMenuController(paneStatesRef);
  const [headerPanel, setHeaderPanel] = useState<HeaderPanelKey | null>(null);
  const [indicatorTemplates, setIndicatorTemplates] = useState<IndicatorTemplate[]>([]);
  const [templateName, setTemplateName] = useState('My indicator template');
  const chartLayoutHydratedRef = useRef(false);
  const layoutPersistence = useChartLayoutPersistence<SavedChartLayout>(
    {
      userId: authUser?.id ?? null,
      client: supabase,
      isCurrentUser: () => (authSessionRef.current?.user.id ?? null) === (authUser?.id ?? null),
      createDefault: createDefaultSavedChartLayout,
      migrate: (layouts) => layouts.map(copySavedChartLayoutWithMigrations),
      migrateLegacy: (layouts) => {
        const migrated = layouts.map(copySavedChartLayoutWithMigrations);
        migrateStoredChartLayouts(migrated, readChartLayoutSchemaVersion());
        return migrated;
      },
      needsMigration: (layout) => hasPendingIndicatorSettingsMigration(layout.indicators),
      restore: (layout, accountRead = false) => {
        const preserveDeepLink =
          !chartLayoutHydratedRef.current ||
          livePaneStatesRef.current[0]?.symbol === requestedChartSymbol;
        restoreSavedChartLayout(
          authUser ? layout : projectSavedChartLayoutForGuest(layout),
          false,
          preserveDeepLink ? requestedChartSymbol : null,
          accountRead || !chartLayoutHydratedRef.current,
        );
        chartLayoutHydratedRef.current = true;
        if (preserveDeepLink) applyRequestedChartSymbol();
      },
      limit: MAX_SAVED_CHART_LAYOUTS,
    },
    authResolved,
  );
  const savedChartLayouts = layoutPersistence.layouts;
  const activeSavedLayoutId = layoutPersistence.activeId;
  const setSavedChartLayouts = layoutPersistence.controller.replaceLayouts;
  const setPersistedActiveSavedLayoutId = layoutPersistence.controller.setActiveId;
  const [layoutName, setLayoutName] = useState(DEFAULT_ACCOUNT_LAYOUT_NAME);
  const [layoutSaveTargetId, setLayoutSaveTargetId] = useState<string | null>(null);
  const [layoutAutosave, setLayoutAutosave] = useState(false);
  const [layoutSaveStatus, setLayoutSaveStatus] = useState('');
  const [selectedLayoutId, setSelectedLayoutId] = useState(DEFAULT_LAYOUT_ID);
  const [layoutSync, setLayoutSync] = useState<Record<LayoutSyncKey, boolean>>(DEFAULT_LAYOUT_SYNC);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('symbol');
  const [symbolSearchOptions, setSymbolSearchOptions] = useState<SymbolSearchOption[]>(() => [
    ...SYMBOL_SEARCH_OPTIONS,
    ...STOCK_SEED_OPTIONS,
    ...INDEX_SEED_SYMBOL_OPTIONS,
    ...MARKET_BREADTH_SEARCH_OPTIONS,
    ...YAHOO_INSTRUMENT_SEED_OPTIONS,
  ]);
  // Read by the search effect, which must not re-run when the catalog it merges into changes.
  const symbolSearchOptionsRef = useRef(symbolSearchOptions);
  symbolSearchOptionsRef.current = symbolSearchOptions;
  const [quickSearchQuery, setQuickSearchQuery] = useState('');
  const [symbolSearchQuery, setSymbolSearchQuery] = useState('BTCUSDT');
  /**
   * Who asked for the symbol search. The dialog is shared by the toolbar, the quick-action
   * palette and the watchlist's "+", and only the last of those means "add to the list"
   * instead of "chart this" — same modal, different verb on the selected row.
   */
  const [symbolSearchMode, setSymbolSearchMode] = useState<SymbolSearchMode>('chart');
  const [symbolSearchCategory, setSymbolSearchCategory] = useState<SymbolSearchCategory>('all');
  const [symbolSearchPending, setSymbolSearchPending] = useState(false);
  const [recentSymbols, setRecentSymbols] = useState<SymbolSearchOption[]>([]);
  /**
   * Raw highlight position. It is clamped to the current result list during
   * render rather than by an effect: two effects used to reset and re-clamp
   * this, and each one cost an extra render pass of the whole workspace on
   * every keystroke.
   */
  const [rawSymbolSearchIndex, setActiveSymbolSearchIndex] = useState(0);
  const [snapshotStatus, setSnapshotStatus] = useState('');
  const [selectedBroker, setSelectedBroker] = useState('Paper Trading');
  const [chartSettings, setChartSettings] = useState<ChartSettingsState>(DEFAULT_CHART_SETTINGS);
  /**
   * The display time zone, as the *preference* the user picked — an IANA id, or the
   * `exchange` sentinel. Kept beside `chartSettings` rather than inside it because it is a
   * string union like `theme` and `chartStyle`, and `ChartSettingsState` is all booleans.
   */
  const [chartTimezone, setChartTimezone] = useState<string>(DEFAULT_CHART_TIMEZONE);
  const chartTimezoneRef = useRef(chartTimezone);
  const chartStyleRef = useRef(chartStyle);
  const themeRef = useRef(theme);
  const chartSettingsRef = useRef(chartSettings);
  const chartHistoryRef = useRef<ChartHistory<ChartHistorySnapshot> | null>(null);
  if (chartHistoryRef.current === null) {
    chartHistoryRef.current = createChartHistory({ clone: cloneChartHistorySnapshot });
  }
  const [chartHistoryStatus, setChartHistoryStatus] = useState<ChartHistoryStatus>({
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
  });
  const chartHistoryCoalesceRef = useRef<ChartHistoryCoalesceGroup | null>(null);
  const drawingDragHistoryRef = useRef<PendingChartHistoryTransaction | null>(null);
  const drawingTextHistoryRef = useRef<PendingChartHistoryTransaction | null>(null);
  const clearChartHistoryRef = useRef<() => void>(() => undefined);
  const authHistoryIdentityRef = useRef<string | null | undefined>(undefined);
  const persistActiveSavedChartLayoutRef = useRef<(indicators: ActiveIndicator[]) => void>(
    () => undefined,
  );
  const [legendMenu, setLegendMenu] = useState<{ paneIndex: number; x: number; y: number } | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  /* Sign-in reached from the phone menu keeps the full-screen chooser the menu
     itself uses; reached from the command row it stays the centred dialog. */
  const [authPresentation, setAuthPresentation] = useState<'dialog' | 'menu'>('dialog');
  const [authActionLabel, setAuthActionLabel] = useState('');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const signOutInFlightRef = useRef(false);

  useDismissLayer({
    active: legendMenu !== null,
    priority: 'popup',
    onOutsidePointer: (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-legend-context-menu]')) {
        setLegendMenu(null);
      }
    },
    onEscape: (event) => {
      event.preventDefault();
      setLegendMenu(null);
    },
  });
  const isAuthenticated = authUser !== null;

  /* At phone width the command row scrolls, and the 12px fade at each pinned end
     is the only thing that says so. It is read off the row's own scroll position
     rather than guessed, and observed so a wider ticker or a new command updates
     it (design/DESIGN.md § The mobile chart shell). */
  useEffect(() => {
    const row = controlRackRef.current;
    if (!row) return;

    // Written on the bar, not the row: the row is the scroller, so a fade anchored
    // inside it would scroll away from the edge it is meant to mark.
    const bar = row.parentElement;
    const sync = () => {
      if (!bar) return;
      const remaining = row.scrollWidth - row.clientWidth - row.scrollLeft;
      bar.dataset.scrollStart = row.scrollLeft > 1 ? 'true' : 'false';
      bar.dataset.scrollEnd = remaining > 1 ? 'true' : 'false';
    };

    sync();
    row.addEventListener('scroll', sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(row);
    for (const child of Array.from(row.children)) observer.observe(child);

    return () => {
      row.removeEventListener('scroll', sync);
      observer.disconnect();
    };
  }, [isAuthenticated]);

  const hasAuthenticatedSession = () =>
    authUser !== null && authSessionRef.current?.user.id === authUser.id;
  const authUserLabel = authUser?.email ?? 'Account';
  const trackAuthSessionEvent = (session: Session | null, eventType: UserTrackingEventType) => {
    if (!session?.access_token) return;

    const eventKey = `${eventType}:${session.access_token.slice(-32)}`;
    if (trackedAuthEventsRef.current.has(eventKey)) return;

    trackedAuthEventsRef.current.add(eventKey);
    void sendUserTrackingEvent(session, eventType);
  };
  const palette = PALETTES[theme];
  // Commit the pane list with the layout. Otherwise the new layout's listeners and
  // observers capture a render that still owns the closed panes and their candles.
  const selectChartLayout = (layoutId: string) => {
    const nextCount = getLayoutOptionById(layoutId).cells.length;
    setSelectedLayoutId(layoutId);
    setChartPanes((current) => {
      if (current.length === nextCount) return current;

      if (current.length > nextCount) {
        return current.slice(0, nextCount);
      }

      const source = current[activePaneIndex] ?? current[0] ?? createChartPaneState();
      const next = [...current];
      while (next.length < nextCount) {
        next.push(cloneChartPaneState(source));
      }

      return next;
    });
  };

  const selectedLayout = getLayoutOptionById(selectedLayoutId);
  const selectedLayoutCells = selectedLayout.cells;
  const paneCount = selectedLayoutCells.length;
  const activeSavedLayout = savedChartLayouts.find((layout) => layout.id === activeSavedLayoutId) ?? null;
  // Replay-truncated view of the active pane: legends, the status line and the symbol
  // header all read OHLC off this, so they show the replay bar rather than the live one.
  const activePane = displayPanes[activePaneIndex] ?? displayPanes[0] ?? createChartPaneState();
  const activeSymbol = activePane.symbol;
  const activeTimeframe = activePane.timeframe;
  /**
   * The concrete IANA zone every formatter runs in. `Exchange` is resolved here, against
   * the pane the user is looking at, so switching from BTCUSDT to AAPL re-labels the axis
   * without the stored preference itself changing.
   */
  const activeExchangeTimeZone = getSymbolExchangeTimeZone(activeSymbol);
  const resolvedTimeZone = resolveChartTimeZone(chartTimezone, activeExchangeTimeZone);
  // Signed out, every interval but the daily shows a lock and opens the sign-in
  // dialog instead of switching — visitors can see what an account buys them.
  const timeframeOptions = useMemo(
    () =>
      isAuthenticated
        ? TIMEFRAME_OPTIONS
        : TIMEFRAME_OPTIONS.map((option) => ({ ...option, locked: option.value !== GUEST_TIMEFRAME })),
    [isAuthenticated]
  );
  const activeFeedStatus = activePane.feedStatus;

  // The price line draws `latestCandle.close` straight off the kline socket, while
  // watchlist quotes come from a 5s REST poll behind a 4s server cache — so the
  // same symbol could show two different prices in one viewport. Map every charted
  // symbol to the exact close the price line uses and overlay it onto its quote.
  //
  // Only the *forming* bar qualifies. A pane can hold a settled-only tail —
  // whenever the server answers `x-candle-cache: stale` unconfirmed — and
  // publishing that bar's close here would overwrite a fresher quote with a
  // previous session's price. That is exactly the jump in the 2026-09-01
  // recording: `470.07` was 2026-08-31's daily close and `470.52` was the last
  // settled weekly close, each shown for a moment as if it were the price now.
  //
  // An extended-hours pane qualifies only while its forming bar lies wholly inside the regular
  // session: the watchlist's Last stays the regular price, as on TradingView, and a pre- or
  // post-market print must not replace it. A bar that opens regular but runs past the close (8h's
  // 12:00, a 4h bar after an early close) carries post-market prints, so it does not qualify.
  const liveLastBySymbol = useMemo(() => {
    const live: Record<string, number> = {};
    for (const pane of chartPanes) {
      const latest = pane.candles[pane.candles.length - 1];
      if (
        latest &&
        getEffectiveTradingHours(pane) === 'extended' &&
        !isRegularSessionBar(latest.time, timeframeToMilliseconds(pane.timeframe))
      ) {
        continue;
      }
      const close = selectOpenBarClose(pane.candles, pane.timeframe);
      if (close !== null) live[pane.symbol] = close;
    }
    return live;
  }, [chartPanes]);

  // Polled quote + the streamed last price. `change`/`changePercent` are recomputed
  // against the 24h open (polled last minus polled change) so the change column
  // stays consistent with the price shown next to it.
  const resolveWatchlistQuote = (symbol: string, live?: WatchlistQuote): WatchlistQuote | null => {
    const quote = live ?? watchlistQuotes[symbol] ?? null;
    if (!quote) {
      // No quote yet (first tick, or a venue whose endpoint is failing). If the symbol
      // is on a chart its price is already streaming, so show that rather than an em
      // dash — the 24h stats stay blank until a quote lands. `liveLastBySymbol` holds
      // forming bars only, so `change: 0` here says "no change is known yet" about a
      // live price, never "unchanged" about a bar that closed hours ago.
      const streamed = liveLastBySymbol[symbol];
      if (!Number.isFinite(streamed)) return null;
      return {
        last: streamed,
        change: 0,
        changePercent: 0,
        high: Number.NaN,
        low: Number.NaN,
        volume: Number.NaN,
        quoteVolume: Number.NaN,
      };
    }
    // A stock pane's forming bar arrives on a 10s relay, so a streamed trade is the newer price.
    if (live && isYahooFinanceVenue(getSymbolVenue(symbol))) return live;
    const liveLast = liveLastBySymbol[symbol];
    if (!Number.isFinite(liveLast) || liveLast === quote.last) return quote;
    const open24h = quote.last - quote.change;
    return {
      ...quote,
      last: liveLast,
      change: open24h > 0 ? liveLast - open24h : quote.change,
      changePercent: open24h > 0 ? ((liveLast - open24h) / open24h) * 100 : quote.changePercent,
    };
  };

  /**
   * Whether the poll that owns this symbol's venue is still out. The watchlist
   * shows a skeleton while this is true and a value is missing; once it is false a
   * missing value really is missing, and the em dash means it.
   */
  const isQuotePending = (symbol: string): boolean =>
    isYahooFinanceVenue(getSymbolVenue(symbol))
      ? !watchlistStockQuotesSettled
      : !watchlistCryptoQuotesSettled;

  const activeTitleQuote = watchlistQuotes[activeSymbol]
    ? resolveWatchlistQuote(activeSymbol)
    : null;
  const activeTitlePrice = activeTitleQuote?.last ?? liveLastBySymbol[activeSymbol] ?? null;
  const chartDocumentTitle = formatChartDocumentTitle({
    symbol: activeSymbol,
    price: activeTitlePrice,
    changePercent: activeTitleQuote?.changePercent,
  });
  const initialDocumentTitleRef = useRef<string | null>(null);
  useEffect(() => {
    initialDocumentTitleRef.current ??= document.title;
    document.title = chartDocumentTitle;
  }, [chartDocumentTitle]);
  useEffect(
    () => () => {
      if (initialDocumentTitleRef.current !== null) {
        document.title = initialDocumentTitleRef.current;
      }
    },
    [],
  );

  // The selected symbol has a poll of its own, on the list or not.
  useEffect(() => {
    stockTicks.retain([...(widgetbarPage === 'watchlist' ? watchlistStockSymbols : []), activeSymbol]);
  }, [activeSymbol, stockTicks, watchlistStockSymbols, widgetbarPage]);

  // Crypto quotes for whatever is actually in the watchlist, grouped by venue.
  // This used to fetch a hardcoded Binance-spot symbol list, so anything the user
  // added themselves — and every non-spot venue (Binance futures/COIN-M, all three
  // Bybit categories) — never received a refresh and sat frozen at its first value.
  // The charted symbol is always included so the details block stays covered even
  // when it is not on the list.
  const watchlistCryptoSymbols = useMemo(() => {
    const symbols = new Set<string>(
      activeWatchlistList.sections.flatMap((section) => section.symbols)
    );
    symbols.add(activeSymbol);
    const byVenue = new Map<Venue, string[]>();
    for (const symbol of symbols) {
      const venue = getSymbolVenue(symbol);
      if (isYahooFinanceVenue(venue) || isDerivedVenue(venue)) continue;
      const list = byVenue.get(venue) ?? [];
      list.push(symbol);
      byVenue.set(venue, list);
    }
    // Serialized so the effect re-runs on membership changes, not on every render.
    return JSON.stringify(Array.from(byVenue.entries()).sort(([a], [b]) => a.localeCompare(b)));
  }, [activeWatchlistList, activeSymbol]);

  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;
    const groups = (JSON.parse(watchlistCryptoSymbols) as [Venue, string[]][]).flatMap(
      ([venue, symbols]) => {
        const requests: [Venue, string[]][] = [];
        for (let start = 0; start < symbols.length; start += CRYPTO_QUOTES_PER_REQUEST) {
          requests.push([venue, symbols.slice(start, start + CRYPTO_QUOTES_PER_REQUEST)]);
        }
        return requests;
      }
    );
    if (groups.length === 0) {
      setWatchlistCryptoQuotesSettled(true);
      return;
    }

    let cancelled = false;
    const loadWatchlistQuotes = async () => {
      // Each venue answers independently; one venue failing must not blank the rest.
      const responses = await Promise.all(
        groups.map(async ([venue, symbols]) => {
          try {
            const tickers = symbols.map((symbol) => stripExchangePrefix(symbol)).join(',');
            const response = await fetch(`/api/crypto/quotes?venue=${venue}&symbols=${tickers}`);
            if (!response.ok) return null;
            const data = await response.json();
            if (!Array.isArray(data?.tickers)) return null;
            // Map back to the prefixed watchlist key the UI stores quotes under.
            const keyByTicker = new Map(symbols.map((s) => [stripExchangePrefix(s), s]));
            return { tickers: data.tickers, keyByTicker, stale: data.stale === true };
          } catch {
            return null;
          }
        })
      );
      if (cancelled) return;

      liveQuotes.yieldToPoll(
        responses.flatMap((result) =>
          result && !result.stale
            ? result.tickers.flatMap(
                (ticker: { symbol: string }) => result.keyByTicker.get(ticker.symbol) ?? []
              )
            : []
        )
      );
      setWatchlistQuotes((current) => {
        const next = { ...current };
        let changed = false;
        for (const result of responses) {
          if (!result) continue;
          for (const ticker of result.tickers) {
            const key = result.keyByTicker.get(ticker.symbol);
            if (!key) continue;
            next[key] = {
              last: ticker.lastPrice,
              change: ticker.priceChange,
              changePercent: ticker.priceChangePercent,
              high: ticker.highPrice,
              low: ticker.lowPrice,
              volume: ticker.volume,
              quoteVolume: ticker.quoteVolume,
            };
            changed = true;
          }
        }
        return changed ? next : current;
      });
      setWatchlistCryptoQuotesSettled(true);
    };

    loadWatchlistQuotes();
    const stopPolling = startVisibilityAwareInterval(loadWatchlistQuotes, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [widgetbarPage, watchlistCryptoSymbols, liveQuotes]);

  // Which pane the venue quote poll may drive when a stream goes silent, and to what, is
  // decided by `reviseFormingCandleFromQuote`. This effect only owns the quiet-poll count
  // that feeds it — per series, not per symbol, because two panes on one symbol at
  // different timeframes are different intervals. Duplicate panes also need independent counters.
  const paneStreamWatchRef = useRef(
    new Map<number, { series: string; close: number; stale: number }>()
  );

  useEffect(() => {
    const quoteBySymbol = watchlistQuotes;
    const watch = paneStreamWatchRef.current;

    setChartPanes((current) => {
      let changed = false;
      const next = current.map((pane, paneIndex) => {
        const latest = pane.candles[pane.candles.length - 1];
        if (!latest) return pane;

        const series = `${pane.symbol}\u0000${pane.timeframe}`;
        const seen = watch.get(paneIndex);
        const quietPolls = seen?.series === series && seen.close === latest.close ? seen.stale + 1 : 0;
        watch.set(paneIndex, { series, close: latest.close, stale: quietPolls });

        const candles = reviseFormingCandleFromQuote(pane.candles, {
          streamed: isCryptoWebSocketVenue(getSymbolVenue(pane.symbol)),
          timeframe: pane.timeframe,
          quote: quoteBySymbol[pane.symbol]?.last,
          quietPolls,
        });
        if (!candles) return pane;

        changed = true;
        watch.set(paneIndex, { series, close: candles[candles.length - 1]!.close, stale: 0 });
        return { ...pane, candles };
      });
      return changed ? next : current;
    });
  }, [watchlistQuotes]);

  const paneIndicatorsByPane = useMemo(
    () =>
      Array.from({ length: paneCount }, (_unused, paneIndex) =>
        activeIndicators.filter((indicator) => isIndicatorAssignedToPane(indicator, paneIndex))
      ),
    [activeIndicators, paneCount]
  );
  const getIndicatorsForPane = (paneIndex: number) => paneIndicatorsByPane[paneIndex] ?? [];
  // A what-if scenario lasts while its pane still shows the series it froze and still carries a
  // study that follows it. A symbol, timeframe or session switch, a replay, or removing the last
  // such study ends it.
  const hasCandleScenarioStudy =
    activeCandleScenario !== null &&
    (paneIndicatorsByPane[activeCandleScenario.paneIndex] ?? []).some(
      (indicator) =>
        !indicator.proScript &&
        followsCandleScenario(getIndicatorDefinition(indicator.definitionId).formula),
    );
  useEffect(() => {
    if (!candleScenario || hasCandleScenarioStudy) return;
    // The last study that follows it is gone: end it as Exit does, so the pane's newest live bar
    // goes where the scenario's newest bar sat. Otherwise the pane no longer shows the frozen
    // series (a symbol, timeframe or session switch reloads it and resets the view; a restored
    // layout can drop the pane), so the scenario is only dropped. openReplay closes it first.
    if (activeCandleScenario) closeCandleScenario();
    else setCandleScenario(null);
  }, [candleScenario, hasCandleScenarioStudy, activeCandleScenario]);
  const getVisibleIndicatorsForPane = (paneIndex: number) =>
    getIndicatorsForPane(paneIndex).filter((indicator) => indicator.visible);
  const getOscillatorIndicatorsForPane = (paneIndex: number) =>
    getIndicatorsForPane(paneIndex).filter(
      (indicator) => getIndicatorPane(indicator) === 'oscillator'
    );
  const getVisibleOscillatorIndicatorsForPane = (paneIndex: number) =>
    getOscillatorIndicatorsForPane(paneIndex).filter((indicator) => indicator.visible);
  const selectedSymbolOption = getSymbolSearchOption(activeSymbol, symbolSearchOptions);
  /**
   * `symbolSearchOptions` grows as live search appends, and the watchlist resolved
   * each row with a linear `.find()` over it — once per row, and again inside the
   * advanced-view nested loop. Index it once per change instead.
   */
  const symbolSearchOptionBySymbol = useMemo(
    () => indexSymbolOptions(symbolSearchOptions),
    [symbolSearchOptions]
  );
  const resolveSymbolSearchOption = useCallback(
    (symbol: string) =>
      symbolSearchOptionBySymbol.get(symbol) ?? SYMBOL_SEARCH_OPTION_BY_SYMBOL.get(symbol),
    [symbolSearchOptionBySymbol]
  );
  /**
   * Watchlist rows must resolve to *something*: the catalog is partly fetched, so a
   * symbol the user added can be missing from it (a cold reload, a cleared meta
   * cache), and the row used to render `null` — a saved symbol that silently
   * disappears. The fallback builder already derives a usable row from the venue
   * prefix alone, which is also what the quote polls key off, so the row still
   * prices correctly while showing the ticker as its name.
   */
  const resolveWatchlistSymbolOption = useCallback(
    (symbol: string) => resolveSymbolSearchOption(symbol) ?? createFallbackSymbolSearchOption(symbol),
    [resolveSymbolSearchOption]
  );
  const activeWatchlistSymbols = useMemo(
    () => watchlistSymbolSet(activeWatchlistList),
    [activeWatchlistList]
  );
  useEffect(() => {
    if (getSymbolVenue(activeSymbol) !== 'stocks') return;

    const ticker = stripExchangePrefix(activeSymbol);
    const controller = new AbortController();
    type StockIdentity = {
      exchange: string;
      iconUrl?: string;
      kind?: 'stock' | 'index';
      name: string;
      symbol: string;
    };
    const upsertStockIdentity = (identity: StockIdentity, iconUrl?: string) => {
      setSymbolSearchOptions((current) => {
        const optionIndex = current.findIndex((option) => option.symbol === activeSymbol);
        const previous =
          optionIndex >= 0
            ? current[optionIndex]!
            : createFallbackSymbolSearchOption(activeSymbol);
        const trustedPreviousLogo =
          previous.iconUrl &&
          isStockLogoIdentityMatch(previous.iconUrl, ticker, identity.name)
            ? previous.iconUrl
            : undefined;
        const next: SymbolSearchOption = {
          symbol: activeSymbol,
          base: ticker,
          quote: '',
          name: identity.name,
          exchange: identity.exchange,
          tags: ['stocks', 'equity'],
          categories: ['stocks'],
          color: previous.color,
          ...(iconUrl || trustedPreviousLogo ? { iconUrl: iconUrl || trustedPreviousLogo } : {}),
        };

        if (optionIndex < 0) return [...current, next];
        if (
          previous.base === next.base &&
          previous.quote === next.quote &&
          previous.name === next.name &&
          previous.exchange === next.exchange &&
          previous.iconUrl === next.iconUrl &&
          previous.tags.join('|') === next.tags.join('|') &&
          previous.categories.join('|') === next.categories.join('|')
        ) {
          return current;
        }

        const updated = current.slice();
        updated[optionIndex] = next;
        return updated;
      });
    };

    setSymbolSearchOptions((current) =>
      current.some((option) => option.symbol === activeSymbol)
        ? current
        : [...current, createFallbackSymbolSearchOption(activeSymbol)]
    );

    const loadStockIdentity = async () => {
      try {
        const searchParams = new URLSearchParams({ q: ticker });
        const searchResponse = await fetch(`${STOCK_SEARCH_ENDPOINT}?${searchParams}`, {
          signal: controller.signal,
        });
        if (!searchResponse.ok) return;

        const searchData = await searchResponse.json();
        const stockIdentities = Array.isArray(searchData?.results)
          ? (searchData.results as StockIdentity[]).filter(
              (result) =>
                result?.kind !== 'index' &&
                typeof result.symbol === 'string' &&
                typeof result.name === 'string' &&
                typeof result.exchange === 'string'
            )
          : [];
        const identity =
          stockIdentities.find((result) => result.symbol === ticker) ??
          stockIdentities.find((result) => stockSymbolsMatch(result.symbol, ticker));
        if (!identity) return;

        const searchLogo =
          typeof identity.iconUrl === 'string' &&
          isStockLogoIdentityMatch(identity.iconUrl, ticker, identity.name)
            ? identity.iconUrl
            : undefined;
        upsertStockIdentity(identity, searchLogo);
        if (searchLogo) return;

        const profileParams = new URLSearchParams({ symbol: ticker });
        const profileResponse = await fetch(`${FINNHUB_PROFILE_ENDPOINT}?${profileParams}`, {
          signal: controller.signal,
        });
        if (!profileResponse.ok) return;

        const profileData = await profileResponse.json();
        if (!isObjectRecord(profileData?.profile)) return;

        const profile = profileData.profile;
        const profileLogo = typeof profile.logo === 'string' ? profile.logo.trim() : '';
        const profileName = typeof profile.name === 'string' ? profile.name.trim() : '';
        if (
          !profileLogo ||
          !stockCompanyNamesMatch(identity.name, profileName) ||
          !isStockLogoIdentityMatch(profileLogo, ticker, identity.name)
        ) {
          return;
        }
        upsertStockIdentity(identity, profileLogo);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        // Company identity is supplementary; keep the stock fallback on failure.
      }
    };

    void loadStockIdentity();
    return () => controller.abort();
  }, [activeSymbol]);
  // The details pane reads these, and so does the Financials view (its Metrics kind and the ADR
  // note): it may stay open after the widget bar leaves the watchlist page.
  const needsAssetDetails = widgetbarPage === 'watchlist' || workspaceView === 'financials';
  useEffect(() => {
    if (!needsAssetDetails) return;
    const venue = getSymbolVenue(activeSymbol);
    if (!ASSET_DETAILS_VENUES.has(venue)) {
      // No provider serves this venue (the route answers 400), so its rows are not
      // waiting on anything and must not shimmer.
      setAssetDetailsLoading(false);
      return;
    }

    setAssetDetailsLoading(true);
    const controller = new AbortController();
    const params = new URLSearchParams({
      base: selectedSymbolOption.base,
      symbol: stripExchangePrefix(activeSymbol),
      venue,
    });

    const loadAssetDetails = async () => {
      try {
        const response = await fetch(`${ASSET_DETAILS_ENDPOINT}?${params}`, { signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        if (controller.signal.aborted || !isObjectRecord(data?.details)) return;

        const details = data.details as unknown as AssetDetails;
        setAssetDetailsBySymbol((current) => {
          const entries = new Map(Object.entries(current));
          entries.set(activeSymbol, details);
          retainRecentSymbols(entries, [activeSymbol]);
          return Object.fromEntries(entries);
        });
        if (details.quote && venue !== 'binance-spot' && !isYahooFinanceVenue(venue)) {
          setWatchlistQuotes((current) => ({ ...current, [activeSymbol]: details.quote! }));
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        // Metadata is supplementary; quote/chart data remains usable when it is unavailable.
      } finally {
        if (!controller.signal.aborted) {
          setAssetDetailsLoading(false);
          setAssetDetailsSettledSymbol(activeSymbol);
        }
      }
    };

    void loadAssetDetails();
    const pollMs = getSymbolAssetType(activeSymbol) === 'futures' ? 15_000 : 60_000;
    const stopPolling = startVisibilityAwareInterval(() => void loadAssetDetails(), pollMs);
    return () => {
      controller.abort();
      stopPolling();
    };
  }, [activeSymbol, selectedSymbolOption.base, needsAssetDetails]);
  useEffect(() => {
    const venue = getSymbolVenue(activeSymbol);
    if (isDerivedVenue(venue)) return;

    let cancelled = false;
    const loadSelectedQuote = async () => {
      try {
        const ticker = stripExchangePrefix(activeSymbol);
        const endpoint = isYahooFinanceVenue(venue)
          ? `${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${ticker}`
          : `/api/crypto/quotes?venue=${venue}&symbols=${ticker}`;
        const requestedAt = Date.now();
        const response = await fetch(endpoint);
        if (!response.ok) return;
        const data = await response.json();
        const entry = Array.isArray(data?.tickers) ? data.tickers[0] : null;
        if (cancelled || !entry) return;
        if (isYahooFinanceVenue(venue)) {
          showStockSnapshots({ tickers: [entry] }, new Map([[entry.symbol, activeSymbol]]), {
            requestedAt,
            hasExtended: false,
          });
          return;
        }

        setWatchlistQuotes((current) => ({
          ...current,
          [activeSymbol]: {
            last: entry.lastPrice,
            change: entry.priceChange,
            changePercent: entry.priceChangePercent,
            // null when Yahoo publishes no day range or volume; NaN prints as the em dash.
            high: entry.highPrice ?? Number.NaN,
            low: entry.lowPrice ?? Number.NaN,
            volume: entry.volume ?? Number.NaN,
            quoteVolume: entry.quoteVolume ?? Number.NaN,
            session: entry.session,
          },
        }));
      } catch {
        // Preserve the latest quote when the selected-symbol refresh fails.
      }
    };

    void loadSelectedQuote();
    const stopPolling = startVisibilityAwareInterval(
      () => void loadSelectedQuote(),
      WIDGETBAR_QUOTE_POLL_MS,
    );
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [activeSymbol, showStockSnapshots]);
  const indicatorCount = getIndicatorsForPane(activePaneIndex).length;
  const getOscillatorIndicatorIdsForPane = (paneIndex: number) =>
    getOscillatorIndicatorsForPane(paneIndex).map((indicator) => indicator.id);
  const getVisibleOscillatorIndicatorIdsForPane = (paneIndex: number) =>
    getVisibleOscillatorIndicatorsForPane(paneIndex).map((indicator) => indicator.id);
  // Legend overlays position themselves from the pane rows' offsetTop, which is only
  // fresh AFTER a reorder/removal has been committed to the DOM. Re-render legends one
  // frame after the visible oscillator stack changes so their tops track the panes.
  const oscillatorStackOrderKey = paneIndicatorsByPane
    .map((paneIndicators) =>
      paneIndicators
        .filter(
          (indicator) => indicator.visible && getIndicatorPane(indicator) === 'oscillator'
        )
        .map((indicator) => indicator.id)
        .join(',')
    )
    .join('|');
  useEffect(() => {
    requestLegendRender();
  }, [oscillatorStackOrderKey]);
  const getPaneStackSizes = (paneIndex: number) =>
    normalizePaneStackSizes(indicatorPaneSizesByPane[paneIndex], getVisibleOscillatorIndicatorIdsForPane(paneIndex));
  const getFullPaneStackRowOrder = (paneIndex: number) => {
    const indicatorIds = getOscillatorIndicatorIdsForPane(paneIndex);
    const priceRowIndex = clamp(
      Math.round(pricePaneRowIndexByPane[paneIndex] ?? 0),
      0,
      indicatorIds.length
    );
    const orderedRowIds = [...indicatorIds];
    orderedRowIds.splice(priceRowIndex, 0, PRICE_PANE_STACK_ID);
    return orderedRowIds;
  };
  /**
   * Per-render memo of the pane stack order. The row order is a pure function of
   * `paneIndicatorsByPane` and `pricePaneRowIndexByPane`, both render state, so a cache
   * scoped to one render is exactly as fresh as recomputing — and this Map is rebuilt on
   * every render, so there is nothing to invalidate.
   *
   * It matters because the render loop reaches this six times per pane per frame (twice
   * directly, twice through getPaneTimeScaleOwnerRowId, twice more from inside drawChart),
   * and each uncached call allocated a Set plus a filtered array.
   */
  const paneStackRowOrderCache = new Map<number, readonly string[]>();
  const getPaneStackRowOrder = (paneIndex: number): readonly string[] => {
    const cached = paneStackRowOrderCache.get(paneIndex);
    if (cached) return cached;

    const visibleRowIds = new Set(getVisibleOscillatorIndicatorIdsForPane(paneIndex));
    const rowOrder = getFullPaneStackRowOrder(paneIndex).filter(
      (rowId) => rowId === PRICE_PANE_STACK_ID || visibleRowIds.has(rowId)
    );
    paneStackRowOrderCache.set(paneIndex, rowOrder);
    return rowOrder;
  };
  const getCollapsedPaneRowIds = (paneIndex: number): ReadonlySet<string> =>
    collapsedPaneRowIdsByPane[paneIndex] ?? new Set<string>();
  const getValidMaximizedPaneRowId = (paneIndex: number) => {
    const requestedRowId = maximizedPaneRowIdByPane[paneIndex] ?? null;
    return requestedRowId && getPaneStackRowOrder(paneIndex).includes(requestedRowId)
      ? requestedRowId
      : null;
  };
  /** The bottom-most row that is not collapsed owns the shared time axis. */
  const resolveTimeScaleOwnerRowId = (
    orderedRowIds: readonly string[],
    maximizedRowId: string | null,
    collapsedRowIds: ReadonlySet<string>
  ): string => {
    if (maximizedRowId) return maximizedRowId;

    for (let index = orderedRowIds.length - 1; index >= 0; index -= 1) {
      const rowId = orderedRowIds[index];
      if (rowId !== undefined && !collapsedRowIds.has(rowId)) return rowId;
    }
    return PRICE_PANE_STACK_ID;
  };
  const getPaneTimeScaleOwnerRowId = (paneIndex: number) =>
    resolveTimeScaleOwnerRowId(
      getPaneStackRowOrder(paneIndex),
      getValidMaximizedPaneRowId(paneIndex),
      getCollapsedPaneRowIds(paneIndex)
    );
  const oscillatorAssignmentKey = paneIndicatorsByPane
    .map((paneIndicators) =>
      paneIndicators
        .filter((indicator) => getIndicatorPane(indicator) === 'oscillator')
        .map((indicator) => `${indicator.id}:${indicator.visible ? '1' : '0'}`)
        .join(',')
    )
    .join('|');
  useEffect(() => {
    setPricePaneRowIndexByPane((current) => {
      let changed = false;
      const next: Record<number, number> = {};
      for (let paneIndex = 0; paneIndex < paneCount; paneIndex += 1) {
        if (current[paneIndex] === undefined) continue;
        const nextIndex = clamp(
          Math.round(current[paneIndex]!),
          0,
          getOscillatorIndicatorIdsForPane(paneIndex).length
        );
        next[paneIndex] = nextIndex;
        changed ||= nextIndex !== current[paneIndex];
      }
      changed ||= Object.keys(next).length !== Object.keys(current).length;
      return changed ? next : current;
    });
    setCollapsedPaneRowIdsByPane((current) => {
      let changed = false;
      const next: Record<number, Set<string>> = {};
      for (let paneIndex = 0; paneIndex < paneCount; paneIndex += 1) {
        const currentRows = current[paneIndex];
        if (!currentRows) continue;
        const visibleRows = new Set(getVisibleOscillatorIndicatorIdsForPane(paneIndex));
        const nextRows = new Set([...currentRows].filter((rowId) => visibleRows.has(rowId)));
        if (nextRows.size > 0) next[paneIndex] = nextRows;
        changed ||= nextRows.size !== currentRows.size;
      }
      changed ||= Object.keys(next).length !== Object.keys(current).length;
      return changed ? next : current;
    });
    setMaximizedPaneRowIdByPane((current) => {
      let changed = false;
      const next: Record<number, string | null> = {};
      for (let paneIndex = 0; paneIndex < paneCount; paneIndex += 1) {
        const rowId = current[paneIndex];
        if (rowId === undefined) continue;
        const validRowIds = new Set([
          PRICE_PANE_STACK_ID,
          ...getVisibleOscillatorIndicatorIdsForPane(paneIndex),
        ]);
        if (rowId !== null && !validRowIds.has(rowId)) {
          changed = true;
          continue;
        }
        next[paneIndex] = rowId;
      }
      changed ||= Object.keys(next).length !== Object.keys(current).length;
      return changed ? next : current;
    });
    requestLegendRender();
  }, [oscillatorAssignmentKey, paneCount]);
  const setIndicatorCanvasRef = (paneIndex: number, indicatorId: string, node: HTMLCanvasElement | null) => {
    const paneRefs = indicatorCanvasRefs.current[paneIndex] ?? {};
    if (node) {
      paneRefs[indicatorId] = node;
    } else {
      delete paneRefs[indicatorId];
    }
    indicatorCanvasRefs.current[paneIndex] = paneRefs;
  };

  // Inline canvas refs detach and reattach on ordinary renders. Only prune after commit.
  useLayoutEffect(() => {
    indicatorPaneBoundsRefs.current.forEach((bounds, paneIndex) => {
      for (const id of Object.keys(bounds)) {
        if (!indicatorCanvasRefs.current[paneIndex]?.[id]) delete bounds[id];
      }
    });
  }, [oscillatorAssignmentKey, paneCount]);

  const handleIndicatorPaneResizeStart = (
    paneIndex: number,
    beforeRowId: string,
    afterRowId: string,
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    if (!hasAuthenticatedSession()) return;

    const stack = indicatorPaneStackRefs.current[paneIndex];
    if (!stack) return;

    const rect = stack.getBoundingClientRect();
    if (rect.height <= 0) return;

    const visibleOscillatorIndicatorIds = getVisibleOscillatorIndicatorIdsForPane(paneIndex);
    const startY = event.clientY;
    const startSizes = getPaneStackSizes(paneIndex);
    const beforeStart = startSizes.find((size) => size.id === beforeRowId);
    const afterStart = startSizes.find((size) => size.id === afterRowId);
    if (!beforeStart || !afterStart) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);

    const pairTotal = beforeStart.percent + afterStart.percent;
    const beforeMin =
      beforeRowId === PRICE_PANE_STACK_ID ? MIN_PRICE_PANE_PERCENT : MIN_INDICATOR_PANE_PERCENT;
    const afterMin =
      afterRowId === PRICE_PANE_STACK_ID ? MIN_PRICE_PANE_PERCENT : MIN_INDICATOR_PANE_PERCENT;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaPercent = ((moveEvent.clientY - startY) / rect.height) * 100;
      const beforePercent = clamp(beforeStart.percent + deltaPercent, beforeMin, pairTotal - afterMin);

      setIndicatorPaneSizesByPane((current) => {
        const currentSizes = normalizePaneStackSizes(current[paneIndex], visibleOscillatorIndicatorIds);
        const nextSizes = currentSizes.map((size) => ({ ...size }));
        const beforeIndex = nextSizes.findIndex((size) => size.id === beforeRowId);
        const afterIndex = nextSizes.findIndex((size) => size.id === afterRowId);
        if (beforeIndex < 0 || afterIndex < 0) return current;

        nextSizes[beforeIndex]!.percent = beforePercent;
        nextSizes[afterIndex]!.percent = pairTotal - beforePercent;

        return {
          ...current,
          [paneIndex]: normalizePaneStackSizes(nextSizes, visibleOscillatorIndicatorIds),
        };
      });
    };

    const stopResize = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      // Persist through an effect rather than calling the saver here: this closure still
      // holds the PRE-drag `indicatorPaneSizesByPane` (the drag updates it functionally),
      // so saving from inside the pointer handler would write stale percentages.
      setPaneStackCommitToken((current) => current + 1);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize, { once: true });
    window.addEventListener('pointercancel', stopResize, { once: true });
  };
  const supportResistanceSources = useSupportResistanceSources(
    displayPanes.flatMap((pane, paneIndex) =>
      // Both indicators read the complete daily history rather than the chart's own bars, and
      // the hook shares one fetch between them.
      (paneIndicatorsByPane[paneIndex] ?? []).some(
        (indicator) =>
          indicator.visible &&
          (indicator.definitionId === 'sr-multi-timeframe' ||
            indicator.definitionId === 'sr-volume'),
      )
        ? [{ symbol: pane.symbol, refreshNonce: pane.refreshNonce }]
        : [],
    ),
    candleRequestPoolRef.current,
  );
  // Event dates only for stocks with a visible VWAP on an event anchor; every other anchor is a
  // calendar period the bars' own dates resolve.
  const vwapEventDates = useVwapEventDates(
    displayPanes.flatMap((pane, paneIndex) =>
      getSymbolVenue(pane.symbol) === 'stocks' &&
      (paneIndicatorsByPane[paneIndex] ?? []).some(
        (indicator) =>
          indicator.visible &&
          getIndicatorDefinition(indicator.definitionId).formula === 'vwap' &&
          isVwapEventAnchor(
            resolveVwapSettings(
              indicator.settings,
              getIndicatorDefinition(indicator.definitionId).defaults,
            ).anchor,
          ),
      )
        ? [pane.symbol]
        : [],
    ),
  );
  // The benchmark at each PMC pane's own timeframe, back to that pane's oldest bar.
  const benchmarkCandles = useBenchmarkCandles(
    PMC_BENCHMARK_SYMBOL,
    displayPanes.flatMap((pane, paneIndex) =>
      pane.candles.length > 0 && hasVisibleBenchmarkIndicator(paneIndicatorsByPane[paneIndex] ?? [])
        ? [
            {
              timeframe: pane.timeframe,
              oldestTime: pane.candles[0]!.time,
              newestTime: pane.candles[pane.candles.length - 1]!.time,
              refreshNonce: pane.refreshNonce,
            },
          ]
        : [],
    ),
    candleRequestPoolRef.current,
  );
  // Hourly bars only for panes coarser than 1h: below that the pane's own bars already resolve
  // a session, and above 1D there is no session for a profile to attach to.
  const sessionVolumeProfileSources = useSessionVolumeProfileSources(
    chartStyle === 'session-volume-profile'
      ? displayPanes.flatMap((pane) =>
          isSessionVolumeProfileTimeframe(pane.timeframe) &&
          getSessionVolumeProfileSourceTimeframe(pane.timeframe) !== null
            ? [{ symbol: pane.symbol, refreshNonce: pane.refreshNonce }]
            : [],
        )
      : [],
    candleRequestPoolRef.current,
  );
  // Built here rather than in the painter because the legend reads the same profiles, and
  // bucketing thousands of hourly bars on every animation frame would stall the pan.
  const sessionVolumeProfilesByPane = useMemo(
    () =>
      displayPanes.map((pane) => {
        if (chartStyle !== 'session-volume-profile') return null;
        if (!isSessionVolumeProfileTimeframe(pane.timeframe)) return null;

        const borrowed = getSessionVolumeProfileSourceTimeframe(pane.timeframe) !== null;
        const bars = borrowed ? sessionVolumeProfileSources[pane.symbol] : pane.candles;
        if (!bars || bars.length === 0) return null;

        const resolveSessionKey = createSessionKeyResolver(getSymbolExchangeTimeZone(pane.symbol));
        return { profiles: computeSessionVolumeProfiles(bars, resolveSessionKey), resolveSessionKey };
      }),
    [chartStyle, displayPanes, sessionVolumeProfileSources],
  );
  const supportResistanceLive = replay === null || replay.picking;
  const paneIndicatorSeries = useMemo(() => {
    const nextCache = displayPanes.map((pane, paneIndex) => {
      const paneIndicators = paneIndicatorsByPane[paneIndex] ?? [];
      const cached = indicatorSeriesCacheRef.current[paneIndex];
      const sources = supportResistanceSources[pane.symbol];
      const eventDates = vwapEventDates[pane.symbol];
      const benchmark = hasVisibleBenchmarkIndicator(paneIndicators)
        ? benchmarkCandles[getBenchmarkSeriesKey(pane.timeframe, pane.refreshNonce)]
        : undefined;
      const terminalCandle = pane.candles[pane.candles.length - 1];
      // The bar the cursor falls in, as `displayPanes` and the sub-bar fetch key it.
      const replayCursorBar =
        replay && replay.cursorTime !== null
          ? pane.candles[findReplayCursorIndex(pane.candles, replay.cursorTime)]
          : undefined;
      const subBars =
        replay?.updateInterval && replayCursorBar
          ? replaySubBars[
              getReplaySubBarKey(
                pane.symbol,
                pane.timeframe,
                replay.updateInterval,
                replayCursorBar.time,
                getEffectiveTradingHours(pane),
              )
            ]
          : undefined;
      const subBar = subBars && replay ? subBars[replay.subStep] : undefined;
      const replayCutoff =
        !supportResistanceLive && terminalCandle
          ? subBar && subBars && replay?.updateInterval && replay.subStep < subBars.length - 1
            ? getCandleCloseTime(subBar.time, replay.updateInterval)
            : getCandleCloseTime(terminalCandle.time, pane.timeframe)
          : undefined;
      if (
        cached?.candles === pane.candles &&
        cached.indicators === paneIndicators &&
        cached.supportResistanceSources === sources &&
        cached.vwapEventDates === eventDates &&
        cached.benchmarkCandles === benchmark &&
        cached.live === supportResistanceLive &&
        cached.replayCutoff === replayCutoff
      ) {
        return cached;
      }

      // Replay reveals the benchmark no faster than the chart: a SPY bar counts once it has closed
      // by the cutoff, so a forming cursor bar never reads SPY's settled close for that period.
      const revealedBenchmark =
        benchmark && replayCutoff !== undefined
          ? benchmark.filter((candle) => getCandleCloseTime(candle.time, pane.timeframe) <= replayCutoff)
          : benchmark;

      // A what-if scenario's added bars reach only the studies that follow it. Every other study
      // is computed up to the frozen bar and holds no value after it. `pane.candles` is rebuilt
      // whenever the scenario changes, so the cache's candles check covers this too.
      const candlesThroughFrozenBar =
        activeCandleScenario?.paneIndex === paneIndex
          ? pane.candles.slice(
              0,
              getScenarioStartIndex(pane.candles.length, activeCandleScenario) + 1,
            )
          : pane.candles;

      return {
        candles: pane.candles,
        indicators: paneIndicators,
        supportResistanceSources: sources,
        vwapEventDates: eventDates,
        benchmarkCandles: benchmark,
        live: supportResistanceLive,
        replayCutoff,
        seriesById: paneIndicators.reduce<Record<string, IndicatorComputedSeries>>((seriesById, indicator) => {
          const followsScenario =
            candlesThroughFrozenBar.length === pane.candles.length ||
            (!indicator.proScript &&
              followsCandleScenario(getIndicatorDefinition(indicator.definitionId).formula));
          const series = computeIndicatorSeries(
            indicator,
            followsScenario ? pane.candles : candlesThroughFrozenBar,
            {
              supportResistanceSources: sources,
              timeframe: pane.timeframe,
              live: supportResistanceLive,
              asOfTime: replayCutoff ?? Date.now(),
              // The symbol and timeframe ride on the pane, so the cache's candles check covers them.
              timeZone: getSymbolExchangeTimeZone(pane.symbol),
              sessionOpenMinutes: getPaneSessionOpenMinutes(pane),
              vwapEventDates: eventDates,
              benchmarkCandles: revealedBenchmark,
            },
          );
          seriesById[indicator.id] = followsScenario
            ? series
            : padIndicatorSeries(series, pane.candles.length);
          return seriesById;
        }, {}),
      };
    });

    indicatorSeriesCacheRef.current = nextCache;
    return nextCache.map((cache) => cache.seriesById);
  }, [
    displayPanes,
    paneIndicatorsByPane,
    supportResistanceSources,
    vwapEventDates,
    benchmarkCandles,
    supportResistanceLive,
    replay,
    replaySubBars,
    activeCandleScenario,
  ]);
  const chartAlertSnapshots = useMemo<ChartAlertRuntimeSnapshot[]>(() => {
    return displayPanes.flatMap((pane, paneIndex) => {
      if (!canEvaluateCandleAlerts(pane.candlesConfirmed, pane.candles.length)) return [];
      // Alerts are keyed by symbol and interval, so a regular and an extended pane of the same
      // series would merge into one snapshot of mixed bars. The regular pane speaks for both.
      if (
        getEffectiveTradingHours(pane) === 'extended' &&
        displayPanes.some(
          (other) =>
            other.symbol === pane.symbol &&
            other.timeframe === pane.timeframe &&
            getEffectiveTradingHours(other) === 'regular',
        )
      ) {
        return [];
      }

      const currentIndex = pane.candles.length - 1;
      const previousIndex = currentIndex - 1;
      const currentCandle = pane.candles[currentIndex];
      const previousCandle = pane.candles[previousIndex];
      const currentValues: Record<string, number | null | undefined> = {
        [PRICE_CLOSE_ALERT_SOURCE.id]: currentCandle?.close,
        [VOLUME_ALERT_SOURCE.id]: currentCandle?.volume,
      };
      const previousValues: Record<string, number | null | undefined> = {
        [PRICE_CLOSE_ALERT_SOURCE.id]: previousCandle?.close,
        [VOLUME_ALERT_SOURCE.id]: previousCandle?.volume,
      };
      const sources: ChartAlertSource[] = [PRICE_CLOSE_ALERT_SOURCE, VOLUME_ALERT_SOURCE];
      const computedByIndicatorId = paneIndicatorSeries[paneIndex] ?? {};

      for (const indicator of paneIndicatorsByPane[paneIndex] ?? []) {
        if (!indicator.visible) continue;
        const computed = computedByIndicatorId[indicator.id];
        if (!computed) continue;
        const indicatorLabel = getIndicatorLegendName(indicator, pane.symbol, pane.timeframe);
        // Pine's plot offset only moves where a value is drawn, so an alert compares each bar's
        // price with the value computed on that bar.
        const currentValueIndex = getIndicatorComputedValueIndex(computed, currentIndex);
        const previousValueIndex = currentValueIndex - 1;

        computed.lines.forEach((line, lineIndex) => {
          if (line.hidden) return;
          const sourceId = createChartAlertIndicatorSourceId(
            indicator.definitionId,
            `${indicatorLabel} · ${line.label}`,
            lineIndex
          );
          sources.push({
            id: sourceId,
            label: `${indicatorLabel} · ${line.label}`,
            kind: 'indicator',
            indicatorId: indicator.id,
            lineIndex,
          });
          currentValues[sourceId] = line.values[currentValueIndex];
          previousValues[sourceId] = line.values[previousValueIndex];
        });

        if (computed.histogram) {
          const lineIndex = computed.lines.length;
          const sourceId = createChartAlertIndicatorSourceId(
            indicator.definitionId,
            `${indicatorLabel} · Histogram`,
            lineIndex
          );
          sources.push({
            id: sourceId,
            label: `${indicatorLabel} · Histogram`,
            kind: 'indicator',
            indicatorId: indicator.id,
            lineIndex,
          });
          currentValues[sourceId] = computed.histogram[currentValueIndex];
          previousValues[sourceId] = computed.histogram[previousValueIndex];
        }
      }

      const symbolOption = getSymbolSearchOption(pane.symbol, symbolSearchOptions);
      return [{
        symbol: pane.symbol,
        interval: pane.timeframe,
        ticker: stripExchangePrefix(pane.symbol),
        exchange: symbolOption.exchange || VENUE_EXCHANGE_LABEL[getSymbolVenue(pane.symbol)],
        currency: symbolOption.quote,
        time: currentCandle?.time,
        candle: currentCandle,
        current: currentValues,
        previous: previousValues,
        sources,
        bars: pane.candles,
        intervalMs: timeframeToMilliseconds(pane.timeframe),
      }];
    });
  }, [displayPanes, paneIndicatorSeries, paneIndicatorsByPane, symbolSearchOptions]);
  const {
    alerts: chartAlerts,
    logs: chartAlertLogs,
    hydrated: chartAlertsHydrated,
    monitoredAlertIds,
    persistenceError: chartAlertPersistenceError,
    toast: chartAlertToast,
    createAlert,
    updateAlert,
    deleteAlert,
    pauseAlert,
    resumeAlert,
    clearLogs: clearChartAlertLogs,
    dismissToast: dismissChartAlertToast,
    requestBrowserNotificationPermission,
    enableSound: enableChartAlertSound,
  } = useChartAlerts(
    authUser?.id ?? null,
    // A replayed or what-if bar is not a price the market printed, so it fires nothing.
    isAuthenticated && !replay && !activeCandleScenario
      ? chartAlertSnapshots
      : EMPTY_CHART_ALERT_SNAPSHOTS,
    supabase
  );
  // A render is the coarse "something the canvas draws may have changed" signal. It is
  // deliberately unconditional: the canvas reads a dozen refs that mirror state, and
  // pinning the repaint to a dep list is exactly what would strand replay steps and live
  // bars on a stale frame. An idle chart does not render, so this still costs nothing.
  chartDirtyRef.current = true;
  // Everything reading through this ref — drawChart, hit-testing, the legends — sees the
  // replay-truncated series. Writers keep using setChartPanes on the untruncated state.
  paneStatesRef.current = displayPanes;
  livePaneStatesRef.current = chartPanes;
  activeIndicatorsRef.current = activeIndicators;
  drawingsRef.current = drawings;
  chartStyleRef.current = chartStyle;
  themeRef.current = theme;
  chartSettingsRef.current = chartSettings;
  chartTimezoneRef.current = chartTimezone;
  pendingDrawingRef.current = pendingDrawing;
  selectedDrawingIdRef.current = selectedDrawingId;
  drawingTextEditorRef.current = drawingTextEditor;
  contentToolDialogRef.current = contentToolDialog;
  activePaneIndexRef.current = activePaneIndex;
  const readChartHistorySnapshot = (): ChartHistorySnapshot => ({
    drawings: drawingsRef.current,
    indicators: activeIndicatorsRef.current,
    paneSymbols: livePaneStatesRef.current.map((pane) => pane.symbol),
    chartStyle: chartStyleRef.current,
    theme: themeRef.current,
    chartSettings: chartSettingsRef.current,
    priceScaleAppearances: livePaneStatesRef.current.map((pane) => pane.priceScaleAppearance),
  });
  const captureChartHistorySnapshot = () => cloneChartHistorySnapshot(readChartHistorySnapshot());
  const syncChartHistoryStatus = (history: ChartHistory<ChartHistorySnapshot>) => {
    const nextStatus: ChartHistoryStatus = {
      canUndo: history.canUndo,
      canRedo: history.canRedo,
      undoLabel: history.undoLabel,
      redoLabel: history.redoLabel,
    };
    setChartHistoryStatus((current) =>
      current.canUndo === nextStatus.canUndo &&
      current.canRedo === nextStatus.canRedo &&
      current.undoLabel === nextStatus.undoLabel &&
      current.redoLabel === nextStatus.redoLabel
        ? current
        : nextStatus,
    );
  };
  const replaceChartHistory = (history: ChartHistory<ChartHistorySnapshot>) => {
    chartHistoryRef.current = history;
    syncChartHistoryStatus(history);
  };
  const recordChartHistorySnapshot = (snapshot: ChartHistorySnapshot, label: string) => {
    const normalizedLabel = label.trim();
    if (!normalizedLabel) return;

    chartHistoryCoalesceRef.current = null;
    replaceChartHistory(chartHistoryRef.current!.record(snapshot, normalizedLabel));
  };
  const recordChartHistory = (label: string, coalesce?: ChartHistoryCoalesceInput) => {
    const normalizedLabel = label.trim();
    if (!normalizedLabel) return;

    const recordedAt = Date.now();
    const previousGroup = chartHistoryCoalesceRef.current;
    if (
      coalesce &&
      previousGroup?.key === coalesce.key &&
      recordedAt - previousGroup.recordedAt <= CHART_HISTORY_COALESCE_MS
    ) {
      const recorded = coalesce.nextFingerprint !== previousGroup.initialFingerprint;
      if (recorded !== previousGroup.recorded) {
        replaceChartHistory(
          recorded
            ? previousGroup.historyBefore.record(previousGroup.snapshot, previousGroup.label)
            : previousGroup.historyBefore,
        );
      }
      chartHistoryCoalesceRef.current = { ...previousGroup, recordedAt, recorded };
      return;
    }

    const historyBefore = chartHistoryRef.current!;
    const snapshot = captureChartHistorySnapshot();
    const recorded = !coalesce || coalesce.beforeFingerprint !== coalesce.nextFingerprint;
    if (recorded) replaceChartHistory(historyBefore.record(snapshot, normalizedLabel));
    chartHistoryCoalesceRef.current = coalesce
      ? {
          key: coalesce.key,
          recordedAt,
          historyBefore,
          snapshot,
          label: normalizedLabel,
          initialFingerprint: coalesce.beforeFingerprint,
          recorded,
        }
      : null;
  };
  const clearChartHistory = () => {
    chartHistoryCoalesceRef.current = null;
    drawingDragHistoryRef.current = null;
    drawingTextHistoryRef.current = null;
    indicatorSettingsSnapshotRef.current = null;
    setSettingsTarget(null);
    setMoreTarget(null);
    replaceChartHistory(chartHistoryRef.current!.clear());
  };
  clearChartHistoryRef.current = clearChartHistory;
  const applyChartHistorySnapshot = (snapshot: ChartHistorySnapshot) => {
    const nextSnapshot = cloneChartHistorySnapshot(snapshot);
    const indicatorsChanged =
      JSON.stringify(activeIndicatorsRef.current) !== JSON.stringify(nextSnapshot.indicators);
    resetPaneHoverStates(
      (pane, paneIndex) =>
        nextSnapshot.paneSymbols[paneIndex] !== undefined &&
        nextSnapshot.paneSymbols[paneIndex] !== pane.symbol,
    );
    const currentDrawingIds = new Set(drawingsRef.current.map((drawing) => drawing.id));
    for (const drawing of nextSnapshot.drawings) {
      if (!currentDrawingIds.has(drawing.id)) restoredDrawingIdsRef.current.add(drawing.id);
    }
    drawingsRef.current = nextSnapshot.drawings;
    activeIndicatorsRef.current = nextSnapshot.indicators;
    chartStyleRef.current = nextSnapshot.chartStyle;
    themeRef.current = nextSnapshot.theme;
    chartSettingsRef.current = nextSnapshot.chartSettings;
    selectedDrawingIdRef.current = null;
    pendingDrawingRef.current = null;
    drawingTextEditorRef.current = null;
    drawingDragHistoryRef.current = null;
    drawingTextHistoryRef.current = null;
    indicatorSettingsSnapshotRef.current = null;
    chartHistoryCoalesceRef.current = null;

    setDrawings(nextSnapshot.drawings);
    setActiveIndicators(nextSnapshot.indicators);
    if (indicatorsChanged) persistActiveSavedChartLayoutRef.current(nextSnapshot.indicators);
    setChartStyle(nextSnapshot.chartStyle);
    setTheme(nextSnapshot.theme);
    setChartSettings(nextSnapshot.chartSettings);
    const restorePaneHistoryState = (panes: ChartPaneState[]) =>
      panes.map((pane, paneIndex) => {
        const symbol = nextSnapshot.paneSymbols[paneIndex] ?? pane.symbol;
        const appearance = nextSnapshot.priceScaleAppearances[paneIndex];
        const symbolChanged = symbol !== pane.symbol;

        if (!appearance && !symbolChanged) return pane;

        const restored = symbolChanged ? openPaneSeries(pane, { symbol }) : pane;

        return appearance
          ? { ...restored, priceScaleAppearance: { ...appearance } }
          : restored;
      });
    livePaneStatesRef.current = restorePaneHistoryState(livePaneStatesRef.current);
    paneStatesRef.current = restorePaneHistoryState(paneStatesRef.current);
    setChartPanes(restorePaneHistoryState);
    const restoredActiveSymbol = nextSnapshot.paneSymbols[activePaneIndexRef.current];
    if (restoredActiveSymbol) setSymbolSearchQuery(stripExchangePrefix(restoredActiveSymbol));
    setSelectedDrawingId(null);
    setPendingDrawing(null);
    setDrawingTextEditor(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setSettingsTarget(null);
    setMoreTarget(null);
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
    requestLegendRender();
  };
  const commitPendingChartHistoryTransactions = () => {
    if (drawingTextEditorRef.current && drawingTextHistoryRef.current) {
      closeDrawingTextEditor();
    }
    if (indicatorSettingsSnapshotRef.current) {
      closeIndicatorSettingsRef.current(true);
    }
    const drawingDragHistory = drawingDragHistoryRef.current;
    if (drawingDragHistory && hasDrawingChangedSince(drawingDragHistory)) {
      recordChartHistorySnapshot(drawingDragHistory.snapshot, drawingDragHistory.label);
    }
    drawingDragHistoryRef.current = null;
  };
  const undoChartHistory = () => {
    commitPendingChartHistoryTransactions();
    const step = chartHistoryRef.current!.undo(readChartHistorySnapshot());
    if (!step.moved) return;

    replaceChartHistory(step.history);
    applyChartHistorySnapshot(step.snapshot);
  };
  const redoChartHistory = () => {
    commitPendingChartHistoryTransactions();
    const step = chartHistoryRef.current!.redo(readChartHistorySnapshot());
    if (!step.moved) return;

    replaceChartHistory(step.history);
    applyChartHistorySnapshot(step.snapshot);
  };
  // Deleting a line deletes the alerts on it (the owner's choice). Only edits the user makes go
  // through setDrawingsWithHistory, so loading a layout or a change from another tab never does.
  // Undo brings the line back, not its alerts.
  const deleteLinkedAlertsOfRemovedDrawings = (
    before: readonly ChartDrawing[],
    after: readonly ChartDrawing[],
  ) => {
    const kept = new Set(after.map((drawing) => drawing.id));
    const removed = before.filter((drawing) => !kept.has(drawing.id));
    if (removed.length === 0) return;
    for (const alert of chartAlerts) {
      if (getAlertDrawings(alert, removed).length > 0) void deleteAlert(alert.id);
    }
  };
  // Moving or reshaping a line moves the alerts on it: a line edited after an alert was last saved
  // (drags and settings edits stamp the drawing's `updatedAt`) is re-read into the alert, which
  // re-arms it and syncs it to the account for the alerts service. Waits for a drag to end, so a
  // gesture writes once. Runs on its own timer, read from refs: the workspace re-renders far more
  // often than the delay, so a timer reset on every render would never fire.
  const followLinkedLinesTimerRef = useRef(0);
  const followLinkedLinesRef = useRef<() => void>(() => undefined);
  followLinkedLinesRef.current = () => {
    followLinkedLinesTimerRef.current = 0;
    if (drawingDragRef.current.mode !== 'none') {
      followLinkedLinesTimerRef.current = window.setTimeout(
        () => followLinkedLinesRef.current(),
        DRAWING_ALERT_FOLLOW_DELAY_MS,
      );
      return;
    }
    for (const alert of chartAlerts) {
      const seriesPaneIndex = paneStatesRef.current.findIndex(
        (pane) => pane.symbol === alert.symbol && pane.timeframe === alert.interval,
      );
      let conditions = alert.conditions;
      for (const drawing of getAlertDrawings(alert, drawingsRef.current)) {
        if (drawing.updatedAt <= alert.updatedAt) continue;
        const pane = paneStatesRef.current[seriesPaneIndex >= 0 ? seriesPaneIndex : drawing.paneIndex];
        if (!pane) continue;
        conditions =
          refreshAlertLines(conditions, drawing, pane.candles, timeframeToMilliseconds(pane.timeframe)) ??
          conditions;
      }
      if (conditions !== alert.conditions) void updateAlert(alert.id, { conditions });
    }
  };
  useEffect(() => {
    if (!chartAlertsHydrated || followLinkedLinesTimerRef.current) return;
    followLinkedLinesTimerRef.current = window.setTimeout(
      () => followLinkedLinesRef.current(),
      DRAWING_ALERT_FOLLOW_DELAY_MS,
    );
  }, [chartAlerts, chartAlertsHydrated, drawings]);
  useEffect(() => () => window.clearTimeout(followLinkedLinesTimerRef.current), []);
  const setDrawingsWithHistory = (
    nextDrawings: ChartDrawing[] | ((current: ChartDrawing[]) => ChartDrawing[]),
    label: string,
  ) => {
    const current = drawingsRef.current;
    const resolved = typeof nextDrawings === 'function' ? nextDrawings(current) : nextDrawings;
    if (
      resolved === current ||
      (resolved.length === current.length &&
        resolved.every((drawing, index) => drawing === current[index]))
    ) {
      return current;
    }

    recordChartHistory(label);
    drawingsRef.current = resolved;
    setDrawings(resolved);
    deleteLinkedAlertsOfRemovedDrawings(current, resolved);
    return resolved;
  };
  const hasDrawingChangedSince = (transaction: PendingChartHistoryTransaction) => {
    const before =
      transaction.snapshot.drawings.find((drawing) => drawing.id === transaction.drawingId) ?? null;
    const after =
      drawingsRef.current.find((drawing) => drawing.id === transaction.drawingId) ?? null;
    return JSON.stringify(before) !== JSON.stringify(after);
  };
  const visibleRecentSymbols = useMemo(
    () =>
      recentSymbols.filter(
        (option) =>
          symbolSearchCategory === 'all' || option.categories.includes(symbolSearchCategory),
      ),
    [recentSymbols, symbolSearchCategory],
  );
  /**
   * Scoring and sorting the whole catalogue — which grows without bound as live
   * search appends — sits on the keystroke path of an input inside a very large
   * render. The list is therefore built from a deferred query so typing stays
   * ahead of it; the `<input value>` keeps the immediate state.
   */
  const rankSymbolSearchOptions = useCallback(
    (query: string): RankedSymbolOptions => {
      // An empty query lists the recent picks; with none, the curated catalog is shown.
      if (query.trim().length === 0 && visibleRecentSymbols.length > 0) {
        return { options: visibleRecentSymbols, total: visibleRecentSymbols.length };
      }

      const expression = parseSymbolExpression(query);
      const expressionOptions =
        expression && (symbolSearchCategory === 'all' || symbolSearchCategory === 'crypto')
          ? [createFallbackSymbolSearchOption(expression.symbol)]
          : [];

      const ranked = rankSymbolOptions(symbolSearchOptions, {
        category: symbolSearchCategory,
        query,
        // The ratio expression is a synthetic row the catalog does not contain, so it is prepended
        // rather than ranked; the cap still applies to the whole visible list.
        limit: SYMBOL_SEARCH_RESULT_LIMIT - expressionOptions.length,
        getPublicTicker: stripExchangePrefix,
      });

      return {
        options: [...expressionOptions, ...ranked.options],
        total: ranked.total + expressionOptions.length,
      };
    },
    [symbolSearchCategory, symbolSearchOptions, visibleRecentSymbols],
  );
  const buildSymbolSearchOptions = useCallback(
    (query: string) => rankSymbolSearchOptions(query).options,
    [rankSymbolSearchOptions],
  );
  const deferredSymbolSearchQuery = useDeferredValue(symbolSearchQuery);
  const rankedSymbolOptions = useMemo(
    () => rankSymbolSearchOptions(deferredSymbolSearchQuery),
    [rankSymbolSearchOptions, deferredSymbolSearchQuery],
  );
  const filteredSymbolOptions = rankedSymbolOptions.options;
  const symbolSearchMatchTotal = rankedSymbolOptions.total;
  const activeSymbolSearchIndex = Math.min(
    rawSymbolSearchIndex,
    Math.max(filteredSymbolOptions.length - 1, 0),
  );
  const filteredQuickActions = QUICK_ACTIONS.filter((action) => {
    const query = quickSearchQuery.trim().toLowerCase();
    if (query.length === 0) return true;

    return (
      action.label.toLowerCase().includes(query) ||
      action.description.toLowerCase().includes(query)
    );
  });
  const paneMarketRequestKey = chartPanes
    .map(
      (pane, index) =>
        `${index}:${pane.symbol}:${pane.timeframe}:${getEffectiveTradingHours(pane)}:${pane.refreshNonce}`,
    )
    .join('|');
  // Changes only when a pane's history requirement changes, so adding a long-period study
  // triggers a top-up while a colour tweak does not.
  const paneWarmupKey = chartPanes
    .map((_pane, index) => getIndicatorsWarmupBars(getIndicatorsForPane(index)))
    .join('|');
  const cryptoPaneRequestKey = chartPanes
    .flatMap((pane, index) => {
      const venue = getSymbolVenue(pane.symbol);
      return isCryptoWebSocketVenue(venue)
        ? [`${index}:${paneCandleSeriesKey(pane)}`]
        : [];
    })
    .join('|');
  const stockSeriesRequestKey = Array.from(
    new Set(
      chartPanes
        .filter((pane) => isYahooFinanceVenue(getSymbolVenue(pane.symbol)))
        .map((pane) => stockSeriesKey(getPaneStockSubscription(pane))),
    ),
  )
    .sort()
    .join(',');
  /**
   * The saved metadata with what this tab could not save yet, and whether storage could be read.
   * Also learns the content ids that other tabs have saved.
   */
  const readDrawingMetadata = () => {
    let raw: string | null = null;
    let isReadable = true;
    try {
      raw = window.localStorage.getItem(DRAWING_METADATA_STORAGE_KEY);
    } catch {
      isReadable = false;
    }
    const metadata = parseDrawingMetadata(raw);
    for (const [id, entry] of unsavedDrawingMetadataRef.current) {
      metadata.set(id, mergeDrawingMetadata(metadata.get(id), entry));
    }
    for (const [id, { contentIds }] of metadata) {
      contentIds?.forEach((contentId) => drawingContentIdsRef.current.set(contentId, id));
    }
    return { metadata, isReadable };
  };
  /**
   * Fills the drawings in on both sides, so it does not count as an edit of this tab: a save would
   * then put this tab's copy of a drawing over a newer one from another tab.
   */
  const applyDrawingMetadata = (
    metadata: ReadonlyMap<string, DrawingMetadata>,
    filledIn: ReadonlyMap<string, FoundDrawingMetadata> = new Map(),
  ) => {
    const fill = (current: ChartDrawing[]) => {
      if (filledIn.size === 0) return fillDrawingMetadata(current, metadata);
      const filled = fillDrawingMetadata(clearDrawingMetadata(current, filledIn), metadata);
      // A new list schedules a save, and a save that fails again must not schedule the next one.
      return JSON.stringify(filled) === JSON.stringify(current) ? current : filled;
    };
    drawingsStorageSnapshotRef.current = fill(drawingsStorageSnapshotRef.current);
    const filled = fill(drawingsRef.current);
    if (filled === drawingsRef.current) return;
    drawingsRef.current = filled;
    setDrawings(filled);
  };
  /**
   * Saves what was found, with what an earlier save could not, and fills the drawings in with the
   * result. An answer that another tab has saved first takes the place of this tab's.
   */
  const saveDrawingMetadata = (found: ReadonlyMap<string, FoundDrawingMetadata>) => {
    const unsaved = unsavedDrawingMetadataRef.current;
    const filledIn = new Map(unsaved);
    for (const [id, entry] of found) {
      unsaved.set(id, {
        ...unsaved.get(id),
        ...entry,
        contentIds: [...(unsaved.get(id)?.contentIds ?? []), ...(entry.contentIds ?? [])],
      });
    }
    if (unsaved.size === 0) return;

    const { metadata, isReadable } = readDrawingMetadata();
    if (isReadable) {
      try {
        window.localStorage.setItem(
          DRAWING_METADATA_STORAGE_KEY,
          JSON.stringify(Object.fromEntries(metadata)),
        );
        unsavedDrawingMetadataRef.current = new Map();
      } catch {
        // Storage is full or blocked: the next save of the drawings tries again.
      }
    }
    applyDrawingMetadata(metadata, filledIn);
  };
  const saveDrawingContentIds = (saved: ReadonlyMap<string, DrawingMetadata>) => {
    const found = new Map<string, FoundDrawingMetadata>();
    for (const [contentId, id] of drawingContentIdsRef.current) {
      if (saved.get(id)?.contentIds?.includes(contentId)) continue;
      found.set(id, { contentIds: [...(found.get(id)?.contentIds ?? []), contentId] });
    }
    if (found.size > 0) saveDrawingMetadata(found);
  };
  const syncDrawingStorage = (nextDrawings: ChartDrawing[], persistChanges: boolean) => {
    try {
      const rawDeletions = window.localStorage.getItem(DRAWING_DELETIONS_STORAGE_KEY);
      const raw = window.localStorage.getItem(CHART_DRAWINGS_STORAGE_KEY);
      const deletedIds = new Set([
        ...parseDrawingDeletions(rawDeletions),
        ...pendingDeletedDrawingIdsRef.current,
      ]);
      let baseline = drawingsStorageSnapshotRef.current;
      let local = nextDrawings;
      const isImportPending = isDrawingImportPendingRef.current && raw === null;
      const storageChanged =
        raw !== drawingsStorageValueRef.current ||
        rawDeletions !== drawingDeletionsValueRef.current;
      let stored = baseline;
      if (!isImportPending && (storageChanged || restoredDrawingIdsRef.current.size > 0)) {
        // Restore retries must retain merged drawings if clearing their markers failed.
        const parsed: unknown = raw === null ? [] : JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        const { metadata } = readDrawingMetadata();
        stored = fillDrawingMetadata(
          sanitizeSavedDrawings(parsed, MAX_DRAWING_STORAGE_PANE_COUNT, {
            deletedIds,
            contentIds: drawingContentIdsRef.current,
          }),
          metadata,
        );
        saveDrawingContentIds(metadata);
        if (isDrawingImportPendingRef.current) {
          ({ baseline, local } = dropMissingImports(baseline, local, stored));
        }
      }
      const reconciled = reconcileDrawingStorage(
        baseline,
        local,
        stored,
        deletedIds,
        restoredDrawingIdsRef.current,
      );
      const nextDeletedIds = markDeletedContent(
        reconciled.deletedIds,
        restoredDrawingIdsRef.current,
        drawingContentIdsRef.current,
      );
      const merged = reconciled.drawings;
      const serialized = JSON.stringify(merged.map(cloneDrawing));
      const serializedDeletions = JSON.stringify([...nextDeletedIds]);
      const protectedIds = new Set([...deletedIds, ...nextDeletedIds]);
      const protectedDeletions = JSON.stringify([...protectedIds]);
      let savedDeletions = rawDeletions;
      if (storageChanged) {
        // This includes journal-only deletions when another tab's array write failed.
        clearChartHistoryRef.current();
      }
      if (protectedDeletions !== (savedDeletions ?? '[]')) {
        // Persist observed legacy deletions too, before acknowledging the new baseline.
        window.localStorage.setItem(DRAWING_DELETIONS_STORAGE_KEY, protectedDeletions);
        savedDeletions = protectedDeletions;
        drawingDeletionsValueRef.current = savedDeletions;
      }
      pendingDeletedDrawingIdsRef.current.clear();
      const hasEdits =
        hasMergedDrawingEditsRef.current ||
        hasLocalDrawingEdits(baseline, local, restoredDrawingIdsRef.current);
      const savesDrawings =
        persistChanges && serialized !== raw && (hasEdits || isImportPending);
      if (savesDrawings) {
        window.localStorage.setItem(CHART_DRAWINGS_STORAGE_KEY, serialized);
        drawingsStorageValueRef.current = serialized;
      }
      if (persistChanges && serializedDeletions !== (savedDeletions ?? '[]')) {
        // Publish restored drawings before other tabs can observe their marker being cleared.
        window.localStorage.setItem(DRAWING_DELETIONS_STORAGE_KEY, serializedDeletions);
        savedDeletions = serializedDeletions;
        drawingDeletionsValueRef.current = savedDeletions;
      }
      if (
        merged.length !== nextDrawings.length ||
        merged.some((drawing, index) => drawing !== nextDrawings[index])
      ) {
        drawingsRef.current = merged;
        setDrawings(merged);
      }
      if (
        selectedDrawingIdRef.current &&
        !merged.some((drawing) => drawing.id === selectedDrawingIdRef.current)
      ) {
        selectedDrawingIdRef.current = null;
        drawingTextEditorRef.current = null;
        setSelectedDrawingId(null);
        setDrawingTextEditor(null);
      }
      drawingsStorageSnapshotRef.current = persistChanges
        ? merged
        : stored.filter((drawing) => !protectedIds.has(drawing.id));
      drawingsStorageValueRef.current = savesDrawings ? serialized : raw;
      drawingDeletionsValueRef.current = savedDeletions;
      if (persistChanges) restoredDrawingIdsRef.current.clear();
      hasMergedDrawingEditsRef.current = hasEdits && !persistChanges;
      isDrawingImportPendingRef.current = isImportPending && !persistChanges;
    } catch {
      // Keep the previous baseline so unavailable storage never acknowledges an unsaved edit.
    }
  };
  const persistDrawingsToStorage = (nextDrawings: ChartDrawing[]) => {
    drawingsRef.current = nextDrawings;
    saveDrawingMetadata(new Map());
    syncDrawingStorage(drawingsRef.current, true);
  };

  const getIndicatorPaneVisualLayout = (
    width: number,
    height: number,
    isLastIndicatorPane: boolean,
    priceScalePosition: PriceScalePosition,
    priceAxisWidth: number
  ) => {
    const compactChart = width < 520;
    const rightAxisWidth = priceAxisWidth;
    const bottomAxisHeight = isLastIndicatorPane ? (compactChart ? 31 : 38) : 0;
    const axisFontSize = compactChart ? AXIS_FONT_SIZE_COMPACT : AXIS_FONT_SIZE;
    const indicatorPaneFontSize = compactChart ? 12 : 13;
    const leftPlotGutter = getChartLeftPlotGutter(compactChart);
    const rightPlotInset = getChartRightPlotInset(compactChart);
    const chartArea = {
      left: priceScalePosition === 'left' ? rightAxisWidth + rightPlotInset : leftPlotGutter,
      top: 0,
      width: Math.max(80, width - rightAxisWidth - leftPlotGutter - rightPlotInset),
      height: Math.max(36, height - bottomAxisHeight),
    };

    return { compactChart, rightAxisWidth, bottomAxisHeight, axisFontSize, indicatorPaneFontSize, chartArea };
  };

  const drawIndicatorPaneCanvas = (
    canvas: HTMLCanvasElement,
    paneIndex: number,
    indicator: ActiveIndicator,
    isLastIndicatorPane: boolean,
    crosshairPosition: MousePosition | null = null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const { candles, viewRange, timeframe } = pane;
    const computed = paneIndicatorSeries[paneIndex]?.[indicator.id];
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const { width: canvasWidth, height: canvasHeight, dpr } = prepareCanvasForDraw(canvas, rect);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const background = ctx.createLinearGradient(0, 0, 0, canvasHeight);
    background.addColorStop(0, palette.canvasTop);
    background.addColorStop(1, palette.canvasBottom);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const fallbackPriceScaleBase = getPriceScaleBase(candles, viewRange);
    const fallbackLatestCandle = candles[candles.length - 1];
    const fallbackAxisLabels = fallbackLatestCandle
      ? [
          formatPriceForScale(
            fallbackLatestCandle.close,
            pane.priceScaleMode,
            fallbackPriceScaleBase
          ),
        ]
      : [];
    const dynamicPriceAxisWidth =
      renderedPriceAxisWidthRefs.current[paneIndex] ??
      priceAxisWidthRefs.current[paneIndex] ??
      getDynamicPriceAxisWidth(ctx, canvasWidth, fallbackAxisLabels);
    const { compactChart, rightAxisWidth, bottomAxisHeight, axisFontSize, indicatorPaneFontSize, chartArea } =
      getIndicatorPaneVisualLayout(
        canvasWidth,
        canvasHeight,
        isLastIndicatorPane,
        pane.priceScaleAppearance.position,
        dynamicPriceAxisWidth
      );
    const priceAxisMetrics = getPriceAxisRenderMetrics(
      chartArea,
      canvasWidth,
      pane.priceScaleAppearance.position
    );
    canvas.dataset.priceScaleWidth = rightAxisWidth.toString();
    canvas.dataset.priceScaleTextInset = PRICE_AXIS_TEXT_INSET.toString();
    canvas.dataset.priceScaleTickGap = Math.abs(
      priceAxisMetrics.tickTextX - priceAxisMetrics.boundaryX
    ).toString();
    canvas.dataset.priceScaleTickAlign = priceAxisMetrics.tickTextAlign;
    canvas.dataset.priceScaleTickOuterInset = (
      pane.priceScaleAppearance.position === 'left'
        ? priceAxisMetrics.tickTextX
        : canvasWidth - priceAxisMetrics.tickTextX
    ).toString();
    canvas.dataset.priceScaleBadgeOuterGap = (
      pane.priceScaleAppearance.position === 'left'
        ? priceAxisMetrics.labelX(rightAxisWidth)
        : canvasWidth - (priceAxisMetrics.labelX(rightAxisWidth) + rightAxisWidth)
    ).toString();
    canvas.dataset.priceScaleTickTextColor = PRICE_SCALE_TEXT_COLORS[theme];
    canvas.dataset.priceScaleTickFontWeight = PRICE_SCALE_FONT_WEIGHT;

    if (!computed || candles.length === 0 || chartArea.width <= 0 || chartArea.height <= 0) return;

    const visibleIndexedCandles: Array<{ candle: Candle; index: number }> = [];
    const firstVisibleIndex = Math.max(0, Math.floor(viewRange.startIndex));
    const lastVisibleIndex = Math.min(candles.length - 1, Math.ceil(viewRange.endIndex) - 1);
    for (let index = firstVisibleIndex; index <= lastVisibleIndex; index += 1) {
      if (index + 1 > viewRange.startIndex && index < viewRange.endIndex) {
        const candle = candles[index];
        if (candle) visibleIndexedCandles.push({ candle, index });
      }
    }

    const candleSpacing = chartArea.width / Math.max(1, viewRange.candlesPerView);
    const candleWidth = clamp(candleSpacing * 0.64, 1, 12);
    const xForIndex = (index: number) => chartArea.left + (index - viewRange.startIndex + 0.5) * candleSpacing;
    const visibleValues = [
      ...computed.lines.filter((line) => !line.hidden).flatMap((line) =>
        visibleIndexedCandles
          .map(({ index }) => line.values[index])
          .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
      ),
      ...(computed.histogram
        ? visibleIndexedCandles
            .map(({ index }) => computed.histogram?.[index])
            .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
        : []),
      ...(computed.guideLines?.map((guide) => guide.value) ?? []),
    ];

    if (computed.noData || visibleValues.length === 0) {
      const staleBoundsStore = indicatorPaneBoundsRefs.current[paneIndex];
      if (staleBoundsStore) delete staleBoundsStore[indicator.id];
      ctx.save();
      clipToPlotArea(ctx, chartArea, dpr);
      ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
      ctx.fillRect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);

      if (computed.noData) {
        ctx.fillStyle = palette.text;
        ctx.globalAlpha = 0.66;
        ctx.font = getCanvasFont(indicatorPaneFontSize);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          'No data available for symbol',
          chartArea.left + chartArea.width / 2,
          chartArea.top + chartArea.height / 2
        );
        ctx.globalAlpha = 1;
      }

      ctx.restore();
      ctx.strokeStyle = palette.axisBorder;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, chartArea.top);
      ctx.lineTo(chartArea.left + chartArea.width, chartArea.top);
      ctx.moveTo(priceAxisMetrics.boundaryX, chartArea.top);
      ctx.lineTo(priceAxisMetrics.boundaryX, chartArea.top + chartArea.height);
      ctx.stroke();
      return;
    }

    const rawMin = computed.min ?? minOf(visibleValues);
    const rawMax = computed.max ?? maxOf(visibleValues);
    const paneEndIndex = lastDrawableIndex(computed, candles.length, viewRange.endIndex);
    const { minValue, maxValue } = getIndicatorPaneValueBounds(
      computed,
      rawMin,
      rawMax,
      chartArea.height,
      firstVisibleIndex,
      paneEndIndex
    );
    const valueRange = maxValue - minValue || 1;
    const valueToY = (value: number) => chartArea.top + ((maxValue - value) / valueRange) * chartArea.height;
    // Publish this pane's live geometry so pointer events and drawings can convert
    // between pixels and indicator values.
    const paneBoundsStore = (indicatorPaneBoundsRefs.current[paneIndex] ??= {});
    paneBoundsStore[indicator.id] = { chartArea, minValue, maxValue };
    const indicatorDrawingValueLabels: Array<{ y: number; price: number; color: string; selected: boolean }> = [];
    const indicatorDrawingTimeLabels: Array<{ x: number; time: number; color: string }> = [];
    const timeTicks = createTimelineTicks(viewRange, candles, timeframe, chartArea.width, compactChart, resolvedTimeZone)
      .map((tick) => ({
        ...tick,
        x: xForIndex(tick.index),
      }))
      .filter((tick) => isVerticalPlotStrokeVisible(tick.x, chartArea, dpr));

    ctx.save();
    clipToPlotArea(ctx, chartArea, dpr);
    ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
    ctx.fillRect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
    // Painted over the pane's wash so the tint reads as strong as it does in the price pane.
    if (getEffectiveTradingHours(pane) === 'extended' && !NON_STANDARD_CHART_STYLES.has(chartStyle)) {
      drawSessionBands({
        ctx,
        palette,
        chartArea,
        dpr,
        candleSpacing,
        visibleIndexedCandles,
        xForIndex,
      });
    }
    const paneCandleScenario = candleScenarioRef.current;
    if (paneCandleScenario?.paneIndex === paneIndex && !NON_STANDARD_CHART_STYLES.has(chartStyle)) {
      drawCandleScenarioBand({
        ctx,
        palette,
        chartArea,
        dpr,
        candleSpacing,
        xForIndex,
        startIndex: getScenarioStartIndex(pane.candles.length, paneCandleScenario),
        endIndex: pane.candles.length - 1,
      });
    }

    if (computed.guideBand) {
      const bandTop = valueToY(Math.max(computed.guideBand.from, computed.guideBand.to));
      const bandBottom = valueToY(Math.min(computed.guideBand.from, computed.guideBand.to));
      ctx.fillStyle = computed.guideBand.color;
      ctx.fillRect(chartArea.left, bandTop, chartArea.width, Math.max(1, bandBottom - bandTop));
    }

    const tickInfo = createPriceTicks(minValue, maxValue, chartArea.height);
    if (chartSettings.showGridLines) {
      tickInfo.ticks.forEach((tick) => {
        const y = valueToY(tick);
        if (y < chartArea.top || y > chartArea.top + chartArea.height) return;

        const alignedY = Math.round(y) + 0.5;
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(chartArea.left, alignedY);
        ctx.lineTo(chartArea.left + chartArea.width, alignedY);
        ctx.stroke();
      });

      timeTicks.forEach((tick) => {
        const alignedX = Math.round(tick.x) + 0.5;
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(alignedX, chartArea.top);
        ctx.lineTo(alignedX, chartArea.top + chartArea.height);
        ctx.stroke();
      });
    }

    computed.guideLines?.forEach((guide) => {
      const y = valueToY(guide.value);
      ctx.strokeStyle = palette.gridStrong;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, y);
      ctx.lineTo(chartArea.left + chartArea.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    drawIndicatorFills(ctx, computed, firstVisibleIndex, paneEndIndex, xForIndex, valueToY);

    if (computed.histogram) {
      const zeroY = valueToY(0);
      visibleIndexedCandles.forEach(({ index }) => {
        const value = computed.histogram?.[index];
        if (value === null || value === undefined) return;
        const x = xForIndex(index);
        const y = valueToY(value);
        ctx.fillStyle =
          computed.histogramColors?.[index] ??
          (value >= 0 ? computed.histogramPositive ?? palette.greenSoft : computed.histogramNegative ?? palette.redSoft);
        ctx.fillRect(
          x - candleWidth / 2,
          Math.min(zeroY, y),
          Math.max(1, candleWidth),
          Math.max(1, Math.abs(zeroY - y))
        );
      });
    }

    computed.lines.forEach((line) => {
      drawIndicatorSeriesLine(ctx, line, firstVisibleIndex, paneEndIndex, xForIndex, valueToY, 1.35);
    });

    drawIndicatorSegments(ctx, computed, firstVisibleIndex, paneEndIndex, xForIndex, valueToY);
    drawIndicatorMarkers(
      ctx,
      computed,
      firstVisibleIndex,
      Math.min(candles.length - 1, paneEndIndex),
      xForIndex,
      valueToY,
      indicatorPaneFontSize
    );

    // Drawings that live on this indicator pane render above the plots, inside
    // the same plot clip — mirroring the price pane painter.
    const probePointer = getLineProbePointer(paneIndex, indicator.id);
    const probeColumnIndex = probePointer ? getLineProbeColumnIndex(probePointer.x, chartArea, viewRange) : null;
    const probeIndicatorSegments =
      probeColumnIndex === null
        ? []
        : [
            ...collectIndicatorLineSegments(computed.lines, probeColumnIndex, xForIndex, valueToY),
            // The pane's own straight lines: divergence connectors, and the 30/70-style bands,
            // which are horizontal lines of this indicator exactly like a drawn one.
            ...collectIndicatorSegmentLines(computed.segments, xForIndex, valueToY),
            // `palette.text`, not the faint `gridStrong` these are stroked in: like a drawing's
            // own colour, the probe takes a legible highlight, not the line's own alpha.
            ...collectIndicatorGuideLines(computed.guideLines, chartArea, valueToY, palette.text),
          ];

    const drawingProbeSegments = paintDrawingsOnSurface({
      getTextDrawingImage: drawingImages.get,
      ctx,
      paneIndex,
      surfaceId: indicator.id,
      paneSymbol: pane.symbol,
      theme,
      palette,
      drawings,
      indicatorScope: indicatorScopeRef.current,
      selectedDrawingId,
      // No hover handles while a tool is armed: the hover state can still name the drawing
      // the pointer was on when the tool was picked.
      hoveredDrawingId: activeDrawingTool ? null : getPaneHoverState(paneIndex).hoveredDrawingId,
      pendingDrawing,
      drawingTextEditor,
      chartArea,
      candles,
      intervalMs: timeframeToMilliseconds(timeframe),
      viewRange,
      candleSpacing,
      priceToY: valueToY,
      yToPrice: (y: number) => maxValue - ((y - chartArea.top) / chartArea.height) * valueRange,
      xForIndex,
      formatValue: formatIndicatorNumber,
      timeframe,
      drawingPriceLabels: indicatorDrawingValueLabels,
      drawingTimeLabels: indicatorDrawingTimeLabels,
      collectProbeSegments: probePointer !== null,
    });

    {
      // Same as the price pane: consulted even when nothing is hovered, so the clock resets.
      const probe =
        probePointer && probeColumnIndex !== null
          ? probeLineSegments(
              [...drawingProbeSegments, ...probeIndicatorSegments],
              probePointer,
              xForIndex(probeColumnIndex),
              { spanPadding: candleSpacing / 2 }
            )
          : null;
      const probeProgress = getLineProbeProgress(`${paneIndex}:${indicator.id}`, probe);
      if (probe) {
        drawLineProbe({
          ctx,
          probe,
          // This pane's value scale is linear, so the inverse of `valueToY` is the whole story.
          label: formatIndicatorNumber(
            maxValue - ((probe.y - chartArea.top) / Math.max(1, chartArea.height)) * valueRange
          ),
          chartArea,
          palette,
          progress: probeProgress,
        });
      }
    }
    ctx.restore();

    const definition = getIndicatorDefinition(indicator.definitionId);
    ctx.strokeStyle = palette.axisBorder;
    ctx.beginPath();
    ctx.moveTo(chartArea.left, chartArea.top);
    ctx.lineTo(chartArea.left + chartArea.width, chartArea.top);
    ctx.moveTo(priceAxisMetrics.boundaryX, chartArea.top);
    ctx.lineTo(priceAxisMetrics.boundaryX, chartArea.top + chartArea.height);
    ctx.stroke();

    ctx.font = getCanvasFont(axisFontSize, getUiFontStack(), PRICE_SCALE_FONT_WEIGHT);
    ctx.textAlign = priceAxisMetrics.tickTextAlign;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = PRICE_SCALE_TEXT_COLORS[theme];
    ctx.fillText(
      formatIndicatorNumber(rawMax),
      priceAxisMetrics.tickTextX,
      chartArea.top + indicatorPaneFontSize + 5
    );
    ctx.fillText(
      formatIndicatorNumber(rawMin),
      priceAxisMetrics.tickTextX,
      chartArea.top + chartArea.height - 7
    );

    // Axis badges for drawings on this pane (anchor values on the value scale),
    // painted exactly like the price pane's drawing labels.
    indicatorDrawingValueLabels.forEach((label) => {
      if (label.y < chartArea.top || label.y > chartArea.top + chartArea.height) return;

      const labelText = formatIndicatorNumber(label.price);
      const labelWidth = rightAxisWidth;
      const labelHeight = 22;
      const labelY = clamp(label.y - labelHeight / 2, chartArea.top, chartArea.top + chartArea.height - labelHeight);

      ctx.fillStyle = label.color;
      ctx.globalAlpha = label.selected ? 1 : 0.86;
      ctx.fillRect(priceAxisMetrics.labelX(labelWidth), labelY, labelWidth, labelHeight);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.font = getCanvasFont(axisFontSize);
      ctx.textAlign = priceAxisMetrics.labelTextAlign;
      ctx.fillText(labelText, priceAxisMetrics.labelTextX, labelY + 15);
    });

    if (definition.formula === 'rsi' || definition.formula === 'stochastic') {
      const midLabelY = valueToY(50);
      if (midLabelY > chartArea.top + indicatorPaneFontSize + 10 && midLabelY < chartArea.top + chartArea.height - 12) {
        ctx.fillText('50.00', priceAxisMetrics.tickTextX, midLabelY);
      }
    }

    const cursorToolShowsCrosshair =
      activeDrawingTool !== null || !CURSOR_TOOLS_WITHOUT_CROSSHAIR.has(cursorTool);
    const crosshairInside =
      chartSettings.showCrosshair &&
      cursorToolShowsCrosshair &&
      crosshairPosition &&
      isVerticalPlotStrokeVisible(crosshairPosition.x, chartArea, dpr);

    if (crosshairInside && crosshairPosition) {
      const hoveringThisIndicator = getPaneHoverState(paneIndex).indicatorId === indicator.id;
      const crosshairYInside =
        crosshairPosition.y >= chartArea.top && crosshairPosition.y <= chartArea.top + chartArea.height;

      ctx.strokeStyle = palette.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(crosshairPosition.x, chartArea.top);
      ctx.lineTo(crosshairPosition.x, chartArea.top + chartArea.height);
      ctx.stroke();

      if (hoveringThisIndicator && crosshairYInside) {
        ctx.beginPath();
        ctx.moveTo(chartArea.left, crosshairPosition.y);
        ctx.lineTo(chartArea.left + chartArea.width, crosshairPosition.y);
        ctx.stroke();
      }

      ctx.setLineDash([]);

      if (hoveringThisIndicator && crosshairYInside) {
        const indicatorValue = maxValue - ((crosshairPosition.y - chartArea.top) / chartArea.height) * valueRange;
        const valueLabel = formatIndicatorNumber(indicatorValue);
        drawAxisBadge(ctx, {
          x: priceAxisMetrics.labelX(rightAxisWidth),
          top: crosshairPosition.y - AXIS_BADGE_HEIGHT / 2,
          width: rightAxisWidth,
          fill: palette.axisBg,
          text: valueLabel,
          textColor: palette.textBright,
          textAlign: priceAxisMetrics.labelTextAlign,
          textX: priceAxisMetrics.labelTextX,
          fontSize: axisFontSize,
          maxTextWidth: rightAxisWidth - PRICE_AXIS_TEXT_INSET * 2,
        });
      }
    }

    if (isLastIndicatorPane && bottomAxisHeight > 0) {
      const timeScaleTop = canvasHeight - bottomAxisHeight;
      ctx.strokeStyle = palette.axisBorder;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, timeScaleTop);
      ctx.lineTo(chartArea.left + chartArea.width, timeScaleTop);
      ctx.stroke();

      ctx.textAlign = 'center';
      // The switch is drawn only while no indicator row is maximized (chart-stage.tsx), so with this
      // row maximized there is nothing to stop short of.
      const maximizedRowId = getValidMaximizedPaneRowId(paneIndex);
      const timeLabelLimitX =
        maximizedRowId === null || maximizedRowId === PRICE_PANE_STACK_ID
          ? getTimeLabelLimitX(pane, canvasWidth, rightAxisWidth)
          : null;
      timeTicks.forEach((tick) => {
        const emphasized = tick.emphasis !== 'none';
        ctx.font = getCanvasFont(axisFontSize, getUiFontStack(), emphasized ? '600' : '400');
        ctx.fillStyle = emphasized ? palette.textBright : palette.text;
        const labelWidth = ctx.measureText(tick.label).width;
        if (tick.x - labelWidth / 2 < chartArea.left || tick.x + labelWidth / 2 > chartArea.left + chartArea.width) return;
        if (timeLabelLimitX !== null && tick.x + labelWidth / 2 > timeLabelLimitX) return;
        ctx.fillText(tick.label, tick.x, timeScaleTop + 23);
      });

      indicatorDrawingTimeLabels.forEach((label) => {
        if (label.x < chartArea.left || label.x > chartArea.left + chartArea.width) return;

        const labelText = formatAxisTimeLabel(label.time, timeframe, resolvedTimeZone);
        const labelWidth = ctx.measureText(labelText).width + 18;
        const labelX = clamp(
          label.x - labelWidth / 2,
          chartArea.left,
          (timeLabelLimitX ?? chartArea.left + chartArea.width) - labelWidth
        );
        const labelY = timeScaleTop + 4;

        drawAxisBadge(ctx, {
          x: labelX,
          top: labelY,
          width: labelWidth,
          fill: label.color,
          text: labelText,
          textColor: '#ffffff',
          textAlign: 'center',
          textX: labelX + labelWidth / 2,
          fontSize: axisFontSize,
          maxTextWidth: labelWidth,
        });
      });

      if (crosshairInside && crosshairPosition) {
        const timeLabel = formatAxisTimeLabel(
          getTimeAtVirtualIndex(crosshairPosition.logicalIndex, candles, timeframeToMilliseconds(timeframe)),
          timeframe,
          resolvedTimeZone
        );
        const timeLabelWidth = ctx.measureText(timeLabel).width + 18;
        const labelX = clamp(
          crosshairPosition.x - timeLabelWidth / 2,
          chartArea.left,
          (timeLabelLimitX ?? chartArea.left + chartArea.width) - timeLabelWidth
        );
        drawAxisBadge(ctx, {
          x: labelX,
          top: timeScaleTop + 4,
          width: timeLabelWidth,
          fill: palette.axisBg,
          text: timeLabel,
          textColor: palette.textBright,
          textAlign: 'center',
          textX: labelX + timeLabelWidth / 2,
          fontSize: axisFontSize,
          maxTextWidth: timeLabelWidth,
        });
      }
    }
  };

  useEffect(() => {
    let cancelled = false;

    const loadExchangeTickers = async (endpoint: string, normalize: (payload: unknown) => SymbolSearchOption[]) => {
      const response = await fetch(endpoint, { cache: 'no-store' });

      if (!response.ok) {
        throw new Error(`Ticker list unavailable for ${endpoint}.`);
      }

      return normalize(await response.json());
    };

    const loadAllTickers = async () => {
      const [binanceResult, bybitResult, binanceFuturesResult, binanceCoinMResult, bybitFuturesResult, bybitInverseResult] =
        await Promise.allSettled([
          loadExchangeTickers(BINANCE_TICKERS_ENDPOINT, normalizeBinanceSymbolOptions),
          loadExchangeTickers(BYBIT_TICKERS_ENDPOINT, normalizeBybitSymbolOptions),
          loadExchangeTickers(BINANCE_FUTURES_TICKERS_ENDPOINT, (payload) =>
            normalizeFuturesTickerOptions(payload, 'binance-futures', 'Perpetual')
          ),
          loadExchangeTickers(BINANCE_COINM_TICKERS_ENDPOINT, (payload) =>
            normalizeFuturesTickerOptions(payload, 'binance-coinm', 'Perpetual (Coin-M)')
          ),
          loadExchangeTickers(BYBIT_FUTURES_TICKERS_ENDPOINT, (payload) =>
            normalizeFuturesTickerOptions(payload, 'bybit-futures', 'Perpetual')
          ),
          loadExchangeTickers(BYBIT_INVERSE_TICKERS_ENDPOINT, (payload) =>
            normalizeFuturesTickerOptions(payload, 'bybit-inverse', 'Inverse Perpetual')
          ),
        ]);

      const nextOptions = [
        ...(binanceResult.status === 'fulfilled' ? binanceResult.value : []),
        ...(bybitResult.status === 'fulfilled' ? bybitResult.value : []),
        ...(binanceFuturesResult.status === 'fulfilled' ? binanceFuturesResult.value : []),
        ...(binanceCoinMResult.status === 'fulfilled' ? binanceCoinMResult.value : []),
        ...(bybitFuturesResult.status === 'fulfilled' ? bybitFuturesResult.value : []),
        ...(bybitInverseResult.status === 'fulfilled' ? bybitInverseResult.value : []),
      ];

      if (cancelled) {
        return;
      }

      // Preserve Yahoo and breadth entries already in the catalog (seed lists and live search
      // results) because this effect only resolves crypto exchange tickers.
      setSymbolSearchOptions((current) => {
        const yahooOptions = current.filter((option) => {
          const venue = getSymbolVenue(option.symbol);
          return isYahooFinanceVenue(venue) || venue === 'breadth';
        });
        const catalog = yahooOptions.length > 0
          ? yahooOptions
          : [
              ...STOCK_SEED_OPTIONS,
              ...INDEX_SEED_SYMBOL_OPTIONS,
              ...MARKET_BREADTH_SEARCH_OPTIONS,
              ...YAHOO_INSTRUMENT_SEED_OPTIONS,
            ];
        return [...(nextOptions.length > 0 ? nextOptions : SYMBOL_SEARCH_OPTIONS), ...catalog];
      });
    };

    void loadAllTickers();

    return () => {
      cancelled = true;
    };
  }, []);

  const mergeRemoteSymbolResults = useCallback((results: readonly RemoteSymbolResult[]) => {
    if (results.length === 0) return;

    const mapped: SymbolSearchOption[] = results.map((result) => {
      const isIndex = result.kind === 'index';
      return {
        symbol: `${isIndex ? INDEX_SYMBOL_PREFIX : STOCK_SYMBOL_PREFIX}${result.symbol}`,
        base: result.symbol,
        quote: '',
        name: result.name,
        exchange: result.exchange,
        tags: isIndex ? ['index', 'indices', 'market'] : ['stocks', 'equity'],
        categories: isIndex ? ['indices'] : ['stocks'],
        color: getGeneratedSymbolColor(result.symbol),
        iconUrl: result.iconUrl,
        popularity: marketCapPopularity(result.marketCap),
      };
    });

    // Preserve stronger existing logos (for example Finnhub), while allowing
    // curated seed rows to receive the CDN logo returned by live search. A row that
    // arrives with a popularity weight upgrades one that has none, so a seed ticker
    // starts ranking by market cap as soon as the directory answers.
    setSymbolSearchOptions((current) => {
      const incoming = new Map(mapped.map((option) => [option.symbol, option]));
      let updated = false;
      const enriched = current.map((option) => {
        const next = incoming.get(option.symbol);
        if (!next) return option;
        const iconUrl = option.iconUrl ?? next.iconUrl;
        const popularity = option.popularity ?? next.popularity;
        if (iconUrl === option.iconUrl && popularity === option.popularity) return option;
        updated = true;
        return { ...option, iconUrl, popularity };
      });
      const known = new Set(enriched.map((option) => option.symbol));
      const fresh = mapped.filter((option) => !known.has(option.symbol));
      return updated || fresh.length > 0 ? [...enriched, ...fresh] : current;
    });
  }, []);

  /**
   * Live symbol lookup for whatever the curated catalog cannot answer.
   *
   * The directory endpoint is asked first because it is the only source fast enough for a
   * keystroke; Yahoo is a second hop, taken only when the directory came back thin, for the
   * indices and international listings the US directory does not carry. A query already resolved
   * this session is skipped outright: its rows are still in the catalog, and re-asking would only
   * flip the status back to "Searching…" for an answer already on screen.
   */
  useEffect(() => {
    const query = symbolSearchQuery.trim();
    if (headerPanel !== 'symbolSearch' || query.length === 0) {
      setSymbolSearchPending(false);
      return;
    }

    if (
      isSymbolSearchResolved(query) ||
      hasExactNonEquityMatch(symbolSearchOptionsRef.current, query, stripExchangePrefix)
    ) {
      setSymbolSearchPending(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setSymbolSearchPending(true);

    const handle = window.setTimeout(async () => {
      try {
        const directory = await fetchSymbolSearchResults(
          SYMBOL_SEARCH_ENDPOINT,
          query,
          controller.signal,
        );
        if (cancelled) return;
        mergeRemoteSymbolResults(directory.results);

        if (!coversLongTail(directory)) {
          const yahoo = await fetchSymbolSearchResults(
            STOCK_SEARCH_ENDPOINT,
            query,
            controller.signal,
          );
          if (cancelled) return;
          mergeRemoteSymbolResults(yahoo.results);
        }

        rememberSymbolSearch(query);
      } catch {
        // Live search enrichment is best-effort; the curated seed list still works.
      } finally {
        if (!cancelled) {
          setSymbolSearchPending(false);
        }
      }
    }, SYMBOL_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      // The closure flag alone left the request running: aborting also frees the socket, which
      // matters when a fast typist opens one per keystroke.
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [symbolSearchQuery, headerPanel, mergeRemoteSymbolResults]);

  useEffect(() => {
    canvasRefs.current = canvasRefs.current.slice(0, paneCount);
    indicatorCanvasRefs.current = indicatorCanvasRefs.current.slice(0, paneCount);
    indicatorPaneBoundsRefs.current.length = paneCount;
    for (const index of paneStreamWatchRef.current.keys()) {
      if (index >= paneCount) paneStreamWatchRef.current.delete(index);
    }
    indicatorPaneStackRefs.current = indicatorPaneStackRefs.current.slice(0, paneCount);
    indicatorPaneRowRefs.current = indicatorPaneRowRefs.current.slice(0, paneCount);
    chartBoundsRefs.current = Array.from(
      { length: paneCount },
      (_unused, index) => chartBoundsRefs.current[index] ?? createDefaultChartBounds()
    );
    paneHoverStatesRef.current = Array.from(
      { length: paneCount },
      (_unused, index) => paneHoverStatesRef.current[index] ?? createPaneHoverState()
    );

    setActivePaneIndex((current) => clamp(current, 0, Math.max(0, paneCount - 1)));
  }, [activePaneIndex, paneCount]);

  useEffect(() => {
    return () => {
      if (legendRenderFrameRef.current !== undefined) {
        window.cancelAnimationFrame(legendRenderFrameRef.current);
        legendRenderFrameRef.current = undefined;
      }
    };
  }, []);

  const resetIndicatorAccessForGuest = () => {
    const guestIndicators = createGuestActiveIndicators();
    activeIndicatorsRef.current = guestIndicators;
    setActiveIndicators(guestIndicators);
    indicatorSettingsSnapshotRef.current = null;
    setSettingsTarget(null);
    setMoreTarget(null);
    setOpenMenu(null);
    setIndicatorEditorOpen(false);
  };

  useEffect(() => {
    const updateAuthUser = (user: User | null) => {
      const nextIdentity = user?.id ?? null;
      const previousIdentity = authHistoryIdentityRef.current;
      authHistoryIdentityRef.current = nextIdentity;
      if (previousIdentity !== undefined && previousIdentity !== nextIdentity) {
        clearChartHistoryRef.current();
      }
      if (user === null) {
        resetIndicatorAccessForGuest();
        // The Financials view is account-only.
        closeFinancialsView();
      }
      setAuthUser(user);
    };

    if (!supabase) {
      updateAuthUser(null);
      setAuthResolved(true);
      return;
    }

    let isActive = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (isActive) {
        authSessionRef.current = data.session;
        updateAuthUser(data.session?.user ?? null);
        setAuthResolved(true);
        trackAuthSessionEvent(data.session, 'session_seen');
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      const previousUserId = authSessionRef.current?.user.id;
      authSessionRef.current = session;
      updateAuthUser(session?.user ?? null);
      setAuthResolved(true);
      if (session?.user) {
        const trackingEvent =
          event === 'SIGNED_IN'
            ? pendingAuthTrackingEventRef.current ?? 'sign_in'
            : event === 'TOKEN_REFRESHED'
              ? 'token_refreshed'
              : event === 'INITIAL_SESSION'
                ? 'session_seen'
                : null;

        if (trackingEvent) {
          trackAuthSessionEvent(session, trackingEvent);
        }

        if (event === 'SIGNED_IN') {
          if (previousUserId !== session.user.id) setAccountMenuOpen(false);
          pendingAuthTrackingEventRef.current = null;
        }

        setAuthMode(null);
        setAuthActionLabel('');
      } else if (event === 'SIGNED_OUT') {
        authSessionRef.current = null;
      }
    });

    return () => {
      isActive = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  // Browser-local workspace chrome is deliberately separate from saved chart layouts.
  // Hydrate after mount so the server and first client render share the same store state.
  useEffect(() => {
    const stored = readWorkspaceUiState();
    if (stored === null) return;

    widgetbarPageRef.current = stored.widgetbarPage;
    storeSetWidgetbarPage(stored.widgetbarPage);
  }, [storeSetWidgetbarPage]);

  // Bring the workspace back inside the free tier for a signed-out visitor: a
  // saved layout can restore a non-daily interval and account-added indicators
  // from localStorage, and the widget bar opens on the watchlist by default.
  // Waits for `authResolved` so a signed-in reload is never clobbered during the
  // pre-session tick. Everything here is view-only — none of it is persisted, so
  // signing back in restores the saved layout untouched.
  useEffect(() => {
    if (!authResolved || isAuthenticated) return;

    setChartPanes((current) =>
      current.some((pane) => pane.timeframe !== GUEST_TIMEFRAME)
        ? current.map((pane) =>
            pane.timeframe === GUEST_TIMEFRAME
              ? pane
              : { ...pane, timeframe: GUEST_TIMEFRAME, loading: true, error: null }
          )
        : current
    );
    const guestIndicators = createGuestActiveIndicators();
    clearChartHistoryRef.current();
    activeIndicatorsRef.current = guestIndicators;
    setActiveIndicators(guestIndicators);
    widgetbarPageRef.current = null;
    storeSetWidgetbarPage(null);
  }, [authResolved, isAuthenticated, storeSetWidgetbarPage]);

  useEffect(() => {
    try {
      const rawRecentSymbols = window.localStorage.getItem(RECENT_SYMBOLS_STORAGE_KEY);
      if (rawRecentSymbols) setRecentSymbols(sanitizeRecentSymbols(JSON.parse(rawRecentSymbols)));
    } catch {
      // ignore storage failures and corrupt entries; the list starts empty
    }
  }, []);

  useEffect(() => {
    if (headerPanel !== 'symbolSearch') return;

    window.requestAnimationFrame(() => {
      symbolSearchInputRef.current?.focus();
      symbolSearchInputRef.current?.select();
    });
  }, [headerPanel]);

  useEffect(() => {
    try {
      const rawFavorites = window.localStorage.getItem(CURSOR_FAVORITES_STORAGE_KEY);
      if (rawFavorites) {
        const parsedFavorites = JSON.parse(rawFavorites) as Partial<Record<CursorToolId, boolean>>;
        if (parsedFavorites && typeof parsedFavorites === 'object' && !Array.isArray(parsedFavorites)) {
          setFavoriteCursorTools(
            Object.fromEntries(
              Object.entries(parsedFavorites).filter(
                ([key, value]) => key in CURSOR_TOOL_LABELS && value === true
              )
            ) as Partial<Record<CursorToolId, boolean>>
          );
        }
      }

      const rawValuesTooltip = window.localStorage.getItem(VALUES_TOOLTIP_LONG_PRESS_STORAGE_KEY);
      if (rawValuesTooltip !== null) {
        setValuesTooltipOnLongPress(rawValuesTooltip === 'true');
      }

      const rawDrawingMagnetMode = window.localStorage.getItem(DRAWING_MAGNET_MODE_STORAGE_KEY);
      if (isDrawingMagnetMode(rawDrawingMagnetMode)) {
        setDrawingMagnetMode(rawDrawingMagnetMode);
      }

      const rawIndicatorFavorites = window.localStorage.getItem(INDICATOR_FAVORITES_STORAGE_KEY);
      if (rawIndicatorFavorites) {
        const parsedIndicatorFavorites = JSON.parse(rawIndicatorFavorites) as string[];
        if (Array.isArray(parsedIndicatorFavorites)) {
          setFavoriteIndicatorIds(
            parsedIndicatorFavorites.filter(
              (id) => typeof id === 'string' && INDICATOR_DEFINITIONS.some((definition) => definition.id === id)
            )
          );
        }
      }

      const rawWatchlistDisplaySettings = window.localStorage.getItem(WATCHLIST_DISPLAY_SETTINGS_STORAGE_KEY);
      if (rawWatchlistDisplaySettings) {
        setWatchlistDisplaySettings(sanitizeWatchlistDisplaySettings(JSON.parse(rawWatchlistDisplaySettings)));
      }

      // Catalog rows for hand-added symbols. They go in *behind* the bundled catalog
      // so a curated seed row always wins over a cached copy of itself.
      const rawWatchlistSymbolMeta = window.localStorage.getItem(WATCHLIST_SYMBOL_META_STORAGE_KEY);
      if (rawWatchlistSymbolMeta) {
        const parsedSymbolMeta = sanitizeWatchlistSymbolMeta(JSON.parse(rawWatchlistSymbolMeta));
        watchlistSymbolMetaRef.current = parsedSymbolMeta;
        if (parsedSymbolMeta.length > 0) {
          setSymbolSearchOptions((current) => {
            const known = new Set(current.map((option) => option.symbol));
            const missing = parsedSymbolMeta.filter((option) => !known.has(option.symbol));
            return missing.length > 0 ? [...current, ...missing] : current;
          });
        }
      }
    } catch {
      setFavoriteCursorTools({});
    }
  }, []);

  useEffect(() => {
    let nextDrawings: ChartDrawing[] = [];

    try {
      const rawDeletions = window.localStorage.getItem(DRAWING_DELETIONS_STORAGE_KEY);
      let rawDrawings = window.localStorage.getItem(CHART_DRAWINGS_STORAGE_KEY);
      let rawLayouts: string | null = null;
      if (rawDrawings === null) {
        rawLayouts = window.localStorage.getItem(CHART_LAYOUT_STORAGE_KEY);
        // Another tab may have made the list by now; then there is nothing left to import.
        rawDrawings = window.localStorage.getItem(CHART_DRAWINGS_STORAGE_KEY);
      }
      const journaledIds = parseDrawingDeletions(rawDeletions);
      const deletedIds = new Set(journaledIds);
      drawingDeletionsValueRef.current = rawDeletions;
      const { metadata } = readDrawingMetadata();
      const identity = { deletedIds, contentIds: drawingContentIdsRef.current };
      const readDrawings =
        rawDrawings !== null
          ? sanitizeSavedDrawings(
              JSON.parse(rawDrawings),
              MAX_DRAWING_STORAGE_PANE_COUNT,
              identity,
            )
          : rawLayouts !== null
            ? extractLegacyLayoutDrawings(JSON.parse(rawLayouts), identity)
            : [];
      nextDrawings = fillDrawingMetadata(readDrawings, metadata).filter(
        (drawing) => !deletedIds.has(drawing.id),
      );
      // An earlier version's marker holds only while the drawing keeps its place in the list, so
      // the next save adds a lasting one to the journal, again and again until it succeeds.
      pendingDeletedDrawingIdsRef.current = new Set(
        [...deletedIds].filter((id) => !journaledIds.has(id)),
      );
      saveDrawingContentIds(metadata);
      drawingsStorageSnapshotRef.current = nextDrawings;
      drawingsStorageValueRef.current = rawDrawings;
      isDrawingImportPendingRef.current = rawDrawings === null && nextDrawings.length > 0;
      if (isDrawingImportPendingRef.current) {
        drawingsRef.current = nextDrawings;
        persistDrawingsToStorage(nextDrawings);
        // The save may have merged a list that another tab has made in the meantime.
        nextDrawings = drawingsRef.current;
      }
    } catch {
      nextDrawings = [];
    }

    drawingsRef.current = nextDrawings;
    setDrawings(nextDrawings);
    drawingsStorageLoadedRef.current = true;
  }, []);

  useEffect(() => {
    if (!drawingsStorageLoadedRef.current) return;

    const handle = window.setTimeout(() => {
      persistDrawingsToStorage(drawingsRef.current);
    }, 250);

    return () => window.clearTimeout(handle);
  }, [drawings]);

  useEffect(() => {
    const flushDrawings = () => {
      if (drawingsStorageLoadedRef.current) {
        persistDrawingsToStorage(drawingsRef.current);
      }
    };

    const handleDrawingStorage = (event: StorageEvent) => {
      if (
        drawingsStorageLoadedRef.current &&
        event.storageArea === window.localStorage &&
        (event.key === CHART_DRAWINGS_STORAGE_KEY ||
          event.key === DRAWING_DELETIONS_STORAGE_KEY ||
          event.key === null)
      ) {
        // Suspended tabs can receive queued events after a newer value was saved.
        syncDrawingStorage(drawingsRef.current, false);
      }
      if (
        drawingsStorageLoadedRef.current &&
        event.storageArea === window.localStorage &&
        event.key === DRAWING_METADATA_STORAGE_KEY
      ) {
        applyDrawingMetadata(readDrawingMetadata().metadata);
      }
    };
    window.addEventListener('storage', handleDrawingStorage);

    window.addEventListener('pagehide', flushDrawings);
    return () => {
      window.removeEventListener('storage', handleDrawingStorage);
      window.removeEventListener('pagehide', flushDrawings);
    };
  }, []);

  const toggleIndicatorFavorite = (definitionId: string) => {
    if (!hasAuthenticatedSession()) return;

    setFavoriteIndicatorIds((current) => {
      const next = current.includes(definitionId)
        ? current.filter((id) => id !== definitionId)
        : [...current, definitionId];
      try {
        window.localStorage.setItem(INDICATOR_FAVORITES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  };

  const toggleCursorToolFavorite = (tool: CursorToolId) => {
    setFavoriteCursorTools((current) => {
      const next = { ...current, [tool]: current[tool] !== true };
      try {
        window.localStorage.setItem(CURSOR_FAVORITES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  };

  const toggleValuesTooltipOnLongPress = () => {
    setValuesTooltipOnLongPress((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(VALUES_TOOLTIP_LONG_PRESS_STORAGE_KEY, String(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  };

  const refreshSharedProScriptIndicators = useCallback(async () => {
    const requestId = sharedIndicatorRequestIdRef.current + 1;
    sharedIndicatorRequestIdRef.current = requestId;
    setSharedIndicatorCatalogStatus('loading');

    try {
      // The bearer is optional here: it only decides which rows come back marked
      // `mine`, which is what puts an edit control on the reader's own studies.
      const indicators = await fetchSharedProScriptIndicators(
        fetch,
        authSessionRef.current?.access_token ?? null,
      );
      if (sharedIndicatorRequestIdRef.current !== requestId) return;
      setSavedProScriptIndicators(indicators);
      setSharedIndicatorCatalogStatus('ready');
    } catch {
      if (sharedIndicatorRequestIdRef.current !== requestId) return;
      setSharedIndicatorCatalogStatus('error');
    }
  }, []);

  useEffect(() => {
    // Re-read on a sign-in or sign-out as well as on mount: the catalog is the same
    // either way, but which rows are the reader's own is not.
    void refreshSharedProScriptIndicators();
    return () => {
      sharedIndicatorRequestIdRef.current += 1;
    };
  }, [authUser?.id, refreshSharedProScriptIndicators]);

  useEffect(() => {
    try {
      const rawTemplates = window.localStorage.getItem(INDICATOR_TEMPLATE_STORAGE_KEY);
      if (!rawTemplates) return;

      const parsedTemplates = JSON.parse(rawTemplates) as IndicatorTemplate[];
      if (!Array.isArray(parsedTemplates)) return;

      const validTemplates = parsedTemplates.filter(
        (template) =>
          typeof template.id === 'string' &&
          typeof template.name === 'string' &&
          Array.isArray(template.indicators)
      );
      const migrationNeeded = validTemplates.some((template) =>
        hasPendingIndicatorSettingsMigration(template.indicators)
      );
      const migratedTemplates = validTemplates.map(copyIndicatorTemplateWithMigrations);
      if (migrationNeeded) {
        window.localStorage.setItem(
          INDICATOR_TEMPLATE_STORAGE_KEY,
          JSON.stringify(migratedTemplates)
        );
      }
      setIndicatorTemplates(migratedTemplates);
    } catch {
      setIndicatorTemplates([]);
    }
  }, []);

  /**
   * Put the reader's own symbol, interval, theme and chart style on screen before
   * the browser paints for the first time.
   *
   * The restore below waits on `authResolved`, which is a Supabase `getSession()`
   * round trip, and until it lands the workspace renders its factory defaults.
   * The 2026-09-01 recording caught the whole of that state at 12.55 s: the URL
   * said `STOCK:STRL` while the header said BTCUSDT / Binance, the plot was
   * white, and the indicator count read 1 instead of 8.
   *
   * A layout effect is what makes this invisible rather than merely fast: it runs
   * after hydration commits and before the first paint, so the default markup is
   * never rasterised. Hydration itself still matches the server exactly.
   *
   * This is presentation only. Indicators and every other entitlement still wait
   * for the session, and if auth then resolves to a signed-out visitor the guest
   * projection above corrects the interval.
   */
  useBrowserLayoutEffect(() => {
    // The device copy is written on every change; the layout projection only carries what
    // the last *saved* layout held, which for a guest is never the current choice. So the
    // device copy wins, and a restored account layout overrides both later on.
    const storedTimezone = readStoredChartTimezone();
    const presentation = readStoredChartPresentation();
    const firstPaintTimezone = storedTimezone ?? presentation?.timezone ?? null;
    if (firstPaintTimezone) {
      chartTimezoneRef.current = firstPaintTimezone;
      setChartTimezone(firstPaintTimezone);
    }
    if (!presentation) return;

    if (presentation.theme) setTheme(presentation.theme);
    if (presentation.chartStyle) setChartStyle(presentation.chartStyle);
    setChartPanes((current) =>
      current.map((pane, index) => {
        // A deep link outranks storage, and applying it here means a `?symbol=`
        // visitor gets their first paint on the right symbol too.
        const stored = presentation.panes[index] ?? presentation.panes[0]!;
        const symbol = index === 0 ? requestedChartSymbol ?? stored.symbol : stored.symbol;
        const tradingHours: TradingHours = stored.tradingHours ?? 'regular';
        if (
          symbol === pane.symbol &&
          stored.timeframe === pane.timeframe &&
          tradingHours === pane.tradingHours
        ) {
          return pane;
        }
        // The load guards compare the session, so a read already started for the other session
        // cannot land on this pane.
        return { ...pane, symbol, timeframe: stored.timeframe, tradingHours };
      }),
    );
    // Mount only: later layout changes belong to the restore and the layout menu.
  }, []);

  // Keep the URL honest about what is on screen. Every symbol change — search, watchlist,
  // layout restore, undo — lands in a pane, so mirroring the charted symbol here covers all
  // of them with one writer. `replaceState` keeps the chart out of the back stack, and no
  // Next.js navigation is triggered, so nothing re-renders off the back of it.
  const deepLinkSymbolConsumedRef = useRef(requestedChartSymbol === null);
  useEffect(() => {
    // Until the deep link is actually charted, the URL is ahead of the app, not behind it:
    // writing here would replace it with the default the restores start from.
    if (!deepLinkSymbolConsumedRef.current) {
      if (activeSymbol !== requestedChartSymbol) return;
      deepLinkSymbolConsumedRef.current = true;
    }

    const url = new URL(window.location.href);
    // A symbol that cannot round trip (an expression) drops the param instead of leaving
    // the previous symbol behind: no claim beats a false one.
    const deepLinkable = asDeepLinkableSymbol(activeSymbol);
    if (url.searchParams.get('symbol') === deepLinkable) return;

    if (deepLinkable) url.searchParams.set('symbol', deepLinkable);
    else url.searchParams.delete('symbol');
    window.history.replaceState(window.history.state, '', url);
  }, [activeSymbol, requestedChartSymbol]);

  const getEstimatedChartWidth = (paneIndex = activePaneIndex) => {
    const canvasWidth = canvasRefs.current[paneIndex]?.getBoundingClientRect().width ?? 0;
    const measuredWidth = chartBoundsRefs.current[paneIndex]?.chartArea.width ?? 0;

    if (measuredWidth > 0) return measuredWidth;
    if (canvasWidth > 0) {
      // chartArea.width is the canvas minus the price axis and the left gutter. Before the
      // first paint the axis labels are unknown, so assume the axis at its floor.
      const compactChart = canvasWidth < 520;
      return Math.max(160, canvasWidth - getChartLeftPlotGutter(compactChart) - PRICE_AXIS_MIN_WIDTH);
    }
    return DEFAULT_CHART_PANE_WIDTH_PX;
  };

  /** The widest default view the pan/zoom clamps can reproduce, so the first drag never snaps. */
  const getDefaultViewClampBars = (chartWidth: number, candleCount: number) =>
    Math.min(getMaxVisibleBarsForWidth(chartWidth), candleCount + getFutureBarCapacity(candleCount));

  /**
   * TradingView parity: bar spacing is pinned and the candle count floats with the pane,
   * rather than the count being fixed and the spacing refitted. Measured in
   * `research/tv-candle-load-report.md`.
   */
  const createResetViewRange = (candleCount: number, paneIndex = activePaneIndex): ViewRange => {
    const chartWidth = getEstimatedChartWidth(paneIndex);
    const viewRange = planDefaultViewRange(
      chartWidth,
      candleCount,
      getDefaultViewClampBars(chartWidth, candleCount),
    );

    defaultViewRangeRefs.current[paneIndex] = { viewRange, chartWidth };

    return viewRange;
  };

  /**
   * The state a pane commits when its symbol or timeframe changes.
   *
   * It commits empty and shows the loading skeleton until the load effect's response
   * lands. It used to paint the snapshot cache's copy of the series first, but that copy
   * held only closed bars, so during a session its newest bar was always an earlier one:
   * the pane showed that close as the price, then jumped to the current bar.
   */
  const openPaneSeries = (
    pane: ChartPaneState,
    next: { symbol?: string; timeframe?: string },
  ): ChartPaneState => ({
    ...pane,
    symbol: next.symbol ?? pane.symbol,
    timeframe: next.timeframe ?? pane.timeframe,
    candles: [],
    candlesConfirmed: false,
    confirmedThrough: null,
    loading: true,
    error: null,
    mousePos: null,
    lockedPriceToBarRatio: null,
    manualPriceRange: null,
  });

  const updatePaneState = (paneIndex: number, updater: (pane: ChartPaneState) => ChartPaneState) => {
    setChartPanes((current) => current.map((pane, index) => (index === paneIndex ? updater(pane) : pane)));
  };

  const getPaneHoverState = (paneIndex: number) =>
    paneHoverStatesRef.current[paneIndex] ?? createPaneHoverState();

  const requestLegendRender = () => {
    if (legendRenderFrameRef.current !== undefined) return;

    legendRenderFrameRef.current = window.requestAnimationFrame(() => {
      legendRenderFrameRef.current = undefined;
      setLegendRenderVersion((current) => current + 1);
    });
  };

  const resetPaneHoverState = (paneIndex: number) => {
    const current = getPaneHoverState(paneIndex);
    paneHoverStatesRef.current[paneIndex] = createPaneHoverState();
    const canvas = canvasRefs.current[paneIndex];
    if (canvas) delete canvas.dataset.crosshairIndex;

    if (current.mousePos || current.pointerArea !== 'outside') {
      // Clearing the crosshair is a repaint even when no React state moves.
      markChartDirty();
      requestLegendRender();
    }
  };

  const resetPaneHoverStates = (shouldReset: (pane: ChartPaneState, index: number) => boolean) => {
    livePaneStatesRef.current.forEach((pane, index) => {
      if (shouldReset(pane, index)) {
        resetPaneHoverState(index);
      }
    });
  };

  const getCurrentHoverMousePosition = (paneIndex: number): MousePosition | null => {
    const activeDragState = dragStateRef.current;
    const pane = paneStatesRef.current[paneIndex];

    if (
      (activeDragState.mode === 'chart-pan' && activeDragState.paneIndex === paneIndex) ||
      pane?.dragMode === 'chart-pan'
    ) {
      return null;
    }

    const hoverState = getPaneHoverState(paneIndex);
    if (hoverState.pointerX === null || hoverState.pointerY === null) {
      return hoverState.mousePos;
    }

    const snappedCrosshair = getSnappedCrosshairPosition(paneIndex, hoverState.pointerX);
    const currentPriceRange = getCurrentPriceRange(paneIndex);

    return {
      x: snappedCrosshair.x,
      y: hoverState.pointerY,
      dataY: currentPriceRange ? getPriceAtY(paneIndex, hoverState.pointerY, currentPriceRange) : 0,
      logicalIndex: snappedCrosshair.logicalIndex,
    };
  };

  const getHoverLegendIndex = (paneIndex: number, pane: ChartPaneState, mousePos: MousePosition | null) => {
    if (!mousePos || pane.candles.length === 0) return null;

    const { chartArea, crosshairAreas } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const paneAreas = crosshairAreas.length > 0 ? crosshairAreas : [chartArea];
    const mouseInsideCrosshairArea =
      mousePos.x >= chartArea.left &&
      mousePos.x <= chartArea.left + chartArea.width &&
      paneAreas.some(
        (area) =>
          mousePos.y >= area.top &&
          mousePos.y <= area.top + area.height
      );

    return mouseInsideCrosshairArea
      ? Math.floor(clamp(mousePos.logicalIndex, 0, pane.candles.length - 1))
      : null;
  };

  const getCursorToolCanvasCursor = () =>
    CURSOR_TOOL_CANVAS_CURSORS[cursorTool];

  const getCanvasCursorForState = (
    dragMode: ChartDragMode,
    pointerArea: ChartPointerArea,
    drawingHoverTarget: DrawingHoverTarget = null
  ) => {
    const eraserActive = cursorTool === 'eraser';

    return dragMode === 'price-scale'
      ? 'ns-resize'
      : dragMode === 'chart-pan'
        ? 'grabbing'
        : drawingHoverTarget && eraserActive
          ? getCursorToolCanvasCursor()
        : drawingHoverTarget === 'body'
          ? 'grab'
          : drawingHoverTarget === 'channel-upper-mid' || drawingHoverTarget === 'channel-base-mid'
            ? 'ns-resize'
          : drawingHoverTarget
            ? 'pointer'
        : pointerArea === 'price-scale'
          ? 'ns-resize'
          : pointerArea === 'time-scale'
            ? 'ew-resize'
            : getCursorToolCanvasCursor();
  };

  const resetView = (paneIndex = activePaneIndex) => {
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      lockedPriceToBarRatio: null,
      manualPriceRange: null,
      viewRange: createResetViewRange(pane.candles.length, paneIndex),
    }));
  };

  // ---------- bar replay ----------

  /** Intervals a chart bar can be replayed in: its own, then every shorter one that divides it. */
  const getReplayIntervalOptions = (timeframe: string) => {
    const chartIntervalMs = timeframeToMilliseconds(timeframe);

    return TIMEFRAME_OPTIONS.map((option) => option.value)
      .filter((value) => {
        const intervalMs = timeframeToMilliseconds(value);
        if (intervalMs > chartIntervalMs) return false;
        if (intervalMs === chartIntervalMs) return true;
        // Only exact divisors: a partial sub-bar cannot close the chart bar cleanly.
        return chartIntervalMs % intervalMs === 0;
      })
      .sort((left, right) => timeframeToMilliseconds(right) - timeframeToMilliseconds(left));
  };

  const getReplayUpdateIntervalLabel = (timeframe: string) =>
    replay?.updateInterval ?? formatTimeframeLabel(timeframe);

  /**
   * Scroll and refit so the replay bar sits where the newest bar normally would. The
   * reference does this on every start-point change, which is what makes "random bar"
   * feel like a jump rather than a silent truncation.
   */
  const focusReplayCursor = (cursorTime: number) => {
    setChartPanes((current) =>
      current.map((pane, paneIndex) => {
        if (pane.candles.length === 0) return pane;

        const cursor = findReplayCursorIndex(pane.candles, cursorTime);
        if (cursor < 0) return pane;

        const replayCandleCount = cursor + 1;
        const defaultReplayRange = createResetViewRange(replayCandleCount, paneIndex);
        // Keep the trader's zoom, but never wider than the cursor's own default fit —
        // the full live-series range would otherwise leave a screen of dead space to its left.
        const candlesPerView = Math.min(
          pane.viewRange.candlesPerView,
          defaultReplayRange.candlesPerView
        );
        const viewRange = positionLatestCandleInView(
          normalizeViewRange(0, candlesPerView, pane.candles.length),
          replayCandleCount
        );

        return {
          ...pane,
          lockedPriceToBarRatio: null,
          manualPriceRange: null,
          viewRange,
        };
      })
    );
  };

  const setReplayCursor = (cursorTime: number) => {
    setReplay((current) => {
      const base = current ?? createReplayState();
      const subStepCount = getReplaySubStepCount(
        timeframeToMilliseconds(paneStatesRef.current[activePaneIndexRef.current]?.timeframe ?? '1d'),
        base.updateInterval ? timeframeToMilliseconds(base.updateInterval) : null
      );

      return {
        ...base,
        cursorTime,
        // A freshly picked bar is shown complete — stepping forward is what starts
        // revealing the next one.
        subStep: Math.max(0, subStepCount - 1),
        picking: false,
        playing: false,
      };
    });
    focusReplayCursor(cursorTime);
  };

  /** Newest bar every pane can currently show, so replay never starts past a pane's data. */
  const getReplayCandleSource = () =>
    livePaneStatesRef.current[activePaneIndexRef.current] ?? livePaneStatesRef.current[0] ?? null;

  const startReplayAtFirstAvailableDate = () => {
    const pane = getReplayCandleSource();
    if (!pane?.candles.length) return;
    setReplayCursor(pane.candles[0]!.time);
  };

  const startReplayAtRandomBar = () => {
    const pane = getReplayCandleSource();
    if (!pane?.candles.length) return;

    // Keep the pick clear of both ends: a start point with no history behind it or no
    // bars ahead of it has nothing to replay.
    const lowest = Math.min(20, pane.candles.length - 1);
    const highest = Math.max(lowest, pane.candles.length - 2);
    const index = lowest + Math.floor(Math.random() * Math.max(1, highest - lowest + 1));
    setReplayCursor(pane.candles[Math.min(index, pane.candles.length - 1)]!.time);
  };

  const startReplayAtDate = (timestamp: number) => {
    const pane = getReplayCandleSource();
    if (!pane?.candles.length) return;

    const cursor = findReplayCursorIndex(pane.candles, timestamp);
    setReplayCursor(pane.candles[Math.max(0, cursor)]!.time);
  };

  const setReplayStartPointMode = (mode: ReplayStartPointMode) => {
    setReplayMenu(null);
    setReplay((current) => ({ ...(current ?? createReplayState()), startPointMode: mode, playing: false }));

    if (mode === 'first') {
      startReplayAtFirstAvailableDate();
      return;
    }
    if (mode === 'random') {
      startReplayAtRandomBar();
      return;
    }
    if (mode === 'date') {
      const pane = getReplayCandleSource();
      const seed = pane?.candles[pane.candles.length - 1]?.time ?? Date.now();
      const seedDate = new Date(seed);
      setReplayDateDraft({
        date: formatReplayDateInput(seed),
        time: '00:00',
        month: Date.UTC(seedDate.getUTCFullYear(), seedDate.getUTCMonth(), 1),
      });
      return;
    }

    // 'bar' — arm the chart so the next click on the plot picks the start point.
    setReplay((current) => ({ ...(current ?? createReplayState()), startPointMode: 'bar', picking: true }));
  };

  /** Re-arm the current mode without opening the picker — what the label button does. */
  const rearmReplayStartPoint = () => {
    const mode = replayRef.current?.startPointMode ?? 'bar';
    setReplayStartPointMode(mode);
  };

  const stepReplayForward = () => {
    const current = replayRef.current;
    const pane = getReplayCandleSource();
    if (!current || current.cursorTime === null || !pane?.candles.length) return;
    const currentCursorTime = current.cursorTime;

    const subStepCount = getReplaySubStepCount(
      timeframeToMilliseconds(pane.timeframe),
      current.updateInterval ? timeframeToMilliseconds(current.updateInterval) : null
    );
    const next = advanceReplay(pane.candles, current, subStepCount);
    if (!next) return;

    if (next.atLiveEdge && next.cursorTime === current.cursorTime && next.subStep === current.subStep) {
      // Nothing left to reveal — stop rather than spin the timer against the live edge.
      setReplay((state) => (state ? { ...state, playing: false } : state));
      return;
    }

    setReplay((state) =>
      state ? { ...state, cursorTime: next.cursorTime, subStep: next.subStep } : state
    );

    // Keep the newest revealed bar in frame, exactly as the live feed would.
    if (next.cursorTime !== current.cursorTime) {
      setChartPanes((panes) =>
        panes.map((candidate) => {
          const cursor = findReplayCursorIndex(candidate.candles, next.cursorTime);
          const previousCursor = findReplayCursorIndex(candidate.candles, currentCursorTime);
          const range = candidate.viewRange;
          const wasFollowingReplayCursor =
            previousCursor >= 0 && isLatestCandleVisible(range, previousCursor + 1);
          // Preserve the cursor's default right margin while pinned. After a trader scrolls
          // away to study something, resume following only as the cursor reaches the edge.
          if (!wasFollowingReplayCursor && cursor < range.endIndex - 1) return candidate;

          const indexDelta = wasFollowingReplayCursor ? cursor - previousCursor : 1;

          return {
            ...candidate,
            viewRange: {
              ...range,
              startIndex: range.startIndex + indexDelta,
              endIndex: range.endIndex + indexDelta,
            },
          };
        })
      );
    }
  };

  const toggleReplayPlaying = () => {
    setReplay((current) => {
      if (!current || current.cursorTime === null) return current;
      return { ...current, playing: !current.playing };
    });
  };

  const setReplaySpeed = (speedMs: number) => {
    setReplayMenu(null);
    setReplay((current) => (current ? { ...current, speedMs } : current));
  };

  const setReplayUpdateInterval = (paneTimeframe: string, interval: string) => {
    setReplayMenu(null);
    setReplay((current) => {
      if (!current) return current;

      const updateInterval = interval === paneTimeframe ? null : interval;
      const subStepCount = getReplaySubStepCount(
        timeframeToMilliseconds(paneTimeframe),
        updateInterval ? timeframeToMilliseconds(updateInterval) : null
      );

      // Changing granularity mid-bar leaves the current bar complete; the finer steps
      // start with the next one.
      return { ...current, updateInterval, subStep: Math.max(0, subStepCount - 1), playing: false };
    });
  };

  const persistSavedReplay = (state: ReplayState | null) => {
    const pane = getReplayCandleSource();
    if (!state || state.cursorTime === null || !pane) {
      window.localStorage.removeItem(REPLAY_STORAGE_KEY);
      return;
    }

    const saved: SavedReplay = {
      symbol: pane.symbol,
      timeframe: pane.timeframe,
      ...(getEffectiveTradingHours(pane) === 'extended' ? { tradingHours: 'extended' as const } : {}),
      cursorTime: state.cursorTime,
      subStep: state.subStep,
      speedMs: state.speedMs,
      updateInterval: state.updateInterval,
      savedAt: Date.now(),
    };
    window.localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(saved));
  };

  const readSavedReplay = (): SavedReplay | null => {
    try {
      const raw = window.localStorage.getItem(REPLAY_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isSavedReplay(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const openReplay = () => {
    if (!requireAuthenticatedAction('replay')) return;
    // Replay owns the series while it is open, so a what-if scenario ends here as Exit ends it.
    // While the start bar is picked, the live bars then sit where Exit puts them.
    if (candleScenarioRef.current) closeCandleScenario();

    setHeaderPanel(null);
    setOpenMenu(null);
    setReplayMenu(null);
    setReplayLeaveOpen(false);

    const pane = getReplayCandleSource();
    const saved = readSavedReplay();

    // Resume only when the saved replay belongs to what is on screen — a cursor from a
    // different symbol, interval or session would land on an unrelated bar.
    if (
      saved &&
      pane &&
      saved.symbol === pane.symbol &&
      saved.timeframe === pane.timeframe &&
      (saved.tradingHours ?? 'regular') === getEffectiveTradingHours(pane)
    ) {
      setReplay({
        ...createReplayState(),
        cursorTime: saved.cursorTime,
        subStep: saved.subStep,
        speedMs: saved.speedMs,
        updateInterval: saved.updateInterval,
        picking: false,
      });
      focusReplayCursor(saved.cursorTime);
      return;
    }

    setReplay(createReplayState());
  };

  const closeReplay = (save: boolean) => {
    if (save) {
      persistSavedReplay(replayRef.current);
    } else {
      window.localStorage.removeItem(REPLAY_STORAGE_KEY);
    }

    setReplay(null);
    setReplayMenu(null);
    setReplayLeaveOpen(false);
    setReplayDateDraft(null);
    setReplaySubBars({});
    replayPendingSubBarsRef.current = new Set();
    // Back to the live edge, the way "Jump to real-time chart" reads.
    setChartPanes((current) =>
      current.map((pane, paneIndex) => ({
        ...pane,
        lockedPriceToBarRatio: null,
        manualPriceRange: null,
        viewRange: createResetViewRange(pane.candles.length, paneIndex),
      }))
    );
  };

  const requestCloseReplay = () => {
    if (replayRef.current?.cursorTime === null) {
      // Nothing has been replayed yet, so there is nothing to lose or to save.
      closeReplay(false);
      return;
    }
    setReplaySaveOnLeave(true);
    setReplayLeaveOpen(true);
  };

  /**
   * Keeps the newest displayed bar where it sits when a what-if scenario changes how many bars
   * the pane draws, the way an arriving live bar is followed. A view scrolled away is left alone.
   */
  const followDisplayedCandleCount = (paneIndex: number, nextCandleCount: number) => {
    const displayedPane = paneStatesRef.current[paneIndex];
    if (!displayedPane) return;
    const { viewRange, candles } = displayedPane;
    if (
      candles.length === nextCandleCount ||
      !isLatestCandleVisible(viewRange, candles.length)
    ) {
      return;
    }

    const futureBars = Math.max(0, viewRange.endIndex - candles.length);
    const startIndex = nextCandleCount + futureBars - viewRange.candlesPerView;
    setChartPanes((current) =>
      current.map((pane, index) =>
        index === paneIndex
          ? {
              ...pane,
              viewRange: {
                ...pane.viewRange,
                startIndex,
                endIndex: startIndex + pane.viewRange.candlesPerView,
              },
            }
          : pane,
      ),
    );
  };

  const startCandleScenario = (paneIndex: number) => {
    const pane = livePaneStatesRef.current[paneIndex];
    if (!pane || replayRef.current) return;
    // One scenario at a time: one running on another pane ends as Exit ends it, so that pane's
    // newest live bar goes where its scenario's newest bar sat.
    if (candleScenarioRef.current) closeCandleScenario();
    setCandleScenario(
      createCandleScenario(
        {
          paneIndex,
          symbol: pane.symbol,
          timeframe: pane.timeframe,
          tradingHours: getEffectiveTradingHours(pane),
        },
        pane.candles,
      ),
    );
  };

  /** Back to the live series, with its newest bar where the scenario's newest bar sat. */
  const closeCandleScenario = () => {
    const scenario = candleScenarioRef.current;
    const livePane = scenario ? livePaneStatesRef.current[scenario.paneIndex] : undefined;
    if (scenario && livePane) followDisplayedCandleCount(scenario.paneIndex, livePane.candles.length);
    setCandleScenario(null);
  };

  const updateCandleScenario = (update: (scenario: CandleScenario) => CandleScenario) => {
    const scenario = candleScenarioRef.current;
    if (!scenario) return;

    const displayedPane = paneStatesRef.current[scenario.paneIndex];
    const barCountChange = update(scenario).bars.length - scenario.bars.length;
    if (displayedPane && barCountChange !== 0) {
      followDisplayedCandleCount(
        scenario.paneIndex,
        displayedPane.candles.length + barCountChange,
      );
    }
    // Applied to the state's own value: a field can change a price and end its edit in one event,
    // before the ref above has seen the first of the two.
    setCandleScenario((current) => (current ? update(current) : current));
  };

  // Playback clock. Each tick is one step, so the speed menu's "N upd per 1 sec" is
  // literally the interval — no frame-rate coupling, and pausing is just clearing it.
  //
  // It holds while the tab is hidden rather than running throttled. Browsers clamp
  // a background interval to about a second, so the fastest speeds would advance
  // the timeline up to twenty times slow and then snap back to rate — silently
  // changing what the trader is watching rather than merely delaying it. Holding
  // keeps `playing` true, so returning to the tab resumes at the chosen speed.
  useEffect(() => {
    if (!replay?.playing || replay.cursorTime === null) return;

    return startVisibilityAwareInterval(
      () => stepReplayForward(),
      Math.max(50, replay.speedMs),
    );
  }, [replay?.playing, replay?.speedMs, replay?.cursorTime, replay?.subStep, replay?.updateInterval]);

  /**
   * Sub-bars for the forming bar, and a prefetch of the one after it so playback does not
   * stall at each bar boundary. Bars already cached or already in flight are skipped, so
   * this settles after two requests per bar regardless of how often it re-runs.
   */
  useEffect(() => {
    const updateInterval = replay?.updateInterval;
    if (!replay || !updateInterval || replay.cursorTime === null) return;

    const pane = livePaneStatesRef.current[activePaneIndexRef.current] ?? livePaneStatesRef.current[0];
    if (!pane?.candles.length) return;

    const chartIntervalMs = timeframeToMilliseconds(pane.timeframe);
    const updateIntervalMs = timeframeToMilliseconds(updateInterval);
    if (updateIntervalMs <= 0 || updateIntervalMs >= chartIntervalMs) return;

    const cursor = findReplayCursorIndex(pane.candles, replay.cursorTime);
    if (cursor < 0) return;

    const controller = new AbortController();
    const wanted = [pane.candles[cursor], pane.candles[cursor + 1]].filter(
      (candle): candle is Candle => candle !== undefined
    );

    wanted.forEach((bar) => {
      const key = getReplaySubBarKey(
        pane.symbol,
        pane.timeframe,
        updateInterval,
        bar.time,
        getEffectiveTradingHours(pane),
      );
      if (replaySubBarsRef.current[key] || replayPendingSubBarsRef.current.has(key)) return;

      replayPendingSubBarsRef.current.add(key);

      const loadSubBars = async () => {
        try {
          const subBars = await fetchMarketCandles(pane.symbol, updateInterval, {
            // `endTime` is inclusive on these feeds, so stop one ms inside the bar.
            endTime: bar.time + chartIntervalMs - 1,
            limit: Math.min(1000, Math.ceil(chartIntervalMs / updateIntervalMs)),
            // An extended bar is built from extended sub-bars; a regular one never is.
            tradingHours: getEffectiveTradingHours(pane),
            signal: controller.signal,
          });
          const withinBar = subBars.filter(
            (candle) => candle.time >= bar.time && candle.time < bar.time + chartIntervalMs
          );
          if (withinBar.length === 0) return;

          setReplaySubBars((current) => ({ ...current, [key]: withinBar }));
        } catch (subBarError) {
          if (subBarError instanceof DOMException && subBarError.name === 'AbortError') return;
          // A feed that cannot serve the finer interval just replays whole bars —
          // buildFormingCandle falls back to the finished candle.
        } finally {
          replayPendingSubBarsRef.current.delete(key);
        }
      };

      void loadSubBars();
    });

    return () => controller.abort();
  }, [replay?.cursorTime, replay?.updateInterval, chartPanes]);

  // Sub-bars are only ever needed around the cursor, so drop the rest rather than let the
  // cache grow for the whole session.
  useEffect(() => {
    if (!replay?.updateInterval || replay.cursorTime === null) return;

    const pane = livePaneStatesRef.current[activePaneIndexRef.current] ?? livePaneStatesRef.current[0];
    if (!pane?.candles.length) return;

    const cursor = findReplayCursorIndex(pane.candles, replay.cursorTime);
    const keep = new Set(
      [pane.candles[cursor], pane.candles[cursor + 1]]
        .filter((candle): candle is Candle => candle !== undefined)
        .map((bar) =>
          getReplaySubBarKey(
            pane.symbol,
            pane.timeframe,
            replay.updateInterval!,
            bar.time,
            getEffectiveTradingHours(pane),
          ),
        )
    );

    setReplaySubBars((current) => {
      const keys = Object.keys(current);
      if (keys.every((key) => keep.has(key))) return current;

      return keys.reduce<Record<string, Candle[]>>((next, key) => {
        if (keep.has(key)) next[key] = current[key]!;
        return next;
      }, {});
    });
  }, [replay?.cursorTime, replay?.updateInterval]);

  const zoomPaneView = (paneIndex: number, factor: number) => {
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => {
      if (pane.candles.length === 0) return pane;

      const visibleBars = Math.max(1, pane.viewRange.endIndex - pane.viewRange.startIndex);
      const maxVisibleBars = Math.min(
        getMaxVisibleBarsForWidth(getEstimatedChartWidth(paneIndex)),
        pane.candles.length + getFutureBarCapacity(pane.candles.length)
      );
      const nextCandlesPerView = Math.round(
        clamp(visibleBars * factor, MIN_VISIBLE_BARS, maxVisibleBars)
      );

      if (nextCandlesPerView === pane.viewRange.candlesPerView) return pane;

      const viewRange = normalizeViewRange(
        pane.viewRange.startIndex + (visibleBars - nextCandlesPerView) / 2,
        nextCandlesPerView,
        pane.candles.length
      );

      return {
        ...pane,
        manualPriceRange: getLockedPriceRangeForView(pane, viewRange),
        viewRange,
      };
    });
  };

  const scrollPaneView = (paneIndex: number, direction: -1 | 1) => {
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => {
      if (pane.candles.length === 0) return pane;

      const visibleBars = Math.max(1, pane.viewRange.endIndex - pane.viewRange.startIndex);
      const step = Math.max(1, Math.round(visibleBars * CHART_NAVIGATION_SCROLL_FRACTION));

      return {
        ...pane,
        viewRange: normalizeViewRange(
          pane.viewRange.startIndex + direction * step,
          visibleBars,
          pane.candles.length
        ),
      };
    });
  };

  const createActiveProScriptIndicator = (script: SharedProScriptIndicator): ActiveIndicator => ({
    ...createActiveIndicator(
      PROSCRIPT_INDICATOR_DEFINITION_ID,
      `${script.id}-${Date.now()}-${activeIndicators.length}`,
      activePaneIndex
    ),
    proScript: {
      scriptId: script.id,
      title: script.title,
      source: script.source,
      pane: script.pane,
    },
  });
  const getIndicatorHistoryLabel = (action: string, indicator: ActiveIndicator) =>
    `${action} ${indicator.proScript?.title ?? getIndicatorDefinition(indicator.definitionId).name}`;

  const addSavedProScriptIndicator = (script: SharedProScriptIndicator) => {
    if (!hasAuthenticatedSession()) return;

    const indicator = createActiveProScriptIndicator(script);
    recordChartHistory(getIndicatorHistoryLabel('add', indicator));
    setAndPersistActiveIndicators((current) => [...current, indicator]);
  };

  const closeIndicatorEditor = () => {
    setIndicatorEditorOpen(false);
    setEditingProScriptIndicator(null);
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('[aria-controls="indicators-menu"]')?.focus();
    });
  };

  const openIndicatorEditor = () => {
    setOpenMenu(null);
    if (!hasAuthenticatedSession()) {
      openAuthPanel('signup', 'publish community indicators');
      return;
    }
    setEditingProScriptIndicator(null);
    setIndicatorEditorOpen(true);
  };

  // Only offered on rows the reader published -- and the route checks ownership
  // again, because a control the browser chose not to draw is not a guard.
  const editProScriptIndicator = (script: SharedProScriptIndicator) => {
    setOpenMenu(null);
    if (!hasAuthenticatedSession()) {
      openAuthPanel('signup', 'publish community indicators');
      return;
    }
    setEditingProScriptIndicator(script);
    setIndicatorEditorOpen(true);
  };

  // The picker closes behind the confirm, exactly as it does behind the editor.
  // The shared dismiss stack hands the outside-pointer to every layer on purpose
  // (lib/useDismissLayer), so a dialog rendered outside the control rack dismisses
  // the menu whatever this handler does -- doing it explicitly keeps the two
  // dialogs behaving alike instead of one of them fighting the grammar.
  const requestProScriptIndicatorDelete = (script: SharedProScriptIndicator) => {
    setOpenMenu(null);
    if (!hasAuthenticatedSession()) {
      openAuthPanel('signup', 'publish community indicators');
      return;
    }
    setDeletingProScriptIndicator(script);
  };

  const confirmProScriptIndicatorDelete = async () => {
    const script = deletingProScriptIndicator;
    if (!script) return;

    const currentSession =
      authSessionRef.current ?? (supabase ? (await supabase.auth.getSession()).data.session : null);
    if (!currentSession?.access_token) {
      throw new Error('Log in again to delete this indicator.');
    }

    await deleteSharedProScriptIndicator(script.id, currentSession.access_token);
    if (!hasAuthenticatedSession()) return;

    setSavedProScriptIndicators((current) =>
      current.filter((candidate) => candidate.id !== script.id),
    );
    // The study is gone from the library, so the author's own charts stop drawing
    // it too. Everyone else keeps the copy their chart already holds -- the server
    // cannot reach those, and the confirm dialog says so.
    setAndPersistActiveIndicators((current) =>
      current.filter((indicator) => indicator.proScript?.scriptId !== script.id),
    );
    recordChartHistory(`remove ${script.title}`);
    setDeletingProScriptIndicator(null);
  };

  const saveProScriptIndicator = async (program: PublishIndicatorRequest) => {
    const currentSession =
      authSessionRef.current ?? (supabase ? (await supabase.auth.getSession()).data.session : null);
    if (!currentSession?.access_token) {
      throw new Error('Log in again to publish this indicator.');
    }

    const editing = editingProScriptIndicator;
    if (editing) {
      const script = await updateSharedProScriptIndicator(
        editing.id,
        program,
        currentSession.access_token,
      );
      if (!hasAuthenticatedSession()) return;

      setSavedProScriptIndicators((current) =>
        current.map((candidate) => (candidate.id === script.id ? script : candidate)),
      );
      setSharedIndicatorCatalogStatus('ready');
      // Every chart instance carries a snapshot of the source it was added with, so
      // an edit that did not reach them would leave the chart drawing the old study
      // under the new name. The pane can move too -- an overlay can become an
      // oscillator -- and the layout reads that back off the snapshot.
      setAndPersistActiveIndicators((current) =>
        current.map((indicator) =>
          indicator.proScript?.scriptId === script.id
            ? {
                ...indicator,
                proScript: {
                  scriptId: script.id,
                  title: script.title,
                  source: script.source,
                  pane: script.pane,
                },
              }
            : indicator,
        ),
      );
      return;
    }

    const script = await publishSharedProScriptIndicator(program, currentSession.access_token);
    if (!hasAuthenticatedSession()) return;

    setSavedProScriptIndicators((current) => [
      script,
      ...current.filter((candidate) => candidate.id !== script.id),
    ]);
    setSharedIndicatorCatalogStatus('ready');
    const indicator = createActiveProScriptIndicator(script);
    recordChartHistory(getIndicatorHistoryLabel('add', indicator));
    setAndPersistActiveIndicators((current) => [...current, indicator]);
  };

  const addIndicator = (definitionId: string) => {
    // Indicators are account-only; this also covers the keyboard and quick-action
    // paths that bypass the dropdown's own gate.
    if (!hasAuthenticatedSession()) {
      openAuthPanel('signup', 'indicators');
      return;
    }

    const definition = getIndicatorDefinition(definitionId);

    if (definition.singleton) {
      const existing = activeIndicators.find(
        (indicator) =>
          indicator.definitionId === definition.id && isIndicatorAssignedToPane(indicator, activePaneIndex)
      );
      if (existing) {
        if (existing.visible) return;
        recordChartHistory(getIndicatorHistoryLabel('show', existing));
        setAndPersistActiveIndicators(
          activeIndicators.map((indicator) =>
            indicator.id === existing.id ? { ...indicator, visible: true } : indicator
          )
        );
        return;
      }
    }

    const indicator = createActiveIndicator(
      definition.id,
      `${Date.now()}-${activeIndicators.length}`,
      activePaneIndex,
    );
    recordChartHistory(getIndicatorHistoryLabel('add', indicator));
    setAndPersistActiveIndicators([...activeIndicators, indicator]);
  };

  const clearDrawingInteractionForSurface = (paneIndex: number, indicatorId?: string) => {
    const matchesSurface = (
      targetPaneIndex: number,
      targetIndicatorId: string | null | undefined
    ) =>
      targetPaneIndex === paneIndex &&
      (indicatorId === undefined || targetIndicatorId === indicatorId);
    const selectedDrawing = drawingsRef.current.find(
      (drawing) => drawing.id === selectedDrawingIdRef.current
    );

    if (
      selectedDrawing &&
      matchesSurface(selectedDrawing.paneIndex, selectedDrawing.indicatorId)
    ) {
      selectedDrawingIdRef.current = null;
      setSelectedDrawingId(null);
      setActiveDrawingToolbarMenu(null);
      setDrawingToolbarStatus('');
      drawingToolbarDragRef.current = null;
    }

    const textEditor = drawingTextEditorRef.current;
    if (textEditor && matchesSurface(textEditor.paneIndex, textEditor.indicatorId)) {
      setDrawingTextEditor(null);
    }

    const drawingDrag = drawingDragRef.current;
    if (
      drawingDrag.mode !== 'none' &&
      matchesSurface(drawingDrag.paneIndex, drawingDrag.indicatorId)
    ) {
      drawingDragRef.current = createDrawingDragState(paneIndex);
    }
  };

  const deleteDrawingsById = (drawingIds: ReadonlySet<string>) => {
    const nextDrawings = drawingsRef.current.filter((drawing) => !drawingIds.has(drawing.id));
    if (nextDrawings.length === drawingsRef.current.length) return;
    drawingsRef.current = nextDrawings;
    setDrawings(nextDrawings);
    persistDrawingsToStorage(nextDrawings);
  };
  /**
   * Removing an indicator removes its pane, and, like TradingView, every drawing that lived on
   * that pane goes with it, unless a copy of this layout still has the pane. Until the account's
   * layouts have been read a copy may exist that this browser does not know, so the drawings are
   * only hidden and the effect below settles them.
   */
  const removeIndicatorDrawings = (indicatorIds: ReadonlySet<string>, paneIndex?: number) => {
    const userId = authUser?.id ?? null;
    if (!userId) return;
    const removed = drawingsRef.current.filter(
      (drawing) =>
        drawing.indicatorId !== undefined &&
        indicatorIds.has(drawing.indicatorId) &&
        (paneIndex === undefined || drawing.paneIndex === paneIndex) &&
        isDrawingInIndicatorScope(drawing, indicatorScopeRef.current),
    );
    if (!layoutPersistence.ready) {
      removed.forEach((drawing) => unresolvedPaneDrawingsRef.current.set(drawing.id, userId));
      return;
    }
    const otherLayouts = savedChartLayouts.filter((layout) => layout.id !== activeSavedLayoutId);
    deleteDrawingsById(
      new Set(
        removed
          .filter(
            (drawing) =>
              !otherLayouts.some((layout) => doesLayoutOwnDrawing(layout, drawing, userId)),
          )
          .map((drawing) => drawing.id),
      ),
    );
  };
  useEffect(() => {
    const userId = authUser?.id ?? null;
    const unresolved = unresolvedPaneDrawingsRef.current;
    if (!layoutPersistence.ready || !userId || unresolved.size === 0) return;

    const orphanIds = new Set<string>();
    for (const drawing of drawingsRef.current) {
      if (unresolved.get(drawing.id) !== userId) continue;
      const onChart =
        isDrawingInIndicatorScope(drawing, indicatorScopeRef.current) &&
        hasDrawingPane(activeIndicatorsRef.current, drawing);
      if (
        !onChart &&
        !savedChartLayouts.some((layout) => doesLayoutOwnDrawing(layout, drawing, userId))
      ) {
        orphanIds.add(drawing.id);
      }
    }
    for (const [drawingId, owner] of unresolved) {
      if (owner === userId) unresolved.delete(drawingId);
    }
    deleteDrawingsById(orphanIds);
    // Runs once per successful account read; later removals see the layouts themselves.
  }, [layoutPersistence.ready, authUser?.id]);

  const removeIndicator = (indicatorId: string) => {
    if (!hasAuthenticatedSession()) return;

    const removedIndicator = activeIndicators.find((indicator) => indicator.id === indicatorId);
    if (!removedIndicator) return;
    recordChartHistory(getIndicatorHistoryLabel('remove', removedIndicator));
    for (let paneIndex = 0; paneIndex < paneCount; paneIndex += 1) {
      if (removedIndicator && isIndicatorAssignedToPane(removedIndicator, paneIndex)) {
        clearDrawingInteractionForSurface(paneIndex, indicatorId);
      }
    }
    setAndPersistActiveIndicators((current) =>
      current.filter((indicator) => indicator.id !== indicatorId)
    );
    setSettingsTarget((current) => (current?.indicatorId === indicatorId ? null : current));
    setMoreTarget((current) => (current?.indicatorId === indicatorId ? null : current));
    setCollapsedPaneRowIdsByPane((current) => {
      let changed = false;
      const next = { ...current };
      for (const [paneKey, rowIds] of Object.entries(current)) {
        if (!rowIds.has(indicatorId)) continue;
        const nextRowIds = new Set(rowIds);
        nextRowIds.delete(indicatorId);
        next[Number(paneKey)] = nextRowIds;
        changed = true;
      }
      return changed ? next : current;
    });
    setMaximizedPaneRowIdByPane((current) => {
      let changed = false;
      const next = { ...current };
      for (const [paneKey, rowId] of Object.entries(current)) {
        if (rowId !== indicatorId) continue;
        delete next[Number(paneKey)];
        changed = true;
      }
      return changed ? next : current;
    });
    if (removedIndicator && getIndicatorPane(removedIndicator) === 'oscillator') {
      setPricePaneRowIndexByPane((current) => {
        let changed = false;
        const next = { ...current };
        for (let paneIndex = 0; paneIndex < paneCount; paneIndex += 1) {
          if (!isIndicatorAssignedToPane(removedIndicator, paneIndex)) continue;
          const indicatorIds = getOscillatorIndicatorIdsForPane(paneIndex);
          const indicatorIndex = indicatorIds.indexOf(indicatorId);
          const priceRowIndex = clamp(
            Math.round(current[paneIndex] ?? 0),
            0,
            indicatorIds.length
          );
          if (indicatorIndex >= 0 && indicatorIndex < priceRowIndex) {
            next[paneIndex] = priceRowIndex - 1;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    }
    setPaneStackCommitToken((current) => current + 1);
    requestLegendRender();
    removeIndicatorDrawings(new Set([indicatorId]));
  };

  const toggleIndicatorVisibility = (indicatorId: string) => {
    if (!hasAuthenticatedSession()) return;

    const target = activeIndicatorsRef.current.find((indicator) => indicator.id === indicatorId);
    if (!target) return;
    recordChartHistory(getIndicatorHistoryLabel(target.visible ? 'hide' : 'show', target));
    setAndPersistActiveIndicators((current) =>
      current.map((indicator) =>
        indicator.id === indicatorId ? { ...indicator, visible: !indicator.visible } : indicator
      )
    );
  };

  const updateIndicatorSettings = (indicatorId: string, settings: IndicatorSettings) => {
    if (!hasAuthenticatedSession()) return;

    setAndPersistActiveIndicators(
      activeIndicators.map((indicator) =>
        indicator.id === indicatorId
          ? { ...indicator, settings: { ...indicator.settings, ...settings } }
          : indicator
      )
    );
  };

  const resetIndicatorSettings = (indicatorId: string) => {
    if (!hasAuthenticatedSession()) return;

    setAndPersistActiveIndicators(
      activeIndicators.map((indicator) =>
        indicator.id === indicatorId ? { ...indicator, settings: {} } : indicator
      )
    );
  };

  const duplicateIndicator = (indicatorId: string) => {
    if (!hasAuthenticatedSession()) return;

    const sourceIndicator = activeIndicators.find((indicator) => indicator.id === indicatorId);
    if (!sourceIndicator) return;

    recordChartHistory(getIndicatorHistoryLabel('duplicate', sourceIndicator));
    setAndPersistActiveIndicators([
      ...activeIndicators,
      {
        ...sourceIndicator,
        id: `${sourceIndicator.definitionId}-${Date.now()}-${activeIndicators.length}`,
      },
    ]);
    setMoreTarget(null);
  };

  const moveIndicator = (indicatorId: string, direction: -1 | 1, visualGroupIds?: string[]) => {
    if (!hasAuthenticatedSession()) return;

    const orderedGroupIds = (
      visualGroupIds && visualGroupIds.length > 0 ? visualGroupIds : activeIndicators.map((indicator) => indicator.id)
    ).filter((id) => activeIndicators.some((indicator) => indicator.id === id));
    const groupIndex = orderedGroupIds.indexOf(indicatorId);
    const targetId = orderedGroupIds[groupIndex + direction];
    if (groupIndex < 0 || !targetId) return;

    const index = activeIndicators.findIndex((indicator) => indicator.id === indicatorId);
    const targetIndex = activeIndicators.findIndex((indicator) => indicator.id === targetId);
    if (index < 0 || targetIndex < 0) return;

    const indicator = activeIndicators[index]!;
    recordChartHistory(getIndicatorHistoryLabel('move', indicator));
    const next = [...activeIndicators];
    [next[index], next[targetIndex]] = [next[targetIndex]!, next[index]!];
    setAndPersistActiveIndicators(next);
    setMoreTarget(null);
  };

  const movePaneRow = (paneIndex: number, rowId: string, direction: -1 | 1) => {
    const orderedRowIds = getPaneStackRowOrder(paneIndex);
    const currentIndex = orderedRowIds.indexOf(rowId);
    const targetId = orderedRowIds[currentIndex + direction];
    if (currentIndex < 0 || !targetId) return;

    if (rowId === PRICE_PANE_STACK_ID || targetId === PRICE_PANE_STACK_ID) {
      const crossedIndicatorId = rowId === PRICE_PANE_STACK_ID ? targetId : rowId;
      const fullIndicatorIds = getOscillatorIndicatorIdsForPane(paneIndex);
      const crossedIndicatorIndex = fullIndicatorIds.indexOf(crossedIndicatorId);
      if (crossedIndicatorIndex < 0) return;
      const nextPriceIndex =
        rowId === PRICE_PANE_STACK_ID
          ? crossedIndicatorIndex + (direction > 0 ? 1 : 0)
          : crossedIndicatorIndex + (direction < 0 ? 1 : 0);
      setPricePaneRowIndexByPane((current) => {
        return {
          ...current,
          [paneIndex]: clamp(nextPriceIndex, 0, fullIndicatorIds.length),
        };
      });
      setPaneStackCommitToken((current) => current + 1);
    } else {
      moveIndicator(
        rowId,
        direction,
        orderedRowIds.filter((id) => id !== PRICE_PANE_STACK_ID)
      );
    }

    requestLegendRender();
  };

  const togglePaneRowCollapsed = (paneIndex: number, rowId: string) => {
    if (rowId === PRICE_PANE_STACK_ID) return;

    const enteringCollapsedState = !getCollapsedPaneRowIds(paneIndex).has(rowId);
    if (enteringCollapsedState) {
      clearDrawingInteractionForSurface(paneIndex, rowId);
    }
    setSettingsTarget(null);
    setMoreTarget(null);
    setCollapsedPaneRowIdsByPane((current) => {
      const next = new Set(current[paneIndex] ?? []);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return { ...current, [paneIndex]: next };
    });
    setMaximizedPaneRowIdByPane((current) =>
      current[paneIndex] === rowId ? { ...current, [paneIndex]: null } : current
    );
    setPaneStackCommitToken((current) => current + 1);
    requestLegendRender();
  };

  const togglePaneRowMaximized = (paneIndex: number, rowId: string) => {
    const enteringMaximizedState = getValidMaximizedPaneRowId(paneIndex) !== rowId;
    if (enteringMaximizedState) {
      clearDrawingInteractionForSurface(paneIndex);
    }
    setSettingsTarget(null);
    setMoreTarget(null);
    setScaleSettingsPaneIndex(null);
    setScaleSettingsSubmenu(null);
    setCollapsedPaneRowIdsByPane((current) => {
      const currentRows = current[paneIndex];
      if (!currentRows?.has(rowId)) return current;
      const nextRows = new Set(currentRows);
      nextRows.delete(rowId);
      return { ...current, [paneIndex]: nextRows };
    });
    setMaximizedPaneRowIdByPane((current) => ({
      ...current,
      [paneIndex]: current[paneIndex] === rowId ? null : rowId,
    }));
    setPaneStackCommitToken((current) => current + 1);
    requestLegendRender();
  };

  const handlePaneRowDoubleClick = (
    paneIndex: number,
    rowId: string,
    event: ReactMouseEvent<HTMLDivElement>
  ) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      !target?.closest('canvas, .chart-pane-collapsed-header') ||
      target.closest('.chart-pane-controls') ||
      activeDrawingTool ||
      railZoomActive ||
      cursorTool === 'eraser' ||
      performance.now() - paneDoubleClickSuppressRef.current < 500
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (
      rowId !== PRICE_PANE_STACK_ID &&
      (event.metaKey || getCollapsedPaneRowIds(paneIndex).has(rowId))
    ) {
      togglePaneRowCollapsed(paneIndex, rowId);
      return;
    }
    if (!event.metaKey) togglePaneRowMaximized(paneIndex, rowId);
  };

  // The workspace-wide sweep is the BASE dismiss layer: it only runs when no
  // popup or dialog is in front of it, so closing a legend menu no longer
  // disarms the active drawing tool or clears the quick-search query.
  useDismissLayer({
    priority: 'base',
    onOutsidePointer: (event) => {
      const target = event.target as Node;
      const targetElement = target instanceof Element ? target : null;

      if (!controlRackRef.current?.contains(target)) {
        setOpenMenu(null);
        setHeaderPanel(null);
      }

      if (!drawingToolsRef.current?.contains(target)) {
        setActiveDrawingMenu(null);
      }

      if (
        !indicatorLegendRef.current?.contains(target) &&
        !targetElement?.closest('.indicator-legend-overlay') &&
        // Portalled to the chart root, so it is no longer inside the legend overlay —
        // without this a pointerdown on one of its items closes the menu before the click.
        !targetElement?.closest('.indicator-more-panel') &&
        !targetElement?.closest('.indicator-settings-dialog') &&
        !targetElement?.closest('.indicator-settings-backdrop')
      ) {
        setSettingsTarget(null);
        setMoreTarget(null);
      }

      if (!selectedDrawingToolbarRef.current?.contains(target)) {
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
      }
    },
    onEscape: () => {
      // Under the Financials view the chart is hidden: Escape must not deselect its drawings.
      if (workspaceViewRef.current === 'financials') return;
      const pendingEscapedDrawing = pendingDrawingRef.current;
      if (
        pendingEscapedDrawing &&
        (pendingEscapedDrawing.tool === 'ghost-feed' ||
          isVariableAnchorShapeDrawingTool(pendingEscapedDrawing.tool)) &&
        pendingEscapedDrawing.anchors.length >= 2
      ) {
        addCompletedDrawing(
          createChartDrawing(
            pendingEscapedDrawing.paneIndex,
            pendingEscapedDrawing.tool,
            getCurrentTimeframeAnchors(
              pendingEscapedDrawing.paneIndex,
              pendingEscapedDrawing.anchors
            ),
            pendingEscapedDrawing.indicatorId
          )
        );
      }
      setOpenMenu(null);
      setHeaderPanel(null);
      setAuthMode(null);
      setQuickSearchQuery('');
      setSnapshotStatus('');
      setAuthActionLabel('');
      closeIndicatorSettingsRef.current(false);
      setMoreTarget(null);
      setActiveDrawingTool(null);
      setActiveDrawingMenu(null);
      setActiveDrawingToolbarMenu(null);
      setDrawingToolbarStatus('');
      setPendingDrawing(null);
      setSelectedDrawingId(null);
      closeDrawingTextEditor();
      setContentToolDialog(null);
      freehandDrawingRef.current = null;
      measureDrawingDragRef.current = null;
      drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
      setWatchlistMenuOpen(false);
      setWatchlistNameDialog(null);
      setWatchlistOpenPickerOpen(false);
    },
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // The Financials view covers the panes: no chart hotkey may act on what it hides (Ctrl+Z
      // would edit invisible drawings, Shift+ArrowRight would step a paused replay).
      if (workspaceViewRef.current === 'financials') return;
      const editableTarget = isEditableKeyboardTarget(event.target);
      const nativeTextUndoTarget = isNativeTextUndoTarget(event.target);

      if (!nativeTextUndoTarget && !event.altKey && (event.ctrlKey || event.metaKey)) {
        const wantsUndo = event.code === 'KeyZ' && !event.shiftKey;
        const wantsRedo = event.code === 'KeyY' || (event.code === 'KeyZ' && event.shiftKey);
        if (wantsUndo || wantsRedo) {
          event.preventDefault();
          if (wantsUndo) undoChartHistory();
          else redoChartHistory();
          return;
        }
      }

      // Replay transport, matching the reference's own shortcuts.
      if (replayRef.current && event.shiftKey && !event.ctrlKey && !event.metaKey && !editableTarget) {
        if (event.code === 'ArrowRight') {
          event.preventDefault();
          stepReplayForward();
          return;
        }
        if (event.code === 'ArrowDown') {
          event.preventDefault();
          toggleReplayPlaying();
          return;
        }
      }

      if (
        event.code === 'KeyW' &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !editableTarget
      ) {
        event.preventDefault();
        setWatchlistMenuOpen(false);
        setWatchlistOpenPickerOpen(true);
        return;
      }

      // TradingView's extended-hours toggle, for the active pane. Registered once: the setter
      // reads the panes through refs.
      if (
        event.code === 'KeyE' &&
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !editableTarget
      ) {
        const paneIndex = activePaneIndexRef.current;
        const pane = livePaneStatesRef.current[paneIndex];
        // Only where the choice means something, as Settings › Session allows it: a crypto or
        // index pane keeps its stored session rather than flipping it unseen.
        if (pane && symbolHasExtendedTradingHours(pane.symbol)) {
          setPaneTradingHours(paneIndex, pane.tradingHours === 'extended' ? 'regular' : 'extended');
        }
        event.preventDefault();
        return;
      }

      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !editableTarget &&
        ['KeyI', 'KeyP', 'KeyL'].includes(event.code)
      ) {
        const paneIndex = activePaneIndexRef.current;
        setActivePaneIndex(paneIndex);
        if (event.code === 'KeyI') {
          updatePaneState(paneIndex, (pane) => ({
            ...pane,
            invertPriceScale: !pane.invertPriceScale,
          }));
        } else {
          const priceScaleMode: PriceScaleMode = event.code === 'KeyP' ? 'percent' : 'logarithmic';
          setRailZoomHistory((history) => history.filter((entry) => entry.paneIndex !== paneIndex));
          setRailZoomActive(false);
          railZoomDragRef.current = null;
          updateRailZoomMarquee(null);
          updatePaneState(paneIndex, (pane) => ({
            ...pane,
            priceScaleMode,
            lockedPriceToBarRatio: null,
            manualPriceRange: null,
          }));
        }
        setScaleSettingsPaneIndex(null);
        setScaleSettingsSubmenu(null);
        event.preventDefault();
        return;
      }

      if (
        event.code === 'KeyF' &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !editableTarget
      ) {
        setOpenMenu(null);
        setHeaderPanel(null);
        setSettingsTarget(null);
        setMoreTarget(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setActiveDrawingMenu(null);
        setPendingDrawing(null);
        freehandDrawingRef.current = null;
        measureDrawingDragRef.current = null;
        drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
        setSelectedDrawingId(null);
        setLastFibTool('fib-retracement');
        setActiveDrawingTool((current) => (current === 'fib-retracement' ? null : 'fib-retracement'));
        event.preventDefault();
        return;
      }

      const drawingShortcutTool = DRAWING_TOOL_SHORTCUTS[event.key.toLowerCase()];
      if (
        drawingShortcutTool &&
        !editableTarget &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        setOpenMenu(null);
        setHeaderPanel(null);
        setSettingsTarget(null);
        setMoreTarget(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setActiveDrawingMenu(null);
        setPendingDrawing(null);
        freehandDrawingRef.current = null;
        measureDrawingDragRef.current = null;
        drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
        setSelectedDrawingId(null);
        if (isFibDrawingTool(drawingShortcutTool)) {
          setLastFibTool(drawingShortcutTool);
        } else if (isPatternDrawingTool(drawingShortcutTool)) {
          setLastPatternTool(drawingShortcutTool);
        } else if (isForecastDrawingTool(drawingShortcutTool)) {
          setLastForecastTool(drawingShortcutTool);
        } else if (isMeasureDrawingTool(drawingShortcutTool)) {
          // Measure is a standalone rail button, so it does not change a menu's remembered tool.
        } else if (isShapeDrawingTool(drawingShortcutTool)) {
          setLastShapeTool(drawingShortcutTool);
        } else if (isTextDrawingTool(drawingShortcutTool)) {
          setLastTextTool(drawingShortcutTool);
        } else {
          setLastDrawingTool(drawingShortcutTool);
        }
        setActiveDrawingTool((current) => (current === drawingShortcutTool ? null : drawingShortcutTool));
        event.preventDefault();
        return;
      }

      if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        selectedDrawingIdRef.current &&
        !editableTarget
      ) {
        const drawingId = selectedDrawingIdRef.current;
        const selectedDrawing = drawingsRef.current.find((drawing) => drawing.id === drawingId);
        if (!selectedDrawing) return;
        if (selectedDrawing?.locked) {
          setDrawingToolbarStatus('Unlock drawing to delete it');
          event.preventDefault();
          return;
        }

        setDrawingsWithHistory(
          (current) => current.filter((drawing) => drawing.id !== drawingId),
          getDrawingHistoryLabel('delete', selectedDrawing)
        );
        setSelectedDrawingId(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setPendingDrawing(null);
        drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
        event.preventDefault();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      requestLegendRender();
      return;
    }

    const observer = new ResizeObserver(() => {
      requestLegendRender();
    });

    canvasRefs.current.slice(0, paneCount).forEach((canvas) => {
      if (canvas) observer.observe(canvas);
    });
    requestLegendRender();

    return () => observer.disconnect();
  }, [paneCount, selectedLayoutId]);

  useEffect(() => {
    // The retired browser candle snapshot cache kept up to 24 series in IndexedDB. Nothing
    // reads it any more, so drop the database rather than leave it on every device.
    try {
      window.indexedDB?.deleteDatabase('procharting-candle-snapshots');
    } catch {
      // Storage can be unavailable (private mode, blocked site data): nothing to remove.
    }
  }, []);

  useEffect(() => {
    // One limit per series, not per pane: panes sharing a symbol and timeframe must agree
    // or the request-pool key splits and each pays its own round-trip. The widest pane's
    // requirement is a superset of the others'.
    const seriesRequestLimits = new Map<string, number>();
    chartPanes.forEach((pane, index) => {
      const key = paneCandleSeriesKey(pane);
      const limit = getInitialCandleLoadBars(getEstimatedChartWidth(index), {
        warmupBars: getIndicatorsWarmupBars(getIndicatorsForPane(index)),
        maxRequestBars: getVenueRequestBarCeiling(getSymbolVenue(pane.symbol)),
      });
      seriesRequestLimits.set(key, Math.max(seriesRequestLimits.get(key) ?? 0, limit));
    });

    const retainedPaneIndexes = new Set<number>();
    chartPanes.forEach((requestPane, index) => {
      retainedPaneIndexes.add(index);
      const seriesKey = paneCandleSeriesKey(requestPane);
      const requestLimit = seriesRequestLimits.get(seriesKey) ?? TV_MIN_LOAD_BARS;
      const signature = paneCandleLoadSignature(requestPane);
      const tradingHours = getEffectiveTradingHours(requestPane);
      const previousLoad = paneCandleLoadsRef.current.get(index);
      if (previousLoad?.signature === signature) return;
      previousLoad?.controller.abort();

      const controller = new AbortController();
      const load: PaneCandleLoad = {
        signature,
        requestLimit,
        generation: ++paneCandleLoadGenerationRef.current,
        authorityGeneration: candleSeriesAuthorityTracker.capture(seriesKey),
        controller,
      };
      paneCandleLoadsRef.current.set(index, load);
      const isCurrentLoad = () =>
        !controller.signal.aborted &&
        paneCandleLoadsRef.current.get(index) === load &&
        candleSeriesAuthorityTracker.isCurrent(seriesKey, load.authorityGeneration);

      updatePaneState(index, (pane) =>
        isSamePaneRead(pane, requestPane)
          ? {
              ...pane,
              loading: pane.candles.length === 0,
              error: null,
              candlesConfirmed: false,
              confirmedThrough: null,
              feedStatus: pane.feedStatus === 'offline' ? 'connecting' : pane.feedStatus,
            }
          : pane
      );

      const fetchData = async () => {
        try {
          const batch = await candleRequestPoolRef.current.acquire(
            `${seriesKey}\u0000latest\u0000${requestLimit}`,
            controller.signal,
            (signal) =>
              fetchMarketCandleBatch(requestPane.symbol, requestPane.timeframe, {
                limit: requestLimit,
                // This is the request a cold pane opens with, so it is the one
                // the inline preflight tag replays on the next load.
                openingLoad: true,
                tradingHours,
                signal,
              }),
          );
          if (!isCurrentLoad()) return;
          const formattedCandles = mergeOrderedCandleSeries([], batch.candles, {
            maximumLength: MAX_CANDLE_SERIES_LENGTH,
          }).candles;
          const confirmedThrough = batch.confirmed
            ? getLastClosedCandleTime(formattedCandles, requestPane.timeframe, tradingHours)
            : null;
          const isConfirmedDerivedSeries =
            batch.confirmed && isDerivedVenue(getSymbolVenue(requestPane.symbol));
          // Fresh initial load drops previously backfilled history, so the
          // exhausted/loading flags for this feed must start over as well.
          historyBackfillRef.current.delete(paneHistoryBackfillKey(requestPane));
          setChartPanes((current) =>
            current.map((pane, paneIndex) => {
              if (
                paneIndex !== loadPaneIndex ||
                !isSamePaneRead(pane, requestPane) ||
                !isCurrentLoad()
              ) {
                return pane;
              }

              // A socket/SSE repair can finish while this bootstrap is still in
              // flight. Preserve its newer canonical tail instead of allowing the
              // older HTTP response to roll the pane backward.
              const liveMerge = pane.candlesConfirmed && !isConfirmedDerivedSeries
                ? mergeOrderedCandleSeries(formattedCandles, pane.candles, {
                    maximumLength: MAX_CANDLE_SERIES_LENGTH,
                  })
                : null;
              const candles = isConfirmedDerivedSeries
                ? replaceCanonicalCandleSeriesSuffix(pane.candles, formattedCandles, {
                    maximumLength: MAX_CANDLE_SERIES_LENGTH,
                  })
                : (liveMerge?.candles ?? formattedCandles);
              const candlesConfirmed = batch.confirmed || pane.candlesConfirmed;
              const nextConfirmedThrough = candlesConfirmed
                ? isConfirmedDerivedSeries
                  ? getLastClosedCandleTime(candles, requestPane.timeframe, tradingHours)
                  : Math.max(confirmedThrough ?? 0, pane.confirmedThrough ?? 0) || null
                : null;
              const preserveSameIdentityViewport =
                candles.length > 0 &&
                pane.candles.length > 0 &&
                (liveMerge !== null || isConfirmedDerivedSeries);
              return {
                ...pane,
                candles,
                candlesConfirmed,
                confirmedThrough: nextConfirmedThrough,
                loading: false,
                error: null,
                feedStatus:
                  isDerivedVenue(getSymbolVenue(requestPane.symbol)) && candlesConfirmed
                    ? 'live'
                    : pane.feedStatus,
                lockedPriceToBarRatio: preserveSameIdentityViewport
                  ? pane.lockedPriceToBarRatio
                  : null,
                manualPriceRange: preserveSameIdentityViewport ? pane.manualPriceRange : null,
                viewRange: preserveSameIdentityViewport
                  ? preserveCandleViewRangeOnReplacement(
                      pane.candles,
                      candles,
                      pane.viewRange,
                      shouldFollowLatestCandle(pane.viewRange, pane.candles.length),
                    )
                  : createResetViewRange(candles.length, paneIndex),
              };
            }),
          );
          // Synthetic panes have no transport of their own. If a stock leg was
          // served cache-first, explicitly join the server's shared tail refresh
          // so the ratio can progress from display-only to authoritative.
          if (!batch.confirmed && getSymbolVenue(requestPane.symbol) === 'expression') {
            try {
              const confirmationBatch = await candleRequestPoolRef.current.acquire(
                `${seriesKey}\u0000confirmed\u0000${requestLimit}`,
                controller.signal,
                (signal) =>
                  fetchMarketCandleBatch(requestPane.symbol, requestPane.timeframe, {
                    limit: requestLimit,
                    requireConfirmation: true,
                    signal,
                  }),
              );
              if (!isCurrentLoad() || !confirmationBatch.confirmed) {
                if (isCurrentLoad()) {
                  updatePaneState(loadPaneIndex, (pane) =>
                    isSamePaneRead(pane, requestPane)
                      ? {
                          ...pane,
                          candlesConfirmed: false,
                          confirmedThrough: null,
                          feedStatus: 'degraded',
                        }
                      : pane,
                  );
                }
                return;
              }

              const confirmedCandles = mergeOrderedCandleSeries(
                [],
                confirmationBatch.candles,
                { maximumLength: MAX_CANDLE_SERIES_LENGTH },
              ).candles;
              if (confirmedCandles.length === 0) {
                historyBackfillRef.current.delete(paneHistoryBackfillKey(requestPane));
                setChartPanes((current) =>
                  current.map((pane, paneIndex) =>
                    paneIndex === loadPaneIndex &&
                    isSamePaneRead(pane, requestPane) &&
                    isCurrentLoad()
                      ? {
                          ...pane,
                          candles: [],
                          candlesConfirmed: true,
                          confirmedThrough: null,
                          loading: false,
                          error: null,
                          feedStatus: 'live',
                          lockedPriceToBarRatio: null,
                          manualPriceRange: null,
                          viewRange: createResetViewRange(0, paneIndex),
                        }
                      : pane,
                  ),
                );
                return;
              }
              const confirmationThrough = getLastClosedCandleTime(
                confirmedCandles,
                requestPane.timeframe,
                tradingHours,
              );
              setChartPanes((current) =>
                current.map((pane, paneIndex) => {
                  if (
                    paneIndex !== loadPaneIndex ||
                    !isSamePaneRead(pane, requestPane) ||
                    !isCurrentLoad()
                  ) {
                    return pane;
                  }
                  const candles = replaceCanonicalCandleSeriesSuffix(
                    pane.candles,
                    confirmedCandles,
                    {
                      maximumLength: MAX_CANDLE_SERIES_LENGTH,
                    },
                  );
                  return {
                    ...pane,
                    candles,
                    candlesConfirmed: true,
                    confirmedThrough: confirmationThrough,
                    feedStatus: 'live',
                    viewRange: preserveCandleViewRangeOnReplacement(
                      pane.candles,
                      candles,
                      pane.viewRange,
                      shouldFollowLatestCandle(pane.viewRange, pane.candles.length),
                    ),
                  };
                }),
              );
            } catch (confirmationError) {
              if (isAbortError(confirmationError) || !isCurrentLoad()) return;
              updatePaneState(loadPaneIndex, (pane) =>
                isSamePaneRead(pane, requestPane)
                  ? {
                      ...pane,
                      candlesConfirmed: false,
                      confirmedThrough: null,
                      feedStatus: 'degraded',
                    }
                  : pane,
              );
            }
          }
        } catch (fetchError) {
          if (isAbortError(fetchError) || !isCurrentLoad()) return;

          setChartPanes((current) =>
            current.map((pane, index) =>
              index === loadPaneIndex &&
              isSamePaneRead(pane, requestPane)
                ? pane.candlesConfirmed
                  ? { ...pane, loading: false, error: null }
                  : {
                      ...pane,
                      loading: false,
                      candlesConfirmed: false,
                      confirmedThrough: null,
                      feedStatus: pane.candles.length > 0 ? 'degraded' : 'offline',
                      error:
                        pane.candles.length > 0
                          ? null
                          : fetchError instanceof Error
                            ? fetchError.message
                            : 'Failed to fetch market data.',
                    }
                : pane
            ),
          );
        }
      };

      const loadPaneIndex = index;
      void fetchData();
    });

    for (const [paneIndex, load] of paneCandleLoadsRef.current) {
      if (retainedPaneIndexes.has(paneIndex)) continue;
      load.controller.abort();
      paneCandleLoadsRef.current.delete(paneIndex);
    }
  }, [paneMarketRequestKey]);

  useEffect(
    () => () => {
      for (const load of paneCandleLoadsRef.current.values()) load.controller.abort();
      paneCandleLoadsRef.current.clear();
      candleRequestPoolRef.current.abortAll();
    },
    [],
  );

  // The first default view for a pane is computed before anything has painted, so it uses
  // the pre-measure width estimate. Once real bounds exist, re-derive the default once —
  // and only while the view is still byte-identical to the one this component applied, so
  // a zoom or pan the trader made is never overridden. Keying on legendRenderVersion (the
  // ResizeObserver bumps it) also re-pins spacing at 6px after the window resizes.
  useEffect(() => {
    chartPanes.forEach((pane, paneIndex) => {
      const applied = defaultViewRangeRefs.current[paneIndex];
      if (!applied || pane.candles.length === 0) return;

      const measuredWidth = chartBoundsRefs.current[paneIndex]?.chartArea.width ?? 0;
      if (measuredWidth <= 0 || measuredWidth === applied.chartWidth) return;
      // Still the default framing? A zoom changes the slot count, and a pan moves the
      // newest bar off the right margin — either hands the view to the trader and takes
      // this pane out of the settle pass. The margin test is exact on purpose: appending a
      // live bar shifts the whole window and leaves it at exactly the margin, while the
      // first fractional bar of a drag does not, so a drag is never mistaken for one.
      if (pane.viewRange.candlesPerView !== applied.viewRange.candlesPerView) return;
      if (pane.viewRange.endIndex - pane.candles.length !== TV_RIGHT_MARGIN_BARS) return;

      const next = planDefaultViewRange(
        measuredWidth,
        pane.candles.length,
        getDefaultViewClampBars(measuredWidth, pane.candles.length),
      );

      if (!defaultViewRangeNeedsRefit(applied.viewRange, next)) {
        defaultViewRangeRefs.current[paneIndex] = {
          viewRange: applied.viewRange,
          chartWidth: measuredWidth,
        };
        return;
      }

      defaultViewRangeRefs.current[paneIndex] = { viewRange: next, chartWidth: measuredWidth };
      updatePaneState(paneIndex, (current) => ({ ...current, viewRange: next }));
    });
  }, [chartPanes, chartBoundsVersion]);

  // TradingView-style history paging: pull another page of older candles once the view
  // reaches the oldest loaded bar, or once a pane holds less history than its width and
  // its studies require. Every page shifts the window rather than re-fitting it, so the
  // chart never jumps and the effect cannot re-arm itself. Keyed per symbol/timeframe so
  // exhausted feeds stop retrying.
  useEffect(() => {
    chartPanes.forEach((pane, paneIndex) => {
      if (pane.loading || pane.error || pane.candles.length === 0) return;
      if (getSymbolVenue(pane.symbol) === 'expression') return;

      const chartWidth = getEstimatedChartWidth(paneIndex);
      const requiredBars = getRequiredLoadedBars(
        chartWidth,
        getIndicatorsWarmupBars(getIndicatorsForPane(paneIndex)),
      );
      // TradingView pages history on demand, not on load. Two reasons to pull: the view has
      // reached the oldest loaded bar, or the pane holds fewer bars than its width and its
      // studies need — a window that just widened, or a long-period study just added.
      const reachedHistoryEdge = pane.viewRange.startIndex <= 0;
      const belowRequiredDepth = pane.candles.length < requiredBars;
      if (!reachedHistoryEdge && !belowRequiredDepth) return;

      const futureBars = getRightOffsetBars(chartWidth);
      const maxHistoryCandles = MAX_VISIBLE_BARS - futureBars;
      const remainingHistoryCapacity = maxHistoryCandles - pane.candles.length;
      if (remainingHistoryCapacity <= 0) return;

      const backfillKey = paneHistoryBackfillKey(pane);
      const backfillState = historyBackfillRef.current.get(backfillKey);
      if (!canRequestHistoryBackfill(backfillState, Date.now())) return;

      const firstCandleTime = pane.candles[0]!.time;
      historyBackfillRef.current.set(backfillKey, markHistoryBackfillLoading(backfillState));

      // A symbol switch, a refresh or a repair drops this key to hand the series a clean
      // slate. A page still in flight when that happens must not resurrect the entry --
      // its failure count belongs to the run that was just abandoned, and writing it back
      // would carry an exhaustion verdict onto a series the user just reset.
      const commitBackfillState = (next: HistoryBackfillState) => {
        if (!historyBackfillRef.current.has(backfillKey)) return;
        historyBackfillRef.current.set(backfillKey, next);
      };

      const loadOlderCandles = async () => {
        try {
          // TradingView's request_more_data cadence, widened only by the deficit a
          // resized pane or a newly added study just created.
          const deficit = Math.max(0, requiredBars - pane.candles.length);
          const requestLimit = Math.min(
            getVenueRequestBarCeiling(getSymbolVenue(pane.symbol)),
            remainingHistoryCapacity,
            Math.max(TV_HISTORY_PAGE_BARS, deficit),
          );
          const batch = await fetchMarketCandleBatch(pane.symbol, pane.timeframe, {
            limit: requestLimit,
            endTime: firstCandleTime - 1,
            tradingHours: getEffectiveTradingHours(pane),
          });
          const olderCandles = batch.candles.filter(
            (candle) => candle.time < firstCandleTime,
          );
          commitBackfillState(
            resolveHistoryBackfillPage(backfillState, olderCandles.length, Date.now()),
          );
          if (olderCandles.length === 0) return;

          setChartPanes((current) =>
            current.map((candidate, index) => {
              if (index !== paneIndex) return candidate;
              if (
                candidate.symbol !== pane.symbol ||
                candidate.timeframe !== pane.timeframe ||
                getEffectiveTradingHours(candidate) !== getEffectiveTradingHours(pane)
              ) {
                return candidate;
              }
              if (candidate.candles[0]?.time !== firstCandleTime) return candidate;

              const availableCapacity = Math.max(0, maxHistoryCandles - candidate.candles.length);
              if (availableCapacity === 0) return candidate;

              const acceptedOlderCandles = olderCandles.slice(-availableCapacity);
              const nextCandles = [...acceptedOlderCandles, ...candidate.candles];

              // Prepending older bars must never re-fit the view. Re-fitting reset
              // startIndex to the head, which re-armed this effect and cascaded pages
              // until the series hit its cap. The window stays on the same bars.
              defaultViewRangeRefs.current[paneIndex] = null;

            return {
              ...candidate,
              candles: nextCandles,
              error: null,
              viewRange: {
                  startIndex: candidate.viewRange.startIndex + acceptedOlderCandles.length,
                  endIndex: candidate.viewRange.endIndex + acceptedOlderCandles.length,
                  candlesPerView: candidate.viewRange.candlesPerView,
                },
              };
            })
          );
        } catch {
          // Leave the key retryable so the next pan/zoom can attempt the fetch again, but
          // behind a growing floor rather than immediately.
          commitBackfillState(failHistoryBackfillPage(backfillState, Date.now()));
        }
      };

      void loadOlderCandles();
    });
  }, [chartPanes, paneWarmupKey]);

  const getCurrentCryptoSubscriptions = () => {
    const subscriptions = new Map<string, CryptoCandleSubscription>();
    for (const pane of livePaneStatesRef.current) {
      const venue = getSymbolVenue(pane.symbol);
      if (!isCryptoWebSocketVenue(venue)) continue;
      const subscription = { venue, symbol: pane.symbol, timeframe: pane.timeframe };
      subscriptions.set(paneCandleSeriesKey(pane), subscription);
    }
    return subscriptions;
  };

  const getCryptoRepairRequiredBars = (
    pane: ChartPaneState,
    intervalMs: number,
    now: number,
  ) => {
    // The settled horizon, not `confirmedThrough`: a dropped socket clears the
    // latter, and falling back to the newest row then anchors the repair on the
    // forming bar and under-fills the gap. Panes that never proved anything keep
    // the original fallback.
    const anchorTime =
      getPaneSettledThrough(pane) ?? pane.candles[pane.candles.length - 1]?.time ?? null;
    if (anchorTime === null) return Number.POSITIVE_INFINITY;
    const barsSinceAnchor = Math.floor(Math.max(0, now - anchorTime) / intervalMs) + 1;
    return barsSinceAnchor + CRYPTO_REPAIR_OVERLAP_BARS;
  };

  const getCryptoRepairRequestLimit = (
    seriesKey: string,
    timeframe: string,
    now: number,
  ) => {
    const intervalMs = timeframeToMilliseconds(timeframe);
    let requiredBars = CRYPTO_REPAIR_OVERLAP_BARS;
    for (const pane of livePaneStatesRef.current) {
      if (paneCandleSeriesKey(pane) !== seriesKey) continue;
      requiredBars = Math.max(requiredBars, getCryptoRepairRequiredBars(pane, intervalMs, now));
    }
    return Math.min(CRYPTO_REPAIR_PROVIDER_LIMIT, requiredBars);
  };

  const getCryptoNextViewRange = (
    pane: ChartPaneState,
    paneIndex: number,
    nextCandleCount: number,
    droppedFromStart: number,
    insertions: readonly { index: number; count: number }[],
    reset: boolean,
  ) => {
    if (reset || nextCandleCount === 0) return createResetViewRange(nextCandleCount, paneIndex);

    const currentRange = pane.viewRange;
    if (shouldFollowLatestCandle(currentRange, pane.candles.length)) {
      const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
      const nextStartIndex = nextCandleCount + futureBars - currentRange.candlesPerView;
      return {
        ...currentRange,
        startIndex: nextStartIndex,
        endIndex: nextStartIndex + currentRange.candlesPerView,
      };
    }

    let startIndex = currentRange.startIndex - droppedFromStart;
    let endIndex = currentRange.endIndex - droppedFromStart;
    for (const insertion of insertions) {
      if (insertion.index > startIndex) continue;
      startIndex += insertion.count;
      endIndex += insertion.count;
    }
    if (startIndex === currentRange.startIndex && endIndex === currentRange.endIndex) {
      return currentRange;
    }
    return { ...currentRange, startIndex, endIndex };
  };

  const bufferCryptoCandle = (repair: CryptoSeriesRepair, event: CryptoCandleEvent) => {
    const expectedIntervalMs = getCryptoExpectedIntervalMs(repair.subscription.timeframe);
    const currentTail = repair.bufferedCandles[repair.bufferedCandles.length - 1];
    const plan = planCandleTailUpdate(currentTail, event.candle, expectedIntervalMs);
    if (plan.kind !== 'duplicate') {
      repair.bufferedCandles = updateOrderedCandleTail(
        repair.bufferedCandles,
        event.candle,
        { expectedIntervalMs, maximumLength: MAX_CANDLE_SERIES_LENGTH },
      ).candles;
    }
    if (event.closed === true) {
      repair.bufferedConfirmedThrough = Math.max(
        repair.bufferedConfirmedThrough ?? 0,
        event.candle.time,
      );
    }
  };

  const takePendingCryptoCandleFrames = (
    matches: (seriesKey: string, frame: PendingCryptoCandleFrame) => boolean = () => true,
  ) => {
    const batches = new Map<string, CryptoCandleFrameBatch>();
    for (const [seriesKey, frame] of pendingCryptoCandleFramesRef.current) {
      if (!matches(seriesKey, frame)) continue;
      pendingCryptoCandleFramesRef.current.delete(seriesKey);
      batches.set(seriesKey, {
        subscription: frame.subscription,
        candles: Array.from(frame.candleByTime.values())
          .sort((left, right) => left.time - right.time)
          .slice(-MAX_CANDLE_SERIES_LENGTH),
        confirmedThrough: frame.confirmedThrough,
      });
    }

    if (
      pendingCryptoCandleFramesRef.current.size === 0 &&
      cryptoCandleFlushFrameRef.current !== undefined
    ) {
      window.cancelAnimationFrame(cryptoCandleFlushFrameRef.current);
      cryptoCandleFlushFrameRef.current = undefined;
    }
    return batches;
  };

  const mergeCryptoCandleFrameIntoRepair = (
    repair: CryptoSeriesRepair,
    batch: CryptoCandleFrameBatch,
    batchIsNewer: boolean,
  ) => {
    const expectedIntervalMs = getCryptoExpectedIntervalMs(repair.subscription.timeframe);
    const existing = batchIsNewer ? repair.bufferedCandles : batch.candles;
    const incoming = batchIsNewer ? batch.candles : repair.bufferedCandles;
    repair.bufferedCandles = mergeOrderedCandleSeries(existing, incoming, {
      expectedIntervalMs,
      maximumLength: MAX_CANDLE_SERIES_LENGTH,
    }).candles;
    repair.bufferedConfirmedThrough =
      Math.max(repair.bufferedConfirmedThrough ?? 0, batch.confirmedThrough ?? 0) || null;
  };

  const cryptoCandleFrameHasGap = (
    pane: ChartPaneState,
    batch: CryptoCandleFrameBatch,
    expectedIntervalMs: number | undefined,
  ) => {
    let tail = pane.candles[pane.candles.length - 1];
    for (const candle of batch.candles) {
      const plan = planCandleTailUpdate(tail, candle, expectedIntervalMs);
      if (plan.gap) return true;
      if (!tail || candle.time >= tail.time) tail = candle;
    }
    return false;
  };

  const mergeCryptoRepairForPane = (
    pane: ChartPaneState,
    paneIndex: number,
    repair: CryptoSeriesRepair,
    repairCandles: readonly Candle[],
  ) => {
    const intervalMs = timeframeToMilliseconds(repair.subscription.timeframe);
    const expectedIntervalMs = getCryptoExpectedIntervalMs(repair.subscription.timeframe);
    // The settled horizon, not `confirmedThrough`: a dropped socket clears the
    // latter, and falling back to the newest row then anchors the repair on the
    // forming bar and under-fills the gap. Panes that never proved anything keep
    // the original fallback.
    const anchorTime =
      getPaneSettledThrough(pane) ?? pane.candles[pane.candles.length - 1]?.time ?? null;
    const firstRepairTime = repairCandles[0]?.time ?? null;
    const exceedsProviderWindow =
      getCryptoRepairRequiredBars(pane, intervalMs, repair.startedAt) >
      CRYPTO_REPAIR_PROVIDER_LIMIT;
    const repairDoesNotReachTail =
      anchorTime !== null &&
      firstRepairTime !== null &&
      firstRepairTime > anchorTime;
    const replaceLatestWindow =
      anchorTime === null || exceedsProviderWindow || repairDoesNotReachTail;
    const merged = mergeOrderedCandleSeries(
      replaceLatestWindow ? [] : pane.candles,
      repairCandles,
      { expectedIntervalMs, maximumLength: MAX_CANDLE_SERIES_LENGTH },
    );
    const wallClockConfirmedThrough = getLastClosedCandleTime(
      merged.candles,
      repair.subscription.timeframe,
    );
    const confirmedThrough = Math.max(
      wallClockConfirmedThrough ?? 0,
      repair.bufferedConfirmedThrough ?? 0,
    ) || null;

    return {
      candles: merged.candles,
      confirmedThrough,
      replaceLatestWindow,
      viewRange: getCryptoNextViewRange(
        pane,
        paneIndex,
        merged.candles.length,
        merged.metadata.droppedFromStart,
        merged.metadata.insertions,
        replaceLatestWindow,
      ),
    };
  };

  const failCryptoRepair = (repair: CryptoSeriesRepair) => {
    if (!cryptoRepairsRef.current.retire(repair)) return;
    const expectedIntervalMs = getCryptoExpectedIntervalMs(repair.subscription.timeframe);

    setChartPanes((current) =>
      current.map((pane, paneIndex) => {
        if (paneCandleSeriesKey(pane) !== repair.seriesKey) return pane;
        const merged =
          repair.bufferedCandles.length === 0
            ? null
            : mergeOrderedCandleSeries(pane.candles, repair.bufferedCandles, {
                expectedIntervalMs,
                maximumLength: MAX_CANDLE_SERIES_LENGTH,
              });
        const candles = merged?.candles ?? pane.candles;
        return {
          ...pane,
          candles,
          candlesConfirmed: false,
          confirmedThrough: null,
          loading: false,
          error: null,
          feedStatus: 'degraded',
          viewRange: merged
            ? getCryptoNextViewRange(
                pane,
                paneIndex,
                candles.length,
                merged.metadata.droppedFromStart,
                merged.metadata.insertions,
                false,
              )
            : pane.viewRange,
        };
      }),
    );
  };

  const runCryptoRepair = async (repair: CryptoSeriesRepair, requestLimit: number) => {
    const isCurrentRepair = () => cryptoRepairsRef.current.isCurrent(repair);

    try {
      const batch = await candleRequestPoolRef.current.acquire(
        `${repair.seriesKey}\u0000latest\u0000${requestLimit}`,
        repair.controller.signal,
        (signal) =>
          fetchMarketCandleBatch(
            repair.subscription.symbol,
            repair.subscription.timeframe,
            { limit: requestLimit, signal },
          ),
      );
      if (!isCurrentRepair()) return;
      if (!batch.confirmed || batch.candles.length === 0) {
        throw new Error('Crypto reconciliation did not return an authoritative candle window.');
      }
      if (
        !livePaneStatesRef.current.some(
          (pane) => paneCandleSeriesKey(pane) === repair.seriesKey,
        )
      ) {
        repair.controller.abort();
        cryptoRepairsRef.current.retire(repair);
        return;
      }

      const expectedIntervalMs = getCryptoExpectedIntervalMs(repair.subscription.timeframe);
      const canonicalRepairCandles = mergeOrderedCandleSeries([], batch.candles, {
        expectedIntervalMs,
        maximumLength: MAX_CANDLE_SERIES_LENGTH,
      }).candles;
      const repairCandles = mergeOrderedCandleSeries(
        canonicalRepairCandles,
        repair.bufferedCandles,
        { expectedIntervalMs, maximumLength: MAX_CANDLE_SERIES_LENGTH },
      ).candles;
      if (!isCurrentRepair()) return;
      // REST authority alone is not a live feed. Keep the repair buffered until
      // the venue socket is open; `onVenueOpen` restarts it with a fresh overlap.
      if (cryptoVenueStatesRef.current.get(repair.subscription.venue) !== 'open') return;

      candleSeriesAuthorityTracker.advance(repair.seriesKey);
      cryptoRepairsRef.current.retire(repair);
      let resetHistory = false;
      for (const [paneIndex, pane] of livePaneStatesRef.current.entries()) {
        if (paneCandleSeriesKey(pane) !== repair.seriesKey) continue;
        const result = mergeCryptoRepairForPane(pane, paneIndex, repair, repairCandles);
        resetHistory ||= result.replaceLatestWindow;
      }

      if (resetHistory) {
        historyBackfillRef.current.delete(paneHistoryBackfillKey(repair.subscription));
      }
      setChartPanes((current) =>
        current.map((pane, paneIndex) => {
          if (paneCandleSeriesKey(pane) !== repair.seriesKey) return pane;
          const result = mergeCryptoRepairForPane(pane, paneIndex, repair, repairCandles);
          return {
            ...pane,
            candles: result.candles,
            candlesConfirmed: true,
            confirmedThrough: result.confirmedThrough,
            loading: false,
            error: null,
            feedStatus: 'live',
            viewRange: result.viewRange,
          };
        }),
      );
    } catch (repairError) {
      if (isAbortError(repairError) || !isCurrentRepair()) return;
      failCryptoRepair(repair);
    }
  };

  const startCryptoSeriesRepair = (
    subscription: CryptoCandleSubscription,
    initialBatch?: CryptoCandleFrameBatch,
  ) => {
    const seriesKey = paneCandleSeriesKey(subscription);
    const pendingBatch = takePendingCryptoCandleFrames(
      (candidateKey) => candidateKey === seriesKey,
    ).get(seriesKey);
    const existingRepair = cryptoRepairsRef.current.get(seriesKey);
    const startedAt = Date.now();
    const requestLimit = getCryptoRepairRequestLimit(
      seriesKey,
      subscription.timeframe,
      startedAt,
    );
    existingRepair?.controller.abort();

    const repair: CryptoSeriesRepair = {
      seriesKey,
      subscription,
      generation: cryptoRepairsRef.current.nextGeneration(),
      startedAt,
      controller: new AbortController(),
      bufferedCandles: existingRepair?.bufferedCandles ?? [],
      bufferedConfirmedThrough: existingRepair?.bufferedConfirmedThrough ?? null,
    };
    // A frame queued before the repair necessarily predates rows already in an
    // existing repair buffer, so preserve event-order precedence on collisions.
    if (pendingBatch) mergeCryptoCandleFrameIntoRepair(repair, pendingBatch, false);
    if (initialBatch) mergeCryptoCandleFrameIntoRepair(repair, initialBatch, true);
    cryptoRepairsRef.current.register(repair);

    setChartPanes((current) =>
      current.map((pane) =>
        paneCandleSeriesKey(pane) === seriesKey
          ? {
              ...pane,
              candlesConfirmed: false,
              confirmedThrough: null,
              feedStatus: 'connecting',
            }
          : pane,
      ),
    );
    void runCryptoRepair(repair, requestLimit);
  };

  const reconcileCryptoVenue = (venue: CryptoWebSocketVenue) => {
    const subscriptions = getCurrentCryptoSubscriptions();
    for (const subscription of subscriptions.values()) {
      if (subscription.venue === venue) startCryptoSeriesRepair(subscription);
    }
  };

  const reconcileAllCryptoSeries = () => {
    for (const subscription of getCurrentCryptoSubscriptions().values()) {
      if (cryptoVenueStatesRef.current.get(subscription.venue) !== 'open') continue;
      startCryptoSeriesRepair(subscription);
    }
  };

  const flushPendingCryptoCandleFrames = () => {
    cryptoCandleFlushFrameRef.current = undefined;
    const pendingBatches = takePendingCryptoCandleFrames();
    if (pendingBatches.size === 0) return;

    const applicableBatches = new Map<
      string,
      { batch: CryptoCandleFrameBatch; mode: 'live' | 'offline' }
    >();
    for (const [seriesKey, batch] of pendingBatches) {
      const activeRepair = cryptoRepairsRef.current.get(seriesKey);
      if (activeRepair) {
        // These rows were queued before the repair became active. Rows received
        // after that point are already in the repair buffer and must keep priority.
        mergeCryptoCandleFrameIntoRepair(activeRepair, batch, false);
        continue;
      }

      const matchingPanes = livePaneStatesRef.current.filter(
        (pane) => paneCandleSeriesKey(pane) === seriesKey,
      );
      if (matchingPanes.length === 0) continue;

      const venueState = cryptoVenueStatesRef.current.get(batch.subscription.venue);
      if (venueState === 'offline') {
        applicableBatches.set(seriesKey, { batch, mode: 'offline' });
        continue;
      }

      const expectedIntervalMs = getCryptoExpectedIntervalMs(batch.subscription.timeframe);
      const requiresRepair =
        venueState !== 'open' ||
        matchingPanes.some(
          (pane) =>
            !pane.candlesConfirmed || cryptoCandleFrameHasGap(pane, batch, expectedIntervalMs),
        );
      if (requiresRepair) {
        startCryptoSeriesRepair(batch.subscription, batch);
        continue;
      }

      applicableBatches.set(seriesKey, { batch, mode: 'live' });
    }

    if (applicableBatches.size === 0) return;
    setChartPanes((current) =>
      current.map((pane, paneIndex) => {
        const seriesKey = paneCandleSeriesKey(pane);
        const application = applicableBatches.get(seriesKey);
        if (!application) return pane;

        const expectedIntervalMs = getCryptoExpectedIntervalMs(
          application.batch.subscription.timeframe,
        );
        const merged = mergeOrderedCandleSeries(pane.candles, application.batch.candles, {
          expectedIntervalMs,
          maximumLength: MAX_CANDLE_SERIES_LENGTH,
        });
        const remainsConfirmed = application.mode === 'live' && pane.candlesConfirmed;
        const confirmedThrough = remainsConfirmed
          ? Math.max(pane.confirmedThrough ?? 0, application.batch.confirmedThrough ?? 0) || null
          : null;
        const candles = merged.candles;
        return {
          ...pane,
          candles,
          candlesConfirmed: remainsConfirmed,
          confirmedThrough,
          loading: application.mode === 'offline' ? false : pane.loading,
          error: application.mode === 'offline' ? null : pane.error,
          feedStatus:
            application.mode === 'offline'
              ? 'offline'
              : remainsConfirmed
                ? 'live'
                : 'connecting',
          viewRange: getCryptoNextViewRange(
            pane,
            paneIndex,
            candles.length,
            merged.metadata.droppedFromStart,
            merged.metadata.insertions,
            false,
          ),
        };
      }),
    );
  };

  const handleCryptoCandle = (event: CryptoCandleEvent) => {
    const seriesKey = paneCandleSeriesKey(event);
    const activeRepair = cryptoRepairsRef.current.get(seriesKey);
    if (activeRepair) {
      bufferCryptoCandle(activeRepair, event);
      return;
    }

    const hasMatchingPane = livePaneStatesRef.current.some(
      (pane) => paneCandleSeriesKey(pane) === seriesKey,
    );
    if (!hasMatchingPane) return;

    let pendingFrame = pendingCryptoCandleFramesRef.current.get(seriesKey);
    if (!pendingFrame) {
      pendingFrame = {
        subscription: { venue: event.venue, symbol: event.symbol, timeframe: event.timeframe },
        candleByTime: new Map(),
        confirmedThrough: null,
      };
      pendingCryptoCandleFramesRef.current.set(seriesKey, pendingFrame);
    }
    // Map replacement preserves provider event order: the last revision received
    // for one timestamp is the revision merged on the next paint frame.
    pendingFrame.candleByTime.set(event.candle.time, event.candle);
    // requestAnimationFrame can be suspended for a hidden tab while sockets keep
    // delivering. Retain only the provider-sized latest window; visibility resume
    // runs an authoritative overlap repair before this buffer can become live.
    while (pendingFrame.candleByTime.size > CRYPTO_REPAIR_PROVIDER_LIMIT) {
      const oldestTime = pendingFrame.candleByTime.keys().next().value;
      if (oldestTime === undefined) break;
      pendingFrame.candleByTime.delete(oldestTime);
    }
    if (event.closed === true) {
      pendingFrame.confirmedThrough =
        Math.max(pendingFrame.confirmedThrough ?? 0, event.candle.time) || null;
    }

    if (cryptoCandleFlushFrameRef.current !== undefined) return;
    // Deliberately still a paint frame rather than the visibility-aware timer the
    // pollers use. Applying rows a hidden tab will not draw would burn React
    // renders for nothing, and it is not how the tab catches up anyway: becoming
    // visible runs `reconcileAllCryptoSeries`, whose authoritative repair
    // supersedes this buffer. Suspending with paint is the correct behavior here,
    // where suspending a poll's network request was not.
    cryptoCandleFlushFrameRef.current = window.requestAnimationFrame(
      flushPendingCryptoCandleFrames,
    );
  };

  useEffect(() => {
    const coordinator = createCryptoWebSocketCoordinator({
      onVenueState: (venue, state) => {
        cryptoVenueStatesRef.current.set(venue, state);
        if (state === 'open') return;

        const pendingOfflineBatches =
          state === 'offline'
            ? takePendingCryptoCandleFrames((_, frame) => frame.subscription.venue === venue)
            : new Map<string, CryptoCandleFrameBatch>();
        if (state === 'offline') {
          for (const [seriesKey, batch] of pendingOfflineBatches) {
            const repair = cryptoRepairsRef.current.get(seriesKey);
            if (!repair) continue;
            mergeCryptoCandleFrameIntoRepair(repair, batch, false);
            pendingOfflineBatches.delete(seriesKey);
          }
          for (const repair of [...cryptoRepairsRef.current.values()]) {
            if (repair.subscription.venue !== venue) continue;
            repair.controller.abort();
            failCryptoRepair(repair);
          }
        }
        setChartPanes((current) =>
          current.map((pane, paneIndex) => {
            if (getSymbolVenue(pane.symbol) !== venue) return pane;
            if (state === 'connecting') {
              return pane.feedStatus === 'connecting'
                ? pane
                : { ...pane, feedStatus: 'connecting' };
            }
            const pendingBatch = pendingOfflineBatches.get(
              paneCandleSeriesKey(pane),
            );
            const merged = pendingBatch
              ? mergeOrderedCandleSeries(pane.candles, pendingBatch.candles, {
                  expectedIntervalMs: getCryptoExpectedIntervalMs(pane.timeframe),
                  maximumLength: MAX_CANDLE_SERIES_LENGTH,
                })
              : null;
            const candles = merged?.candles ?? pane.candles;
            return {
              ...pane,
              candles,
              candlesConfirmed: false,
              confirmedThrough: null,
              loading: false,
              error: null,
              feedStatus: 'offline',
              viewRange: merged
                ? getCryptoNextViewRange(
                    pane,
                    paneIndex,
                    candles.length,
                    merged.metadata.droppedFromStart,
                    merged.metadata.insertions,
                    false,
                  )
                : pane.viewRange,
            };
          }),
        );
      },
      onVenueOpen: reconcileCryptoVenue,
      onCandle: handleCryptoCandle,
    });
    cryptoCoordinatorRef.current = coordinator;

    const handleOnline = () => reconcileAllCryptoSeries();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcileAllCryptoSeries();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      coordinator.dispose();
      if (cryptoCoordinatorRef.current === coordinator) cryptoCoordinatorRef.current = null;
      if (cryptoCandleFlushFrameRef.current !== undefined) {
        window.cancelAnimationFrame(cryptoCandleFlushFrameRef.current);
        cryptoCandleFlushFrameRef.current = undefined;
      }
      pendingCryptoCandleFramesRef.current.clear();
      cryptoRepairsRef.current.abortAll();
      cryptoVenueStatesRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const subscriptions = getCurrentCryptoSubscriptions();
    for (const repair of [...cryptoRepairsRef.current.values()]) {
      if (subscriptions.has(repair.seriesKey)) continue;
      repair.controller.abort();
      cryptoRepairsRef.current.retire(repair);
    }

    cryptoCoordinatorRef.current?.updateSubscriptions(Array.from(subscriptions.values()));
    for (const [seriesKey, subscription] of subscriptions) {
      if (
        cryptoVenueStatesRef.current.get(subscription.venue) !== 'open' ||
        cryptoRepairsRef.current.has(seriesKey)
      ) {
        continue;
      }
      const needsConfirmation = livePaneStatesRef.current.some(
        (pane) =>
          paneCandleSeriesKey(pane) === seriesKey &&
          !pane.candlesConfirmed,
      );
      if (needsConfirmation) startCryptoSeriesRepair(subscription);
    }
  }, [cryptoPaneRequestKey]);

  // Stock panes subscribe to canonical symbol/timeframe rows. The server refreshes
  // and persists each tail before emitting it, so this client applies only
  // authoritative whole-candle replacements, missing rows, or appends.
  useEffect(() => {
    const nextSeriesByKey = new Map<string, StockStreamSubscription>();
    const paneSymbolBySeriesKey = new Map<string, string>();
    for (const pane of livePaneStatesRef.current) {
      if (!isYahooFinanceVenue(getSymbolVenue(pane.symbol))) continue;
      const subscription = getPaneStockSubscription(pane);
      const seriesKey = stockSeriesKey(subscription);
      nextSeriesByKey.set(seriesKey, subscription);
      paneSymbolBySeriesKey.set(seriesKey, pane.symbol);
    }
    const nextSeriesKeys = Array.from(nextSeriesByKey.keys()).sort();
    legacyStockBarBySymbolRef.current.clear();

    if (nextSeriesKeys.length === 0) {
      return;
    }

    setChartPanes((current) =>
      current.map((pane) =>
        isYahooFinanceVenue(getSymbolVenue(pane.symbol))
          ? {
              ...pane,
              candlesConfirmed: false,
              confirmedThrough: null,
              feedStatus: 'connecting',
            }
          : pane,
      ),
    );

    interface StockSeriesRepair {
      bufferedCandles: Candle[];
      bufferedReplaceFrom: number | null;
      controller: AbortController;
      generation: number;
      paneSymbol: string;
      requestLimit: number;
      seriesKey: string;
      subscription: StockStreamSubscription;
    }

    let disposed = false;
    const repairs = createSeriesRepairRegistry<StockSeriesRepair>({
      isDisposed: () => disposed,
    });

    const paneStockSeriesKey = (pane: ChartPaneState) =>
      stockSeriesKey(getPaneStockSubscription(pane));
    /** The pane series a repair reads: the pane's own symbol spelling, with the relay's session. */
    const getRepairPaneSeries = (repair: StockSeriesRepair): PaneSeries => ({
      symbol: repair.paneSymbol,
      timeframe: repair.subscription.timeframe,
      tradingHours: repair.subscription.tradingHours,
    });
    const paneMatchesSeries = (pane: ChartPaneState, seriesKey: string) =>
      isYahooFinanceVenue(getSymbolVenue(pane.symbol)) &&
      paneStockSeriesKey(pane) === seriesKey;
    const getStockRepairRequestLimit = (seriesKey: string) => {
      let requestLimit = TV_MIN_LOAD_BARS;
      livePaneStatesRef.current.forEach((pane, paneIndex) => {
        if (!paneMatchesSeries(pane, seriesKey)) return;
        const load = paneCandleLoadsRef.current.get(paneIndex);
        const openingLimit =
          load?.signature === paneCandleLoadSignature(pane)
            ? load.requestLimit
            : getInitialCandleLoadBars(getEstimatedChartWidth(paneIndex), {
                warmupBars: getIndicatorsWarmupBars(getIndicatorsForPane(paneIndex)),
                maxRequestBars: getVenueRequestBarCeiling(getSymbolVenue(pane.symbol)),
              });
        requestLimit = Math.max(requestLimit, openingLimit, pane.candles.length);
      });
      return Math.min(STOCK_REPAIR_MAX_BARS, requestLimit);
    };
    const hasTimestampOverlap = (
      existing: readonly Candle[],
      latest: readonly Candle[],
    ) => {
      let existingIndex = 0;
      let latestIndex = 0;
      while (existingIndex < existing.length && latestIndex < latest.length) {
        const existingTime = existing[existingIndex]!.time;
        const latestTime = latest[latestIndex]!.time;
        if (existingTime === latestTime) return true;
        if (existingTime < latestTime) existingIndex += 1;
        else latestIndex += 1;
      }
      return false;
    };
    const getStockNextViewRange = (
      pane: ChartPaneState,
      paneIndex: number,
      nextCandles: readonly Candle[],
      reset: boolean,
    ) => {
      if (reset || pane.candles.length === 0 || nextCandles.length === 0) {
        return createResetViewRange(nextCandles.length, paneIndex);
      }

      return preserveCandleViewRangeOnReplacement(
        pane.candles,
        nextCandles,
        pane.viewRange,
        shouldFollowLatestCandle(pane.viewRange, pane.candles.length),
      );
    };

    const failStockRepair = (repair: StockSeriesRepair) => {
      if (!repairs.retire(repair)) return;
      setChartPanes((current) =>
        current.map((pane, paneIndex) => {
          if (!paneMatchesSeries(pane, repair.seriesKey)) return pane;
          const bufferedReplaceFrom = repair.bufferedReplaceFrom;
          const retainedCandles =
            bufferedReplaceFrom === null
              ? pane.candles
              : pane.candles.filter(
                  (candle) => candle.time < bufferedReplaceFrom,
                );
          const merged = mergeOrderedCandleSeries(
            retainedCandles,
            repair.bufferedCandles,
            { maximumLength: MAX_CANDLE_SERIES_LENGTH },
          );
          return {
            ...pane,
            candles: merged.candles,
            candlesConfirmed: false,
            confirmedThrough: null,
            error: null,
            feedStatus: 'degraded',
            loading: false,
            viewRange: getStockNextViewRange(pane, paneIndex, merged.candles, false),
          };
        }),
      );
    };

    const runStockRepair = async (repair: StockSeriesRepair) => {
      const isCurrentRepair = () => repairs.isCurrent(repair);

      try {
        const batch = await candleRequestPoolRef.current.acquire(
          `${paneCandleSeriesKey(getRepairPaneSeries(repair))}\u0000confirmed\u0000latest\u0000${repair.requestLimit}`,
          repair.controller.signal,
          (signal) =>
            fetchMarketCandleBatch(
              repair.paneSymbol,
              repair.subscription.timeframe,
              {
                limit: repair.requestLimit,
                requireConfirmation: true,
                tradingHours: repair.subscription.tradingHours,
                signal,
              },
            ),
        );
        if (!isCurrentRepair()) return;

        const latestCandles = mergeOrderedCandleSeries([], batch.candles, {
          maximumLength: MAX_CANDLE_SERIES_LENGTH,
        }).candles;
        if (!batch.confirmed) {
          failStockRepair(repair);
          return;
        }
        const bufferedReplaceFrom = repair.bufferedReplaceFrom;
        const latestBeforeBufferedReplacement =
          bufferedReplaceFrom === null
            ? latestCandles
            : latestCandles.filter(
                (candle) => candle.time < bufferedReplaceFrom,
              );
        const reconciledCandles = mergeOrderedCandleSeries(
          latestBeforeBufferedReplacement,
          repair.bufferedCandles,
          { maximumLength: MAX_CANDLE_SERIES_LENGTH },
        ).candles;
        if (reconciledCandles.length === 0) {
          candleSeriesAuthorityTracker.advance(paneCandleSeriesKey(getRepairPaneSeries(repair)));
          repairs.retire(repair);
          for (const pane of livePaneStatesRef.current) {
            if (paneMatchesSeries(pane, repair.seriesKey)) {
              historyBackfillRef.current.delete(paneHistoryBackfillKey(pane));
            }
          }
          setChartPanes((current) =>
            current.map((pane, paneIndex) =>
              paneMatchesSeries(pane, repair.seriesKey)
                ? {
                    ...pane,
                    candles: [],
                    candlesConfirmed: true,
                    confirmedThrough: null,
                    error: null,
                    feedStatus: 'live',
                    loading: false,
                    lockedPriceToBarRatio: null,
                    manualPriceRange: null,
                    viewRange: createResetViewRange(0, paneIndex),
                  }
                : pane,
            ),
          );
          return;
        }
        const confirmedThrough = getLastClosedCandleTime(
          reconciledCandles,
          repair.subscription.timeframe,
          repair.subscription.tradingHours,
        );
        if (confirmedThrough === null) {
          failStockRepair(repair);
          return;
        }

        candleSeriesAuthorityTracker.advance(paneCandleSeriesKey(getRepairPaneSeries(repair)));
        repairs.retire(repair);
        for (const pane of livePaneStatesRef.current) {
          if (
            paneMatchesSeries(pane, repair.seriesKey) &&
            !hasTimestampOverlap(pane.candles, latestCandles)
          ) {
            historyBackfillRef.current.delete(paneHistoryBackfillKey(pane));
          }
        }
        setChartPanes((current) =>
          current.map((pane, paneIndex) => {
            if (!paneMatchesSeries(pane, repair.seriesKey)) return pane;
            const replaceLatestWindow = !hasTimestampOverlap(
              pane.candles,
              latestCandles,
            );
            const authoritativeStart = Math.min(
              latestCandles[0]!.time,
              repair.bufferedReplaceFrom ?? Number.POSITIVE_INFINITY,
            );
            const retainedHistory = replaceLatestWindow
              ? []
              : pane.candles.filter(
                  (candle) => candle.time < authoritativeStart,
                );
            const merged = mergeOrderedCandleSeries(
              retainedHistory,
              reconciledCandles,
              { maximumLength: MAX_CANDLE_SERIES_LENGTH },
            );
            return {
              ...pane,
              candles: merged.candles,
              candlesConfirmed: true,
              confirmedThrough,
              error: null,
              feedStatus: 'live',
              loading: false,
              viewRange: getStockNextViewRange(
                pane,
                paneIndex,
                merged.candles,
                replaceLatestWindow,
              ),
            };
          }),
        );
      } catch (repairError) {
        if (isAbortError(repairError) && !isCurrentRepair()) return;
        failStockRepair(repair);
      }
    };

    const startStockRepair = (seriesKey: string) => {
      if (disposed || repairs.has(seriesKey)) return;
      const subscription = nextSeriesByKey.get(seriesKey);
      const paneSymbol = paneSymbolBySeriesKey.get(seriesKey);
      if (!subscription || !paneSymbol) return;
      const repair: StockSeriesRepair = {
        bufferedCandles: [],
        bufferedReplaceFrom: null,
        controller: new AbortController(),
        generation: repairs.nextGeneration(),
        paneSymbol,
        requestLimit: getStockRepairRequestLimit(seriesKey),
        seriesKey,
        subscription,
      };
      repairs.register(repair);
      setChartPanes((current) =>
        current.map((pane) =>
          paneMatchesSeries(pane, seriesKey)
            ? {
                ...pane,
                candlesConfirmed: false,
                confirmedThrough: null,
                feedStatus: 'connecting',
              }
            : pane,
        ),
      );
      void runStockRepair(repair);
    };

    const reconcileAllStockSeries = () => {
      for (const seriesKey of nextSeriesKeys) startStockRepair(seriesKey);
    };

    // `series` selects canonical per-timeframe rows on the new relay. `symbols`
    // lets this same client survive a rolling deployment against the old relay.
    const streamParams = createStockStreamSearchParams(Array.from(nextSeriesByKey.values()));

    const handleOnline = () => reconcileAllStockSeries();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcileAllStockSeries();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handleStreamError = () => {
      for (const repair of [...repairs.values()]) {
        repair.controller.abort();
        failStockRepair(repair);
      }
      setChartPanes((current) => {
        let changed = false;
        const next = current.map((pane) => {
          if (!isYahooFinanceVenue(getSymbolVenue(pane.symbol))) {
            return pane;
          }
          if (
            pane.feedStatus === 'offline' &&
            !pane.candlesConfirmed &&
            pane.confirmedThrough === null
          ) {
            return pane;
          }
          changed = true;
          return {
            ...pane,
            candlesConfirmed: false,
            confirmedThrough: null,
            feedStatus: 'offline' as const,
          };
        });
        return changed ? next : current;
      });
    };

    const handleStreamMessage = (event: MessageEvent<string>) => {
      let payload: {
        type?: string;
        state?: 'live' | 'degraded';
        tailState?: string | null;
        series?: StockStreamSubscription[];
        message?: string;
        symbol?: string;
        timeframe?: string;
        tradingHours?: string;
        revision?: string;
        candles?: unknown;
        replaceFrom?: number | null;
        time?: number;
        open?: number;
        high?: number;
        low?: number;
        close?: number;
        volume?: number;
        session?: MarketSession;
        extendedPrice?: number;
        extendedChange?: number;
        extendedChangePercent?: number;
        extendedTime?: number;
      };

      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      // Only an extended series names its session. A regular one, like everything an older
      // relay sends, carries none.
      const payloadTradingHours =
        payload.tradingHours === 'extended' ? ('extended' as const) : undefined;
      const payloadSubscription = (symbol: string, timeframe: string): StockStreamSubscription =>
        payloadTradingHours === undefined
          ? { symbol, timeframe }
          : { symbol, timeframe, tradingHours: payloadTradingHours };

      if (payload.type === 'subscribed') {
        // The connection is open, but each series stays "connecting" until its
        // first successful canonical lake refresh.
        reconcileAllStockSeries();
        return;
      }

      if (
        payload.type === 'status' &&
        (payload.state === 'live' || payload.state === 'degraded') &&
        payload.symbol !== undefined &&
        payload.timeframe !== undefined
      ) {
        const seriesKey = stockSeriesKey(payloadSubscription(payload.symbol, payload.timeframe));
        const repairInProgress = repairs.has(seriesKey);
        if (repairInProgress && payload.state === 'live') return;
        // The lake's own verdict on the tail, verbatim. `fresh-unverified` is a live refresh
        // whose upstream answered and held no bars -- the empty-chart outage shape, which the
        // collapsed `state` reports as `live` on purpose (see stream/route.ts). It is not
        // authority, so `candlesConfirmed` does not read it; the pane fold turns it into
        // `feedUnconfirmedSince`, which is all the legend's stale chip reads.
        const tailUnverified = payload.tailState === 'fresh-unverified';

        setChartPanes((current) => {
          let changed = false;
          const next = current.map((pane) => {
            if (!paneMatchesSeries(pane, seriesKey)) return pane;
            const confirmedThrough =
              !repairInProgress && payload.state === 'live'
                ? getLastClosedCandleTime(
                    pane.candles,
                    pane.timeframe,
                    getEffectiveTradingHours(pane),
                  )
                : null;
            const candlesConfirmed =
              payload.state === 'live' &&
              (pane.candles.length === 0 || confirmedThrough !== null);
            const feedStatus = candlesConfirmed ? ('live' as const) : ('degraded' as const);
            if (
              pane.feedStatus === feedStatus &&
              pane.candlesConfirmed === candlesConfirmed &&
              pane.confirmedThrough === confirmedThrough &&
              pane.tailUnverified === tailUnverified
            ) {
              return pane;
            }
            changed = true;
            return {
              ...pane,
              candlesConfirmed,
              confirmedThrough,
              feedStatus,
              tailUnverified,
            };
          });
          return changed ? next : current;
        });
        return;
      }

      if (payload.type === 'error') {
        for (const repair of [...repairs.values()]) {
          if (payload.symbol !== undefined && repair.subscription.symbol !== payload.symbol) {
            continue;
          }
          // An error that names a timeframe names one series, session included.
          if (
            payload.timeframe !== undefined &&
            (repair.subscription.timeframe !== payload.timeframe ||
              repair.subscription.tradingHours !== payloadTradingHours)
          ) {
            continue;
          }
          repair.controller.abort();
          failStockRepair(repair);
        }
        setChartPanes((current) => {
          let changed = false;
          const next = current.map((pane) => {
            if (
              !isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ||
              (payload.symbol !== undefined && stripExchangePrefix(pane.symbol) !== payload.symbol) ||
              (payload.timeframe !== undefined &&
                (pane.timeframe !== payload.timeframe ||
                  getPaneStockSubscription(pane).tradingHours !== payloadTradingHours)) ||
              (pane.feedStatus === 'offline' &&
                !pane.candlesConfirmed &&
                pane.confirmedThrough === null)
            ) {
              return pane;
            }
            changed = true;
            return {
              ...pane,
              candlesConfirmed: false,
              confirmedThrough: null,
              feedStatus: 'offline' as const,
            };
          });
          return changed ? next : current;
        });
        return;
      }

      if (payload.type === 'session' && payload.symbol !== undefined && payload.session !== undefined) {
        const ticker = payload.symbol;
        const sessionQuote: StockSessionQuote = {
          session: payload.session,
          extendedPrice: payload.extendedPrice,
          extendedChange: payload.extendedChange,
          extendedChangePercent: payload.extendedChangePercent,
          extendedTime: payload.extendedTime,
        };
        setStockSessions((current) => {
          const previous = current[ticker];
          if (
            previous &&
            previous.session === sessionQuote.session &&
            previous.extendedPrice === sessionQuote.extendedPrice
          ) {
            return current;
          }
          return { ...current, [ticker]: sessionQuote };
        });
        return;
      }

      const isLegacyBar = payload.type === 'bar' && payload.timeframe === undefined;
      if (
        (payload.type !== 'bars' && payload.type !== 'bar') ||
        payload.symbol === undefined ||
        (!isLegacyBar && payload.timeframe === undefined)
      ) {
        return;
      }

      // A legacy `bar` is known to be one minute even though the old relay did
      // not include a timeframe. It is rolled into every matching stock pane.
      // New relays batch every revised canonical tail row by exact timeframe.
      const parsedBars = parseCanonicalStockCandles(
        payload.type === 'bars' ? payload.candles : [payload],
      );
      if (!parsedBars) return;
      const bars = parsedBars as Candle[];
      const authoritativeReplaceFrom =
        payload.type === 'bars' &&
        Number.isSafeInteger(payload.replaceFrom) &&
        (payload.replaceFrom as number) > 0
          ? (payload.replaceFrom as number)
          : null;
      if (!isLegacyBar && authoritativeReplaceFrom !== null) {
        const seriesKey = stockSeriesKey(payloadSubscription(payload.symbol, payload.timeframe!));
        const paneSymbol = paneSymbolBySeriesKey.get(seriesKey);
        if (paneSymbol) {
          candleSeriesAuthorityTracker.advance(
            paneCandleSeriesKey({
              symbol: paneSymbol,
              timeframe: payload.timeframe!,
              tradingHours: payloadTradingHours,
            }),
          );
        }
      }
      if (!isLegacyBar) {
        const repair = repairs.get(
          stockSeriesKey(payloadSubscription(payload.symbol, payload.timeframe!)),
        );
        if (repair) {
          if (authoritativeReplaceFrom !== null) {
            repair.bufferedReplaceFrom = Math.min(
              repair.bufferedReplaceFrom ?? Number.POSITIVE_INFINITY,
              authoritativeReplaceFrom,
            );
            repair.bufferedCandles = repair.bufferedCandles.filter(
              (candle) => candle.time < authoritativeReplaceFrom,
            );
          }
          repair.bufferedCandles = mergeOrderedCandleSeries(
            repair.bufferedCandles,
            bars,
            { maximumLength: MAX_CANDLE_SERIES_LENGTH },
          ).candles;
          if (bars.length > 0) {
            // A slower opening request must not replace a newer streamed tail.
            // The repair still reconciles history and grants feed authority.
            candleSeriesAuthorityTracker.advance(paneCandleSeriesKey(getRepairPaneSeries(repair)));
          }
        }
      }
      if (bars.length === 0 && authoritativeReplaceFrom === null) return;
      const legacyBar = isLegacyBar ? bars[0]! : null;
      const previousLegacyBar =
        legacyBar === null ? undefined : legacyStockBarBySymbolRef.current.get(payload.symbol);
      const shouldApplyLegacyBar =
        legacyBar === null ||
        previousLegacyBar === undefined ||
        (legacyBar.time >= previousLegacyBar.time &&
          stockCandleRevision(legacyBar) !== stockCandleRevision(previousLegacyBar));
      if (legacyBar !== null && shouldApplyLegacyBar) {
        legacyStockBarBySymbolRef.current.set(payload.symbol, legacyBar);
      }

      setChartPanes((previous) => {
        let panesChanged = false;
        const next = previous.map((pane, paneIndex) => {
          if (
            !isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ||
            stripExchangePrefix(pane.symbol) !== payload.symbol ||
            (!isLegacyBar && pane.timeframe !== payload.timeframe) ||
            // A legacy bar carries no session and is a regular print, so it skips extended panes.
            getPaneStockSubscription(pane).tradingHours !== payloadTradingHours
          ) {
            return pane;
          }
          // OHLCV proves only that rows were returned. An explicit status event
          // alone decides whether the canonical refresh was fresh. Old relays
          // have no such status, so their compatible legacy bars stay degraded.
          const nextFeedStatus = isLegacyBar ? ('degraded' as const) : pane.feedStatus;
          const nextCandlesConfirmed = isLegacyBar ? false : pane.candlesConfirmed;
          const nextConfirmedThrough = isLegacyBar ? null : pane.confirmedThrough;

          if (!shouldApplyLegacyBar) {
            if (
              pane.feedStatus === nextFeedStatus &&
              pane.candlesConfirmed === nextCandlesConfirmed &&
              pane.confirmedThrough === nextConfirmedThrough
            ) {
              return pane;
            }
            panesChanged = true;
            return {
              ...pane,
              candlesConfirmed: nextCandlesConfirmed,
              confirmedThrough: nextConfirmedThrough,
              feedStatus: nextFeedStatus,
            };
          }

          let nextCandles =
            authoritativeReplaceFrom === null
              ? pane.candles
              : pane.candles.filter(
                  (candle) => candle.time < authoritativeReplaceFrom,
                );
          for (const bar of bars) {
            const update = isLegacyBar
              ? applyLegacyStockMinuteCandle(
                  nextCandles,
                  bar,
                  timeframeToMilliseconds(pane.timeframe),
                  previousLegacyBar,
                )
              : applyCanonicalStockCandle(nextCandles, bar);
            if (update.candles === nextCandles) continue;
            nextCandles = update.candles;
          }

          const droppedFromStart = Math.max(
            0,
            nextCandles.length - MAX_CANDLE_SERIES_LENGTH,
          );
          if (droppedFromStart > 0) {
            nextCandles = nextCandles.slice(droppedFromStart);
          }

          if (nextCandles === pane.candles) {
            if (
              pane.feedStatus === nextFeedStatus &&
              pane.candlesConfirmed === nextCandlesConfirmed &&
              pane.confirmedThrough === nextConfirmedThrough
            ) {
              return pane;
            }
            panesChanged = true;
            return {
              ...pane,
              candlesConfirmed: nextCandlesConfirmed,
              confirmedThrough: nextConfirmedThrough,
              feedStatus: nextFeedStatus,
            };
          }

          panesChanged = true;
          return {
            ...pane,
            candles: nextCandles,
            candlesConfirmed: nextCandlesConfirmed,
            confirmedThrough: nextConfirmedThrough,
            feedStatus: nextFeedStatus,
            loading: nextCandles.length === 0 ? pane.loading : false,
            error: nextCandles.length === 0 ? pane.error : null,
            viewRange: getStockNextViewRange(pane, paneIndex, nextCandles, false),
          };
        });
        return panesChanged ? next : previous;
      });
    };
    const connection = connectStockStream({
      url: `${STOCK_STREAM_ENDPOINT}?${streamParams}`,
      onMessage: handleStreamMessage,
      onError: handleStreamError,
      retryState: stockStreamRetryRef.current,
    });

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      repairs.abortAll();
      connection.close();
    };
  }, [stockSeriesRequestKey]);

  const getPointerArea = (paneIndex: number, x: number, y: number): ChartPointerArea => {
    const { chartArea, crosshairAreas, timeScaleArea } =
      chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const right = chartArea.left + chartArea.width;
    const bottom = chartArea.top + chartArea.height;
    const paneAreas = crosshairAreas.length > 0 ? crosshairAreas : [chartArea];
    const priceScalePosition =
      paneStatesRef.current[paneIndex]?.priceScaleAppearance.position ??
      DEFAULT_PRICE_SCALE_APPEARANCE.position;

    if (chartArea.width <= 0 || chartArea.height <= 0) return 'outside';

    if (
      y >= chartArea.top &&
      y <= bottom &&
      (priceScalePosition === 'left' ? x >= 0 && x <= chartArea.left : x >= right)
    ) {
      return 'price-scale';
    }
    if (
      paneAreas.some(
        (area) =>
          x >= area.left &&
          x <= area.left + area.width &&
          y >= area.top &&
          y <= area.top + area.height
      )
    ) {
      return 'plot';
    }
    if (
      x >= timeScaleArea.left &&
      x <= timeScaleArea.left + timeScaleArea.width &&
      y >= timeScaleArea.top &&
      y <= timeScaleArea.top + timeScaleArea.height
    ) {
      return 'time-scale';
    }

    return 'outside';
  };

  // Bounds of an indicator sub-pane surface, or null when the pane has not painted yet.
  const getIndicatorSurfaceBounds = (paneIndex: number, indicatorId: string) =>
    indicatorPaneBoundsRefs.current[paneIndex]?.[indicatorId] ?? null;

  // Plot area of a drawing surface: price pane by default, indicator sub-pane when
  // `indicatorId` is provided.
  const getSurfaceChartArea = (paneIndex: number, indicatorId: string | null = null): ChartCanvasArea => {
    if (indicatorId) {
      return getIndicatorSurfaceBounds(paneIndex, indicatorId)?.chartArea ?? { left: 0, top: 0, width: 0, height: 0 };
    }
    return (chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds()).chartArea;
  };

  const getCurrentPriceRange = (paneIndex: number, indicatorId: string | null = null): PriceRange | null => {
    if (indicatorId) {
      const bounds = getIndicatorSurfaceBounds(paneIndex, indicatorId);
      if (bounds && Number.isFinite(bounds.minValue) && Number.isFinite(bounds.maxValue) && bounds.maxValue > bounds.minValue) {
        return { minPrice: bounds.minValue, maxPrice: bounds.maxValue };
      }
      return null;
    }

    const pane = paneStatesRef.current[paneIndex];
    const manual = pane?.manualPriceRange ?? null;
    if (manual && manual.maxPrice > manual.minPrice) return manual;

    const { minPrice, maxPrice } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    if (Number.isFinite(minPrice) && Number.isFinite(maxPrice) && maxPrice > minPrice) {
      return { minPrice, maxPrice };
    }

    return null;
  };

  const toggleAutoPriceScale = (paneIndex: number) => {
    const currentPriceRange = getCurrentPriceRange(paneIndex);
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => {
      if (pane.lockedPriceToBarRatio || !currentPriceRange) return pane;

      return {
        ...pane,
        manualPriceRange: pane.manualPriceRange ? null : { ...currentPriceRange },
      };
    });
    closeScaleSettingsMenu(paneIndex);
  };

  const togglePriceToBarRatioLock = (paneIndex: number) => {
    const currentPriceRange = getCurrentPriceRange(paneIndex);
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => {
      if (pane.lockedPriceToBarRatio) {
        return { ...pane, lockedPriceToBarRatio: null };
      }
      if (!currentPriceRange) return pane;

      return {
        ...pane,
        lockedPriceToBarRatio: getPriceToBarRatio(currentPriceRange, pane.viewRange),
        manualPriceRange: { ...currentPriceRange },
      };
    });
    closeScaleSettingsMenu(paneIndex);
  };

  const toggleScalePriceChartOnly = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      scalePriceChartOnly: !pane.scalePriceChartOnly,
    }));
    closeScaleSettingsMenu(paneIndex);
  };

  const toggleInvertPriceScale = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      invertPriceScale: !pane.invertPriceScale,
    }));
    closeScaleSettingsMenu(paneIndex);
  };

  const selectPriceScaleMode = (paneIndex: number, priceScaleMode: PriceScaleMode) => {
    setActivePaneIndex(paneIndex);
    if (paneStatesRef.current[paneIndex]?.priceScaleMode !== priceScaleMode) {
      setRailZoomHistory((history) => history.filter((entry) => entry.paneIndex !== paneIndex));
      setRailZoomActive(false);
      railZoomDragRef.current = null;
      updateRailZoomMarquee(null);
    }
    updatePaneState(paneIndex, (pane) =>
      pane.priceScaleMode === priceScaleMode
        ? pane
        : {
            ...pane,
            priceScaleMode,
            lockedPriceToBarRatio: null,
            manualPriceRange: null,
          }
    );
    closeScaleSettingsMenu(paneIndex);
  };

  const togglePriceScaleAppearance = (
    paneIndex: number,
    key: PriceScaleAppearanceToggle,
    closeMenu = true
  ) => {
    if (!livePaneStatesRef.current[paneIndex]) return;
    recordChartHistory('change chart settings');
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      priceScaleAppearance: {
        ...pane.priceScaleAppearance,
        [key]: !pane.priceScaleAppearance[key],
      },
    }));
    if (closeMenu) closeScaleSettingsMenu(paneIndex);
  };

  const setPriceScaleAppearanceValue = (
    paneIndex: number,
    key: PriceScaleAppearanceToggle,
    checked: boolean
  ) => {
    const pane = livePaneStatesRef.current[paneIndex];
    if (!pane || pane.priceScaleAppearance[key] === checked) return;
    recordChartHistory('change chart settings');
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      priceScaleAppearance: {
        ...pane.priceScaleAppearance,
        [key]: checked,
      },
    }));
  };

  /**
   * The non-boolean half of `priceScaleAppearance` — the last-price line's colour and
   * thickness. Separate from `setPriceScaleAppearanceValue` because that one is typed to
   * the boolean toggles, and widening it would let a checkbox write a colour.
   */
  const setLastPriceLineStyle = (
    paneIndex: number,
    patch: Partial<Pick<PriceScaleAppearance, 'lastPriceLineColor' | 'lastPriceLineWidth'>>
  ) => {
    const pane = livePaneStatesRef.current[paneIndex];
    if (!pane) return;
    const unchanged = (Object.keys(patch) as Array<keyof typeof patch>).every(
      (key) => pane.priceScaleAppearance[key] === patch[key]
    );
    if (unchanged) return;
    recordChartHistory('change chart settings');
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (current) => ({
      ...current,
      priceScaleAppearance: { ...current.priceScaleAppearance, ...patch },
    }));
  };

  const movePriceScale = (paneIndex: number) => {
    if (!livePaneStatesRef.current[paneIndex]) return;
    recordChartHistory('change chart settings');
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      priceScaleAppearance: {
        ...pane.priceScaleAppearance,
        position: pane.priceScaleAppearance.position === 'right' ? 'left' : 'right',
      },
    }));
    closeScaleSettingsMenu(paneIndex);
  };

  const openMorePriceScaleSettings = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    closeScaleSettingsMenu(paneIndex, false);
    setOpenMenu(null);
    setSettingsTab('scales');
    setHeaderPanel('settings');
  };

  const getScaleValueAtY = (
    paneIndex: number,
    y: number,
    range: PriceRange,
    indicatorId: string | null = null
  ) => {
    const chartArea = getSurfaceChartArea(paneIndex, indicatorId);
    const invertPriceScale = indicatorId === null && paneStatesRef.current[paneIndex]?.invertPriceScale === true;
    return chartYToPrice(y, range, chartArea, invertPriceScale);
  };

  const getScaleValueForPrice = (
    paneIndex: number,
    price: number,
    indicatorId: string | null = null
  ) => {
    if (indicatorId) return price;

    const pane = paneStatesRef.current[paneIndex];
    const bounds = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    return priceToScaleValue(
      price,
      pane?.priceScaleMode ?? DEFAULT_PRICE_SCALE_MODE,
      bounds.priceScaleBase
    );
  };

  const getPriceAtY = (paneIndex: number, y: number, range: PriceRange, indicatorId: string | null = null) => {
    const scaleValue = getScaleValueAtY(paneIndex, y, range, indicatorId);
    if (indicatorId) return scaleValue;

    const pane = paneStatesRef.current[paneIndex];
    const bounds = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    return scaleValueToPrice(
      scaleValue,
      pane?.priceScaleMode ?? DEFAULT_PRICE_SCALE_MODE,
      bounds.priceScaleBase
    );
  };

  const getTimeForLogicalIndex = (paneIndex: number, logicalIndex: number) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane?.candles.length) return undefined;

    return getTimeAtVirtualIndex(logicalIndex, pane.candles, timeframeToMilliseconds(pane.timeframe));
  };
  const attachAnchorTime = (paneIndex: number, anchor: ChartDrawingAnchor): ChartDrawingAnchor => {
    const time = getTimeForLogicalIndex(paneIndex, anchor.logicalIndex);
    return Number.isFinite(time) ? { ...anchor, time } : { ...anchor };
  };
  const getCurrentAnchorLogicalIndex = (paneIndex: number, anchor: ChartDrawingAnchor) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane?.candles.length) return anchor.logicalIndex;

    return getDrawingAnchorLogicalIndex(anchor, pane.candles, timeframeToMilliseconds(pane.timeframe));
  };
  // Also for the points of a drawing in progress: the bars can change between two clicks (another
  // timeframe, older history), and `createChartDrawing` dates every anchor from its index.
  const getCurrentTimeframeAnchors = (paneIndex: number, anchors: ChartDrawingAnchor[]) =>
    cloneDrawingAnchors(anchors).map((anchor) => ({
      ...anchor,
      logicalIndex: getCurrentAnchorLogicalIndex(paneIndex, anchor),
    }));
  // A surface's price scale as the parallel channel's anchor math needs it: the channel keeps its
  // offset in scale space, so its rails stay straight on log and percent scales too.
  const getDrawingChannelScale = (paneIndex: number, indicatorId: string | null): ChannelScale => {
    const pane = paneStatesRef.current[paneIndex];
    const bounds = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const mode = indicatorId ? DEFAULT_PRICE_SCALE_MODE : pane?.priceScaleMode ?? DEFAULT_PRICE_SCALE_MODE;
    return {
      toScale: (price) => priceToScaleValue(price, mode, bounds.priceScaleBase),
      fromScale: (value) => scaleValueToPrice(value, mode, bounds.priceScaleBase),
    };
  };
  // TradingView stores a regression trend by bar. The anchors that moved snap to the bar under
  // them, and every anchor takes the fitted price at its end so the Coordinates tab and the axis
  // name the line's own values; the painter still refits on every frame. An anchor that did not
  // move keeps its stored time, even outside the loaded bars. Returns null when both ends land on
  // one bar, which leaves nothing to fit.
  const fitRegressionTrendAnchors = (
    paneIndex: number,
    anchors: ChartDrawingAnchor[],
    { moved, keepSpan = false }: { moved?: number; keepSpan?: boolean } = {}
  ): ChartDrawingAnchor[] | null => {
    const candles = paneStatesRef.current[paneIndex]?.candles ?? [];
    if (candles.length === 0) return anchors;

    const isMoved = (position: number) => moved === undefined || moved === position;
    // Read through each anchor's time: a pending point placed before older history loaded still
    // names the bar that was clicked.
    let bars = anchors.map((anchor, position) => {
      const index = getCurrentAnchorLogicalIndex(paneIndex, anchor);
      if (!isMoved(position)) return index;
      return keepSpan ? Math.floor(index) : snapRegressionTrendLogicalIndex(index, candles.length);
    });
    if (keepSpan) {
      // A body drag keeps its span: past the last bar it stops instead of squeezing one end.
      const overshoot = Math.max(...bars) - (candles.length - 1);
      if (overshoot > 0) bars = bars.map((bar) => bar - overshoot);
    }
    const [first, second] = bars;
    if (first !== undefined && second !== undefined && Math.floor(first) === Math.floor(second)) return null;

    const regression =
      first !== undefined && second !== undefined ? computeRegressionTrend(candles, first, second) : null;
    const firstIsStart = first === undefined || second === undefined || first <= second;
    return anchors.map((anchor, position) => {
      const atStart = (position === 0) === firstIsStart;
      const price = regression ? (atStart ? regression.startPrice : regression.endPrice) : anchor.price;
      // An anchor that did not move is only rebased onto this timeframe's index, which maps
      // back to the same time wherever the caller re-attaches it.
      return isMoved(position)
        ? attachAnchorTime(paneIndex, { logicalIndex: bars[position]!, price })
        : { ...anchor, logicalIndex: bars[position]!, price };
    });
  };

  useEffect(() => {
    if (!drawingsStorageLoadedRef.current) return;

    const findMetadata = () => {
      const found = new Map<string, FoundDrawingMetadata>();
      for (const drawing of drawingsRef.current) {
        const pane = paneStatesRef.current[drawing.paneIndex];
        // Candles only exist once the pane has fetched data for its settled symbol, so this
        // is also the earliest point at which a pre-scoping drawing can be attributed to the
        // right instrument. Waiting matters: the drawings hydrate effect runs before the
        // layout/?symbol= restore, where pane.symbol is still the initial default.
        if (!pane?.candles.length || pane.symbol.length === 0) continue;
        // A drawing of another symbol waits for its own bars.
        if (drawing.symbol.length > 0 && drawing.symbol !== pane.symbol) continue;

        const needsAnchorTimes = !drawing.anchors.every((anchor) => Number.isFinite(anchor.time));
        if (drawing.symbol.length > 0 && !needsAnchorTimes) continue;

        found.set(drawing.id, {
          symbol: pane.symbol,
          hadSymbol: drawing.symbol.length > 0,
          ...(needsAnchorTimes
            ? {
                anchorTimes: drawing.anchors.map((anchor) => {
                  if (Number.isFinite(anchor.time)) return null;
                  const { logicalIndex, time } = attachAnchorTime(drawing.paneIndex, anchor);
                  return time === undefined ? null : { logicalIndex, time };
                }),
              }
            : {}),
        });
      }
      return found;
    };
    if (findMetadata().size === 0) return;

    // What another tab has worked out first counts, before this tab's own answer.
    applyDrawingMetadata(readDrawingMetadata().metadata);
    const found = findMetadata();
    if (found.size > 0) saveDrawingMetadata(found);
  }, [chartPanes]);

  const getSnappedCrosshairPosition = (paneIndex: number, x: number) => {
    const pane = paneStatesRef.current[paneIndex];
    const { chartArea } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    if (!pane || chartArea.width <= 0) {
      return { x, logicalIndex: 0 };
    }

    const candleSpacing = chartArea.width / Math.max(1, pane.viewRange.candlesPerView);
    const rawLogicalIndex =
      pane.viewRange.startIndex +
      clamp((x - chartArea.left) / Math.max(1, chartArea.width), 0, 1) * pane.viewRange.candlesPerView;
    const visibleStartIndex = Math.floor(pane.viewRange.startIndex);
    const visibleEndIndex = Math.max(visibleStartIndex, Math.ceil(pane.viewRange.endIndex) - 1);
    const logicalIndex = clamp(Math.floor(rawLogicalIndex), visibleStartIndex, visibleEndIndex);
    const snappedX = chartArea.left + (logicalIndex - pane.viewRange.startIndex + 0.5) * candleSpacing;

    return {
      x: clamp(snappedX, chartArea.left, chartArea.left + chartArea.width),
      logicalIndex,
    };
  };

  const getEffectiveDrawingMagnetMode = (
    event?: Pick<React.MouseEvent<HTMLCanvasElement>, 'ctrlKey' | 'metaKey'>
  ): DrawingMagnetMode => {
    const modifierActive = Boolean(event?.ctrlKey || event?.metaKey);
    if (!modifierActive) return drawingMagnetMode;
    return drawingMagnetMode === 'off' ? 'weak' : 'off';
  };
  const getMagnetizedDrawingAnchorAtPoint = (
    paneIndex: number,
    x: number,
    y: number,
    mode: DrawingMagnetMode,
    currentPriceRange: PriceRange,
    chartArea: ChartCanvasArea,
    indicatorId: string | null = null
  ): ChartDrawingAnchor | null => {
    if (mode === 'off') return null;

    const pane = paneStatesRef.current[paneIndex];
    if (!pane?.candles.length || chartArea.width <= 0 || chartArea.height <= 0) return null;

    const rawLogicalIndex =
      pane.viewRange.startIndex +
      clamp((x - chartArea.left) / Math.max(1, chartArea.width), 0, 1) * pane.viewRange.candlesPerView;
    if (rawLogicalIndex < 0 || rawLogicalIndex >= pane.candles.length) return null;

    const yForPrice = (price: number) =>
      priceToChartY(
        getScaleValueForPrice(paneIndex, price, indicatorId),
        currentPriceRange,
        chartArea,
        indicatorId === null && pane.invertPriceScale
      );
    const xForLogicalIndex = (logicalIndex: number) =>
      chartArea.left +
      ((logicalIndex - pane.viewRange.startIndex) / Math.max(1, pane.viewRange.candlesPerView)) * chartArea.width;
    const firstCandidateIndex = Math.max(0, Math.floor(rawLogicalIndex) - 1);
    const lastCandidateIndex = Math.min(pane.candles.length - 1, Math.ceil(rawLogicalIndex) + 1);
    let bestCandidate: { distance: number; logicalIndex: number; price: number } | null = null;

    // On indicator sub-panes the magnet snaps to the indicator's plotted values,
    // mirroring TradingView; on the price pane it snaps to candle OHLC.
    const indicatorLines = indicatorId
      ? paneIndicatorSeries[paneIndex]?.[indicatorId]?.lines ?? []
      : null;

    for (let index = firstCandidateIndex; index <= lastCandidateIndex; index += 1) {
      const candle = pane.candles[index];
      if (!candle) continue;

      const logicalIndex = index + 0.5;
      const candleX = xForLogicalIndex(logicalIndex);
      const candidateValues = indicatorLines
        ? indicatorLines.filter((line) => !line.hidden).map((line) => line.values[index])
        : [candle.open, candle.high, candle.low, candle.close];
      for (const price of candidateValues) {
        if (price === null || price === undefined || !Number.isFinite(price)) continue;

        const distance = Math.hypot(candleX - x, yForPrice(price) - y);
        if (!bestCandidate || distance < bestCandidate.distance) {
          bestCandidate = { distance, logicalIndex, price };
        }
      }
    }

    if (!bestCandidate) return null;

    const candleSpacing = chartArea.width / Math.max(1, pane.viewRange.candlesPerView);
    const weakTolerance = Math.max(DRAWING_MAGNET_WEAK_TOLERANCE_PX, Math.min(32, candleSpacing * 0.6));
    if (mode === 'weak' && bestCandidate.distance > weakTolerance) return null;

    return {
      logicalIndex: bestCandidate.logicalIndex,
      price: bestCandidate.price,
      time: getTimeAtVirtualIndex(bestCandidate.logicalIndex, pane.candles, timeframeToMilliseconds(pane.timeframe)),
    };
  };
  const getDrawingAnchorAtPoint = (
    paneIndex: number,
    x: number,
    y: number,
    magnetMode: DrawingMagnetMode = drawingMagnetMode,
    indicatorId: string | null = null
  ): ChartDrawingAnchor | null => {
    const pane = paneStatesRef.current[paneIndex];
    const currentPriceRange = getCurrentPriceRange(paneIndex, indicatorId);
    const chartArea = getSurfaceChartArea(paneIndex, indicatorId);
    // A pane whose bars are still loading keeps its last bounds, but no point on it has a time yet.
    if (!pane?.candles.length) return null;
    if (!currentPriceRange || chartArea.width <= 0 || chartArea.height <= 0) return null;

    const magnetizedAnchor = getMagnetizedDrawingAnchorAtPoint(
      paneIndex,
      x,
      y,
      magnetMode,
      currentPriceRange,
      chartArea,
      indicatorId
    );
    if (magnetizedAnchor) return magnetizedAnchor;

    const logicalIndex =
      pane.viewRange.startIndex +
      clamp((x - chartArea.left) / Math.max(1, chartArea.width), 0, 1) * pane.viewRange.candlesPerView;

    return {
      logicalIndex,
      price: getPriceAtY(paneIndex, y, currentPriceRange, indicatorId),
      time: getTimeAtVirtualIndex(logicalIndex, pane.candles, timeframeToMilliseconds(pane.timeframe)),
    };
  };

  const getDrawingPointForAnchor = (
    paneIndex: number,
    anchor: ChartDrawingAnchor,
    indicatorId: string | null = null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    const currentPriceRange = getCurrentPriceRange(paneIndex, indicatorId);
    const chartArea = getSurfaceChartArea(paneIndex, indicatorId);
    if (!pane || !currentPriceRange || chartArea.width <= 0 || chartArea.height <= 0) return null;

    const logicalIndex = getDrawingAnchorLogicalIndex(anchor, pane.candles, timeframeToMilliseconds(pane.timeframe));

    return {
      x: chartArea.left + ((logicalIndex - pane.viewRange.startIndex) / Math.max(1, pane.viewRange.candlesPerView)) * chartArea.width,
      y: priceToChartY(
        getScaleValueForPrice(paneIndex, anchor.price, indicatorId),
        currentPriceRange,
        chartArea,
        indicatorId === null && pane.invertPriceScale
      ),
    };
  };

  // The regression trend's fit on this surface, projected, for hit testing. The same model the
  // painter draws, from the same candles.
  const getRegressionTrendHitModel = (paneIndex: number, drawing: ChartDrawing, indicatorId: string | null) => {
    const pane = paneStatesRef.current[paneIndex];
    const [firstAnchor, secondAnchor] = drawing.anchors;
    if (!pane || !firstAnchor || !secondAnchor) return null;

    const firstIndex = getCurrentAnchorLogicalIndex(paneIndex, firstAnchor);
    const secondIndex = getCurrentAnchorLogicalIndex(paneIndex, secondAnchor);
    const regression = computeRegressionTrend(pane.candles, firstIndex, secondIndex);
    if (!regression) return null;

    const band = REGRESSION_TREND_DEVIATION * regression.deviation;
    const at = (index: number, price: number) =>
      getDrawingPointForAnchor(paneIndex, { logicalIndex: index + 0.5, price }, indicatorId);
    const { startIndex, endIndex, startPrice, endPrice } = regression;
    const baseStart = at(startIndex, startPrice);
    const baseEnd = at(endIndex, endPrice);
    const upStart = at(startIndex, startPrice + band);
    const upEnd = at(endIndex, endPrice + band);
    const downStart = at(startIndex, startPrice - band);
    const downEnd = at(endIndex, endPrice - band);
    if (!baseStart || !baseEnd || !upStart || !upEnd || !downStart || !downEnd) return null;

    const screen = getRegressionTrendScreenModel(
      { base: [baseStart, baseEnd], up: [upStart, upEnd], down: [downStart, downEnd] },
      drawing.extend,
      getSurfaceChartArea(paneIndex, indicatorId)
    );
    // The handles sit on the fitted line at each anchor's bar: anchor 0 is `start` whichever end
    // of the fit it is on.
    const firstIsStart = firstIndex <= secondIndex;
    const handles: Array<{ target: DrawingHitTarget; point: { x: number; y: number } }> = [
      { target: 'start', point: firstIsStart ? screen.baseStart : screen.baseEnd },
      { target: 'end', point: firstIsStart ? screen.baseEnd : screen.baseStart },
    ];
    return { screen, handles };
  };
  // The grab targets a drawing offers: its anchors, except where the tool derives its handles.
  const getDrawingHandleTargets = (
    paneIndex: number,
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    indicatorId: string | null
  ): Array<{ target: DrawingHitTarget; point: { x: number; y: number } }> => {
    if (drawing.kind === 'parallel-channel') return getParallelChannelHandles(points);
    if (drawing.kind === 'regression-trend') {
      const model = getRegressionTrendHitModel(paneIndex, drawing, indicatorId);
      if (model) return model.handles;
    }
    return points.flatMap((point, index) => {
      const target = getDrawingHitTargetForAnchorIndex(index);
      return target ? [{ target, point }] : [];
    });
  };
  // A surface's value format, as its paint pass hands it to the drawings.
  const getSurfaceValueFormat = (paneIndex: number, indicatorId: string | null) => {
    if (indicatorId) return { formatValue: formatIndicatorNumber, priceTick: POSITION_PRICE_TICK };

    const pane = paneStatesRef.current[paneIndex];
    const decimals = getPriceDecimals(pane?.symbol ?? '', pane?.candles.at(-1)?.close ?? 0);
    return { formatValue: (value: number) => formatPrice(value, decimals), priceTick: 10 ** -decimals };
  };
  // Where the trend line's stats card sits, for hit testing: TradingView treats the card as part
  // of the drawing, so pointing at it grabs the line.
  const getTrendStatsCardRect = (
    paneIndex: number,
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    indicatorId: string | null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    const [firstAnchor, secondAnchor] = drawing.anchors;
    const [start, end] = points;
    if (!pane || !firstAnchor || !secondAnchor || !start || !end) return null;

    const intervalMs = timeframeToMilliseconds(pane.timeframe);
    const firstBar = Math.floor(getCurrentAnchorLogicalIndex(paneIndex, firstAnchor));
    const secondBar = Math.floor(getCurrentAnchorLogicalIndex(paneIndex, secondAnchor));
    const { formatValue, priceTick } = getSurfaceValueFormat(paneIndex, indicatorId);
    const rows = buildDrawingStatsRows({
      stats: drawing.stats,
      firstPrice: firstAnchor.price,
      secondPrice: secondAnchor.price,
      firstBar,
      secondBar,
      spanMs:
        getTimeAtVirtualIndex(secondBar, pane.candles, intervalMs) -
        getTimeAtVirtualIndex(firstBar, pane.candles, intervalMs),
      spanInDays: intervalMs >= 86_400_000,
      start,
      end,
      priceTick,
      formatPrice: formatValue,
    });
    return getDrawingStatsCardLayout(
      rows.map((row) => measureDrawingStatsText(row.text)),
      start,
      end,
      drawing.stats.position,
      getSurfaceChartArea(paneIndex, indicatorId)
    );
  };

  const getTextDrawingModelForHitTest = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>) =>
    getTextDrawingRenderModel(drawing, points, {
      mutedTextColor: '#9598a1',
      popupVisible:
        selectedDrawingIdRef.current === drawing.id || drawingTextEditorRef.current?.drawingId === drawing.id,
    });

  const hitTestTextDrawingAt = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    x: number,
    y: number,
    tolerance: number
  ): boolean => {
    const model = getTextDrawingModelForHitTest(drawing, points);
    if (
      model.hitRects.some(
        (rect) =>
          x >= rect.x - tolerance && x <= rect.x + rect.w + tolerance && y >= rect.y - tolerance && y <= rect.y + rect.h + tolerance
      )
    ) {
      return true;
    }
    return model.hitSegments.some((segment) => getDistanceToSegment(x, y, segment.start, segment.end) <= tolerance);
  };

  const getTableCellAtPoint = (
    drawing: ChartDrawing,
    paneIndex: number,
    x: number,
    y: number
  ): { row: number; col: number } | null => {
    if (drawing.kind !== 'table') return null;

    const points = drawing.anchors
      .map((anchor) => getDrawingPointForAnchor(paneIndex, anchor, drawing.indicatorId ?? null))
      .filter((point): point is { x: number; y: number } => point !== null);
    const model = getTextDrawingModelForHitTest(drawing, points);
    if (!model.tableCellRects) return null;

    for (let row = 0; row < model.tableCellRects.length; row += 1) {
      const rowRects = model.tableCellRects[row]!;
      for (let col = 0; col < rowRects.length; col += 1) {
        const rect = rowRects[col]!;
        if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
          return { row, col };
        }
      }
    }
    return null;
  };

  const hitTestForecastDrawingAt = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    paneIndex: number,
    x: number,
    y: number
  ): boolean => {
    const tolerance = DRAWING_HIT_TOLERANCE;

    if (isPositionDrawingTool(drawing.kind)) {
      const [entry, entryEnd, target, stop] = points;
      if (!entry || !entryEnd || !target || !stop) return false;

      const left = Math.min(entry.x, entryEnd.x);
      const right = Math.max(entry.x, entryEnd.x);
      const top = Math.min(target.y, stop.y);
      const bottom = Math.max(target.y, stop.y);
      return x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance;
    }

    if (drawing.kind === 'forecast') {
      const [start, end] = points;
      if (!start || !end) return false;

      const curve = sampleForecastCurve(start, end);
      for (let index = 0; index < curve.length - 1; index += 1) {
        if (getDistanceToSegment(x, y, curve[index]!, curve[index + 1]!) <= tolerance) return true;
      }
      return false;
    }

    if (drawing.kind === 'bars-pattern') {
      const [start, end] = points;
      if (!start || !end) return false;

      const bars = drawing.patternBars ?? [];
      const firstIndex = getCurrentAnchorLogicalIndex(paneIndex, drawing.anchors[0]!);
      const secondIndex = getCurrentAnchorLogicalIndex(paneIndex, drawing.anchors[1]!);
      const leftAnchorIndex = firstIndex <= secondIndex ? 0 : 1;
      const baseAnchor = drawing.anchors[leftAnchorIndex]!;
      const baseLogicalIndex = leftAnchorIndex === 0 ? firstIndex : secondIndex;
      let minPrice = baseAnchor.price;
      let maxPrice = baseAnchor.price;
      bars.forEach((bar) => {
        minPrice = Math.min(minPrice, baseAnchor.price + bar.low);
        maxPrice = Math.max(maxPrice, baseAnchor.price + bar.high);
      });
      const topPoint = getDrawingPointForAnchor(
        paneIndex,
        { logicalIndex: baseLogicalIndex, price: maxPrice },
        drawing.indicatorId ?? null
      );
      const bottomPoint = getDrawingPointForAnchor(
        paneIndex,
        { logicalIndex: baseLogicalIndex, price: minPrice },
        drawing.indicatorId ?? null
      );
      if (!topPoint || !bottomPoint) return false;

      const left = Math.min(start.x, end.x);
      const right = Math.max(start.x, end.x);
      return x >= left - tolerance && x <= right + tolerance && y >= topPoint.y - tolerance && y <= bottomPoint.y + tolerance;
    }

    if (drawing.kind === 'ghost-feed') {
      for (let index = 0; index < points.length - 1; index += 1) {
        if (getDistanceToSegment(x, y, points[index]!, points[index + 1]!) <= tolerance * 2) return true;
      }
      return false;
    }

    if (drawing.kind === 'projection') {
      const [apex, first, second] = points;
      if (!apex || !first || !second) return false;

      const polygon = buildProjectionSectorPolygon(apex, first, second);
      if (isPointInPolygon(x, y, polygon)) return true;
      for (let index = 0; index < polygon.length - 1; index += 1) {
        if (getDistanceToSegment(x, y, polygon[index]!, polygon[index + 1]!) <= tolerance) return true;
      }
      return false;
    }

    if (drawing.kind === 'anchored-vwap') {
      const anchor = drawing.anchors[0];
      const paneCandles = paneStatesRef.current[paneIndex]?.candles;
      if (!anchor || !paneCandles || paneCandles.length === 0) return false;

      const series = computeAnchoredVwap(paneCandles, getCurrentAnchorLogicalIndex(paneIndex, anchor));
      const stride = Math.max(1, Math.floor(series.length / 400));
      let previous: { x: number; y: number } | null = null;
      for (let index = 0; index < series.length; index += stride) {
        const sample = series[index]!;
        const point = getDrawingPointForAnchor(paneIndex, { logicalIndex: sample.logicalIndex, price: sample.value });
        if (!point) continue;
        if (previous && getDistanceToSegment(x, y, previous, point) <= tolerance) return true;
        previous = point;
      }
      return false;
    }

    if (drawing.kind === 'fixed-volume-profile' || drawing.kind === 'anchored-volume-profile') {
      const anchor = drawing.anchors[0];
      const paneCandles = paneStatesRef.current[paneIndex]?.candles;
      if (!anchor || !paneCandles || paneCandles.length === 0 || points.length === 0) return false;

      const anchoredToEnd = drawing.kind === 'anchored-volume-profile';
      const secondAnchor = drawing.anchors[1];
      const toIndex = anchoredToEnd
        ? paneCandles.length - 1
        : secondAnchor
          ? getCurrentAnchorLogicalIndex(paneIndex, secondAnchor)
          : undefined;
      if (toIndex === undefined) return false;

      const fromIndex = getCurrentAnchorLogicalIndex(paneIndex, anchor);
      const profile = computeVolumeProfile(paneCandles, fromIndex, toIndex);
      if (!profile) return false;

      const endPoint = anchoredToEnd
        ? getDrawingPointForAnchor(paneIndex, { logicalIndex: paneCandles.length - 1, price: anchor.price })
        : points[1];
      if (!endPoint) return false;

      const topPoint = getDrawingPointForAnchor(paneIndex, { logicalIndex: fromIndex, price: profile.maxPrice });
      const bottomPoint = getDrawingPointForAnchor(paneIndex, { logicalIndex: fromIndex, price: profile.minPrice });
      if (!topPoint || !bottomPoint) return false;

      const left = Math.min(points[0]!.x, endPoint.x);
      const right = Math.max(points[0]!.x, endPoint.x);
      return x >= left - tolerance && x <= right + tolerance && y >= topPoint.y - tolerance && y <= bottomPoint.y + tolerance;
    }

    if (
      drawing.kind === 'price-range' ||
      drawing.kind === 'date-range' ||
      drawing.kind === 'date-price-range' ||
      isMeasureDrawingTool(drawing.kind)
    ) {
      const [start, end] = points;
      if (!start || !end) return false;

      const left = Math.min(start.x, end.x);
      const right = Math.max(start.x, end.x);
      const top = Math.min(start.y, end.y);
      const bottom = Math.max(start.y, end.y);
      return x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance;
    }

    return false;
  };

  const getDrawingHitResult = (
    paneIndex: number,
    x: number,
    y: number,
    indicatorId: string | null = null
  ): DrawingHitResult | null => {
    const chartArea = getSurfaceChartArea(paneIndex, indicatorId);
    if (chartArea.width <= 0 || chartArea.height <= 0) return null;

    const pane = paneStatesRef.current[paneIndex];
    const matchesSurface = (drawing: ChartDrawing) =>
      (drawing.indicatorId ?? null) === indicatorId &&
      isDrawingInIndicatorScope(drawing, indicatorScopeRef.current);
    const matchesSymbol = (drawing: ChartDrawing) =>
      pane !== undefined && shouldRenderDrawingForSymbol(drawing, pane.symbol);
    const selectedDrawing = drawingsRef.current.find(
      (drawing) =>
        drawing.id === selectedDrawingIdRef.current &&
        drawing.paneIndex === paneIndex &&
        matchesSurface(drawing) &&
        matchesSymbol(drawing)
    );
    if (selectedDrawing) {
      const selectedPoints = selectedDrawing.anchors
        .map((anchor) => getDrawingPointForAnchor(paneIndex, anchor, indicatorId))
        .filter((point): point is { x: number; y: number } => point !== null);
      for (const handle of getDrawingHandleTargets(paneIndex, selectedDrawing, selectedPoints, indicatorId)) {
        if (Math.hypot(x - handle.point.x, y - handle.point.y) <= DRAWING_HIT_TOLERANCE) {
          return { drawing: selectedDrawing, target: handle.target };
        }
      }
    }

    const drawingsForPane = drawingsRef.current
      .filter(
        (drawing) =>
          drawing.paneIndex === paneIndex &&
          matchesSurface(drawing) &&
          matchesSymbol(drawing) &&
          pane !== undefined &&
          shouldRenderDrawingForTimeframe(drawing, pane.timeframe)
      )
      .slice()
      .reverse();

    for (const drawing of drawingsForPane) {
      const points = drawing.anchors
        .map((anchor) => getDrawingPointForAnchor(paneIndex, anchor, indicatorId))
        .filter((point): point is { x: number; y: number } => point !== null);
      if (points.length < getRequiredDrawingAnchorCount(drawing.kind)) continue;

      for (const handle of getDrawingHandleTargets(paneIndex, drawing, points, indicatorId)) {
        if (Math.hypot(x - handle.point.x, y - handle.point.y) <= DRAWING_HIT_TOLERANCE) {
          return { drawing, target: handle.target };
        }
      }

      if (drawing.kind === 'regression-trend') {
        const model = getRegressionTrendHitModel(paneIndex, drawing, indicatorId);
        if (
          model &&
          ([model.screen.base, model.screen.up, model.screen.down].some(
            (segment) => getDistanceToSegment(x, y, segment.start, segment.end) <= DRAWING_HIT_TOLERANCE
          ) ||
            (drawing.fillBackground &&
              (isPointInPolygon(x, y, model.screen.upperFill) || isPointInPolygon(x, y, model.screen.lowerFill))))
        ) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (
        (drawing.kind === 'info-line' || drawing.kind === 'trend-line') &&
        (drawing.stats.alwaysShow || drawing.id === selectedDrawingIdRef.current)
      ) {
        const card = getTrendStatsCardRect(paneIndex, drawing, points, indicatorId);
        if (card && x >= card.x && x <= card.x + card.width && y >= card.y && y <= card.y + card.height) {
          return { drawing, target: 'body' };
        }
      }

      if (isFibDrawingTool(drawing.kind)) {
        const fibModel = getFibRenderModel(drawing, points, chartArea);
        if (hitTestFibRenderModel(fibModel, x, y, DRAWING_HIT_TOLERANCE)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (isPatternDrawingTool(drawing.kind)) {
        const patternModel = getPatternRenderModel(drawing, points, chartArea);
        if (hitTestPatternRenderModel(patternModel, x, y, DRAWING_HIT_TOLERANCE)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (isForecastDrawingTool(drawing.kind)) {
        if (hitTestForecastDrawingAt(drawing, points, paneIndex, x, y)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (isMeasureDrawingTool(drawing.kind)) {
        if (hitTestForecastDrawingAt(drawing, points, paneIndex, x, y)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (isShapeDrawingTool(drawing.kind)) {
        if (hitTestShapeDrawingAt(drawing, points, x, y, DRAWING_HIT_TOLERANCE)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      if (isTextDrawingTool(drawing.kind)) {
        if (hitTestTextDrawingAt(drawing, points, x, y, DRAWING_HIT_TOLERANCE)) {
          return { drawing, target: 'body' };
        }
        continue;
      }

      const renderedSegments = getDrawingRenderedSegments(drawing, points, chartArea);
      // A filled channel is grabbable anywhere inside the band, not just on its lines.
      if (isChannelDrawingTool(drawing.kind) && drawing.fillBackground) {
        const fillSegments = getChannelFillSegments(renderedSegments);
        if (
          fillSegments &&
          hitTestPolygonBody(
            [fillSegments[0].start, fillSegments[0].end, fillSegments[1].end, fillSegments[1].start],
            x,
            y,
            DRAWING_HIT_TOLERANCE
          )
        ) {
          return { drawing, target: 'body' };
        }
      }
      if (
        renderedSegments.some(
          (segment) => getDistanceToSegment(x, y, segment.start, segment.end) <= DRAWING_HIT_TOLERANCE
        )
      ) {
        return { drawing, target: 'body' };
      }
    }

    return null;
  };

  /**
   * Where the hovered-line value probe should read a surface, or null when nothing should be
   * probed: a drawing tool is armed, a drag owns the pointer, or the pointer is not resting on
   * this surface's plot. Read at paint time so the dot always agrees with the frame it lands in.
   */
  const getLineProbePointer = (paneIndex: number, indicatorId: string | null) => {
    if (activeDrawingTool) return null;
    if (drawingDragRef.current.mode !== 'none') return null;
    if (dragStateRef.current.mode !== 'none') return null;

    const hoverState = paneHoverStatesRef.current[paneIndex];
    if (!hoverState || hoverState.pointerArea !== 'plot') return null;
    if ((hoverState.indicatorId ?? null) !== indicatorId) return null;
    if (hoverState.pointerX === null || hoverState.pointerY === null) return null;

    return { x: hoverState.pointerX, y: hoverState.pointerY };
  };

  /**
   * How far into its arrival the probe dot is on one surface, 0 to 1.
   *
   * The clock starts when a surface goes from showing no dot to showing one, and restarts when
   * the dot moves to a differently coloured line, so sliding along the same line does not keep
   * re-fading it. A surface with nothing to show forgets its clock, so the next hover animates
   * again.
   *
   * Kept in a ref rather than state: this runs inside the paint, and a transition that re-rendered
   * React sixty times a second would cost far more than the dot it draws.
   */
  const getLineProbeProgress = (surfaceKey: string, probe: LineProbeHit | null) => {
    const transitions = lineProbeTransitionsRef.current;
    if (!probe) {
      transitions.delete(surfaceKey);
      return 0;
    }

    const now = Date.now();
    const current = transitions.get(surfaceKey);
    const continuing = current !== undefined && current.color === probe.color;
    const startedAt = continuing ? current.startedAt : now;
    if (!continuing) transitions.set(surfaceKey, { color: probe.color, startedAt });

    const progress = clamp((now - startedAt) / LINE_PROBE_TRANSITION_MS, 0, 1);
    // Nothing else will ask for the next frame: the pointer has stopped, so no move marks the
    // chart dirty. The transition has to keep itself running until it lands.
    if (progress < 1) markChartDirty();

    return progress;
  };

  /**
   * The bar column the probe reads, in the surface's own geometry. Same rule as the crosshair
   * snap, including past the last candle: a ray extended into the future is still a line with a
   * value in every column it crosses.
   */
  const getLineProbeColumnIndex = (pointerX: number, chartArea: ChartCanvasArea, viewRange: ViewRange) => {
    const rawIndex =
      viewRange.startIndex +
      clamp((pointerX - chartArea.left) / Math.max(1, chartArea.width), 0, 1) * viewRange.candlesPerView;
    const firstColumn = Math.floor(viewRange.startIndex);

    return clamp(Math.floor(rawIndex), firstColumn, Math.max(firstColumn, Math.ceil(viewRange.endIndex) - 1));
  };

  const updatePaneHoverAtPoint = (
    paneIndex: number,
    x: number,
    y: number,
    area: ChartPointerArea,
    canvas: HTMLCanvasElement | null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const snappedCrosshair = getSnappedCrosshairPosition(paneIndex, x);
    const currentPriceRange = getCurrentPriceRange(paneIndex);
    const nextMousePos = {
      x: snappedCrosshair.x,
      y,
      dataY: currentPriceRange ? getPriceAtY(paneIndex, y, currentPriceRange) : 0,
      logicalIndex: snappedCrosshair.logicalIndex,
    };
    const currentLegendIndex = getHoverLegendIndex(paneIndex, pane, getCurrentHoverMousePosition(paneIndex));
    const nextLegendIndex = getHoverLegendIndex(paneIndex, pane, nextMousePos);
    const activeDrawingDrag = drawingDragRef.current;
    // Earnings markers paint over the drawings, so under one the pointer means the marker.
    const earningsHit =
      !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none' && pane.dragMode === 'none'
        ? findEarningsMarkerHit(earningsHitBoxesRef.current[paneIndex], x, y)
        : null;
    const drawingHit =
      !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none' && !earningsHit
        ? getDrawingHitResult(paneIndex, x, y)
        : null;
    const drawingHoverTarget =
      area === 'plot'
        ? activeDrawingDrag.mode !== 'none' && activeDrawingDrag.paneIndex === paneIndex
          ? activeDrawingDrag.mode
          : drawingHit && !drawingHit.drawing.locked
            ? drawingHit.target
            : null
        : null;

    paneHoverStatesRef.current[paneIndex] = {
      mousePos: nextMousePos,
      pointerArea: area,
      pointerX: x,
      pointerY: y,
      drawingHoverTarget,
      hoveredDrawingId: drawingHit && !drawingHit.drawing.locked ? drawingHit.drawing.id : null,
      indicatorId: null,
    };
    // The crosshair follows the pointer continuously, but the legend below only changes
    // when the hovered bar does. Repaint every move; re-render React only on bar change.
    markChartDirty();

    if (canvas) {
      canvas.dataset.crosshairIndex = String(nextMousePos.logicalIndex);
      canvas.dataset.pointerArea = area;
      canvas.dataset.drawingHoverTarget = drawingHoverTarget ?? 'none';
      // TradingView's arrow over an earnings marker; the crosshair keeps following the pointer.
      canvas.style.cursor =
        activeDrawingTool
          ? 'crosshair'
          : activeDrawingDrag.mode !== 'none' && activeDrawingDrag.paneIndex === paneIndex
            ? 'grabbing'
            : earningsHit
              ? 'default'
              : getCanvasCursorForState(pane.dragMode, area, drawingHoverTarget);
    }

    if (currentLegendIndex !== nextLegendIndex) {
      requestLegendRender();
    }
  };

  const updateIndicatorPaneHoverAtPoint = (
    paneIndex: number,
    indicatorId: string,
    x: number,
    y: number,
    area: ChartPointerArea,
    canvas: HTMLCanvasElement | null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const snappedCrosshair = getSnappedCrosshairPosition(paneIndex, x);
    const surfaceRange = getCurrentPriceRange(paneIndex, indicatorId);
    const nextMousePos = {
      x: snappedCrosshair.x,
      y,
      dataY: surfaceRange ? getPriceAtY(paneIndex, y, surfaceRange, indicatorId) : 0,
      logicalIndex: snappedCrosshair.logicalIndex,
    };
    const currentLegendIndex = getHoverLegendIndex(paneIndex, pane, getCurrentHoverMousePosition(paneIndex));
    const nextLegendIndex =
      area !== 'outside' && pane.candles.length > 0
        ? Math.floor(clamp(nextMousePos.logicalIndex, 0, pane.candles.length - 1))
        : null;
    const activeDrawingDrag = drawingDragRef.current;
    const drawingHit =
      !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none'
        ? getDrawingHitResult(paneIndex, x, y, indicatorId)
        : null;
    const drawingHoverTarget =
      area === 'plot'
        ? activeDrawingDrag.mode !== 'none' &&
          activeDrawingDrag.paneIndex === paneIndex &&
          activeDrawingDrag.indicatorId === indicatorId
          ? activeDrawingDrag.mode
          : drawingHit && !drawingHit.drawing.locked
            ? drawingHit.target
            : null
        : null;

    paneHoverStatesRef.current[paneIndex] = {
      mousePos: nextMousePos,
      pointerArea: area,
      pointerX: x,
      pointerY: y,
      drawingHoverTarget,
      hoveredDrawingId: drawingHit && !drawingHit.drawing.locked ? drawingHit.drawing.id : null,
      indicatorId,
    };
    // Same split as the price pane: repaint per move, re-render per hovered bar.
    markChartDirty();

    if (canvas) {
      canvas.dataset.pointerArea = area;
      canvas.dataset.drawingHoverTarget = drawingHoverTarget ?? 'none';
      canvas.style.cursor =
        activeDrawingTool
          ? 'crosshair'
          : activeDrawingDrag.mode !== 'none' &&
              activeDrawingDrag.paneIndex === paneIndex &&
              activeDrawingDrag.indicatorId === indicatorId
            ? 'grabbing'
            : drawingHoverTarget
              ? getCanvasCursorForState('none', area, drawingHoverTarget)
              : getCursorToolCanvasCursor();
    }

    if (currentLegendIndex !== nextLegendIndex) {
      requestLegendRender();
    }
  };

  const getIndicatorPanePointerArea = (
    paneIndex: number,
    x: number,
    y: number,
    width: number,
    height: number,
    isLastIndicatorPane: boolean,
    priceAxisWidth: number
  ): ChartPointerArea => {
    const priceScalePosition =
      paneStatesRef.current[paneIndex]?.priceScaleAppearance.position ??
      DEFAULT_PRICE_SCALE_APPEARANCE.position;
    const { chartArea } = getIndicatorPaneVisualLayout(
      width,
      height,
      isLastIndicatorPane,
      priceScalePosition,
      priceAxisWidth
    );
    const insideX = x >= chartArea.left && x <= chartArea.left + chartArea.width;
    const insideY = y >= chartArea.top && y <= chartArea.top + chartArea.height;
    return insideX && insideY
      ? 'plot'
      : isLastIndicatorPane && insideX && y > chartArea.top + chartArea.height
        ? 'time-scale'
        : 'outside';
  };

  const handleIndicatorPaneMouseMove = (
    paneIndex: number,
    indicatorId: string,
    isLastIndicatorPane: boolean,
    event: React.MouseEvent<HTMLCanvasElement>
  ) => {
    handleMouseMove(paneIndex, event, { indicatorId, isLast: isLastIndicatorPane });
  };

  const handleIndicatorPaneMouseLeave = (paneIndex: number, event: React.MouseEvent<HTMLCanvasElement>) => {
    resetPaneHoverState(paneIndex);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCursorToolCanvasCursor();
    handleMouseUp();
  };

  const getCanvasTouchPoints = (event: React.TouchEvent<HTMLCanvasElement>): ChartTouchPoint[] => {
    const rect = event.currentTarget.getBoundingClientRect();

    return Array.from(event.touches, (touch) => ({
      x: touch.clientX - rect.left,
      y: touch.clientY - rect.top,
    }));
  };

  const getTouchMidpoint = (first: ChartTouchPoint, second: ChartTouchPoint): ChartTouchPoint => ({
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
  });

  const getTouchDistance = (first: ChartTouchPoint, second: ChartTouchPoint) =>
    Math.hypot(first.x - second.x, first.y - second.y);

  const isChartNavigationArea = (area: ChartPointerArea) => area === 'plot' || area === 'time-scale';
  const setStoredDrawingMagnetMode = (mode: DrawingMagnetMode) => {
    setDrawingMagnetMode(mode);
    try {
      window.localStorage.setItem(DRAWING_MAGNET_MODE_STORAGE_KEY, mode);
    } catch {
      // storage unavailable
    }
  };
  const selectDrawingMagnetMode = (mode: DrawingMagnetMode) => {
    setOpenMenu(null);
    setHeaderPanel(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setActiveDrawingMenu(null);
    setDrawingToolbarStatus('');
    setStoredDrawingMagnetMode(mode);
  };
  const toggleDrawingMenu = (menu: DrawingMenuId) => {
    setOpenMenu(null);
    setHeaderPanel(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setActiveDrawingMenu((current) => (current === menu ? null : menu));
  };
  const selectCursorTool = (tool: CursorToolId) => {
    setCursorTool(tool);
    setActiveDrawingMenu(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setActiveDrawingTool(null);
    setPendingDrawing(null);
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    drawingDragRef.current = createDrawingDragState(activePaneIndex);
  };
  const selectDrawingTool = (tool: DrawingToolId, options?: { forceActive?: boolean }) => {
    setOpenMenu(null);
    setHeaderPanel(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setActiveDrawingMenu(null);
    setPendingDrawing(null);
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    drawingDragRef.current = createDrawingDragState(activePaneIndex);
    setSelectedDrawingId(null);
    if (isFibDrawingTool(tool)) {
      setLastFibTool(tool);
    } else if (isPatternDrawingTool(tool)) {
      setLastPatternTool(tool);
    } else if (isForecastDrawingTool(tool)) {
      setLastForecastTool(tool);
    } else if (isMeasureDrawingTool(tool)) {
      // Measure is a standalone rail button, so it does not change a menu's remembered tool.
    } else if (isShapeDrawingTool(tool)) {
      setLastShapeTool(tool);
    } else if (isIconDrawingTool(tool)) {
      setLastIconTool(tool);
    } else if (isTextMenuDrawingTool(tool)) {
      setLastTextTool(tool);
    } else {
      setLastDrawingTool(tool);
    }
    setActiveDrawingTool((current) => (current === tool && options?.forceActive !== true ? null : tool));
  };

  const getDefaultTextToolTextColor = (kind: DrawingToolId) => {
    if (kind === 'text') return '#2962ff';
    if (kind === 'emoji') return '#ffffff';
    // Pin's popup is a light card in both themes, so its text stays dark.
    if (kind === 'note' || kind === 'table' || kind === 'pin') return TEXT_DRAWING_CARD_TEXT;
    if (kind === 'signpost') return theme === 'dark' ? '#d1d4dc' : '#131722';
    return '#ffffff';
  };

  // Vector icons recolor to a theme-readable default; emoji/sticker glyphs ignore
  // color (full-color Twemoji), so any value is fine for them.
  const getDefaultIconDrawingTextColor = (token: string) =>
    token.startsWith(ICON_TOKEN_PREFIX) ? (theme === 'dark' ? '#d1d4dc' : '#131722') : '#ffffff';

  const createChartDrawing = (
    paneIndex: number,
    kind: DrawingToolId,
    anchors: ChartDrawingAnchor[],
    indicatorId: string | null = null
  ): ChartDrawing => {
    const now = Date.now();

    return {
      id: createDrawingId(kind),
      kind,
      paneIndex,
      symbol: paneStatesRef.current[paneIndex]?.symbol ?? '',
      ...(indicatorId
        ? { indicatorId, indicatorScope: indicatorScopeRef.current ?? undefined }
        : {}),
      anchors: cloneDrawingAnchors(anchors).map((anchor) => attachAnchorTime(paneIndex, anchor)),
      locked: false,
      visible: true,
      color: getDefaultDrawingColor(kind),
      opacity: getDefaultDrawingOpacity(kind),
      lineWidth: getDefaultDrawingLineWidth(kind),
      lineStyle: DRAWING_DEFAULT_LINE_STYLE,
      extend: 'none',
      leftEnd: getDefaultDrawingLeftEnd(kind),
      rightEnd: getDefaultDrawingRightEnd(kind),
      text: kind === 'emoji' ? selectedIconDrawingValue : '',
      showText: isTextDrawingTool(kind),
      textColor:
        kind === 'emoji'
          ? getDefaultIconDrawingTextColor(selectedIconDrawingValue)
          : isTextDrawingTool(kind)
            ? getDefaultTextToolTextColor(kind)
            : DRAWING_DEFAULT_TEXT_COLOR,
      textSize: kind === 'emoji' ? selectedIconDrawingSize : isTextDrawingTool(kind) ? 14 : 12,
      textBold: false,
      textItalic: false,
      textAlignment: 'center',
      textVerticalAlignment: 'top',
      showMiddlePoint: false,
      showMidline: getDefaultDrawingShowMidline(kind),
      fillBackground: true,
      backgroundTransparency: getDefaultDrawingBackgroundTransparency(kind),
      showPriceLabels: kind === 'horizontal-line' || kind === 'horizontal-ray' || kind === 'cross-line',
      fibLevels: createDefaultFibLevels(kind),
      fibShowLevelLabels: true,
      fibShowPriceLabels: true,
      fibBackground: true,
      fibReverse: false,
      stats: createDefaultDrawingStatsForKind(kind),
      timeframeVisibility: createDefaultDrawingTimeframeVisibility(),
      alertEnabled: false,
      alertCondition: 'crossing',
      alertFrequency: 'only-once',
      alertMessage: '',
      visibility: 'all',
      syncInLayout: false,
      syncGlobally: false,
      seed: kind === 'ghost-feed' ? Math.floor(Math.random() * 0xffffffff) : undefined,
      tableRows: kind === 'table' ? TEXT_TABLE_DEFAULT_ROWS : undefined,
      tableCols: kind === 'table' ? TEXT_TABLE_DEFAULT_COLS : undefined,
      tableCells: kind === 'table' ? createDefaultTableCells(TEXT_TABLE_DEFAULT_ROWS, TEXT_TABLE_DEFAULT_COLS) : undefined,
      createdAt: now,
      updatedAt: now,
    };
  };
  const addCompletedDrawing = (drawing: ChartDrawing) => {
    const label = getDrawingHistoryLabel('create', drawing);
    if (isInlineEditTextDrawingTool(drawing.kind)) {
      drawingTextHistoryRef.current = {
        drawingId: drawing.id,
        label,
        snapshot: captureChartHistorySnapshot(),
      };
      const nextDrawings = [...drawingsRef.current, drawing];
      drawingsRef.current = nextDrawings;
      setDrawings(nextDrawings);
    } else {
      setDrawingsWithHistory((current) => [...current, drawing], label);
    }
    selectedDrawingIdRef.current = drawing.id;
    setSelectedDrawingId(drawing.id);
    setPendingDrawing(null);
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    setActiveDrawingTool(null);
    setActiveDrawingMenu(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
  };
  const closeDrawingTextEditor = (commit = true) => {
    const editor = drawingTextEditorRef.current;
    if (!editor) return;

    if (commit) {
      const drawing = drawingsRef.current.find((current) => current.id === editor.drawingId);
      // TradingView discards a Text drawing committed with no content.
      if (drawing && drawing.kind === 'text' && drawing.text.trim().length === 0) {
        const nextDrawings = drawingsRef.current.filter((item) => item.id !== editor.drawingId);
        drawingsRef.current = nextDrawings;
        setDrawings(nextDrawings);
        selectedDrawingIdRef.current =
          selectedDrawingIdRef.current === editor.drawingId ? null : selectedDrawingIdRef.current;
        setSelectedDrawingId((current) => (current === editor.drawingId ? null : current));
      }
    }
    const transaction = drawingTextHistoryRef.current;
    if (
      commit &&
      transaction?.drawingId === editor.drawingId &&
      hasDrawingChangedSince(transaction)
    ) {
      recordChartHistorySnapshot(transaction.snapshot, transaction.label);
    }
    drawingTextHistoryRef.current = null;
    drawingTextEditorRef.current = null;
    setDrawingTextEditor(null);
  };
  const updateDrawingTextEditorValue = (value: string) => {
    const editor = drawingTextEditorRef.current;
    if (!editor) return;

    const nextDrawings = drawingsRef.current.map((drawing) => {
      if (drawing.id !== editor.drawingId) return drawing;

      if (
        drawing.kind === 'table' &&
        editor.cellRow !== undefined &&
        editor.cellCol !== undefined
      ) {
        const rows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
        const cols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
        const cells = resizeTableCells(drawing.tableCells, rows, cols);
        if (cells[editor.cellRow]) cells[editor.cellRow]![editor.cellCol] = value.slice(0, 200);
        return { ...drawing, tableCells: cells, updatedAt: Date.now() };
      }

      return { ...drawing, text: value.slice(0, 500), showText: true, updatedAt: Date.now() };
    });
    drawingsRef.current = nextDrawings;
    setDrawings(nextDrawings);
  };
  const closeContentToolDialog = () => {
    setContentToolDialog(null);
    setContentToolDialogValue('');
    setContentToolDialogError('');
  };
  const placeContentDrawing = (
    request: ContentToolDialogState,
    updates: Partial<ChartDrawing>,
    secondPoint?: { x: number; y: number }
  ) => {
    if (contentToolDialogRef.current !== request) return;
    const surfaceId = request.indicatorId ?? null;
    const anchors = getCurrentTimeframeAnchors(request.paneIndex, [request.anchor]);
    if (secondPoint) {
      const second = getDrawingAnchorAtPoint(request.paneIndex, secondPoint.x, secondPoint.y, drawingMagnetMode, surfaceId);
      const { logicalIndex, price, time } = anchors[0]!;
      const barMs = timeframeToMilliseconds(paneStatesRef.current[request.paneIndex]?.timeframe ?? '1d');
      anchors.push(
        second ?? {
          logicalIndex: logicalIndex + 10,
          price,
          ...(time === undefined ? {} : { time: time + 10 * barMs }),
        }
      );
    }
    addCompletedDrawing({ ...createChartDrawing(request.paneIndex, request.kind, anchors, surfaceId), ...updates });
    closeContentToolDialog();
  };
  const submitContentToolDialog = () => {
    const request = contentToolDialog;
    if (!request) return;

    const value = contentToolDialogValue.trim();
    if (request.kind === 'post') {
      if (!/^https?:\/\/(www\.)?(x\.com|twitter\.com)\/\S+$/i.test(value)) {
        setContentToolDialogError('Enter a link to an X post, e.g. https://x.com/user/status/123');
        return;
      }
      const handleMatch = value.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]+)/i);
      placeContentDrawing(request, {
        contentUrl: value.slice(0, 300),
        contentMeta: handleMatch ? `@${handleMatch[1]!.replace(/^@/, '')}` : 'Post',
      });
      return;
    }
    if (request.kind === 'idea') {
      if (value.length === 0) {
        setContentToolDialogError('Give your idea a title');
        return;
      }
      const pane = paneStatesRef.current[request.paneIndex];
      placeContentDrawing(request, {
        text: value.slice(0, 120),
        contentMeta: pane ? `${formatSymbol(pane.symbol, symbolSearchOptions)} · ${pane.timeframe}` : '',
      });
    }
  };
  const handleContentImageFile = (file: File | null) => {
    const request = contentToolDialog;
    if (!request || !file) return;
    if (!file.type.startsWith('image/')) {
      setContentToolDialogError('Choose an image file');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : null;
      if (!src) {
        setContentToolDialogError('Could not read that file');
        return;
      }
      const image = document.createElement('img');
      image.onload = () => {
        const naturalWidth = image.naturalWidth;
        const naturalHeight = image.naturalHeight;
        if (!naturalWidth || !naturalHeight) {
          setContentToolDialogError('Could not read that image');
          return;
        }
        let finalSrc = src;
        const maxDimension = Math.max(naturalWidth, naturalHeight);
        if (maxDimension > CONTENT_IMAGE_MAX_DIMENSION || src.length > CONTENT_IMAGE_MAX_DATA_URL_LENGTH) {
          const scale = Math.min(1, CONTENT_IMAGE_MAX_DIMENSION / maxDimension);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(naturalHeight * scale));
          const context = canvas.getContext('2d');
          if (context) {
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            finalSrc = canvas.toDataURL('image/png');
            if (finalSrc.length > CONTENT_IMAGE_MAX_DATA_URL_LENGTH) {
              finalSrc = canvas.toDataURL('image/jpeg', 0.82);
            }
          }
        }
        if (finalSrc.length > CONTENT_IMAGE_MAX_DATA_URL_LENGTH) {
          setContentToolDialogError('That image is too large — try one under 2 MB');
          return;
        }
        const displayWidth = Math.min(CONTENT_IMAGE_MAX_PLACED_WIDTH, naturalWidth);
        const displayHeight = (displayWidth * naturalHeight) / naturalWidth;
        placeContentDrawing(request, { imageSrc: finalSrc }, { x: request.x + displayWidth, y: request.y + displayHeight });
      };
      image.onerror = () => setContentToolDialogError('Could not read that image');
      image.src = src;
    };
    reader.onerror = () => setContentToolDialogError('Could not read that file');
    reader.readAsDataURL(file);
  };
  const updateSelectedDrawing = (updater: (drawing: ChartDrawing) => ChartDrawing) => {
    if (!selectedDrawingId) return;

    const nextDrawings = drawingsRef.current.map((drawing) =>
      drawing.id === selectedDrawingId
        ? updater({ ...drawing, anchors: cloneDrawingAnchors(drawing.anchors) })
        : drawing,
    );
    drawingsRef.current = nextDrawings;
    setDrawings(nextDrawings);
  };
  const patchSelectedDrawing = (updates: Partial<ChartDrawing>) => {
    const drawing = drawingsRef.current.find((candidate) => candidate.id === selectedDrawingId);
    if (!drawing) return;
    const changedKeys = Object.keys(updates)
      .filter(
        (key) =>
          !Object.is(drawing[key as keyof ChartDrawing], updates[key as keyof ChartDrawing]),
      )
      .sort();
    if (changedKeys.length === 0) return;

    recordChartHistory(
      getDrawingHistoryLabel('change', drawing),
      {
        key: `drawing:${drawing.id}:${changedKeys.join(',')}`,
        beforeFingerprint: JSON.stringify(
          changedKeys.map((key) => [
            drawing[key as keyof ChartDrawing] === undefined,
            drawing[key as keyof ChartDrawing] ?? null,
          ]),
        ),
        nextFingerprint: JSON.stringify(
          changedKeys.map((key) => [
            updates[key as keyof ChartDrawing] === undefined,
            updates[key as keyof ChartDrawing] ?? null,
          ]),
        ),
      },
    );
    updateSelectedDrawing((drawing) => ({ ...drawing, ...updates, updatedAt: Date.now() }));
  };
  const updateSelectedDrawingAnchor = (
    anchorIndex: number,
    updates: Partial<ChartDrawingAnchor>,
  ) => {
    const drawing = drawingsRef.current.find((candidate) => candidate.id === selectedDrawingId);
    const anchor = drawing?.anchors[anchorIndex];
    if (!drawing || !anchor) return;
    const changedKeys = Object.keys(updates)
      .filter(
        (key) =>
          !Object.is(
            anchor[key as keyof ChartDrawingAnchor],
            updates[key as keyof ChartDrawingAnchor],
          ),
      )
      .sort();
    if (changedKeys.length === 0) return;
    recordChartHistory(
      getDrawingHistoryLabel('change', drawing),
      {
        key: `drawing:${drawing.id}:anchor:${anchorIndex}:${changedKeys.join(',')}`,
        beforeFingerprint: JSON.stringify(
          changedKeys.map((key) => [
            anchor[key as keyof ChartDrawingAnchor] === undefined,
            anchor[key as keyof ChartDrawingAnchor] ?? null,
          ]),
        ),
        nextFingerprint: JSON.stringify(
          changedKeys.map((key) => [
            updates[key as keyof ChartDrawingAnchor] === undefined,
            updates[key as keyof ChartDrawingAnchor] ?? null,
          ]),
        ),
      },
    );
    updateSelectedDrawing((drawing) => {
      if (!drawing.anchors[anchorIndex]) return drawing;

      const anchors = cloneDrawingAnchors(drawing.anchors);
      const nextAnchor = { ...anchors[anchorIndex]!, ...updates };
      anchors[anchorIndex] = Number.isFinite(updates.logicalIndex)
        ? attachAnchorTime(drawing.paneIndex, nextAnchor)
        : nextAnchor;
      // The channel's width point lives at the first point's time (TradingView's restorePoints):
      // it follows #1's bar and keeps its price, and its own bar cannot be moved away.
      if (drawing.kind === 'parallel-channel' && Number.isFinite(updates.logicalIndex) && anchors[0] && anchors[2]) {
        anchors[2] = { ...anchors[2], logicalIndex: anchors[0].logicalIndex, time: anchors[0].time };
      }
      if (drawing.kind === 'regression-trend') {
        const fitted = fitRegressionTrendAnchors(drawing.paneIndex, anchors, { moved: anchorIndex });
        return fitted ? { ...drawing, anchors: fitted, updatedAt: Date.now() } : drawing;
      }
      return { ...drawing, anchors, updatedAt: Date.now() };
    });
  };
  const applyDrawingStylePreset = () => {
    // A preset saved from a line carries 'none' ends; applied to a path it would strip the
    // arrow every path is drawn with, so a path keeps its own ends.
    const keepsOwnEnds = drawingsRef.current.find((drawing) => drawing.id === selectedDrawingId)?.kind === 'path';
    patchSelectedDrawing({
      color: drawingStylePreset.color,
      opacity: drawingStylePreset.opacity,
      lineWidth: drawingStylePreset.lineWidth,
      lineStyle: drawingStylePreset.lineStyle,
      extend: drawingStylePreset.extend,
      ...(keepsOwnEnds ? {} : { leftEnd: drawingStylePreset.leftEnd, rightEnd: drawingStylePreset.rightEnd }),
    });
    setDrawingToolbarStatus('Drawing template applied');
  };
  const saveDrawingStylePreset = (drawing: ChartDrawing) => {
    setDrawingStylePreset({
      color: drawing.color,
      opacity: drawing.opacity,
      lineWidth: drawing.lineWidth,
      lineStyle: drawing.lineStyle,
      extend: drawing.extend,
      leftEnd: drawing.leftEnd,
      rightEnd: drawing.rightEnd,
    });
    setDrawingToolbarStatus('Drawing template saved');
  };
  const resetSelectedDrawingStyle = () => {
    patchSelectedDrawing(DEFAULT_DRAWING_STYLE_PRESET);
    setDrawingToolbarStatus('Drawing style reset');
  };
  const toggleSelectedDrawingLock = () => {
    if (!selectedDrawingId) return;

    const drawing = drawingsRef.current.find((candidate) => candidate.id === selectedDrawingId);
    if (!drawing) return;
    setDrawingsWithHistory(
      (current) =>
        current.map((candidate) =>
          candidate.id === selectedDrawingId
            ? { ...candidate, locked: !candidate.locked, updatedAt: Date.now() }
            : candidate,
        ),
      getDrawingHistoryLabel(drawing.locked ? 'unlock' : 'lock', drawing),
    );
  };
  const removeSelectedDrawing = () => {
    if (!selectedDrawingId) return;

    const selectedDrawing = drawingsRef.current.find((drawing) => drawing.id === selectedDrawingId);
    if (selectedDrawing?.locked) {
      setDrawingToolbarStatus('Unlock drawing to delete it');
      return;
    }

    if (!selectedDrawing) return;
    setDrawingsWithHistory(
      (current) => current.filter((drawing) => drawing.id !== selectedDrawingId),
      getDrawingHistoryLabel('delete', selectedDrawing),
    );
    selectedDrawingIdRef.current = null;
    setSelectedDrawingId(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setPendingDrawing(null);
    drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
  };
  const duplicateSelectedDrawing = () => {
    if (!selectedDrawingId) return;

    const sourceIndex = drawingsRef.current.findIndex((drawing) => drawing.id === selectedDrawingId);
    const sourceDrawing = drawingsRef.current[sourceIndex];
    if (!sourceDrawing) return;

    const indicatorId = sourceDrawing.indicatorId ?? null;
    const sourcePane = paneStatesRef.current[sourceDrawing.paneIndex];
    const priceRange = getCurrentPriceRange(sourceDrawing.paneIndex, indicatorId);
    const priceOffset = priceRange ? (priceRange.maxPrice - priceRange.minPrice) * 0.025 : 0;
    const priceScaleMode = indicatorId
      ? DEFAULT_PRICE_SCALE_MODE
      : sourcePane?.priceScaleMode ?? DEFAULT_PRICE_SCALE_MODE;
    const priceScaleBase = chartBoundsRefs.current[sourceDrawing.paneIndex]?.priceScaleBase ?? 1;
    const sourceAnchors = getCurrentTimeframeAnchors(sourceDrawing.paneIndex, sourceDrawing.anchors);
    const shiftedAnchors = sourceAnchors.map((anchor) =>
      attachAnchorTime(sourceDrawing.paneIndex, {
        logicalIndex: anchor.logicalIndex + 3,
        price: translatePriceByScaleDelta(anchor.price, priceOffset, priceScaleMode, priceScaleBase),
      })
    );
    const duplicate: ChartDrawing = {
      ...sourceDrawing,
      id: createDrawingId(sourceDrawing.kind),
      // A regression copy is refitted and kept out of the future like any regression.
      anchors:
        sourceDrawing.kind === 'regression-trend'
          ? (fitRegressionTrendAnchors(sourceDrawing.paneIndex, shiftedAnchors, { keepSpan: true }) ?? shiftedAnchors)
          : shiftedAnchors,
      locked: false,
      visible: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    setDrawingsWithHistory(
      (current) => {
        const next = [...current];
        const insertIndex = current.findIndex((drawing) => drawing.id === selectedDrawingId);
        next.splice(insertIndex >= 0 ? insertIndex + 1 : current.length, 0, duplicate);
        return next;
      },
      getDrawingHistoryLabel('duplicate', sourceDrawing),
    );
    selectedDrawingIdRef.current = duplicate.id;
    setSelectedDrawingId(duplicate.id);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('Drawing cloned');
  };
  const copySelectedDrawing = async () => {
    if (!selectedDrawingId) return;

    const drawing = drawingsRef.current.find((currentDrawing) => currentDrawing.id === selectedDrawingId);
    if (!drawing) return;

    try {
      await navigator.clipboard?.writeText(JSON.stringify(drawing, null, 2));
      setDrawingToolbarStatus('Drawing copied');
    } catch {
      setDrawingToolbarStatus('Copy unavailable');
    }
  };
  const moveSelectedDrawingVisualOrder = (direction: 'front' | 'back') => {
    if (!selectedDrawingId) return;

    const drawing = drawingsRef.current.find((candidate) => candidate.id === selectedDrawingId);
    if (!drawing) return;
    const previousDrawings = drawingsRef.current;
    const nextDrawings = setDrawingsWithHistory(
      (current) => {
        const remaining = current.filter((candidate) => candidate.id !== selectedDrawingId);
        return direction === 'front' ? [...remaining, drawing] : [drawing, ...remaining];
      },
      getDrawingHistoryLabel(direction === 'front' ? 'bring forward' : 'send backward', drawing),
    );
    if (nextDrawings === previousDrawings) return;
    setDrawingToolbarStatus(direction === 'front' ? 'Drawing brought to front' : 'Drawing sent to back');
  };
  const toggleDrawingToolbarMenu = (menu: DrawingToolbarMenuId) => {
    setDrawingToolbarStatus('');
    if (menu === 'settings' && activeDrawingToolbarMenu !== 'settings') {
      setActiveDrawingSettingsTab('style');
    }
    setActiveDrawingToolbarMenu((current) => (current === menu ? null : menu));
  };

  // Zoom the pane so the marquee rectangle (from anchor `a` to anchor `b`) fills
  // the pane on BOTH axes — time (X) via viewRange, price (Y) via manualPriceRange.
  const applyMarqueeZoom = (paneIndex: number, a: ChartDrawingAnchor, b: ChartDrawingAnchor) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane?.candles.length) return;

    updatePaneState(paneIndex, (currentPane) => {
      const candleCount = currentPane.candles.length;
      const loIndex = Math.min(a.logicalIndex, b.logicalIndex);
      const hiIndex = Math.max(a.logicalIndex, b.logicalIndex);
      const maxVisible = Math.min(
        MAX_VISIBLE_BARS,
        candleCount + getFutureBarCapacity(candleCount)
      );
      const rawSpan = hiIndex - loIndex;
      const nextCandlesPerView = Math.round(clamp(rawSpan, MIN_VISIBLE_BARS, maxVisible));
      // If the box is narrower than the minimum window, keep it centered on the box.
      const startIndex =
        rawSpan >= nextCandlesPerView ? loIndex : (loIndex + hiIndex) / 2 - nextCandlesPerView / 2;
      const viewRange = normalizeViewRange(startIndex, nextCandlesPerView, candleCount);

      const baseCandles = chartStyle === 'heikin-ashi' ? toHeikinAshi(currentPane.candles) : currentPane.candles;
      const priceScaleBase = getPriceScaleBase(baseCandles, viewRange);
      const firstScaleValue = priceToScaleValue(a.price, currentPane.priceScaleMode, priceScaleBase);
      const secondScaleValue = priceToScaleValue(b.price, currentPane.priceScaleMode, priceScaleBase);
      const minPrice = Math.min(firstScaleValue, secondScaleValue);
      const maxPrice = Math.max(firstScaleValue, secondScaleValue);
      const manualPriceRange = maxPrice > minPrice ? { minPrice, maxPrice } : currentPane.manualPriceRange;

      return {
        ...currentPane,
        lockedPriceToBarRatio:
          currentPane.lockedPriceToBarRatio && manualPriceRange
            ? getPriceToBarRatio(manualPriceRange, viewRange)
            : null,
        manualPriceRange,
        viewRange,
      };
    });
  };

  const handleRailZoomToggle = () => {
    const next = !railZoomActive;
    setRailZoomActive(next);
    // Always clear any in-progress marquee when the mode flips.
    railZoomDragRef.current = null;
    updateRailZoomMarquee(null);
    if (next) {
      // Entering zoom mode is exclusive: drop any active drawing tool/menus.
      setActiveDrawingMenu(null);
      setActiveDrawingTool(null);
      setPendingDrawing(null);
      setActiveDrawingToolbarMenu(null);
      setDrawingToolbarStatus('');
    }
  };

  const handleRailZoomOut = () => {
    if (railZoomHistory.length === 0) return;
    const entry = railZoomHistory[railZoomHistory.length - 1];

    setRailZoomActive(false);
    railZoomDragRef.current = null;
    updateRailZoomMarquee(null);
    setActivePaneIndex(entry.paneIndex);
    updatePaneState(entry.paneIndex, (pane) => ({
      ...pane,
      lockedPriceToBarRatio: entry.lockedPriceToBarRatio,
      manualPriceRange: entry.manualPriceRange ? { ...entry.manualPriceRange } : null,
      viewRange: { ...entry.viewRange },
    }));
    setRailZoomHistory((stack) => stack.slice(0, -1));
  };

  const handleWheel = (
    paneIndex: number,
    canvas: HTMLCanvasElement,
    event: WheelEvent,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    setActivePaneIndex(paneIndex);
    if (!pane?.candles.length) return;
    event.preventDefault();

    const rect = canvas.getBoundingClientRect();
    const { chartArea } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const chartWidth = chartArea.width || getEstimatedChartWidth(paneIndex);
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const area = surface
      ? getIndicatorPanePointerArea(
          paneIndex,
          x,
          y,
          rect.width,
          rect.height,
          surface.isLast,
          getRenderedPriceAxisWidth(canvas, rect.width)
        )
      : getPointerArea(paneIndex, x, y);
    const wheelScale = Math.exp(clamp(event.deltaY / 100, -3, 3) * 0.16);

    if (area === 'price-scale') {
      const currentPriceRange = getCurrentPriceRange(paneIndex);
      if (!currentPriceRange) return;

      const anchorPrice = getScaleValueAtY(paneIndex, y, currentPriceRange);
      updatePaneState(paneIndex, (currentPane) => {
        const manualPriceRange = scalePriceRange(currentPriceRange, anchorPrice, wheelScale);

        return {
          ...currentPane,
          lockedPriceToBarRatio: currentPane.lockedPriceToBarRatio
            ? getPriceToBarRatio(manualPriceRange, currentPane.viewRange)
            : null,
          manualPriceRange,
        };
      });
      return;
    }

    if (area !== 'plot' && area !== 'time-scale') return;

    const visibleBars = Math.max(1, pane.viewRange.endIndex - pane.viewRange.startIndex);
    const candleWidth = chartWidth / visibleBars;

    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      const panPixels = event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      const panBars = panPixels / Math.max(1, candleWidth);

      if (panBars !== 0) {
        updatePaneState(paneIndex, (currentPane) => ({
          ...currentPane,
          viewRange: normalizeViewRange(currentPane.viewRange.startIndex + panBars, visibleBars, currentPane.candles.length),
        }));
      }
      return;
    }

    const newCandlesPerView = Math.round(
      clamp(
        visibleBars * wheelScale,
        MIN_VISIBLE_BARS,
        Math.min(
          getMaxVisibleBarsForWidth(chartWidth),
          pane.candles.length + getFutureBarCapacity(pane.candles.length)
        )
      )
    );
    const newStartIndex = getWheelZoomStartIndex(
      pane.viewRange,
      newCandlesPerView,
      pane.candles.length,
    );

    updatePaneState(paneIndex, (currentPane) => {
      const viewRange = normalizeViewRange(newStartIndex, newCandlesPerView, currentPane.candles.length);

      return {
        ...currentPane,
        manualPriceRange: getLockedPriceRangeForView(currentPane, viewRange),
        viewRange,
      };
    });
  };

  /**
   * Wheel zoom must run as a NON-passive listener. React attaches `wheel` (along with
   * `touchstart`/`touchmove`) to the root with `passive: true`, so the preventDefault()
   * inside handleWheel was silently a no-op while it was wired as an `onWheel` prop — the
   * page kept its native scroll and Chrome logged a violation. The listeners go on the
   * pane stacks and indicator canvases directly instead, with `{ passive: false }` so the call
   * actually binds. Binding the stack keeps price zoom active while a sibling overlay is under
   * the pointer.
   *
   * The handler is reached through a ref so the listener never goes stale between renders
   * without having to rebind on every one.
   */
  const wheelHandlersRef = useRef({ handleWheel, getPaneTimeScaleOwnerRowId });
  wheelHandlersRef.current = { handleWheel, getPaneTimeScaleOwnerRowId };
  useEffect(() => {
    const detachers: Array<() => void> = [];

    const attach = (target: HTMLElement, listener: (event: WheelEvent) => void) => {
      target.addEventListener('wheel', listener, { passive: false });
      detachers.push(() => target.removeEventListener('wheel', listener));
    };

    canvasRefs.current.slice(0, paneCount).forEach((canvas, paneIndex) => {
      if (!canvas) return;
      const paneStack = canvas.closest<HTMLElement>('.chart-pane-stack');
      if (!paneStack) return;
      attach(paneStack, (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('.chart-indicator-pane-row, [data-visual-pane="oscillator"]')
        ) {
          return;
        }
        wheelHandlersRef.current.handleWheel(paneIndex, canvas, event);
      });
    });

    indicatorCanvasRefs.current.slice(0, paneCount).forEach((canvasByIndicatorId, paneIndex) => {
      Object.entries(canvasByIndicatorId ?? {}).forEach(([indicatorId, canvas]) => {
        if (!canvas) return;
        attach(canvas, (event) => {
          const { handleWheel: latestHandleWheel, getPaneTimeScaleOwnerRowId: latestOwner } =
            wheelHandlersRef.current;
          // Resolved per event, not per bind: which row owns the time scale changes as
          // panes collapse and maximize, with no remount to rebind on.
          latestHandleWheel(paneIndex, canvas, event, {
            indicatorId,
            isLast: latestOwner(paneIndex) === indicatorId,
          });
        });
      });
    });

    return () => detachers.forEach((detach) => detach());
  }, [paneCount, selectedLayoutId, oscillatorStackOrderKey]);

  const createTextToolAnchors = (
    paneIndex: number,
    kind: DrawingToolId,
    anchor: ChartDrawingAnchor,
    indicatorId: string | null = null
  ): ChartDrawingAnchor[] => {
    if (!isAutoLabelTextDrawingTool(kind)) return [anchor];

    const pane = paneStatesRef.current[paneIndex];
    const priceRange = getCurrentPriceRange(paneIndex, indicatorId);
    const barsOffset = Math.max(2, (pane?.viewRange.candlesPerView ?? 60) * 0.05);
    const priceSpan = priceRange ? priceRange.maxPrice - priceRange.minPrice : Math.abs(anchor.price) * 0.02;

    if (kind === 'note') {
      return [anchor, { logicalIndex: anchor.logicalIndex + barsOffset, price: anchor.price }];
    }

    // Price label floats up and to the right of its anchor, like TradingView.
    const priceScaleBase = chartBoundsRefs.current[paneIndex]?.priceScaleBase ?? 1;
    const priceScaleMode = indicatorId ? DEFAULT_PRICE_SCALE_MODE : pane?.priceScaleMode ?? DEFAULT_PRICE_SCALE_MODE;
    const offsetPrice = translatePriceByScaleDelta(anchor.price, priceSpan * 0.06, priceScaleMode, priceScaleBase);
    return [anchor, { logicalIndex: anchor.logicalIndex + barsOffset, price: offsetPrice }];
  };

  const handleMouseDown = (
    paneIndex: number,
    event: ChartPointerMouseEvent,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
    // A touch that drew has already run this handler through `replayTouchAsMouse`. The
    // compatibility mouse events the browser emits after that tap would otherwise place
    // a second anchor at the same point.
    if (isTouchDrawingReplayTail()) return;

    const isMacControlClick =
      event.button === 0 &&
      event.ctrlKey &&
      /^(?:Mac|iPhone|iPad|iPod)/.test(window.navigator.platform);
    if (event.button !== 0 || isMacControlClick) return;

    const pane = paneStatesRef.current[paneIndex];
    setActivePaneIndex(paneIndex);
    if (!pane?.candles.length) return;

    if (drawingTextEditorRef.current) {
      closeDrawingTextEditor();
    }

    const surfaceId = surface?.indicatorId ?? null;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const area = surface
      ? getIndicatorPanePointerArea(
          paneIndex,
          x,
          y,
          rect.width,
          rect.height,
          surface.isLast,
          getRenderedPriceAxisWidth(event.currentTarget, rect.width)
        )
      : getPointerArea(paneIndex, x, y);

    if (area === 'outside') return;

    if (
      event.detail >= 2 &&
      (activeDrawingTool || railZoomActive || replayRef.current?.picking || cursorTool === 'eraser')
    ) {
      paneDoubleClickSuppressRef.current = performance.now();
    }

    // Replay start-point pick. Takes priority over every tool: while the bar picker is
    // armed the only thing a click on the plot can mean is "start here".
    if (replayRef.current?.picking && area === 'plot' && !surface) {
      // The first click disarms picking. Remember that it consumed this gesture so the
      // ensuing `dblclick` cannot see the updated state and maximize the price pane.
      paneDoubleClickSuppressRef.current = performance.now();
      const anchor = getDrawingAnchorAtPoint(paneIndex, x, y, 'off');
      if (!anchor?.time) return;
      event.preventDefault();
      startReplayAtDate(anchor.time);
      return;
    }

    // Zoom tool (marquee drag-to-zoom) takes priority and needs no auth — it is chart
    // navigation, not a drawing. Drag a box; on release the chart zooms into it.
    if (railZoomActive && area === 'plot' && !surface) {
      const anchor = getDrawingAnchorAtPoint(paneIndex, x, y, 'off');
      if (!anchor) return;
      railZoomDragRef.current = {
        paneIndex,
        startAnchor: anchor,
        previewAnchor: anchor,
        startX: x,
        startY: y,
        startClientX: event.clientX,
        startClientY: event.clientY,
        hasMoved: false,
      };
      updateRailZoomMarquee({ paneIndex, left: x, top: y, width: 0, height: 0 });
      event.preventDefault();
      return;
    }

    if (area === 'plot' && activeDrawingTool) {
      // Tools that depend on candle OHLCV stay on the price pane, like TradingView.
      if (surface && PRICE_PANE_ONLY_DRAWING_TOOLS.has(activeDrawingTool)) return;

      const anchor = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);
      if (!anchor) return;

      const placedAnchors = pendingDrawing
        ? getCurrentTimeframeAnchors(pendingDrawing.paneIndex, pendingDrawing.anchors)
        : [];

      if (isMeasureDrawingTool(activeDrawingTool)) {
        if (
          pendingDrawing?.tool === activeDrawingTool &&
          pendingDrawing.paneIndex === paneIndex &&
          (pendingDrawing.indicatorId ?? null) === surfaceId
        ) {
          const startAnchor = placedAnchors[0];
          if (startAnchor) {
            addCompletedDrawing(createChartDrawing(paneIndex, activeDrawingTool, [startAnchor, anchor], surfaceId));
          }
        } else {
          measureDrawingDragRef.current = {
            paneIndex,
            indicatorId: surfaceId,
            startAnchor: anchor,
            previewAnchor: anchor,
            startClientX: event.clientX,
            startClientY: event.clientY,
            hasMoved: false,
          };
          setPendingDrawing({
            tool: activeDrawingTool,
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
            anchors: [anchor],
            preview: anchor,
          });
          setSelectedDrawingId(null);
          setActiveDrawingToolbarMenu(null);
          setDrawingToolbarStatus('');
        }
        event.preventDefault();
        return;
      }

      if (isContentDrawingTool(activeDrawingTool)) {
        // Content tools collect their payload in a dialog before anything lands on the chart.
        setContentToolDialog({
          kind: activeDrawingTool,
          paneIndex,
          ...(surfaceId ? { indicatorId: surfaceId } : {}),
          anchor,
          x,
          y,
        });
        setContentToolDialogValue('');
        setContentToolDialogError('');
        setActiveDrawingTool(null);
        setSelectedDrawingId(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        event.preventDefault();
        return;
      }

      if (isFreehandDrawingTool(activeDrawingTool)) {
        freehandDrawingRef.current = {
          tool: activeDrawingTool,
          paneIndex,
          indicatorId: surfaceId,
          anchors: [anchor],
          lastPoint: { x, y },
        };
        setPendingDrawing({
          tool: activeDrawingTool,
          paneIndex,
          ...(surfaceId ? { indicatorId: surfaceId } : {}),
          anchors: [anchor],
          preview: anchor,
        });
        setSelectedDrawingId(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
      } else if (isPositionDrawingTool(activeDrawingTool)) {
        const currentPriceRange = getCurrentPriceRange(paneIndex, surfaceId);
        const visiblePriceSpan = currentPriceRange
          ? currentPriceRange.maxPrice - currentPriceRange.minPrice
          : Math.abs(anchor.price) * 0.02;
        const priceScaleMode = surfaceId ? DEFAULT_PRICE_SCALE_MODE : pane.priceScaleMode;
        const priceScaleBase = chartBoundsRefs.current[paneIndex]?.priceScaleBase ?? 1;
        addCompletedDrawing(
          createChartDrawing(
            paneIndex,
            activeDrawingTool,
            createPositionDrawingAnchors(
              activeDrawingTool,
              anchor,
              pane.viewRange.candlesPerView,
              visiblePriceSpan,
              priceScaleMode,
              priceScaleBase
            ),
            surfaceId
          )
        );
      } else if (activeDrawingTool === 'ghost-feed' || isVariableAnchorShapeDrawingTool(activeDrawingTool)) {
        if (
          pendingDrawing?.tool === activeDrawingTool &&
          pendingDrawing.paneIndex === paneIndex &&
          (pendingDrawing.indicatorId ?? null) === surfaceId
        ) {
          // Polyline closes (and fills) when the user clicks back on the first point.
          if (activeDrawingTool === 'polyline' && placedAnchors.length >= 3) {
            const firstAnchor = placedAnchors[0]!;
            const firstPoint = getDrawingPointForAnchor(paneIndex, firstAnchor, surfaceId);
            if (firstPoint && Math.hypot(x - firstPoint.x, y - firstPoint.y) <= DRAWING_HIT_TOLERANCE) {
              addCompletedDrawing(
                createChartDrawing(paneIndex, activeDrawingTool, [...placedAnchors, { ...firstAnchor }], surfaceId)
              );
              event.preventDefault();
              return;
            }
          }
          // A path finishes, as TradingView's does, on a click at its last placed point: the
          // second click of a double-click or a slow click back on that point. That click adds
          // no point. The snapped anchor is compared too, because with the magnet on the pointer
          // can sit away from the point it snaps to.
          if (activeDrawingTool === 'path') {
            const lastPoint = getDrawingPointForAnchor(
              paneIndex,
              placedAnchors[placedAnchors.length - 1]!,
              surfaceId
            );
            const isOnLastPoint = (point: { x: number; y: number } | null) =>
              lastPoint !== null &&
              point !== null &&
              Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) <= DRAWING_HIT_TOLERANCE;
            if (
              event.detail >= 2 ||
              isOnLastPoint({ x, y }) ||
              isOnLastPoint(getDrawingPointForAnchor(paneIndex, anchor, surfaceId))
            ) {
              if (placedAnchors.length >= 2) {
                addCompletedDrawing(createChartDrawing(paneIndex, activeDrawingTool, placedAnchors, surfaceId));
              }
              event.preventDefault();
              return;
            }
          }
          const nextAnchors = [...placedAnchors, anchor];
          if (
            (event.detail >= 2 && nextAnchors.length >= 2) ||
            nextAnchors.length >= getMaxDrawingAnchorCount(activeDrawingTool)
          ) {
            addCompletedDrawing(createChartDrawing(paneIndex, activeDrawingTool, nextAnchors, surfaceId));
          } else {
            setPendingDrawing({
              tool: activeDrawingTool,
              paneIndex,
              ...(surfaceId ? { indicatorId: surfaceId } : {}),
              anchors: nextAnchors,
              preview: anchor,
            });
          }
        } else {
          setPendingDrawing({
            tool: activeDrawingTool,
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
            anchors: [anchor],
            preview: anchor,
          });
          setSelectedDrawingId(null);
          setActiveDrawingToolbarMenu(null);
          setDrawingToolbarStatus('');
        }
      } else if (isMultiAnchorDrawingTool(activeDrawingTool)) {
        const requiredAnchorCount = getRequiredDrawingAnchorCount(activeDrawingTool);
        const placedAnchor =
          activeDrawingTool === 'regression-trend' ? (fitRegressionTrendAnchors(paneIndex, [anchor])?.[0] ?? anchor) : anchor;
        if (
          pendingDrawing?.tool === activeDrawingTool &&
          pendingDrawing.paneIndex === paneIndex &&
          (pendingDrawing.indicatorId ?? null) === surfaceId
        ) {
          const nextAnchors = [...placedAnchors, placedAnchor];
          if (nextAnchors.length >= requiredAnchorCount) {
            // Curve tools finish on the second click; their bend anchors are derived
            // from the default bow so they can be dragged afterwards (TradingView behavior).
            if (isAutoControlCurveDrawingTool(activeDrawingTool) && nextAnchors.length === 2) {
              const startPoint = getDrawingPointForAnchor(paneIndex, nextAnchors[0]!, surfaceId);
              const endPoint = getDrawingPointForAnchor(paneIndex, nextAnchors[1]!, surfaceId);
              if (startPoint && endPoint) {
                getDefaultShapeCurveControls(activeDrawingTool, startPoint, endPoint).forEach((controlPoint) => {
                  const controlAnchor = getDrawingAnchorAtPoint(paneIndex, controlPoint.x, controlPoint.y, 'off', surfaceId);
                  if (controlAnchor) nextAnchors.push(controlAnchor);
                });
              }
            }
            // TradingView stores the channel's width point at the first point's time, and the
            // regression trend by bar with its fitted prices.
            const completedAnchors =
              activeDrawingTool === 'parallel-channel'
                ? normalizeParallelChannelAnchors(nextAnchors, getDrawingChannelScale(paneIndex, surfaceId))
                : activeDrawingTool === 'regression-trend'
                  ? fitRegressionTrendAnchors(paneIndex, nextAnchors, { moved: nextAnchors.length - 1 })
                  : nextAnchors;
            // A regression needs two bars: a second click on the first one's bar is ignored.
            if (!completedAnchors) {
              event.preventDefault();
              return;
            }
            const completedDrawing = createChartDrawing(paneIndex, activeDrawingTool, completedAnchors, surfaceId);
            if (activeDrawingTool === 'bars-pattern') {
              completedDrawing.patternBars = captureBarsPatternData(pane.candles, nextAnchors);
            }
            addCompletedDrawing(completedDrawing);
            if (isInlineEditTextDrawingTool(activeDrawingTool)) {
              setDrawingTextEditor({
                drawingId: completedDrawing.id,
                paneIndex,
                ...(surfaceId ? { indicatorId: surfaceId } : {}),
              });
            }
          } else {
            setPendingDrawing({
              tool: activeDrawingTool,
              paneIndex,
              ...(surfaceId ? { indicatorId: surfaceId } : {}),
              anchors: nextAnchors,
              preview: placedAnchor,
            });
          }
        } else {
          setPendingDrawing({
            tool: activeDrawingTool,
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
            anchors: [placedAnchor],
            preview: placedAnchor,
          });
          setSelectedDrawingId(null);
          setActiveDrawingToolbarMenu(null);
          setDrawingToolbarStatus('');
        }
      } else {
        const completedDrawing = createChartDrawing(
          paneIndex,
          activeDrawingTool,
          createTextToolAnchors(paneIndex, activeDrawingTool, anchor, surfaceId),
          surfaceId
        );
        addCompletedDrawing(completedDrawing);
        if (isInlineEditTextDrawingTool(activeDrawingTool)) {
          setDrawingTextEditor({
            drawingId: completedDrawing.id,
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
          });
        }
      }

      event.preventDefault();
      return;
    }

    if (area === 'plot' && cursorTool === 'eraser') {
      const drawingHit = getDrawingHitResult(paneIndex, x, y, surfaceId);
      if (drawingHit && !drawingHit.drawing.locked) {
        setDrawingsWithHistory(
          (current) => current.filter((drawing) => drawing.id !== drawingHit.drawing.id),
          getDrawingHistoryLabel('delete', drawingHit.drawing),
        );
        if (selectedDrawingIdRef.current === drawingHit.drawing.id)
          selectedDrawingIdRef.current = null;
        setSelectedDrawingId((current) => (current === drawingHit.drawing.id ? null : current));
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        event.preventDefault();
        return;
      }
    } else if (area === 'plot') {
      // An earnings marker opens its card. Markers paint over the drawings, so they win the click.
      const earningsHit = surface
        ? null
        : findEarningsMarkerHit(earningsHitBoxesRef.current[paneIndex], x, y);
      if (earningsHit) {
        if (event.detail >= 2) paneDoubleClickSuppressRef.current = performance.now();
        setSelectedEarnings({
          paneIndex,
          symbol: pane.symbol,
          timeframe: pane.timeframe,
          viewRange: pane.viewRange,
          key: earningsHit.key,
          box: earningsHit,
        });
        event.preventDefault();
        return;
      }

      const drawingHit = getDrawingHitResult(paneIndex, x, y, surfaceId);
      if (drawingHit) {
        if (event.detail >= 2) paneDoubleClickSuppressRef.current = performance.now();
        selectedDrawingIdRef.current = drawingHit.drawing.id;
        setSelectedDrawingId(drawingHit.drawing.id);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setActiveDrawingTool(null);
        setPendingDrawing(null);

        if (
          event.detail >= 2 &&
          hasInlineTextEditor(drawingHit.drawing.kind) &&
          !drawingHit.drawing.locked
        ) {
          const cell = getTableCellAtPoint(drawingHit.drawing, paneIndex, x, y);
          if (drawingHit.drawing.kind !== 'table' || cell) {
            drawingTextHistoryRef.current = {
              drawingId: drawingHit.drawing.id,
              label: getDrawingHistoryLabel('edit', drawingHit.drawing),
              snapshot: captureChartHistorySnapshot(),
            };
            setDrawingTextEditor({
              drawingId: drawingHit.drawing.id,
              paneIndex,
              ...(surfaceId ? { indicatorId: surfaceId } : {}),
              ...(cell ? { cellRow: cell.row, cellCol: cell.col } : {}),
            });
            drawingDragRef.current = createDrawingDragState(paneIndex);
            event.preventDefault();
            return;
          }
        }

        if (!drawingHit.drawing.locked) {
          drawingDragHistoryRef.current = {
            drawingId: drawingHit.drawing.id,
            label: getDrawingHistoryLabel(
              drawingHit.target === 'body' ? 'move' : 'resize',
              drawingHit.drawing,
            ),
            snapshot: captureChartHistorySnapshot(),
          };
          drawingDragRef.current = {
            mode: drawingHit.target,
            paneIndex,
            indicatorId: surfaceId,
            drawingId: drawingHit.drawing.id,
            startX: event.clientX,
            startY: event.clientY,
            startAnchors: getCurrentTimeframeAnchors(paneIndex, drawingHit.drawing.anchors),
          };
        } else {
          drawingDragHistoryRef.current = null;
          drawingDragRef.current = createDrawingDragState(paneIndex);
        }

        event.preventDefault();
        return;
      }

      setSelectedDrawingId(null);
      setActiveDrawingToolbarMenu(null);
      setDrawingToolbarStatus('');
    }

    const currentPriceRange = getCurrentPriceRange(paneIndex);
    const mode: ChartDragMode = area === 'price-scale' ? 'price-scale' : 'chart-pan';

    if (mode === 'price-scale' && !currentPriceRange) return;
    if (mode === 'price-scale' && currentPriceRange) {
      updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, manualPriceRange: currentPriceRange }));
    }

    dragStateRef.current = {
      mode,
      paneIndex,
      startX: event.clientX,
      startY: event.clientY,
      startViewRange: pane.viewRange,
      // Panning from an indicator sub-pane moves time only — the price scale of the
      // main pane must not shift vertically (TradingView behavior).
      startPriceRange: surface ? null : mode === 'price-scale' || pane.manualPriceRange ? currentPriceRange : null,
      anchorPrice: currentPriceRange ? getScaleValueAtY(paneIndex, y, currentPriceRange, surfaceId) : 0,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: mode }));
    event.preventDefault();
  };

  const handleMouseUp = () => {
    const railZoomDrag = railZoomDragRef.current;
    if (railZoomDrag) {
      railZoomDragRef.current = null;
      updateRailZoomMarquee(null);
      if (railZoomDrag.hasMoved) {
        const pane = paneStatesRef.current[railZoomDrag.paneIndex];
        if (pane) {
          setRailZoomHistory((stack) => [
            ...stack,
            {
              paneIndex: railZoomDrag.paneIndex,
              lockedPriceToBarRatio: pane.lockedPriceToBarRatio,
              viewRange: { ...pane.viewRange },
              manualPriceRange: pane.manualPriceRange ? { ...pane.manualPriceRange } : null,
            },
          ]);
        }
        applyMarqueeZoom(railZoomDrag.paneIndex, railZoomDrag.startAnchor, railZoomDrag.previewAnchor);
        setRailZoomActive(false);
      }
      return;
    }

    const measureDrawingDrag = measureDrawingDragRef.current;
    if (measureDrawingDrag) {
      measureDrawingDragRef.current = null;
      if (measureDrawingDrag.hasMoved) {
        addCompletedDrawing(
          createChartDrawing(
            measureDrawingDrag.paneIndex,
            'measure',
            getCurrentTimeframeAnchors(measureDrawingDrag.paneIndex, [
              measureDrawingDrag.startAnchor,
              measureDrawingDrag.previewAnchor,
            ]),
            measureDrawingDrag.indicatorId
          )
        );
      }
    }

    const freehandDrawing = freehandDrawingRef.current;
    if (freehandDrawing) {
      if (freehandDrawing.anchors.length >= getRequiredDrawingAnchorCount(freehandDrawing.tool)) {
        addCompletedDrawing(
          createChartDrawing(
            freehandDrawing.paneIndex,
            freehandDrawing.tool,
            getCurrentTimeframeAnchors(freehandDrawing.paneIndex, freehandDrawing.anchors),
            freehandDrawing.indicatorId
          )
        );
      } else {
        setPendingDrawing(null);
      }
      freehandDrawingRef.current = null;
    }

    const drawingDragHistory = drawingDragHistoryRef.current;
    if (drawingDragHistory && hasDrawingChangedSince(drawingDragHistory)) {
      recordChartHistorySnapshot(drawingDragHistory.snapshot, drawingDragHistory.label);
    }
    drawingDragHistoryRef.current = null;

    if (drawingDragRef.current.mode !== 'none') {
      drawingDragRef.current = createDrawingDragState(drawingDragRef.current.paneIndex);
    }

    if (dragStateRef.current.mode === 'none') return;

    const paneIndex = dragStateRef.current.paneIndex;
    dragStateRef.current = {
      ...dragStateRef.current,
      mode: 'none',
    };
    updatePaneState(paneIndex, (pane) => ({ ...pane, dragMode: 'none' }));
  };

  const handleMouseMove = (
    paneIndex: number,
    event: ChartPointerMouseEvent,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
    // Mobile browsers may emit compatibility mouse events after touchend. Ignore
    // that short synthetic tail so a tap that dismissed the pinned crosshair
    // cannot immediately recreate it through the desktop hover path. A drawing
    // gesture replaying itself is not that tail — it is the gesture itself.
    if (!touchDrawingReplayRef.current.active && isRecentCanvasTouch(event.currentTarget)) return;

    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const surfaceId = surface?.indicatorId ?? null;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const area = surface
      ? getIndicatorPanePointerArea(
          paneIndex,
          x,
          y,
          rect.width,
          rect.height,
          surface.isLast,
          getRenderedPriceAxisWidth(event.currentTarget, rect.width)
        )
      : getPointerArea(paneIndex, x, y);
    const updateHover = () => {
      if (surface) {
        updateIndicatorPaneHoverAtPoint(paneIndex, surface.indicatorId, x, y, area, event.currentTarget);
      } else {
        updatePaneHoverAtPoint(paneIndex, x, y, area, event.currentTarget);
      }
    };

    const railZoomDrag = railZoomDragRef.current;
    if (!surface && railZoomDrag && railZoomDrag.paneIndex === paneIndex) {
      const bounds = chartBoundsRefs.current[paneIndex]?.chartArea;
      const clampedX = bounds ? clamp(x, bounds.left, bounds.left + bounds.width) : x;
      const clampedY = bounds ? clamp(y, bounds.top, bounds.top + bounds.height) : y;
      const preview = getDrawingAnchorAtPoint(paneIndex, clampedX, clampedY, 'off');
      const hasMoved =
        railZoomDrag.hasMoved ||
        Math.hypot(event.clientX - railZoomDrag.startClientX, event.clientY - railZoomDrag.startClientY) > 3;
      railZoomDragRef.current = {
        ...railZoomDrag,
        previewAnchor: preview ?? railZoomDrag.previewAnchor,
        hasMoved,
      };
      updateRailZoomMarquee({
        paneIndex,
        left: Math.min(railZoomDrag.startX, clampedX),
        top: Math.min(railZoomDrag.startY, clampedY),
        width: Math.abs(clampedX - railZoomDrag.startX),
        height: Math.abs(clampedY - railZoomDrag.startY),
      });
      updatePaneHoverAtPoint(paneIndex, x, y, area, event.currentTarget);
      event.preventDefault();
      return;
    }

    const freehandDrawing = freehandDrawingRef.current;
    if (
      freehandDrawing &&
      freehandDrawing.paneIndex === paneIndex &&
      freehandDrawing.indicatorId === surfaceId &&
      area === 'plot'
    ) {
      const anchor = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);
      if (anchor) {
        const sampleDistance = Math.hypot(x - freehandDrawing.lastPoint.x, y - freehandDrawing.lastPoint.y);
        if (
          sampleDistance >= FREEHAND_DRAWING_MIN_SAMPLE_DISTANCE &&
          freehandDrawing.anchors.length < FREEHAND_DRAWING_MAX_ANCHORS
        ) {
          const nextAnchors = [...freehandDrawing.anchors, anchor];
          freehandDrawingRef.current = {
            ...freehandDrawing,
            anchors: nextAnchors,
            lastPoint: { x, y },
          };
          setPendingDrawing({
            tool: freehandDrawing.tool,
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
            anchors: nextAnchors,
            preview: anchor,
          });
        }
      }
      updateHover();
      event.preventDefault();
      return;
    }

    const measureDrawingDrag = measureDrawingDragRef.current;
    if (
      measureDrawingDrag &&
      measureDrawingDrag.paneIndex === paneIndex &&
      measureDrawingDrag.indicatorId === surfaceId
    ) {
      if (area === 'plot') {
        const preview = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);
        if (preview) {
          const hasMoved =
            measureDrawingDrag.hasMoved ||
            Math.hypot(event.clientX - measureDrawingDrag.startClientX, event.clientY - measureDrawingDrag.startClientY) > 3;
          measureDrawingDragRef.current = {
            ...measureDrawingDrag,
            previewAnchor: preview,
            hasMoved,
          };
          setPendingDrawing({
            tool: 'measure',
            paneIndex,
            ...(surfaceId ? { indicatorId: surfaceId } : {}),
            anchors: [measureDrawingDrag.startAnchor],
            preview,
          });
        }
      }
      updateHover();
      event.preventDefault();
      return;
    }

    if (
      activeDrawingTool &&
      isMultiAnchorDrawingTool(activeDrawingTool) &&
      pendingDrawing?.tool === activeDrawingTool &&
      pendingDrawing.paneIndex === paneIndex &&
      (pendingDrawing.indicatorId ?? null) === surfaceId &&
      area === 'plot'
    ) {
      const pointerAnchor = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);
      const preview =
        pointerAnchor && activeDrawingTool === 'regression-trend'
          ? fitRegressionTrendAnchors(paneIndex, [pointerAnchor])?.[0]
          : pointerAnchor;
      if (preview) {
        setPendingDrawing((current) => (current ? { ...current, preview } : current));
      }
    }

    const drawingDrag = drawingDragRef.current;
    if (
      drawingDrag.mode !== 'none' &&
      drawingDrag.paneIndex === paneIndex &&
      drawingDrag.indicatorId === surfaceId &&
      drawingDrag.drawingId
    ) {
      const currentPriceRange = getCurrentPriceRange(paneIndex, surfaceId);
      const chartArea = getSurfaceChartArea(paneIndex, surfaceId);
      const currentAnchor = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);

      if (currentPriceRange && chartArea.width > 0 && chartArea.height > 0 && currentAnchor) {
        const deltaX = event.clientX - drawingDrag.startX;
        const deltaY = event.clientY - drawingDrag.startY;
        const logicalDelta = (deltaX / Math.max(1, chartArea.width)) * pane.viewRange.candlesPerView;
        const scaleDelta =
          (pane.invertPriceScale && surfaceId === null ? 1 : -1) *
          (deltaY / Math.max(1, chartArea.height)) *
          (currentPriceRange.maxPrice - currentPriceRange.minPrice);
        const priceScaleBase = chartBoundsRefs.current[paneIndex]?.priceScaleBase ?? 1;
        const priceScaleMode = surfaceId ? DEFAULT_PRICE_SCALE_MODE : pane.priceScaleMode;

        const nextDrawings = drawingsRef.current.map((drawing) => {
          if (drawing.id !== drawingDrag.drawingId || drawing.locked) return drawing;

          let nextAnchors = getCurrentTimeframeAnchors(paneIndex, drawingDrag.startAnchors);
          if (drawingDrag.mode === 'body') {
            nextAnchors = nextAnchors.map((anchor) => ({
              logicalIndex: isHorizontalDrawingTool(drawing.kind)
                ? anchor.logicalIndex
                : anchor.logicalIndex + logicalDelta,
              price: translatePriceByScaleDelta(
                anchor.price,
                scaleDelta,
                priceScaleMode,
                priceScaleBase,
              ),
            }));
          } else if (drawing.kind === 'parallel-channel') {
            nextAnchors = dragParallelChannelHandle(
              nextAnchors,
              drawingDrag.mode,
              currentAnchor,
              getDrawingChannelScale(paneIndex, surfaceId)
            );
          } else {
            const anchorIndex = getDrawingAnchorIndexForHitTarget(drawingDrag.mode);
            if (anchorIndex !== null && nextAnchors[anchorIndex]) {
              nextAnchors[anchorIndex] = currentAnchor;
              if (isPositionDrawingTool(drawing.kind)) {
                normalizePositionDrawingAnchors(drawing.kind, nextAnchors, anchorIndex);
              }
              // A closed polyline keeps its duplicated closing anchor glued to the first one.
              if (drawing.kind === 'polyline' && anchorIndex === 0 && nextAnchors.length >= 4) {
                const lastIndex = nextAnchors.length - 1;
                const startFirst = drawingDrag.startAnchors[0];
                const startLast = drawingDrag.startAnchors[lastIndex];
                if (
                  startFirst &&
                  startLast &&
                  startFirst.price === startLast.price &&
                  startFirst.logicalIndex === startLast.logicalIndex
                ) {
                  nextAnchors[lastIndex] = { ...currentAnchor };
                }
              }
            }
          }

          if (drawing.kind === 'regression-trend') {
            const draggedAnchorIndex = getDrawingAnchorIndexForHitTarget(drawingDrag.mode);
            const fitted = fitRegressionTrendAnchors(
              paneIndex,
              nextAnchors,
              drawingDrag.mode === 'body' ? { keepSpan: true } : { moved: draggedAnchorIndex ?? undefined }
            );
            // Dragging one end onto the other's bar is refused; the drawing stays where it was.
            if (!fitted) return drawing;
            nextAnchors = fitted;
          }

          return {
            ...drawing,
            anchors: nextAnchors.map((anchor) => attachAnchorTime(paneIndex, anchor)),
            updatedAt: Date.now(),
          };
        });
        drawingsRef.current = nextDrawings;
        setDrawings(nextDrawings);
      }

      updateHover();
      event.preventDefault();
      return;
    }

    const dragState = dragStateRef.current;
    if (dragState.mode !== 'none' && dragState.paneIndex === paneIndex && pane.candles.length) {
      const { chartArea } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
      const deltaX = event.clientX - dragState.startX;
      const deltaY = event.clientY - dragState.startY;

      if (dragState.mode === 'price-scale' && dragState.startPriceRange) {
        const startPriceRange = dragState.startPriceRange;
        const scaleFactor = Math.exp((deltaY / Math.max(1, chartArea.height)) * Y_AXIS_SCALE_SPEED);
        updatePaneState(paneIndex, (currentPane) => {
          const manualPriceRange = scalePriceRange(startPriceRange, dragState.anchorPrice, scaleFactor);

          return {
            ...currentPane,
            lockedPriceToBarRatio: currentPane.lockedPriceToBarRatio
              ? getPriceToBarRatio(manualPriceRange, currentPane.viewRange)
              : null,
            manualPriceRange,
          };
        });
      } else if (dragState.mode === 'chart-pan') {
        const { startViewRange } = dragState;
        const candleWidth = chartArea.width / Math.max(1, startViewRange.candlesPerView);
        const candlesDelta = deltaX / Math.max(1, candleWidth);
        const newStartIndex = startViewRange.startIndex - candlesDelta;

        updatePaneState(paneIndex, (currentPane) => ({
          ...currentPane,
          viewRange: {
            ...startViewRange,
            startIndex: newStartIndex,
            endIndex: newStartIndex + startViewRange.candlesPerView,
          },
        }));

        if (dragState.startPriceRange && pane.manualPriceRange) {
          const startPriceRange = dragState.startPriceRange;
          const priceRange = startPriceRange.maxPrice - startPriceRange.minPrice;
          const priceDelta =
            (pane.invertPriceScale ? -1 : 1) *
            (deltaY / Math.max(1, chartArea.height)) *
            priceRange;

          updatePaneState(paneIndex, (currentPane) => ({
            ...currentPane,
            manualPriceRange: {
              minPrice: startPriceRange.minPrice + priceDelta,
              maxPrice: startPriceRange.maxPrice + priceDelta,
            },
          }));
        }
      }
    }

    updateHover();
  };

  const handleMouseLeave = (paneIndex: number, event: React.MouseEvent<HTMLCanvasElement>) => {
    resetPaneHoverState(paneIndex);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState(dragStateRef.current.mode, 'outside');
    handleMouseUp();
  };

  const cancelTouchLongPress = () => {
    if (touchLongPressTimerRef.current === null) return;
    window.clearTimeout(touchLongPressTimerRef.current);
    touchLongPressTimerRef.current = null;
  };

  const isRecentCanvasTouch = (canvas: HTMLCanvasElement) => {
    const lastTouchAt = Number(canvas.dataset.lastTouchAt);
    return (
      canvas.dataset.touchActive === 'true' ||
      (Number.isFinite(lastTouchAt) &&
        performance.now() - lastTouchAt < CHART_TOUCH_COMPAT_MOUSE_GRACE_MS)
    );
  };

  const isTouchDrawingReplayTail = () =>
    !touchDrawingReplayRef.current.active &&
    performance.now() - touchDrawingReplayRef.current.endedAt < CHART_TOUCH_COMPAT_MOUSE_GRACE_MS;

  /**
   * The left rail's modes. Every one of them is implemented in the mouse pipeline only, so
   * without this a one-finger touch in any of them panned the chart instead of drawing.
   */
  const isTouchDrawingMode = () =>
    Boolean(activeDrawingTool) ||
    pendingDrawingRef.current !== null ||
    railZoomActive ||
    cursorTool === 'eraser' ||
    Boolean(replayRef.current?.picking);

  const createTouchMouseEvent = (
    canvas: HTMLCanvasElement,
    touch: { clientX: number; clientY: number },
    detail: number
  ): ChartPointerMouseEvent => ({
    button: 0,
    clientX: touch.clientX,
    clientY: touch.clientY,
    // No touch gesture carries the magnet override; the rail's own mode still applies.
    ctrlKey: false,
    metaKey: false,
    currentTarget: canvas,
    detail,
    preventDefault: () => {},
  });

  /**
   * Runs one of the mouse handlers as this touch. The flag is what distinguishes the replay
   * from the compatibility mouse events that follow the same tap — those stay suppressed.
   */
  const replayTouchAsMouse = (
    run: (event: ChartPointerMouseEvent) => void,
    canvas: HTMLCanvasElement,
    touch: { clientX: number; clientY: number },
    detail = 1
  ) => {
    touchDrawingReplayRef.current = { active: true, endedAt: Number.NEGATIVE_INFINITY };
    try {
      run(createTouchMouseEvent(canvas, touch, detail));
    } finally {
      touchDrawingReplayRef.current = { active: false, endedAt: performance.now() };
    }
  };

  /**
   * Releases whatever the drawing gesture was holding. Freehand and measure commit here, the
   * same as on mouse-up; a second finger landing mid-stroke ends the stroke rather than
   * leaving it pending while the pinch takes over.
   */
  const endTouchDrawingGesture = () => {
    if (touchGestureRef.current.mode !== 'drawing') return;
    handleMouseUp();
  };

  const setCanvasTouchState = (
    canvas: HTMLCanvasElement,
    mode: ChartTouchGestureMode,
    active: boolean
  ) => {
    // React delegates touchstart/touchmove passively. The canvas `touch-action` and
    // chart-cell selection rules own native gesture suppression; this state only
    // arbitrates the app's pan, pinch, and crosshair behavior.
    canvas.dataset.touchGesture = mode;
    canvas.dataset.touchActive = active ? 'true' : 'false';
    canvas.dataset.lastTouchAt = String(performance.now());
  };

  const clearTrackedTouchCrosshair = () => {
    const tracking = touchCrosshairTrackingRef.current;
    if (!tracking) return;
    touchCrosshairTrackingRef.current = null;
    resetPaneHoverState(tracking.paneIndex);
  };

  const beginTouchPan = (
    paneIndex: number,
    point: ChartTouchPoint,
    pane: ChartPaneState,
    startViewRange = pane.viewRange
  ) => {
    touchGestureRef.current = {
      mode: 'pan',
      paneIndex,
      startX: point.x,
      startY: point.y,
      startViewRange,
      startDistance: 0,
      startMidX: point.x,
      startCrosshairX: 0,
      startCrosshairY: 0,
      hasMoved: false,
      exitTrackingOnTap: false,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: 'chart-pan' }));
  };

  const beginTouchPinch = (
    paneIndex: number,
    firstPoint: ChartTouchPoint,
    secondPoint: ChartTouchPoint,
    pane: ChartPaneState,
    startViewRange = pane.viewRange
  ) => {
    const midpoint = getTouchMidpoint(firstPoint, secondPoint);
    const distance = getTouchDistance(firstPoint, secondPoint);

    touchGestureRef.current = {
      mode: 'pinch',
      paneIndex,
      startX: midpoint.x,
      startY: midpoint.y,
      startViewRange,
      // A zero distance keeps two nearly overlapping fingers pending until they
      // separate enough to establish a stable scale without moving the camera.
      startDistance: distance >= CHART_TOUCH_MIN_PINCH_DISTANCE_PX ? distance : 0,
      startMidX: midpoint.x,
      startCrosshairX: 0,
      startCrosshairY: 0,
      hasMoved: false,
      exitTrackingOnTap: false,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: 'chart-pan' }));
  };

  const beginTouchCrosshair = (
    paneIndex: number,
    touchPoint: ChartTouchPoint,
    crosshairPoint: ChartTouchPoint,
    pane: ChartPaneState,
    exitTrackingOnTap: boolean
  ) => {
    touchGestureRef.current = {
      mode: 'crosshair',
      paneIndex,
      startX: touchPoint.x,
      startY: touchPoint.y,
      startViewRange: pane.viewRange,
      startDistance: 0,
      startMidX: touchPoint.x,
      startCrosshairX: crosshairPoint.x,
      startCrosshairY: crosshairPoint.y,
      hasMoved: false,
      exitTrackingOnTap,
    };
    touchCrosshairTrackingRef.current = {
      paneIndex,
      x: crosshairPoint.x,
      y: crosshairPoint.y,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: 'none' }));
  };

  const scheduleTouchLongPress = (
    paneIndex: number,
    point: ChartTouchPoint,
    canvas: HTMLCanvasElement
  ) => {
    if (!valuesTooltipOnLongPress) return;

    touchLongPressTimerRef.current = window.setTimeout(() => {
      touchLongPressTimerRef.current = null;
      const gesture = touchGestureRef.current;
      const pane = paneStatesRef.current[paneIndex];
      if (
        gesture.mode !== 'pan' ||
        gesture.paneIndex !== paneIndex ||
        canvas.dataset.touchActive !== 'true' ||
        !pane?.candles.length
      ) {
        return;
      }

      beginTouchCrosshair(paneIndex, point, point, pane, false);
      updatePaneHoverAtPoint(
        paneIndex,
        point.x,
        point.y,
        getPointerArea(paneIndex, point.x, point.y),
        canvas
      );
      setCanvasTouchState(canvas, 'crosshair', true);
    }, CHART_TOUCH_LONG_PRESS_MS);
  };

  const endTouchGesture = (paneIndex: number) => {
    touchGestureRef.current = createTouchGestureState(paneIndex);
    updatePaneState(paneIndex, (pane) => ({ ...pane, dragMode: 'none' }));
  };

  const handleTouchStart = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    cancelTouchLongPress();
    const pane = paneStatesRef.current[paneIndex];
    setActivePaneIndex(paneIndex);
    if (!pane?.candles.length) return;

    const points = getCanvasTouchPoints(event);
    const firstPoint = points[0];
    if (!firstPoint) return;

    if (points.length >= 2 && points[1]) {
      const midpoint = getTouchMidpoint(firstPoint, points[1]);
      if (!isChartNavigationArea(getPointerArea(paneIndex, midpoint.x, midpoint.y))) return;

      // A second finger ends the stroke and hands the gesture to pinch, so zoom stays
      // reachable while a tool is armed.
      endTouchDrawingGesture();
      const currentGesture = touchGestureRef.current;
      const startViewRange =
        currentGesture.mode === 'pan' && currentGesture.paneIndex === paneIndex
          ? currentGesture.startViewRange
          : pane.viewRange;
      clearTrackedTouchCrosshair();
      beginTouchPinch(paneIndex, firstPoint, points[1], pane, startViewRange);
      updatePaneHoverAtPoint(paneIndex, midpoint.x, midpoint.y, 'plot', event.currentTarget);
      setCanvasTouchState(event.currentTarget, 'pinch', true);
      return;
    }

    const area = getPointerArea(paneIndex, firstPoint.x, firstPoint.y);

    // Every rail mode is implemented in the mouse pipeline, so replay the touch there
    // rather than panning. The plot only: a drag on either scale still scales it, armed
    // or not, and two fingers still reach the pinch branch above.
    if (area === 'plot' && isTouchDrawingMode()) {
      const touch = event.touches[0];
      if (!touch) return;

      const now = performance.now();
      const lastTap = touchDrawingTapRef.current;
      // Touch has no `dblclick`, and without one a polyline could never be finished.
      const isDoubleTap =
        now - lastTap.at < CHART_TOUCH_DOUBLE_TAP_MS &&
        Math.hypot(firstPoint.x - lastTap.x, firstPoint.y - lastTap.y) <=
          CHART_TOUCH_DOUBLE_TAP_SLOP_PX;
      touchDrawingTapRef.current = { at: now, x: firstPoint.x, y: firstPoint.y };

      clearTrackedTouchCrosshair();
      touchGestureRef.current = {
        ...createTouchGestureState(paneIndex),
        mode: 'drawing',
        startX: firstPoint.x,
        startY: firstPoint.y,
        startViewRange: pane.viewRange,
      };
      setCanvasTouchState(event.currentTarget, 'drawing', true);
      replayTouchAsMouse(
        (mouseEvent) => handleMouseDown(paneIndex, mouseEvent),
        event.currentTarget,
        touch,
        isDoubleTap ? 2 : 1
      );
      updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
      return;
    }

    if (!isChartNavigationArea(area)) return;

    const tracking = touchCrosshairTrackingRef.current;
    if (tracking && (!valuesTooltipOnLongPress || tracking.paneIndex !== paneIndex)) {
      clearTrackedTouchCrosshair();
    }

    const activeTracking = touchCrosshairTrackingRef.current;
    if (activeTracking?.paneIndex === paneIndex) {
      beginTouchCrosshair(paneIndex, firstPoint, activeTracking, pane, true);
      setCanvasTouchState(event.currentTarget, 'crosshair', true);
      return;
    }

    beginTouchPan(paneIndex, firstPoint, pane);
    updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
    setCanvasTouchState(event.currentTarget, 'pan', true);
    scheduleTouchLongPress(paneIndex, firstPoint, event.currentTarget);
  };

  const handleTouchMove = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane?.candles.length) return;

    const points = getCanvasTouchPoints(event);
    const firstPoint = points[0];
    if (!firstPoint) return;

    const gesture = touchGestureRef.current;
    const { chartArea } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();

    if (points.length >= 2 && points[1]) {
      cancelTouchLongPress();
      endTouchDrawingGesture();
      const midpoint = getTouchMidpoint(firstPoint, points[1]);
      const area = getPointerArea(paneIndex, midpoint.x, midpoint.y);
      if (!isChartNavigationArea(area) && gesture.mode !== 'pinch') return;

      if (gesture.mode !== 'pinch' || gesture.paneIndex !== paneIndex) {
        const startViewRange =
          gesture.mode === 'pan' && gesture.paneIndex === paneIndex
            ? gesture.startViewRange
            : pane.viewRange;
        clearTrackedTouchCrosshair();
        beginTouchPinch(paneIndex, firstPoint, points[1], pane, startViewRange);
        setCanvasTouchState(event.currentTarget, 'pinch', true);
        return;
      }

      const chartWidth = chartArea.width || getEstimatedChartWidth(paneIndex);
      const distance = Math.max(1, getTouchDistance(firstPoint, points[1]));
      if (gesture.startDistance === 0) {
        if (distance < CHART_TOUCH_MIN_PINCH_DISTANCE_PX) {
          updatePaneHoverAtPoint(paneIndex, midpoint.x, midpoint.y, area, event.currentTarget);
          setCanvasTouchState(event.currentTarget, 'pinch', true);
          return;
        }

        beginTouchPinch(paneIndex, firstPoint, points[1], pane, gesture.startViewRange);
        setCanvasTouchState(event.currentTarget, 'pinch', true);
        return;
      }

      const maxCandlesPerView = Math.min(
        getMaxVisibleBarsForWidth(chartWidth),
        pane.candles.length + getFutureBarCapacity(pane.candles.length)
      );
      const requestedCandlesPerView =
        gesture.startViewRange.candlesPerView * (gesture.startDistance / distance);
      const newCandlesPerView = clamp(
        requestedCandlesPerView,
        MIN_VISIBLE_BARS,
        maxCandlesPerView
      );
      const startRatio = clamp((gesture.startMidX - chartArea.left) / Math.max(1, chartWidth), 0, 1);
      const currentRatio = clamp((midpoint.x - chartArea.left) / Math.max(1, chartWidth), 0, 1);
      const anchorIndex = gesture.startViewRange.startIndex + startRatio * gesture.startViewRange.candlesPerView;
      const newStartIndex = anchorIndex - newCandlesPerView * currentRatio;
      const viewRange = normalizeViewRange(
        newStartIndex,
        newCandlesPerView,
        pane.candles.length,
        getFutureBarCapacity(pane.candles.length),
        false
      );

      updatePaneState(paneIndex, (currentPane) => {
        return {
          ...currentPane,
          manualPriceRange: getLockedPriceRangeForView(currentPane, viewRange),
          viewRange,
        };
      });
      // Rebase every direct-manipulation frame. This keeps the latest committed
      // view available for 2 -> 1 finger handoff and, critically, makes the first
      // reverse movement respond after either semantic zoom limit was overshot.
      touchGestureRef.current = {
        ...gesture,
        startX: midpoint.x,
        startY: midpoint.y,
        startViewRange: viewRange,
        startDistance: distance,
        startMidX: midpoint.x,
        hasMoved: true,
      };
      updatePaneHoverAtPoint(paneIndex, midpoint.x, midpoint.y, area === 'outside' ? 'plot' : area, event.currentTarget);
      setCanvasTouchState(event.currentTarget, 'pinch', true);
      return;
    }

    if (gesture.mode === 'drawing' && gesture.paneIndex === paneIndex) {
      const touch = event.touches[0];
      if (!touch) return;
      const drawingTravel =
        Math.abs(firstPoint.x - gesture.startX) + Math.abs(firstPoint.y - gesture.startY);
      touchGestureRef.current = {
        ...gesture,
        hasMoved: gesture.hasMoved || drawingTravel >= CHART_TOUCH_MOVE_TOLERANCE_PX,
      };
      replayTouchAsMouse(
        (mouseEvent) => handleMouseMove(paneIndex, mouseEvent),
        event.currentTarget,
        touch
      );
      setCanvasTouchState(event.currentTarget, 'drawing', true);
      return;
    }

    if (gesture.mode === 'crosshair' && gesture.paneIndex === paneIndex) {
      const touchTravel =
        Math.abs(firstPoint.x - gesture.startX) + Math.abs(firstPoint.y - gesture.startY);
      const crosshairPoint = {
        x: gesture.startCrosshairX + firstPoint.x - gesture.startX,
        y: gesture.startCrosshairY + firstPoint.y - gesture.startY,
      };
      touchGestureRef.current = {
        ...gesture,
        hasMoved: gesture.hasMoved || touchTravel >= CHART_TOUCH_MOVE_TOLERANCE_PX,
      };
      touchCrosshairTrackingRef.current = { paneIndex, ...crosshairPoint };
      updatePaneHoverAtPoint(
        paneIndex,
        crosshairPoint.x,
        crosshairPoint.y,
        getPointerArea(paneIndex, crosshairPoint.x, crosshairPoint.y),
        event.currentTarget
      );
      setCanvasTouchState(event.currentTarget, 'crosshair', true);
      return;
    }

    if (gesture.mode === 'pinch' && gesture.paneIndex === paneIndex) {
      beginTouchPan(paneIndex, firstPoint, pane, gesture.startViewRange);
      setCanvasTouchState(event.currentTarget, 'pan', true);
      return;
    }

    const area = getPointerArea(paneIndex, firstPoint.x, firstPoint.y);
    if (!isChartNavigationArea(area) && gesture.mode !== 'pan') return;

    if (gesture.mode !== 'pan' || gesture.paneIndex !== paneIndex) {
      beginTouchPan(paneIndex, firstPoint, pane);
      setCanvasTouchState(event.currentTarget, 'pan', true);
      return;
    }

    const touchTravel =
      Math.abs(firstPoint.x - gesture.startX) + Math.abs(firstPoint.y - gesture.startY);
    if (
      touchLongPressTimerRef.current !== null &&
      touchTravel < CHART_TOUCH_MOVE_TOLERANCE_PX
    ) {
      updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
      return;
    }
    if (touchTravel >= CHART_TOUCH_MOVE_TOLERANCE_PX) cancelTouchLongPress();

    const candleWidth = chartArea.width / Math.max(1, gesture.startViewRange.candlesPerView);
    const candlesDelta = (firstPoint.x - gesture.startX) / Math.max(1, candleWidth);
    const newStartIndex = gesture.startViewRange.startIndex - candlesDelta;
    const viewRange = {
      ...gesture.startViewRange,
      startIndex: newStartIndex,
      endIndex: newStartIndex + gesture.startViewRange.candlesPerView,
    };

    updatePaneState(paneIndex, (currentPane) => ({
      ...currentPane,
      viewRange,
    }));
    touchGestureRef.current = {
      ...gesture,
      startX: firstPoint.x,
      startY: firstPoint.y,
      startViewRange: viewRange,
      hasMoved: true,
    };
    updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
    setCanvasTouchState(event.currentTarget, 'pan', true);
  };

  const handleTouchEnd = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    cancelTouchLongPress();
    const pane = paneStatesRef.current[paneIndex];
    const points = getCanvasTouchPoints(event);
    const firstPoint = points[0];

    const drawingGesture = touchGestureRef.current;
    if (drawingGesture.mode === 'drawing') {
      const releasedTouch = event.changedTouches[0];
      // A path finishes on a click at its last point, and the touch start has just placed one:
      // a release that wobbled no further than that finish radius is still the same tap.
      const canvasRect = event.currentTarget.getBoundingClientRect();
      const isPathTapWobble =
        pendingDrawingRef.current?.tool === 'path' &&
        releasedTouch !== undefined &&
        Math.hypot(
          releasedTouch.clientX - canvasRect.left - drawingGesture.startX,
          releasedTouch.clientY - canvasRect.top - drawingGesture.startY
        ) <= DRAWING_HIT_TOLERANCE;
      // A finger that travelled drew a shape rather than tapping, so commit the anchor it
      // released on — the closing click of the mouse flow. Tools that own the whole drag
      // (measure, freehand, marquee zoom) already hold their own state and must not get one.
      if (
        drawingGesture.hasMoved &&
        !isPathTapWobble &&
        releasedTouch &&
        pendingDrawingRef.current !== null &&
        freehandDrawingRef.current === null &&
        measureDrawingDragRef.current === null &&
        railZoomDragRef.current === null
      ) {
        replayTouchAsMouse(
          (mouseEvent) => handleMouseDown(paneIndex, mouseEvent),
          event.currentTarget,
          releasedTouch
        );
      }
      endTouchDrawingGesture();
      endTouchGesture(paneIndex);
      setCanvasTouchState(event.currentTarget, 'none', false);
      event.currentTarget.dataset.pointerArea = 'outside';
      event.currentTarget.dataset.drawingHoverTarget = 'none';
      event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
      return;
    }

    if (pane?.candles.length && firstPoint) {
      const gesture = touchGestureRef.current;
      const startViewRange =
        (gesture.mode === 'pinch' || gesture.mode === 'pan') && gesture.paneIndex === paneIndex
          ? gesture.startViewRange
          : pane.viewRange;
      beginTouchPan(paneIndex, firstPoint, pane, startViewRange);
      setCanvasTouchState(event.currentTarget, 'pan', true);
      return;
    }

    const gesture = touchGestureRef.current;
    const crosshairStaysPinned =
      gesture.mode === 'crosshair' &&
      (!gesture.exitTrackingOnTap || gesture.hasMoved);

    if (gesture.mode === 'crosshair') {
      if (!crosshairStaysPinned) clearTrackedTouchCrosshair();
    } else {
      touchCrosshairTrackingRef.current = null;
      resetPaneHoverState(paneIndex);
    }

    endTouchGesture(paneIndex);
    setCanvasTouchState(event.currentTarget, crosshairStaysPinned ? 'crosshair' : 'none', false);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
  };

  const handleTouchCancel = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    cancelTouchLongPress();
    endTouchDrawingGesture();
    touchCrosshairTrackingRef.current = null;
    endTouchGesture(paneIndex);
    resetPaneHoverState(paneIndex);
    setCanvasTouchState(event.currentTarget, 'none', false);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
  };


  /**
   * The earnings markers one pane paints (design/DESIGN.md § Chart earnings markers): its stock's
   * reports placed on its bars, placed again only when its bars or earnings change. Replay paints
   * none past its last bar, so no result shows before its bar is replayed.
   */
  const getEarningsMarkerPaints = (
    paneIndex: number,
    pane: ChartPaneState,
    xForIndex: (index: number) => number
  ): EarningsMarkerPaint[] => {
    const events = chartSettings.showEarnings ? earningsBySymbolRef.current[pane.symbol] : undefined;
    if (!events || events.length === 0) return [];
    let cache = earningsPlacementsRef.current[paneIndex];
    if (
      !cache ||
      cache.candles !== pane.candles ||
      cache.events !== events ||
      cache.timeframe !== pane.timeframe
    ) {
      cache = {
        candles: pane.candles,
        events,
        timeframe: pane.timeframe,
        placements: placeChartEarnings(
          events,
          pane.candles,
          pane.timeframe,
          getSymbolExchangeTimeZone(pane.symbol)
        ),
      };
      earningsPlacementsRef.current[paneIndex] = cache;
    }
    const openEarnings = openEarningsRef.current;
    const selectedKey = openEarnings?.paneIndex === paneIndex ? openEarnings.key : null;
    const isReplaying = replayRef.current !== null;
    return cache.placements.flatMap(({ event, index }) => {
      if (isReplaying && index >= pane.candles.length) return [];
      const tone = getChartEarningsTone(event);
      const key = getChartEarningsKey(event);
      return [
        {
          key,
          x: xForIndex(index),
          shape: CHART_EARNINGS_SHAPES[tone],
          tone,
          isDateProjected: event.isDateProjected,
          isSelected: key === selectedKey,
        },
      ];
    });
  };

  const drawChart = (
    canvas: HTMLCanvasElement,
    paneIndex: number,
    {
      updateInteractionBounds = false,
      crosshairPosition = null,
    }: { updateInteractionBounds?: boolean; crosshairPosition?: MousePosition | null } = {}
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const {
      candles,
      viewRange,
      manualPriceRange,
      timeframe,
      scalePriceChartOnly,
      invertPriceScale,
      priceScaleMode,
      priceScaleAppearance,
    } = pane;
    const isNonStandardChartStyle = NON_STANDARD_CHART_STYLES.has(chartStyle);
    // Null above 1D, or before the hourly source has arrived; the style then falls back to candles.
    const sessionVolumeProfile = sessionVolumeProfilesByPane[paneIndex] ?? null;
    const renderCandles: Candle[] = chartStyle === 'heikin-ashi' ? toHeikinAshi(candles) : candles;
    const latestCandle = renderCandles.length > 0 ? renderCandles[renderCandles.length - 1] : null;
    const activeIndicatorSeries = paneIndicatorSeries[paneIndex] ?? {};
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const { width: canvasWidth, height: canvasHeight, dpr } = prepareCanvasForDraw(canvas, rect);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const background = ctx.createLinearGradient(0, 0, 0, canvasHeight);
    background.addColorStop(0, palette.canvasTop);
    background.addColorStop(1, palette.canvasBottom);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    if (candles.length === 0) return;

    const paneVisibleIndicators = getVisibleIndicatorsForPane(paneIndex);
    const paneVisibleVolumeIndicator = paneVisibleIndicators.find(
      (indicator) => getIndicatorPane(indicator) === 'volume'
    );
    const paneShowVolume = chartSettings.showVolumePane && paneVisibleVolumeIndicator !== undefined;
    const priceOwnsTimeScale = getPaneTimeScaleOwnerRowId(paneIndex) === PRICE_PANE_STACK_ID;
    const externalIndicatorBottomAxisHeight = priceOwnsTimeScale ? 0 : canvasWidth < 520 ? 31 : 38;
    const initialPriceScaleBase = getPriceScaleBase(candles, viewRange);
    const initialAxisLabels = latestCandle
      ? [formatPriceForScale(latestCandle.close, priceScaleMode, initialPriceScaleBase, getPriceDecimals(pane.symbol, latestCandle.close))]
      : [];
    if (priceScaleAppearance.showSymbolNameLabel) {
      initialAxisLabels.push(formatSymbol(pane.symbol, symbolSearchOptions));
    }
    const dynamicPriceAxisWidth =
      priceAxisWidthRefs.current[paneIndex] ??
      getDynamicPriceAxisWidth(ctx, canvasWidth, initialAxisLabels);
    renderedPriceAxisWidthRefs.current[paneIndex] = dynamicPriceAxisWidth;
    const {
      chartArea,
      volumeArea,
      oscillatorPaneAreas,
      crosshairAreas,
      timeScaleArea,
      rightAxisWidth,
      compactChart,
      narrowChart,
    } = getChartVisualLayout({
      width: canvasWidth,
      height: canvasHeight + externalIndicatorBottomAxisHeight,
      showVolume: paneShowVolume,
      oscillatorIndicators: [],
      priceScalePosition: pane.priceScaleAppearance.position,
      priceAxisWidth: dynamicPriceAxisWidth,
    });
    const priceAxisMetrics = getPriceAxisRenderMetrics(
      chartArea,
      canvasWidth,
      pane.priceScaleAppearance.position
    );
    const axisFontSize = compactChart ? AXIS_FONT_SIZE_COMPACT : AXIS_FONT_SIZE;
    const indicatorPaneFontSize = compactChart ? 12 : 13;

    const visibleIndexedCandles: Array<{ candle: Candle; index: number }> = [];
    const firstVisibleIndex = Math.max(0, Math.floor(viewRange.startIndex));
    const lastVisibleIndex = Math.min(candles.length - 1, Math.ceil(viewRange.endIndex) - 1);

    for (let index = firstVisibleIndex; index <= lastVisibleIndex; index += 1) {
      if (index + 1 > viewRange.startIndex && index < viewRange.endIndex) {
        const candle = renderCandles[index];
        if (candle) visibleIndexedCandles.push({ candle, index });
      }
    }

    // Non-standard, price-only chart types (Renko/Range/Line break/Kagi/Point & figure) are not
    // time-uniform: each brick/segment/column can span a variable number of real candles. The
    // full series is derived once from all real candles, then trimmed to whatever fell inside
    // the current time-indexed view range (pan/zoom keep working unmodified). If the view is
    // zoomed into a window with no completed bricks, fall back to the nearest few so the pane
    // never renders blank.
    let nonStandardBricks: Brick[] = [];
    let nonStandardKagiPoints: KagiPoint[] = [];
    let nonStandardPfColumns: PFColumn[] = [];
    let nonStandardBoxSize = 0;

    if (isNonStandardChartStyle && candles.length > 0) {
      nonStandardBoxSize = computeAutoBoxSize(candles);
      const withinRange = (sourceIndex: number) => sourceIndex >= firstVisibleIndex && sourceIndex <= lastVisibleIndex;
      const nearestBy = <T extends { sourceIndex: number }>(all: T[]): T[] => {
        if (all.length === 0) return [];
        const center = (firstVisibleIndex + lastVisibleIndex) / 2;
        return [...all]
          .sort((a, b) => Math.abs(a.sourceIndex - center) - Math.abs(b.sourceIndex - center))
          .slice(0, 4)
          .sort((a, b) => a.sourceIndex - b.sourceIndex);
      };

      if (chartStyle === 'renko' || chartStyle === 'range' || chartStyle === 'line-break') {
        const fullBricks =
          chartStyle === 'renko'
            ? buildRenkoBricks(candles, nonStandardBoxSize)
            : chartStyle === 'range'
              ? buildRangeBars(candles, nonStandardBoxSize)
              : buildLineBreakBricks(candles, 3);
        const visible = fullBricks.filter((brick) => withinRange(brick.sourceIndex));
        nonStandardBricks = visible.length > 0 ? visible : nearestBy(fullBricks);
      } else if (chartStyle === 'kagi') {
        const fullPoints = buildKagiSegments(candles, 4);
        const visible = fullPoints.filter((point) => withinRange(point.sourceIndex));
        nonStandardKagiPoints = visible.length > 1 ? visible : nearestBy(fullPoints);
      } else if (chartStyle === 'point-figure') {
        const fullColumns = buildPointFigureColumns(candles, nonStandardBoxSize, 3);
        const visible = fullColumns.filter(
          (column) => column.endSourceIndex >= firstVisibleIndex && column.startSourceIndex <= lastVisibleIndex
        );
        nonStandardPfColumns =
          visible.length > 0
            ? visible
            : nearestBy(fullColumns.map((column) => ({ ...column, sourceIndex: column.endSourceIndex }))).map(
                ({ sourceIndex: _sourceIndex, ...column }) => column
              );
      }
    }

    const nonStandardPrices = [
      ...nonStandardBricks.flatMap((brick) => [brick.high, brick.low]),
      ...nonStandardKagiPoints.map((point) => point.price),
      ...nonStandardPfColumns.flatMap((column) => column.boxes),
    ];

    const priceSource = visibleIndexedCandles.length > 0
      ? visibleIndexedCandles.map(({ candle }) => candle)
      : [latestCandle!];
    const visiblePriceIndicators = paneVisibleIndicators.filter(
      (indicator) => getIndicatorPane(indicator) === 'price'
    );
    const indicatorPrices = visiblePriceIndicators.flatMap((indicator) => {
      const computed = activeIndicatorSeries[indicator.id];
      if (!computed) return [];

      return computed.lines.filter((line) => !line.hidden).flatMap((line) =>
        visibleIndexedCandles
          .map(({ index }) => line.values[index])
          .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
      );
    });
    const prices =
      isNonStandardChartStyle && nonStandardPrices.length > 0
        ? nonStandardPrices
        : [
            ...priceSource.flatMap((candle) => [candle.high, candle.low]),
            ...(scalePriceChartOnly ? [] : indicatorPrices),
          ];
    const priceScaleBase = getPriceScaleBase(renderCandles, viewRange);
    const scalePrices = prices
      .map((price) => priceToScaleValue(price, priceScaleMode, priceScaleBase))
      .filter((price): price is number => Number.isFinite(price));
    const fallbackScalePrice = priceToScaleValue(latestCandle!.close, priceScaleMode, priceScaleBase);
    const rangePrices = scalePrices.length > 0 ? scalePrices : [fallbackScalePrice];
    const minPrice = minOf(rangePrices);
    const maxPrice = maxOf(rangePrices);
    const rawPriceRange =
      maxPrice - minPrice ||
      (priceScaleMode === 'logarithmic'
        ? Math.max(0.001, Math.abs(maxPrice) * 0.001)
        : Math.max(1, Math.abs(maxPrice) * 0.001));
    const padding = rawPriceRange * 0.08;
    const autoPriceRange = {
      minPrice: minPrice - padding,
      maxPrice: maxPrice + padding,
    };
    const activePriceRange = manualPriceRange ?? autoPriceRange;
    const minPaddedPrice = activePriceRange.minPrice;
    const maxPaddedPrice = activePriceRange.maxPrice;
    const paddedPriceRange = maxPaddedPrice - minPaddedPrice || 1;

    if (updateInteractionBounds) {
      const previousWidth = chartBoundsRefs.current[paneIndex]?.chartArea.width;
      const nextBounds: ChartInteractionBounds = {
        minPrice: minPaddedPrice,
        maxPrice: maxPaddedPrice,
        priceScaleBase,
        chartArea,
        crosshairAreas,
        timeScaleArea,
      };
      chartBoundsRefs.current[paneIndex] = nextBounds;
      if (previousWidth !== chartArea.width) {
        setChartBoundsVersion((current) => current + 1);
      }
    }
    const paneCell = canvas.closest<HTMLElement>('.chart-layout-cell');
    const plotLeftCssValue = `${Math.round(chartArea.left)}px`;
    const priceAxisWidthCssValue = `${Math.round(rightAxisWidth)}px`;
    if (
      paneCell &&
      paneCell.style.getPropertyValue('--chart-plot-left') !== plotLeftCssValue
    ) {
      paneCell.style.setProperty('--chart-plot-left', plotLeftCssValue);
    }
    if (
      paneCell &&
      paneCell.style.getPropertyValue('--chart-price-axis-width') !== priceAxisWidthCssValue
    ) {
      paneCell.style.setProperty('--chart-price-axis-width', priceAxisWidthCssValue);
    }
    // The navigation bar sits this far above the stack's bottom, then clears the earnings markers.
    const timeScaleHeightCssValue = `${Math.round(timeScaleArea.height)}px`;
    if (
      paneCell &&
      paneCell.style.getPropertyValue('--chart-time-scale-height') !== timeScaleHeightCssValue
    ) {
      paneCell.style.setProperty('--chart-time-scale-height', timeScaleHeightCssValue);
    }

    const scaleValueToY = (value: number) =>
      priceToChartY(value, activePriceRange, chartArea, invertPriceScale);
    const priceToY = (price: number) =>
      scaleValueToY(priceToScaleValue(price, priceScaleMode, priceScaleBase));
    // `priceToY` inverted without `chartYToPrice`'s clamp: a channel corner off the pane still
    // has a price.
    const yToPrice = (y: number) => {
      const ratio = (y - chartArea.top) / chartArea.height;
      const scaleValue =
        activePriceRange.minPrice +
        (invertPriceScale ? ratio : 1 - ratio) * (activePriceRange.maxPrice - activePriceRange.minPrice || 1);
      return scaleValueToPrice(scaleValue, priceScaleMode, priceScaleBase);
    };

    canvas.dataset.priceScaleMin = minPaddedPrice.toString();
    canvas.dataset.priceScaleMax = maxPaddedPrice.toString();
    canvas.dataset.priceScaleMode = priceScaleMode;
    // Bar-density QA surface: lets a test assert 6px spacing and the loaded bar count
    // without reaching into React state. See tests/e2e/bar-density.spec.ts.
    canvas.dataset.barSpacing = (chartArea.width / Math.max(1, viewRange.candlesPerView)).toFixed(4);
    canvas.dataset.plotWidth = chartArea.width.toFixed(2);
    canvas.dataset.viewCandlesPerView = String(viewRange.candlesPerView);
    canvas.dataset.viewStartIndex = viewRange.startIndex.toFixed(2);
    canvas.dataset.loadedCandles = String(candles.length);
    canvas.dataset.priceScaleBase = priceScaleBase.toString();
    canvas.dataset.priceScaleInverted = invertPriceScale ? 'true' : 'false';
    canvas.dataset.priceChartOnly = scalePriceChartOnly ? 'true' : 'false';
    canvas.dataset.priceScalePosition = priceScaleAppearance.position;
    canvas.dataset.priceScaleWidth = rightAxisWidth.toString();
    canvas.dataset.priceScaleTextInset = PRICE_AXIS_TEXT_INSET.toString();
    canvas.dataset.priceScaleTickGap = Math.abs(
      priceAxisMetrics.tickTextX - priceAxisMetrics.boundaryX
    ).toString();
    canvas.dataset.priceScaleTickAlign = priceAxisMetrics.tickTextAlign;
    canvas.dataset.priceScaleTickOuterInset = (
      priceScaleAppearance.position === 'left'
        ? priceAxisMetrics.tickTextX
        : canvasWidth - priceAxisMetrics.tickTextX
    ).toString();
    canvas.dataset.priceScaleBadgeOuterGap = (
      priceScaleAppearance.position === 'left'
        ? priceAxisMetrics.labelX(rightAxisWidth)
        : canvasWidth - (priceAxisMetrics.labelX(rightAxisWidth) + rightAxisWidth)
    ).toString();
    canvas.dataset.priceScaleTickTextColor = PRICE_SCALE_TEXT_COLORS[theme];
    canvas.dataset.priceScaleTickFontWeight = PRICE_SCALE_FONT_WEIGHT;
    canvas.dataset.priceScaleLastPriceTextColor = LAST_PRICE_TEXT_COLOR;
    canvas.dataset.priceScaleLastPriceFontWeight = PRICE_SCALE_FONT_WEIGHT;
    // Badge geometry, so parity can be asserted from the DOM instead of pixel-diffed.
    canvas.dataset.priceScaleBadgeHeight = AXIS_BADGE_HEIGHT.toString();
    canvas.dataset.priceScaleLastPriceHeight = (
      priceScaleAppearance.showCountdown ? AXIS_BADGE_TALL_HEIGHT : AXIS_BADGE_HEIGHT
    ).toString();
    canvas.dataset.priceScaleAxisFontSize = axisFontSize.toString();
    canvas.dataset.priceScaleLastLabel = priceScaleAppearance.showLastPriceLabel ? 'true' : 'false';
    canvas.dataset.priceScaleLastLine = priceScaleAppearance.showLastPriceLine ? 'true' : 'false';
    const candleSpacing = chartArea.width / Math.max(1, viewRange.candlesPerView);
    const candleWidth = clamp(candleSpacing * 0.64, 1, 12);
    const xForIndex = (index: number) => chartArea.left + (index - viewRange.startIndex + 0.5) * candleSpacing;
    const intervalMs = timeframeToMilliseconds(timeframe);
    const timeForIndex = (index: number) => {
      const exactCandle = candles[Math.floor(index)];
      if (exactCandle) return exactCandle.time;

      const firstCandle = candles[0];
      const lastCandleInData = candles[candles.length - 1];
      if (!firstCandle || !lastCandleInData) return Date.now();
      if (index < 0) return firstCandle.time + index * intervalMs;

      return lastCandleInData.time + (index - (candles.length - 1)) * intervalMs;
    };
    const priceTickInfo = createPriceTicks(minPaddedPrice, maxPaddedPrice, chartArea.height);
    // One precision for this instrument, shared by every axis label, the price line
    // and the crosshair — measured here too so the axis is sized for what it draws.
    const priceDecimals = getPriceDecimals(pane.symbol, latestCandle?.close ?? 0);
    const measuredAxisLabels = priceTickInfo.ticks.map((value) =>
      formatPriceScaleValue(value, priceScaleMode, priceScaleBase, priceDecimals)
    );
    measuredAxisLabels.push(
      formatPriceForScale(latestCandle!.close, priceScaleMode, priceScaleBase, priceDecimals)
    );
    if (priceScaleAppearance.showSymbolNameLabel) {
      measuredAxisLabels.push(formatSymbol(pane.symbol, symbolSearchOptions));
    }
    priceAxisWidthRefs.current[paneIndex] = getDynamicPriceAxisWidth(
      ctx,
      canvasWidth,
      measuredAxisLabels
    );
    const timeTicks = createTimelineTicks(viewRange, candles, timeframe, chartArea.width, narrowChart, resolvedTimeZone)
      .map((tick) => ({
        ...tick,
        x: xForIndex(tick.index),
      }))
      .filter((tick) => isVerticalPlotStrokeVisible(tick.x, chartArea, dpr));
    const drawingPriceLabels: Array<{ y: number; price: number; color: string; selected: boolean }> = [];
    const drawingTimeLabels: Array<{ x: number; time: number; color: string }> = [];

    // The grid is painted before the series, so it runs before the last-price and
    // high/low markers `ChartChromePaintEnv` carries exist. It gets the narrower
    // env; `chromeEnv` below spreads this one rather than restating it.
    const gridEnv: ChartGridPaintEnv = {
      ctx,
      palette,
      chartArea,
      chartSettings,
      priceTickInfo,
      timeTicks,
      scaleValueToY,
    };

    ctx.save();
    clipToPlotArea(ctx, chartArea, dpr);

    // Renko, Kagi and the other price-driven styles have no time axis to shade.
    const sessionBands =
      getEffectiveTradingHours(pane) === 'extended' && !isNonStandardChartStyle
        ? drawSessionBands({
            ctx,
            palette,
            chartArea,
            dpr,
            candleSpacing,
            visibleIndexedCandles,
            xForIndex,
          })
        : null;
    if (sessionBands) {
      canvas.dataset.sessionBands = `pre:${sessionBands.pre} post:${sessionBands.post}`;
    } else {
      delete canvas.dataset.sessionBands;
    }

    // What-if candles: the frozen bar and the bars added after it sit on their own band.
    const paneCandleScenario = candleScenarioRef.current;
    if (paneCandleScenario?.paneIndex === paneIndex && !isNonStandardChartStyle) {
      const scenarioStartIndex = getScenarioStartIndex(pane.candles.length, paneCandleScenario);
      drawCandleScenarioBand({
        ctx,
        palette,
        chartArea,
        dpr,
        candleSpacing,
        xForIndex,
        startIndex: scenarioStartIndex,
        endIndex: pane.candles.length - 1,
      });
      // QA surface: the band's first and last bar index, so a spec can tell what was shaded.
      canvas.dataset.candleScenarioBand = `${scenarioStartIndex}:${pane.candles.length - 1}`;
    } else {
      delete canvas.dataset.candleScenarioBand;
    }

    ctx.font = getCanvasFont(axisFontSize);
    ctx.lineWidth = 1;

    drawChartGrid(gridEnv);

    const closePoints = visibleIndexedCandles.map(({ candle, index }) => ({
      x: xForIndex(index),
      y: priceToY(candle.close),
    }));

    // Everything `features/chart/lib/painters/{series,candles}` needs out of this scope.
    // Built once per draw so the style switch below reads as a dispatch table, not a
    // closure soup. `ChartCandlePaintEnv` is the wider of the two — each painter still
    // declares the subset it destructures, so a wider object shares nothing extra.
    const seriesPaintEnv: ChartCandlePaintEnv = {
      ctx,
      palette,
      chartArea,
      candleWidth,
      candleSpacing,
      compactChart,
      theme,
      timeframe,
      paddedPriceRange,
      minPaddedPrice,
      maxPaddedPrice,
      priceScaleMode,
      priceScaleBase,
      renderCandles,
      closePoints,
      visibleIndexedCandles,
      priceToY,
      xForIndex,
      sessionVolumeProfiles: sessionVolumeProfile?.profiles ?? null,
      resolveSessionKey: sessionVolumeProfile?.resolveSessionKey ?? null,
    };

    switch (chartStyle) {
      case 'area':
        drawAreaFill(
          seriesPaintEnv,
          closePoints,
          theme === 'dark' ? 'rgba(85, 167, 255, 0.34)' : 'rgba(11, 114, 217, 0.28)',
          palette.line
        );
        break;
      case 'baseline':
        drawBaseline(seriesPaintEnv);
        break;
      case 'hlc-area':
        drawHlcArea(seriesPaintEnv);
        break;
      case 'line':
        drawLinePath(ctx, closePoints, palette.line, 2.2);
        break;
      case 'line-markers':
        drawSteppedOrMarkerLine(seriesPaintEnv, closePoints, 'markers');
        break;
      case 'step-line':
        drawSteppedOrMarkerLine(seriesPaintEnv, closePoints, 'step');
        break;
      case 'bars':
        drawBars(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'columns':
        drawColumns(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'high-low':
        drawHighLow(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'hollow-candles':
        drawCandleBodies(seriesPaintEnv, visibleIndexedCandles, 'hollow-by-trend');
        break;
      case 'volume-candles':
        drawVolumeScaledCandles(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'volume-footprint':
        drawVolumeFootprints(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'time-price-opportunity':
        drawTimePriceOpportunity(seriesPaintEnv, visibleIndexedCandles);
        break;
      case 'session-volume-profile':
        // Above 1D a bar spans several sessions, so there is no profile to draw. The menu marks
        // the style unavailable there, but a persisted layout can still restore it, and an empty
        // canvas would be worse than the candles it replaces (code.md 2.4).
        if (sessionVolumeProfile) drawSessionVolumeProfile(seriesPaintEnv, visibleIndexedCandles);
        else drawCandleBodies(seriesPaintEnv, visibleIndexedCandles, 'filled');
        break;
      case 'renko':
      case 'range':
      case 'line-break':
        drawBrickSeries(seriesPaintEnv, nonStandardBricks);
        break;
      case 'kagi':
        drawKagiLine(seriesPaintEnv, nonStandardKagiPoints);
        break;
      case 'point-figure':
        drawPointFigureColumns(seriesPaintEnv, nonStandardPfColumns, nonStandardBoxSize);
        break;
      case 'candles':
      case 'heikin-ashi':
        drawCandleBodies(seriesPaintEnv, visibleIndexedCandles, 'filled');
        break;
      default: {
        // All 21 ChartStyle members are handled above; `default` used to sit alongside
        // `candles`, so a 22nd style would have silently painted candles instead of failing.
        // No throw: chartStyle is restored from persisted layouts, and a stale value must
        // still paint something rather than leave an empty canvas (code.md 2.4).
        const unhandled: never = chartStyle;
        void unhandled;
        drawCandleBodies(seriesPaintEnv, visibleIndexedCandles, 'filled');
        break;
      }
    }

    (isNonStandardChartStyle ? [] : visiblePriceIndicators).forEach((indicator) => {
      const computed = activeIndicatorSeries[indicator.id];
      if (!computed) return;

      const defaultLineWidth = computed.lines.length > 1 ? 1.25 : 1.7;
      const endIndex = lastDrawableIndex(computed, candles.length, viewRange.endIndex);

      drawIndicatorFills(ctx, computed, firstVisibleIndex, endIndex, xForIndex, priceToY);
      computed.lines.forEach((line) => {
        drawIndicatorSeriesLine(ctx, line, firstVisibleIndex, endIndex, xForIndex, priceToY, defaultLineWidth);
      });
      drawIndicatorSegments(ctx, computed, firstVisibleIndex, endIndex, xForIndex, priceToY);
      drawIndicatorMarkers(
        ctx,
        computed,
        firstVisibleIndex,
        Math.min(candles.length - 1, endIndex),
        xForIndex,
        priceToY,
        axisFontSize
      );
    });

    const currentPriceScaleValue = priceToScaleValue(latestCandle!.close, priceScaleMode, priceScaleBase);
    const currentPriceScaleLabel = formatPriceScaleValue(
      currentPriceScaleValue,
      priceScaleMode,
      priceScaleBase,
      priceDecimals
    );
    const currentPriceY = priceToY(latestCandle!.close);
    canvas.dataset.currentPriceY = currentPriceY.toString();
    canvas.dataset.priceScaleCurrentValue = currentPriceScaleValue.toString();
    canvas.dataset.priceScaleCurrentLabel = currentPriceScaleLabel;
    const currentPriceColor = latestCandle!.close >= latestCandle!.open ? palette.green : palette.red;
    canvas.dataset.priceScaleLastPriceFillColor = currentPriceColor;
    const currentPriceInside =
      currentPriceY >= chartArea.top && currentPriceY <= chartArea.top + chartArea.height;
    const previousSessionClose = getPanePreviousClose(pane);
    const previousSessionCloseY =
      previousSessionClose === null ? null : priceToY(previousSessionClose);
    const visibleHigh = maxOf(visibleIndexedCandles.map(({ candle }) => candle.high));
    const visibleLow = minOf(visibleIndexedCandles.map(({ candle }) => candle.low));
    const visibleHighY = Number.isFinite(visibleHigh) ? priceToY(visibleHigh) : null;
    const visibleLowY = Number.isFinite(visibleLow) ? priceToY(visibleLow) : null;
    // Everything `features/chart/lib/painters/chrome` needs out of this scope, built
    // once per draw. `crosshairPriceLabelTop` and `cursorToolShowsCrosshair` are
    // computed here rather than in the painters: the first is shared by the label
    // stack and the crosshair badge, the second reads the component's tool state.
    const crosshairPriceLabelTop =
      crosshairPosition &&
      !paneHoverStatesRef.current[paneIndex]?.indicatorId &&
      isVerticalPlotStrokeVisible(crosshairPosition.x, chartArea, dpr) &&
      crosshairPosition.y >= chartArea.top &&
      crosshairPosition.y <= chartArea.top + chartArea.height
        ? clamp(
            crosshairPosition.y - 11,
            chartArea.top,
            chartArea.top + chartArea.height - 22
          )
        : null;
    const chromeEnv: ChartChromePaintEnv = {
      ...gridEnv,
      canvas,
      canvasHeight,
      dpr,
      theme,
      crosshairAreas,
      timeScaleArea,
      volumeArea,
      rightAxisWidth,
      priceAxisMetrics,
      axisFontSize,
      priceOwnsTimeScale,
      // The switch shows unless an indicator row is maximized, which hides this pane anyway.
      timeLabelLimitX:
        getValidMaximizedPaneRowId(paneIndex) === null ||
        getValidMaximizedPaneRowId(paneIndex) === PRICE_PANE_STACK_ID
          ? getTimeLabelLimitX(pane, canvasWidth, rightAxisWidth)
          : null,
      paneShowVolume,
      priceScaleAppearance,
      priceScaleMode,
      priceScaleBase,
      priceDecimals,
      latestCandle,
      // Regular bars keep counting to open + interval; an extended bar the session ends first
      // counts to that close.
      latestCandleCloseTime: latestCandle
        ? getEffectiveTradingHours(pane) === 'extended'
          ? getExtendedHoursCandleCloseTime(latestCandle.time, intervalMs)
          : latestCandle.time + intervalMs
        : null,
      currentPriceY,
      currentPriceColor,
      currentPriceInside,
      currentPriceScaleLabel,
      previousSessionClose,
      previousSessionCloseY,
      visibleHigh,
      visibleHighY,
      visibleLow,
      visibleLowY,
      drawingPriceLabels,
      drawingTimeLabels,
      crosshairPosition,
      crosshairPriceLabelTop,
      cursorToolShowsCrosshair:
        activeDrawingTool !== null || !CURSOR_TOOLS_WITHOUT_CROSSHAIR.has(cursorTool),
      cursorTool,
      paneHoverState: paneHoverStatesRef.current[paneIndex],
      timeForIndex,
      formatTime: (timestamp: number) => formatAxisTimeLabel(timestamp, timeframe, resolvedTimeZone),
      timeZone: resolvedTimeZone,
      formatSymbolName: () => formatSymbol(pane.symbol, symbolSearchOptions),
    };

    drawPriceReferenceLines(chromeEnv);

    const probePointer = getLineProbePointer(paneIndex, null);
    const probeColumnIndex = probePointer ? getLineProbeColumnIndex(probePointer.x, chartArea, viewRange) : null;
    // Overlay indicator plots are lines on this surface too, so they answer the probe alongside
    // the drawings. Skipped for the non-standard styles, which do not paint them.
    const probeIndicatorSegments =
      probeColumnIndex === null || isNonStandardChartStyle
        ? []
        : visiblePriceIndicators.flatMap((indicator) => {
            const computed = activeIndicatorSeries[indicator.id];
            if (!computed) return [];

            return [
              ...collectIndicatorLineSegments(computed.lines, probeColumnIndex, xForIndex, priceToY),
              // Overlays stroke their connectors on this surface too. Guide lines are not
              // painted on the price pane, so there are none here to answer.
              ...collectIndicatorSegmentLines(computed.segments, xForIndex, priceToY),
            ];
          });

    const drawingProbeSegments = paintDrawingsOnSurface({
      getTextDrawingImage: drawingImages.get,
      ctx,
      paneIndex,
      surfaceId: null,
      paneSymbol: pane.symbol,
      theme,
      palette,
      drawings,
      indicatorScope: indicatorScopeRef.current,
      selectedDrawingId,
      // No hover handles while a tool is armed: the hover state can still name the drawing
      // the pointer was on when the tool was picked.
      hoveredDrawingId: activeDrawingTool ? null : getPaneHoverState(paneIndex).hoveredDrawingId,
      pendingDrawing,
      drawingTextEditor,
      chartArea,
      candles,
      intervalMs,
      viewRange,
      candleSpacing,
      priceToY,
      yToPrice,
      priceTick: 10 ** -priceDecimals,
      xForIndex,
      formatValue: (value: number) => formatPrice(value, priceDecimals),
      timeframe: pane.timeframe,
      drawingPriceLabels,
      drawingTimeLabels,
      collectProbeSegments: probePointer !== null,
    });

    {
      // Always consulted, even with no pointer on this plot: that is what forgets the arrival
      // clock, so coming back to the same line fades in again instead of resuming finished.
      const probe =
        probePointer && probeColumnIndex !== null
          ? probeLineSegments(
              [...drawingProbeSegments, ...probeIndicatorSegments],
              probePointer,
              xForIndex(probeColumnIndex),
              // Half a bar of slack: pointing at the last pixel of a line must still read its
              // endpoint, not blank out because the column sits just past it.
              { spanPadding: candleSpacing / 2 }
            )
          : null;
      const probeProgress = getLineProbeProgress(`${paneIndex}:`, probe);
      if (probe) {
        drawLineProbe({
          ctx,
          probe,
          // The line's y read back through this pane's own scale, so a log or percent scale
          // labels what the axis would label there.
          label: formatPriceForScale(
            scaleValueToPrice(
              chartYToPrice(probe.y, activePriceRange, chartArea, invertPriceScale),
              priceScaleMode,
              priceScaleBase
            ),
            priceScaleMode,
            priceScaleBase,
            priceDecimals
          ),
          chartArea,
          palette,
          progress: probeProgress,
        });
      }
    }
    ctx.restore();

    const paintedBadgeBands = drawPriceAxisLabels(chromeEnv);

    // Everything `features/chart/lib/painters/indicators` needs out of this scope.
    // One env for both blocks: unlike the chrome they run at the same point in the
    // draw order, so nothing forces the split `ChartGridPaintEnv` needed.
    const indicatorEnv: ChartIndicatorPaintEnv = {
      ctx,
      palette,
      theme,
      dpr,
      chartSettings,
      canvasWidth,
      candleWidth,
      xForIndex,
      candles,
      visibleIndexedCandles,
      viewRange,
      firstVisibleIndex,
      volumeArea,
      paneVisibleVolumeIndicator,
      oscillatorPaneAreas,
      activeIndicatorSeries,
      indicatorPaneFontSize,
    };

    if (paneShowVolume && volumeArea.height > 0) {
      drawVolumeBars(indicatorEnv);
    }

    drawOscillatorPanes(indicatorEnv);

    // TradingView's earnings markers along the plot's bottom edge, over the volume bars.
    const earningsHitBoxes = drawEarningsMarkers({
      ctx,
      markers: getEarningsMarkerPaints(paneIndex, pane, xForIndex),
      chartArea,
      palette,
      theme,
      dpr,
    });
    earningsHitBoxesRef.current[paneIndex] = earningsHitBoxes;
    // QA surface: each painted marker's tone and centre, so a spec can point at one.
    const earningsMarkersData = JSON.stringify(
      earningsHitBoxes.map((box) => ({
        key: box.key,
        tone: box.tone,
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
      }))
    );
    if (canvas.dataset.earningsMarkers !== earningsMarkersData) {
      canvas.dataset.earningsMarkers = earningsMarkersData;
    }

    drawAxisFrameAndTicks(chromeEnv, paintedBadgeBands);
    drawCrosshair(chromeEnv);

    const activeReplay = replayRef.current;
    if (activeReplay) {
      drawReplayMarks(chromeEnv, activeReplay);
    }
  };

  useEffect(() => {
    const paintChartSurfaces = () => {
      canvasRefs.current.forEach((canvas, paneIndex) => {
        const maximizedRowId = getValidMaximizedPaneRowId(paneIndex);
        if (canvas && (!maximizedRowId || maximizedRowId === PRICE_PANE_STACK_ID)) {
          drawChart(canvas, paneIndex, {
            updateInteractionBounds: true,
            crosshairPosition: getCurrentHoverMousePosition(paneIndex),
          });
        }
      });
      indicatorCanvasRefs.current.forEach((canvasByIndicatorId, paneIndex) => {
        const paneVisibleOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
        if (paneVisibleOscillatorIndicators.length === 0) return;

        const orderedRowIds = getPaneStackRowOrder(paneIndex);
        const maximizedRowId = getValidMaximizedPaneRowId(paneIndex);
        const collapsedRowIds = getCollapsedPaneRowIds(paneIndex);
        const timeScaleOwnerRowId = resolveTimeScaleOwnerRowId(
          orderedRowIds,
          maximizedRowId,
          collapsedRowIds
        );
        const crosshairPosition = getCurrentHoverMousePosition(paneIndex);
        paneVisibleOscillatorIndicators.forEach((indicator) => {
          const canvas = canvasByIndicatorId?.[indicator.id];
          if (!canvas) return;
          const hiddenByPaneState =
            collapsedRowIds.has(indicator.id) ||
            (maximizedRowId !== null && maximizedRowId !== indicator.id);
          if (hiddenByPaneState) {
            delete indicatorPaneBoundsRefs.current[paneIndex]?.[indicator.id];
            return;
          }

          drawIndicatorPaneCanvas(
            canvas,
            paneIndex,
            indicator,
            timeScaleOwnerRowId === indicator.id,
            crosshairPosition
          );
        });
      });
    };

    const animate = () => {
      const now = Date.now();
      // "Countdown to bar close" is painted from Date.now() inside drawChart, so it is the
      // one thing on the canvas that goes stale with no render and no pointer move. Tick it
      // only while some pane actually shows it, and at 4Hz rather than 60 — enough for a
      // seconds readout, and it stays off entirely at the default setting.
      if (
        !chartDirtyRef.current &&
        now - countdownFrameAtRef.current >= COUNTDOWN_FRAME_INTERVAL_MS &&
        paneStatesRef.current.some((pane) => pane?.priceScaleAppearance.showCountdown)
      ) {
        chartDirtyRef.current = true;
      }

      // While the Financials view covers the panes nothing is painted and the flag stays set,
      // so the first frame after Back repaints whatever changed underneath.
      if (chartDirtyRef.current && workspaceViewRef.current !== 'financials') {
        chartDirtyRef.current = false;
        countdownFrameAtRef.current = now;
        paintChartSurfaces();
        drawingImages.finishFrame();
      }

      animationRef.current = requestAnimationFrame(animate);
    };

    // This effect re-runs on a new render, and a render has already marked the canvas
    // dirty, so the first frame after any change always paints.
    animate();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [
    chartPanes,
    chartStyle,
    cursorTool,
    activeDrawingTool,
    drawings,
    pendingDrawing,
    selectedDrawingId,
    drawingTextEditor,
    activeIndicators,
    paneIndicatorSeries,
    sessionVolumeProfilesByPane,
    pricePaneRowIndexByPane,
    collapsedPaneRowIdsByPane,
    maximizedPaneRowIdByPane,
    theme,
    chartSettings,
    paneCount,
  ]);

  const getCanvasCursor = (paneIndex: number, pane: ChartPaneState) => {
    if (railZoomActive) return 'crosshair';
    if (activeDrawingTool) return 'crosshair';
    if (drawingDragRef.current.mode !== 'none' && drawingDragRef.current.paneIndex === paneIndex) {
      return 'grabbing';
    }

    const hoverState = getPaneHoverState(paneIndex);
    return getCanvasCursorForState(
      pane.dragMode,
      hoverState.pointerArea,
      hoverState.drawingHoverTarget
    );
  };
  /**
   * The profile row the Session Volume Profile legend reports: the one under the crosshair, or
   * the one holding the last price when the pointer is off the chart. Null for every other
   * chart style, which leaves the legend showing its usual OHLC block.
   */
  const getSessionVolumeProfileLegendRow = (
    paneIndex: number,
    legendCandle: Candle | null,
    mousePos: MousePosition | null,
  ) => {
    const entry = sessionVolumeProfilesByPane[paneIndex];
    if (!entry || !legendCandle) return null;

    const key = entry.resolveSessionKey(legendCandle.time);
    const profile = entry.profiles.find((candidate) => candidate.key === key);
    if (!profile) return null;

    const price = mousePos ? mousePos.dataY : legendCandle.close;
    const rowIndex = findSessionVolumeProfileRowIndex(profile, price);
    const row = rowIndex === null ? null : profile.rows[rowIndex];
    if (!row) return null;

    return { up: row.upVolume, down: row.downVolume, total: row.totalVolume };
  };

  const getPaneLegendSnapshot = (paneIndex: number) => {
    // Replay-truncated, so the legend's OHLC is the replay bar's, not the live one's.
    const pane = displayPanes[paneIndex];
    if (!pane || pane.candles.length === 0) {
      return {
        pane,
        legendIndex: -1,
        isHoveringBar: false,
        legendCandle: null,
        legendChange: 0,
        legendChangePercent: 0,
        legendDayChange: 0,
        legendDayChangePercent: 0,
        sessionVolumeProfileRow: null,
        legendTone: 'positive' as const,
      };
    }

    const latestCandle = pane.candles[pane.candles.length - 1] ?? null;
    const hoverMousePosition = getCurrentHoverMousePosition(paneIndex);
    const hoverIndex = getHoverLegendIndex(paneIndex, pane, hoverMousePosition);
    const legendIndex = hoverIndex ?? pane.candles.length - 1;
    const legendCandle = legendIndex >= 0 ? pane.candles[legendIndex] ?? latestCandle : latestCandle;
    const sessionVolumeProfileRow = getSessionVolumeProfileLegendRow(
      paneIndex,
      legendCandle,
      // Only a pointer inside the crosshair area names a price; over the axis or an oscillator
      // pane it would name one outside the session, dropping the readout back to OHLC.
      hoverIndex === null ? null : hoverMousePosition,
    );
    const legendChange = legendCandle ? legendCandle.close - legendCandle.open : 0;
    const legendChangePercent =
      legendCandle && legendCandle.open !== 0 ? (legendChange / legendCandle.open) * 100 : 0;

    // TradingView "Last day change values": legend candle close vs the close of
    // the last candle before that candle's UTC day (candle.time is Binance ms). An
    // extended-hours pane measures from the previous regular close instead.
    let legendDayChange = 0;
    let legendDayChangePercent = 0;
    if (legendCandle && legendIndex > 0) {
      let previousDayClose: number | null = null;
      if (getEffectiveTradingHours(pane) === 'extended') {
        previousDayClose = getPreviousRegularSessionClose(
          pane.candles,
          legendIndex,
          timeframeToMilliseconds(pane.timeframe),
        );
      } else {
        const dayStart = Math.floor(legendCandle.time / 86400000) * 86400000;
        for (let index = legendIndex - 1; index >= 0; index -= 1) {
          const candidate = pane.candles[index];
          if (candidate.time < dayStart) {
            previousDayClose = candidate.close;
            break;
          }
        }
      }
      if (previousDayClose !== null && previousDayClose !== 0) {
        legendDayChange = legendCandle.close - previousDayClose;
        legendDayChangePercent = (legendDayChange / previousDayClose) * 100;
      }
    }

    return {
      pane,
      legendIndex,
      isHoveringBar: hoverIndex !== null,
      legendCandle,
      legendChange,
      legendChangePercent,
      legendDayChange,
      legendDayChangePercent,
      sessionVolumeProfileRow,
      legendTone: legendChange >= 0 ? ('positive' as const) : ('negative' as const),
    };
  };
  const closeHeaderOverlays = () => {
    setOpenMenu(null);
    setHeaderPanel(null);
    setAuthMode(null);
    setQuickSearchQuery('');
    setSymbolSearchQuery(activeSymbol);
    setSnapshotStatus('');
    setLayoutSaveStatus('');
    setLayoutSaveTargetId(null);
    setAuthActionLabel('');
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
  };
  const openAuthPanel = (mode: AuthMode, actionLabel = '', presentation: 'dialog' | 'menu' = 'dialog') => {
    setAccountMenuOpen(false);
    setAuthPresentation(presentation);
    setOpenMenu(null);
    setHeaderPanel(null);
    setQuickSearchQuery('');
    setSnapshotStatus('');
    setLayoutSaveStatus('');
    setLayoutSaveTargetId(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setAuthMode(mode);
    setAuthActionLabel(actionLabel);
  };
  const requireAuthenticatedAction = (actionId: HeaderPanelKey | QuickActionId) => {
    if (hasAuthenticatedSession()) return true;

    openAuthPanel('signup', AUTH_ACTION_LABELS[actionId] ?? 'account tools');
    return false;
  };
  const closeAlertDialog = () => {
    setAlertDialogOpen(false);
    setAlertDialogPriceOverride(null);
    setAlertDialogInitialLine(null);
    setEditingAlert(null);
  };
  const openCreateAlert = (currentPrice?: number) => {
    if (!requireAuthenticatedAction('alert')) return;
    closeHeaderOverlays();
    setAlertDialogPriceOverride(
      typeof currentPrice === 'number' && Number.isFinite(currentPrice) ? currentPrice : null,
    );
    setAlertDialogInitialLine(null);
    setEditingAlert(null);
    setAlertDialogOpen(true);
  };
  // The lines a pane's alerts can compare with: its price-pane line drawings on its symbol.
  const getPaneAlertLineOptions = (paneIndex: number) => {
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return [];
    return getDrawingAlertLineOptions(
      drawingsRef.current.filter(
        (drawing) => drawing.paneIndex === paneIndex && shouldRenderDrawingForSymbol(drawing, pane.symbol),
      ),
      pane.candles,
      timeframeToMilliseconds(pane.timeframe),
      (kind) => DRAWING_TOOL_LABELS[kind],
    );
  };
  // TradingView's "Add alert on Trend Line": the dialog opens as Price Crossing this line.
  const openDrawingAlert = (drawing: ChartDrawing) => {
    const line = getPaneAlertLineOptions(drawing.paneIndex).find(
      (option) => option.comparator.drawingId === drawing.id,
    );
    if (!line || !requireAuthenticatedAction('alert')) return;
    closeHeaderOverlays();
    setActiveDrawingToolbarMenu(null);
    setActivePaneIndex(drawing.paneIndex);
    setAlertDialogPriceOverride(null);
    setAlertDialogInitialLine(line);
    setEditingAlert(null);
    setAlertDialogOpen(true);
  };
  const openEditAlert = (alert: ChartAlert) => {
    if (!requireAuthenticatedAction('alert')) return;
    closeHeaderOverlays();
    setAlertDialogPriceOverride(null);
    setAlertDialogInitialLine(null);
    setEditingAlert(alert);
    setAlertDialogOpen(true);
  };
  const saveChartAlert = async (draft: ChartAlertDraft) => {
    // Start both capability requests inside the same submit gesture. Awaiting sound before
    // requesting notification permission can consume transient browser activation.
    const soundRequest = draft.notifications.sound.enabled
      ? enableChartAlertSound()
      : Promise.resolve(true);
    const notificationRequest = draft.notifications.browser
      ? requestBrowserNotificationPermission()
      : Promise.resolve(null);
    const [soundEnabled, permission] = await Promise.all([soundRequest, notificationRequest]);
    if (!soundEnabled) {
      throw new Error('Sound could not be enabled in this browser. Turn off Play sound and try again.');
    }
    if (draft.notifications.browser && permission !== null) {
      if (permission !== 'granted') {
        throw new Error(
          permission === 'denied'
            ? 'Browser notifications are blocked. Allow them for this site or turn the option off.'
            : 'Browser notifications are not supported here. Turn the option off and try again.'
        );
      }
    }
    if (editingAlert) {
      await updateAlert(editingAlert.id, draft);
    } else {
      await createAlert(draft);
    }
  };
  const toggleChartAlertPaused = (alertId: string) => {
    const alert = chartAlerts.find((candidate) => candidate.id === alertId);
    if (!alert || !requireAuthenticatedAction('alert')) return;
    if (alert.paused) {
      void resumeAlert(alertId);
    } else {
      void pauseAlert(alertId);
    }
  };
  const handleAddAlertOnList = () => {
    setWatchlistMenuOpen(false);
    openCreateAlert();
  };
  const handleSignOut = async () => {
    if (signOutInFlightRef.current) return;
    signOutInFlightRef.current = true;
    setSignOutPending(true);
    setSignOutError('');

    try {
      if (supabase) {
        const currentSession = authSessionRef.current ?? (await supabase.auth.getSession()).data.session;
        await sendUserTrackingEvent(currentSession, 'sign_out');
        const { error } = await supabase.auth.signOut();
        if (error) throw error;
      }

      // Only remove account access after the shared auth client confirms logout.
      closeHeaderOverlays();
      closeAlertDialog();
      dismissChartAlertToast();
      clearChartHistory();
      authSessionRef.current = null;
      resetIndicatorAccessForGuest();
      setAuthUser(null);
    } catch {
      setSignOutError(
        authSessionRef.current
          ? 'Could not log out. Please try again.'
          : 'You are logged out on this device. Other sessions could not be signed out.',
      );
      setAccountMenuOpen(true);
    } finally {
      signOutInFlightRef.current = false;
      setSignOutPending(false);
    }
  };
  const openSymbolSearch = () => {
    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setSymbolSearchMode('chart');
    // Empty so the dialog opens on the recent picks rather than on the charted symbol.
    setSymbolSearchQuery('');
    setSymbolSearchCategory('all');
    setActiveSymbolSearchIndex(0);
    setHeaderPanel('symbolSearch');
  };

  const requestFinancialsSignIn = () => openAuthPanel('signup', 'financials');
  /**
   * Opens the Financials or Profile view over the analysis area (design/DESIGN.md § Financials
   * view). The panes stay mounted, hidden and inert, and the paint loop pauses, so nothing that
   * edits or animates the chart may keep running underneath: replay pauses, and every drawing
   * interaction, chart menu and dock closes.
   */
  // Back unmounts the control that had focus. The details header's Metrics button takes it back
  // first (metrics-menu.tsx, a child, so its effect runs before this one); with the widget bar on
  // another page the symbol search button does. Focus already elsewhere (a dialog) stays.
  const previousWorkspaceViewRef = useRef(workspaceView);
  useEffect(() => {
    const viewClosed = previousWorkspaceViewRef.current === 'financials' && workspaceView === 'chart';
    previousWorkspaceViewRef.current = workspaceView;
    if (!viewClosed) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    controlRackRef.current?.querySelector<HTMLButtonElement>('.symbol-search-trigger')?.focus();
  }, [workspaceView]);

  // The view's kind follows the active symbol's Metrics entry, so the row picked is not stored.
  const openFinancialsView = () => {
    if (!hasAuthenticatedSession()) {
      requestFinancialsSignIn();
      return;
    }
    setReplay((state) => (state ? { ...state, playing: false } : state));
    setStrategyLabOpen(false);
    // Not closeIndicatorEditor(): it hands focus back to the Indicators button, which is hidden.
    setIndicatorEditorOpen(false);
    setEditingProScriptIndicator(null);
    closeHeaderOverlays();
    setLegendMenu(null);
    if (scaleSettingsPaneIndex !== null) closeScaleSettingsMenu(scaleSettingsPaneIndex, false);
    setActiveDrawingTool(null);
    setActiveDrawingMenu(null);
    setPendingDrawing(null);
    closeDrawingTextEditor();
    closeContentToolDialog();
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    drawingDragRef.current = createDrawingDragState(activePaneIndexRef.current);
    // On a phone the Metrics button lives in the widget drawer, which would cover the view.
    setMobileWidgetDrawerOpen(false);
    setSelectedEarnings(null);
    setFinancialsInitialTab(null);
    workspaceViewRef.current = 'financials';
    setWorkspaceView('financials');
  };
  // An earnings card's "See all AAPL earnings": its pane's Financials view, on the Earnings tab.
  const openFinancialsEarnings = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    openFinancialsView();
    setFinancialsInitialTab('earnings');
  };
  // FinancialsView is memoized, so the callbacks it takes keep one identity and call the latest
  // handlers through this ref.
  const financialsViewHandlersRef = useRef({ openSymbolSearch, requestFinancialsSignIn });
  financialsViewHandlersRef.current = { openSymbolSearch, requestFinancialsSignIn };
  const openFinancialsSymbolSearch = useCallback(
    () => financialsViewHandlersRef.current.openSymbolSearch(),
    [],
  );
  // The session behind the view has ended: back to the chart, so signing in again (the same
  // account keeps the view's key) never returns to a stale signed-out card.
  const requestFinancialsViewSignIn = useCallback(() => {
    closeFinancialsView();
    financialsViewHandlersRef.current.requestFinancialsSignIn();
  }, [closeFinancialsView]);
  // The widget bar's Strategy Lab dock opens over the chart, so it brings the chart back first.
  const setStrategyLabOpenFromWidgetbar = (update: boolean | ((current: boolean) => boolean)) => {
    if (workspaceViewRef.current === 'financials') closeFinancialsView();
    setStrategyLabOpen(update);
  };

  // TradingView's earnings markers (design/DESIGN.md § Chart earnings markers): signed in, on
  // stock panes below the monthly timeframe, while Settings > Events > Earnings is on.
  const earningsBySymbol = useChartEarnings(
    chartSettings.showEarnings
      ? displayPanes.flatMap((pane) =>
          getSymbolVenue(pane.symbol) === 'stocks' && pane.timeframe !== '1M' ? [pane.symbol] : []
        )
      : [],
    getFinancialsAccessToken,
    authUser?.id ?? null
  );
  earningsBySymbolRef.current = earningsBySymbol;
  // The open card is the selected marker while its pane still shows the same symbol, timeframe
  // and view: a pan, zoom or retarget closes it without an effect.
  const selectedEarningsPane = selectedEarnings ? displayPanes[selectedEarnings.paneIndex] : undefined;
  const openEarnings =
    selectedEarnings !== null &&
    chartSettings.showEarnings &&
    selectedEarningsPane?.symbol === selectedEarnings.symbol &&
    selectedEarningsPane.timeframe === selectedEarnings.timeframe &&
    selectedEarningsPane.viewRange === selectedEarnings.viewRange
      ? selectedEarnings
      : null;
  openEarningsRef.current = openEarnings;

  /**
   * The watchlist's "+". Same dialog as the toolbar's symbol picker, but picking a
   * result adds to the list instead of charting it.
   */
  const openWatchlistSymbolSearch = () => {
    if (!requireWatchlistAuth()) return;
    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setSymbolSearchMode('watchlist');
    setSymbolSearchQuery('');
    setSymbolSearchCategory('all');
    setActiveSymbolSearchIndex(0);
    setHeaderPanel('symbolSearch');
  };
  const selectSymbolSearchOption = (nextSymbol: string) => {
    const expression = parseSymbolExpression(nextSymbol);
    const resolvedSymbol = expression?.symbol ?? nextSymbol;
    const shouldChangeSymbol = (pane: ChartPaneState, index: number) =>
      (layoutSync.symbol || index === activePaneIndexRef.current) && pane.symbol !== resolvedSymbol;
    const symbolChanged = livePaneStatesRef.current.some(shouldChangeSymbol);

    if (symbolChanged) {
      recordChartHistory('change symbol');
      resetPaneHoverStates(shouldChangeSymbol);
      setChartPanes((current) =>
        current.map((pane, index) =>
          shouldChangeSymbol(pane, index)
            ? openPaneSeries(pane, { symbol: resolvedSymbol })
            : pane,
        ),
      );
      // Drawings are symbol-scoped, so anything selected or half-drawn belongs to the symbol
      // we are leaving; keeping either would leave the toolbar acting on a hidden drawing.
      setSelectedDrawingId(null);
      setPendingDrawing(null);
    }
    setSymbolSearchQuery(resolvedSymbol);
    setOpenMenu(null);
    setHeaderPanel(null);
    setQuickSearchQuery('');
    setSnapshotStatus('');
    setSettingsTarget(null);
    setMoreTarget(null);
  };

  /**
   * Moves a symbol picked in the dialog to the top of the recent list and persists it.
   * Ratio expressions are not in the catalog, so they take the fallback row the dialog
   * already shows for them.
   */
  const rememberRecentSymbol = (symbol: string) => {
    const resolvedSymbol = parseSymbolExpression(symbol)?.symbol ?? symbol;
    const option =
      resolveSymbolSearchOption(resolvedSymbol) ?? createFallbackSymbolSearchOption(resolvedSymbol);
    const nextRecentSymbols = addRecentSymbol(recentSymbols, option);
    setRecentSymbols(nextRecentSymbols);
    try {
      window.localStorage.setItem(RECENT_SYMBOLS_STORAGE_KEY, JSON.stringify(nextRecentSymbols));
    } catch {
      // ignore storage failures (private browsing, quota, etc.)
    }
  };

  /**
   * The dialog's own selection handler, which is the only caller that has to care
   * which entry point opened it. Watchlist rows and the advanced view keep calling
   * `selectSymbolSearchOption` directly, because clicking a row you already own has
   * only ever meant "chart this".
   *
   * In watchlist mode the dialog deliberately stays open with the query cleared, the
   * way TradingView's does: adding symbols is a run of several, and re-opening the
   * picker between each one is the slow path.
   */
  const handleSymbolSearchSelect = (nextSymbol: string) => {
    rememberRecentSymbol(nextSymbol);
    if (symbolSearchMode !== 'watchlist') {
      selectSymbolSearchOption(nextSymbol);
      return;
    }

    addSymbolToActiveWatchlist(nextSymbol);
    setSymbolSearchQuery('');
    setActiveSymbolSearchIndex(0);
    symbolSearchInputRef.current?.focus();
  };

  const updateActiveTimeframe = (nextTimeframe: string) => {
    // Only the daily is free. Guards the keyboard and quick-action paths too,
    // not just the dropdown.
    if (!isAuthenticated && nextTimeframe !== GUEST_TIMEFRAME) {
      openAuthPanel('signup', 'other timeframes');
      return;
    }

    resetPaneHoverStates((_pane, index) => layoutSync.interval || index === activePaneIndex);
    setChartPanes((current) =>
      current.map((pane, index) =>
        layoutSync.interval || index === activePaneIndex
          ? openPaneSeries(pane, { timeframe: nextTimeframe })
          : pane
      )
    );
  };
  /**
   * The RTH/ETH choice for one pane (DESIGN.md § Session switch). A pane whose bars do not
   * change with it (1D, a crypto symbol) only records the choice; any other opens the other
   * series. The load guards compare the session (`isSamePaneRead`), so a read already started
   * for the old one cannot land.
   */
  const setPaneTradingHours = (paneIndex: number, tradingHours: TradingHours) => {
    const pane = livePaneStatesRef.current[paneIndex];
    if (!pane || pane.tradingHours === tradingHours) return;
    const next = { ...pane, tradingHours };
    if (getEffectiveTradingHours(next) !== getEffectiveTradingHours(pane)) {
      resetPaneHoverStates((_pane, index) => index === paneIndex);
    }
    updatePaneState(paneIndex, (current) => {
      if (current.tradingHours === tradingHours) return current;
      const updated = { ...current, tradingHours };
      return getEffectiveTradingHours(updated) === getEffectiveTradingHours(current)
        ? updated
        : openPaneSeries(updated, {});
    });
  };
  const toggleHeaderPanel = (panel: HeaderPanelKey) => {
    if (ACCOUNT_ONLY_HEADER_PANELS.has(panel) && !requireAuthenticatedAction(panel)) return;

    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setHeaderPanel((current) => (current === panel ? null : panel));
  };
  const openQuickSearch = () => {
    if (!requireAuthenticatedAction('quickSearch')) return;
    mobileWidgetReturnFocusRef.current = mobileMoreActionsButtonRef.current;

    setSettingsTarget(null);
    setMoreTarget(null);
    setOpenMenu(null);
    setHeaderPanel('quickSearch');
  };
  /** The menu is the phone's only navigation surface, so choosing a row closes it. */
  const navigateMobile = (destination: MobileDestination) => {
    closeHeaderOverlays();
    setSignOutError('');
    setAccountMenuOpen(false);
    if (destination === 'chart') {
      setWidgetbarPage(null);
      setStrategyLabOpen(false);
      return;
    }
    if (!hasAuthenticatedSession()) {
      openAuthPanel('login', destination === 'explore' ? 'the screener' : destination);
      return;
    }
    if (destination === 'explore') {
      window.location.assign('/scanner');
      return;
    }
    mobileWidgetReturnFocusRef.current = mobileMenuButtonRef.current;
    setWidgetbarPage(destination);
    setMobileWidgetDrawerOpen(true);
  };
  const openMobileMenu = () => {
    closeHeaderOverlays();
    setSignOutError('');
    setAccountMenuOpen(true);
  };
  const persistSavedChartLayouts = (layouts: SavedChartLayout[]) => {
    layoutPersistence.controller.replaceLayouts(layouts);
  };
  const buildSavedChartLayout = (
    name: string,
    existingLayout?: SavedChartLayout,
    indicatorsSnapshot = activeIndicators
  ): SavedChartLayout => {
    const now = Date.now();
    // `createSavedPaneSnapshot` is module-level and only sees the pane state, so the
    // pane-index-keyed stack sizes are folded in here where the index is available.
    const visiblePaneSnapshots = chartPanes.slice(0, paneCount).map((pane, index) => {
      const oscillatorIds = getOscillatorIndicatorIds(indicatorsSnapshot, index);
      const visibleOscillatorIds = getVisibleOscillatorIndicatorIds(indicatorsSnapshot, index);
      const paneStackSizes = normalizePaneStackSizes(
        indicatorPaneSizesByPane[index],
        visibleOscillatorIds,
      );

      return {
        ...createSavedPaneSnapshot(pane),
        paneStackPercents: paneStackSizes.map((size) => size.percent),
        paneStackState: createSavedPaneStackState(
          oscillatorIds,
          pricePaneRowIndexByPane[index],
          collapsedPaneRowIdsByPane[index],
          maximizedPaneRowIdByPane[index],
        ),
      };
    });

    const id = existingLayout?.id ?? `layout-${now}`;
    const indicatorScope = indicatorScopeRef.current;
    return {
      id,
      name,
      createdAt: existingLayout?.createdAt ?? now,
      updatedAt: now,
      selectedLayoutId: selectedLayout.id,
      activePaneIndex: clamp(activePaneIndex, 0, Math.max(0, paneCount - 1)),
      chartStyle,
      theme,
      layoutSync: { ...layoutSync },
      chartSettings: { ...chartSettings },
      timezone: chartTimezone,
      indicators: copyActiveIndicatorsWithMigrations(indicatorsSnapshot),
      ...(indicatorScope && indicatorScope !== getDefaultIndicatorScope(id, authUser?.id ?? null)
        ? { indicatorScope }
        : {}),
      panes: visiblePaneSnapshots.length > 0 ? visiblePaneSnapshots : [createSavedPaneSnapshot(activePane)],
    };
  };
  const persistActiveSavedChartLayout = (indicatorsSnapshot = activeIndicators) => {
    if (!hasAuthenticatedSession() || !activeSavedLayoutId) return;

    setSavedChartLayouts((current) => {
      const existingLayout = current.find((layout) => layout.id === activeSavedLayoutId);
      if (!existingLayout) return current;

      const nextLayout = buildSavedChartLayout(existingLayout.name, existingLayout, indicatorsSnapshot);
      const nextLayouts = [nextLayout, ...current.filter((layout) => layout.id !== nextLayout.id)].slice(
        0,
        MAX_SAVED_CHART_LAYOUTS
      );
      return nextLayouts;
    });
  };
  persistActiveSavedChartLayoutRef.current = persistActiveSavedChartLayout;
  // Save pane-stack geometry/chrome after its React state commits. Guests may still use
  // free chart interactions, but the persistence boundary above preserves the account
  // layout while its Volume-only projection is on screen.
  useEffect(() => {
    if (paneStackCommitToken === 0) return;

    persistActiveSavedChartLayout();
  }, [paneStackCommitToken]);
  /**
   * Commit the indicator list and persist it into the active saved layout.
   *
   * Accepts an updater as well as a value. Every call site used to build the next array
   * from the `activeIndicators` captured by the current render, so two updates in one tick
   * -- or any update from an async continuation, like the shared-catalog fetch -- silently
   * dropped one of them. The updater form reads the committed list instead.
   */
  const setAndPersistActiveIndicators = (
    nextIndicators: ActiveIndicator[] | ((current: ActiveIndicator[]) => ActiveIndicator[])
  ) => {
    // Guest Volume is a read-only projection. Never let a stale or indirect UI path
    // replace the saved account indicator list while no session is present.
    if (!hasAuthenticatedSession()) return;

    // Resolved against the ref rather than inside the setState updater: persisting writes
    // to localStorage, and React may invoke an updater twice. The ref is advanced here, so
    // a second call in the same tick still builds on the first one's result.
    const resolved =
      typeof nextIndicators === 'function'
        ? nextIndicators(activeIndicatorsRef.current)
        : nextIndicators;
    activeIndicatorsRef.current = resolved;
    setActiveIndicators(resolved);
    persistActiveSavedChartLayout(resolved);
  };
  const closeIndicatorSettings = (commit: boolean) => {
    const snapshot = indicatorSettingsSnapshotRef.current;
    const triggerIndicatorId = snapshot?.indicatorId ?? settingsTarget?.indicatorId;

    if (hasAuthenticatedSession() && commit && snapshot) {
      const indicator = activeIndicatorsRef.current.find(
        (candidate) => candidate.id === snapshot.indicatorId,
      );
      if (indicator && JSON.stringify(indicator.settings) !== JSON.stringify(snapshot.settings)) {
        const before = captureChartHistorySnapshot();
        before.indicators = before.indicators.map((candidate) =>
          candidate.id === snapshot.indicatorId
            ? { ...candidate, settings: { ...snapshot.settings } }
            : candidate,
        );
        recordChartHistorySnapshot(before, getIndicatorHistoryLabel('change', indicator));
      }
    }

    if (hasAuthenticatedSession() && !commit && snapshot) {
      setAndPersistActiveIndicators(
        activeIndicatorsRef.current.map((indicator) =>
          indicator.id === snapshot.indicatorId
            ? { ...indicator, settings: { ...snapshot.settings } }
            : indicator
        )
      );
    }

    indicatorSettingsSnapshotRef.current = null;
    setSettingsTarget(null);
    if (triggerIndicatorId) {
      window.requestAnimationFrame(() => indicatorSettingsTriggerRefs.current[triggerIndicatorId]?.focus());
    }
  };
  closeIndicatorSettingsRef.current = closeIndicatorSettings;
  const openIndicatorSettings = (indicator: ActiveIndicator, paneIndex: number) => {
    if (!hasAuthenticatedSession()) return;

    indicatorSettingsSnapshotRef.current = {
      indicatorId: indicator.id,
      settings: { ...indicator.settings },
    };
    setIndicatorSettingsTab('inputs');
    setIndicatorVisibilityControls(createDefaultIndicatorVisibilityControls());
    setIndicatorStyleDialogOptions({
      precision: 'default',
      labelsOnPriceScale: true,
      valuesInStatusLine: chartSettings.showIndicatorLegend,
      inputsInStatusLine: chartSettings.showIndicatorLegendInputs,
    });
    setIndicatorStyleRowsEnabled({});
    setSettingsTarget({ indicatorId: indicator.id, paneIndex });
    setMoreTarget(null);
  };
  const openSaveLayoutDialog = (nameOverride?: string, targetLayoutId = activeSavedLayoutId) => {
    if (!requireAuthenticatedAction('save')) return;

    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setLayoutSaveStatus('');
    setLayoutSaveTargetId(targetLayoutId);
    setLayoutName(
      nameOverride ?? activeSavedLayout?.name ?? `Chart layout ${Math.min(savedChartLayouts.length + 1, 99)}`
    );
    setHeaderPanel('save');
  };
  /**
   * Moves the chart to another scope and lets go of what the user had selected in the old one.
   * The undo history goes too: its snapshots hold the drawings of every layout, so an undo here
   * would take back drawings of the layout the user has left.
   */
  const startIndicatorScope = (scope: string | null) => {
    closeDrawingTextEditor();
    clearChartHistory();
    indicatorScopeRef.current = scope;
    const selected = drawingsRef.current.find((drawing) => drawing.id === selectedDrawingIdRef.current);
    // The next click would finish the drawing here with a point placed in the old layout.
    setPendingDrawing((current) => (current?.indicatorId ? null : current));
    if (freehandDrawingRef.current?.indicatorId) freehandDrawingRef.current = null;
    if (measureDrawingDragRef.current?.indicatorId) measureDrawingDragRef.current = null;
    if (drawingDragRef.current.indicatorId) {
      drawingDragRef.current = createDrawingDragState(drawingDragRef.current.paneIndex);
    }
    if (contentToolDialogRef.current?.indicatorId) closeContentToolDialog();
    if (!selected?.indicatorId) return;
    selectedDrawingIdRef.current = null;
    setSelectedDrawingId(null);
    setActiveDrawingToolbarMenu(null);
  };
  const confirmChartLayoutSave = () => {
    if (!requireAuthenticatedAction('save')) return;

    const trimmedName = layoutName.trim();
    const name = trimmedName.length > 0 ? trimmedName : `Chart layout ${savedChartLayouts.length + 1}`;
    const existingLayout = layoutSaveTargetId
      ? savedChartLayouts.find((layout) => layout.id === layoutSaveTargetId)
      : undefined;
    // "Create new layout" from a saved one starts apart from it; "Make a copy" stays with it. The
    // first save of a chart that has no layout keeps the drawings already on its panes.
    if (layoutSaveTargetId === null && activeSavedLayout) startIndicatorScope(null);
    const nextLayout = buildSavedChartLayout(name, existingLayout);
    if (indicatorScopeRef.current === null) {
      startIndicatorScope(getIndicatorScope(nextLayout, authUser?.id ?? null));
    }
    const otherLayouts = savedChartLayouts.filter((layout) => layout.id !== nextLayout.id);

  persistSavedChartLayouts([nextLayout, ...otherLayouts]);
  setPersistedActiveSavedLayoutId(nextLayout.id);
  setLayoutName(name);
  closeHeaderOverlays();
};
const copyCurrentChartLayout = () => {
    if (!requireAuthenticatedAction('manageLayouts')) return;

    const sourceName = activeSavedLayout?.name ?? (layoutName.trim() || `Chart layout ${savedChartLayouts.length + 1}`);
    const nextLayout = buildSavedChartLayout(`${sourceName} copy`);

  persistSavedChartLayouts([nextLayout, ...savedChartLayouts]);
  setPersistedActiveSavedLayoutId(nextLayout.id);
  setLayoutName(nextLayout.name);
  setLayoutSaveStatus('Saved copy');
};
// A deep link outranks any layout that restores itself: the hydrate effect and the account
// sync both put the layout's own symbol on pane 0, the account one long after mount. This is
// deliberately not folded into `restoreSavedChartLayout` — a layout the user picks by hand
// from the menu is a fresh decision, and its symbol wins.
const applyRequestedChartSymbol = () => {
  if (!requestedChartSymbol) return;

  setChartPanes((current) =>
    current.map((pane, index) =>
      index === 0 && pane.symbol !== requestedChartSymbol
        ? {
            ...pane,
            symbol: requestedChartSymbol,
            loading: true,
            error: null,
            lockedPriceToBarRatio: null,
            manualPriceRange: null,
          }
        : pane
    )
  );
  setActivePaneIndex(0);
};
/**
 * `requestedSymbol` is the deep-linked symbol pane 0 keeps over the layout's own. It is
 * applied here rather than after the restore so the bars kept below are judged against the
 * series the pane actually ends up showing.
 *
 * `keepDrawingTool` is for the restores that arrive on their own while the page loads: the tool
 * stays selected, and what the user is drawing, dragging or filling in stays unless its symbol or
 * its indicator pane is gone.
 */
const restoreSavedChartLayout = (
  layout: SavedChartLayout,
  closeOverlays = true,
  requestedSymbol: string | null = null,
  keepDrawingTool = false,
) => {
  clearChartHistory();
  const layoutOption = getLayoutOptionById(layout.selectedLayoutId);
  const paneSnapshots = layout.panes.length > 0 ? layout.panes : [createSavedPaneSnapshot(createChartPaneState())];
  const restoreNonce = Date.now();
    // A pane already showing the restored series keeps its bars and view while the restore
    // reloads it. A layout saved later on another device restores over a chart that has
    // just painted the same symbol, and rebuilding that pane empty blanked the plot until
    // the reload answered.
    const currentPanes = livePaneStatesRef.current;
    const restoredPanes = Array.from({ length: layoutOption.cells.length }, (_unused, index) => {
      const fromSnapshot = createChartPaneStateFromSnapshot(
        paneSnapshots[index] ?? paneSnapshots[0],
        restoreNonce,
      );
      // The layout's price range and ratio belong to its own symbol, not the deep link's.
      const restored =
        index === 0 && requestedSymbol && fromSnapshot.symbol !== requestedSymbol
          ? {
              ...fromSnapshot,
              symbol: requestedSymbol,
              lockedPriceToBarRatio: null,
              manualPriceRange: null,
            }
          : fromSnapshot;
      const current = currentPanes[index];
      return current &&
        current.candles.length > 0 &&
        current.symbol === restored.symbol &&
        current.timeframe === restored.timeframe &&
        getEffectiveTradingHours(current) === getEffectiveTradingHours(restored)
        ? {
            ...restored,
            candles: current.candles,
            loading: false,
            feedStatus: current.feedStatus,
            viewRange: current.viewRange,
          }
        : restored;
    });

    paneHoverStatesRef.current = Array.from({ length: layoutOption.cells.length }, createPaneHoverState);
    requestLegendRender();
    setSelectedLayoutId(layoutOption.id);
    setLayoutSync({ ...DEFAULT_LAYOUT_SYNC, ...layout.layoutSync });
    chartStyleRef.current = layout.chartStyle;
    setChartStyle(layout.chartStyle);
    themeRef.current = layout.theme;
    setTheme(layout.theme);
    const restoredChartSettings = normalizePersistedChartSettings(layout.chartSettings);
    chartSettingsRef.current = restoredChartSettings;
    setChartSettings(restoredChartSettings);
    // Only a layout that actually names a zone speaks for one. A snapshot written before
    // the picker existed — and the factory layout — carry nothing, and must leave the
    // device preference alone rather than resetting it to UTC on every load.
    if (isSupportedChartTimezone(layout.timezone)) {
      chartTimezoneRef.current = layout.timezone;
      setChartTimezone(layout.timezone);
      // A layout that arrived from another device carries the newer choice, so the device
      // copy follows it rather than fighting it on the next reload.
      persistChartTimezone(layout.timezone);
    }
    const restoredIndicators = resolveIndicatorIds(
      copyActiveIndicatorsWithMigrations(layout.indicators),
      layout.id,
    );
    const previousIndicatorScope = indicatorScopeRef.current;
    const restoredIndicatorScope = getIndicatorScope(layout, authUser?.id ?? null);
    indicatorScopeRef.current = restoredIndicatorScope;
    activeIndicatorsRef.current = restoredIndicators;
    setActiveIndicators(restoredIndicators);
    const restoredPaneStackStates = readSavedPaneStackStates(
      layoutOption,
      paneSnapshots,
      restoredIndicators,
    );
    setIndicatorPaneSizesByPane(readSavedPaneStackSizes(layoutOption, paneSnapshots, restoredIndicators));
    setPricePaneRowIndexByPane(restoredPaneStackStates.priceRowIndexes);
    setCollapsedPaneRowIdsByPane(restoredPaneStackStates.collapsedRowIds);
    setMaximizedPaneRowIdByPane(restoredPaneStackStates.maximizedRowIds);
    selectedDrawingIdRef.current = null;
    setSelectedDrawingId(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    // Anchors carry their time, so another timeframe keeps them.
    const keepsDrawing = (drawing: { paneIndex: number; indicatorId?: string | null }) =>
      keepDrawingTool &&
      (!drawing.indicatorId ||
        (previousIndicatorScope === restoredIndicatorScope &&
          getOscillatorIndicatorIds(restoredIndicators, drawing.paneIndex).includes(
            drawing.indicatorId,
          ))) &&
      currentPanes[drawing.paneIndex]?.symbol === restoredPanes[drawing.paneIndex]?.symbol;
    setPendingDrawing((current) => (current && keepsDrawing(current) ? current : null));
    if (freehandDrawingRef.current && !keepsDrawing(freehandDrawingRef.current)) {
      freehandDrawingRef.current = null;
    }
    if (measureDrawingDragRef.current && !keepsDrawing(measureDrawingDragRef.current)) {
      measureDrawingDragRef.current = null;
    }
    if (drawingDragRef.current.mode !== 'none' && !keepsDrawing(drawingDragRef.current)) {
      drawingDragRef.current = createDrawingDragState(drawingDragRef.current.paneIndex);
    }
    if (contentToolDialogRef.current && !keepsDrawing(contentToolDialogRef.current)) {
      contentToolDialogRef.current = null;
      setContentToolDialog(null);
    }
    if (!keepDrawingTool) setActiveDrawingTool(null);
setChartPanes(restoredPanes);
setActivePaneIndex(clamp(layout.activePaneIndex, 0, Math.max(0, layoutOption.cells.length - 1)));
setPersistedActiveSavedLayoutId(layout.id);
setLayoutName(layout.name);
if (closeOverlays) closeHeaderOverlays();
};
const applySavedChartLayout = (layout: SavedChartLayout) => {
  if (!requireAuthenticatedAction('manageLayouts')) return;

  restoreSavedChartLayout(layout);
};
const removeSavedChartLayout = (layoutId: string) => {
  if (!requireAuthenticatedAction('manageLayouts')) return;
  void layoutPersistence.controller.removeLayout(layoutId);
};
  const formatSavedLayoutMetadata = (layout: SavedChartLayout) => {
    const layoutOption = getLayoutOptionById(layout.selectedLayoutId);
    const updatedAt = Number.isFinite(layout.updatedAt) ? layout.updatedAt : layout.createdAt;
    const savedAt = new Date(updatedAt).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    return `${layoutOption.count} ${layoutOption.count === 1 ? 'chart' : 'charts'} - ${savedAt}`;
  };
  useEffect(() => {
    if (!isAuthenticated || !layoutPersistence.ready || !layoutAutosave || !activeSavedLayoutId) return;

    const handle = window.setTimeout(() => {
      setSavedChartLayouts((current) => {
        const existingLayout = current.find((layout) => layout.id === activeSavedLayoutId);
        if (!existingLayout) return current;

        const nextLayout = buildSavedChartLayout(existingLayout.name, existingLayout);
        const nextLayouts = [nextLayout, ...current.filter((layout) => layout.id !== nextLayout.id)].slice(
          0,
          MAX_SAVED_CHART_LAYOUTS
        );

        return nextLayouts;
      });
    }, 600);

    return () => window.clearTimeout(handle);
  }, [
    activeIndicators,
    activePaneIndex,
    activeSavedLayoutId,
    chartPanes,
    chartSettings,
    chartStyle,
    chartTimezone,
    indicatorPaneSizesByPane,
    isAuthenticated,
    layoutAutosave,
    layoutPersistence.ready,
    layoutPersistence.controller,
    authUser?.id,
    layoutSync,
    paneCount,
    selectedLayoutId,
    theme,
  ]);
  const persistIndicatorTemplates = (templates: IndicatorTemplate[]) => {
    const migratedTemplates = templates.map(copyIndicatorTemplateWithMigrations);
    setIndicatorTemplates(migratedTemplates);
    window.localStorage.setItem(
      INDICATOR_TEMPLATE_STORAGE_KEY,
      JSON.stringify(migratedTemplates)
    );
  };
  const saveIndicatorTemplate = () => {
    if (!requireAuthenticatedAction('templates')) return;

    const trimmedName = templateName.trim();
    const name = trimmedName.length > 0 ? trimmedName : `Template ${indicatorTemplates.length + 1}`;
    const nextTemplate: IndicatorTemplate = {
      id: `template-${Date.now()}`,
      name,
      createdAt: Date.now(),
      indicators: copyActiveIndicatorsWithMigrations(activeIndicators),
    };

    persistIndicatorTemplates([nextTemplate, ...indicatorTemplates].slice(0, 8));
    setTemplateName(`Template ${indicatorTemplates.length + 2}`);
  };
  const confirmIndicatorTemplateSave = () => {
    saveIndicatorTemplate();
    closeHeaderOverlays();
  };
const applyIndicatorTemplate = (template: IndicatorTemplate) => {
  if (!requireAuthenticatedAction('templates')) return;

  recordChartHistory(`apply indicator template ${template.name}`);
  setPricePaneRowIndexByPane({});
  setCollapsedPaneRowIdsByPane({});
  setMaximizedPaneRowIdByPane({});
  setPaneStackCommitToken((current) => current + 1);
  setAndPersistActiveIndicators(
    copyActiveIndicatorsWithMigrations(template.indicators).map((indicator, index) => ({
      ...indicator,
      id: `${indicator.definitionId}-${Date.now()}-${index}`,
    }))
  );
  closeHeaderOverlays();
};
  const removeIndicatorTemplate = (templateId: string) => {
    if (!requireAuthenticatedAction('templates')) return;

    persistIndicatorTemplates(indicatorTemplates.filter((template) => template.id !== templateId));
  };
  const updateLayoutSync = (key: LayoutSyncKey, checked: boolean) => {
    setLayoutSync((current) => ({ ...current, [key]: checked }));
  };
  const updateChartStyle = (update: StateUpdate<ChartStyle>) => {
    const nextChartStyle = typeof update === 'function' ? update(chartStyleRef.current) : update;
    if (chartStyleRef.current === nextChartStyle) return;
    recordChartHistory('change chart type');
    chartStyleRef.current = nextChartStyle;
    setChartStyle(nextChartStyle);
  };
  const updateTheme = (update: ThemeName | ((current: ThemeName) => ThemeName)) => {
    const nextTheme = typeof update === 'function' ? update(themeRef.current) : update;
    if (themeRef.current === nextTheme) return;
    recordChartHistory('change chart theme');
    themeRef.current = nextTheme;
    setTheme(nextTheme);
  };
  /**
   * Change the display time zone. Deliberately outside chart history: the axis relabels,
   * but nothing about the chart's *content* moves, so folding it into undo would make
   * Ctrl+Z step through relabels on the way back to a drawing the user actually wants
   * undone.
   */
  const updateChartTimezone = (timezone: string) => {
    const nextTimezone = normalizeChartTimezone(timezone);
    if (chartTimezoneRef.current === nextTimezone) return;
    chartTimezoneRef.current = nextTimezone;
    setChartTimezone(nextTimezone);
    // Written straight through rather than waiting on the layout autosave: that path is
    // gated on a signed-in session, and a guest's zone has to survive a reload too.
    persistChartTimezone(nextTimezone);
  };
  const updateChartSetting = (key: keyof ChartSettingsState, checked: boolean) => {
    if (chartSettingsRef.current[key] === checked) return;
    recordChartHistory('change chart settings');
    const nextChartSettings = { ...chartSettingsRef.current, [key]: checked };
    chartSettingsRef.current = nextChartSettings;
    setChartSettings(nextChartSettings);
  };
  const openToolbarMenu = (menuKey: MenuKey) => {
    if (menuKey === 'indicators' && !isAuthenticated) {
      openAuthPanel('signup', 'indicators');
      return;
    }

    setHeaderPanel(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setOpenMenu(menuKey);
    focusMenuItem(menuKey, 0);
  };
  const toggleFullscreen = () => {
    closeHeaderOverlays();

    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }

    void document.documentElement.requestFullscreen?.();
  };
  const downloadChartSnapshot = () => {
    if (!requireAuthenticatedAction('snapshot')) return;

    closeHeaderOverlays();

    const canvas = canvasRefs.current[activePaneIndex];
    if (!canvas) return;

    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = `procharting-${activeSymbol.toLowerCase()}-${activeTimeframe}.png`;
    link.click();
  };
  const copySnapshotLink = async () => {
    if (!requireAuthenticatedAction('snapshot')) return;

    try {
      await navigator.clipboard.writeText(window.location.href);
      setSnapshotStatus('Link copied');
    } catch {
      setSnapshotStatus('Copy failed');
    }
  };
  const copySnapshotImage = () => {
    if (!requireAuthenticatedAction('snapshot')) return;

    const canvas = canvasRefs.current[activePaneIndex];
    if (!canvas) return;

    canvas.toBlob(async (blob) => {
      if (!blob || !navigator.clipboard || !window.ClipboardItem) {
        setSnapshotStatus('Copy failed');
        return;
      }

      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setSnapshotStatus('Image copied');
      } catch {
        setSnapshotStatus('Copy failed');
      }
    }, 'image/png');
  };
  const openSnapshotInNewTab = () => {
    if (!requireAuthenticatedAction('snapshot')) return;

    const canvas = canvasRefs.current[activePaneIndex];
    if (!canvas) return;

    window.open(canvas.toDataURL('image/png'), '_blank', 'noopener,noreferrer');
    setSnapshotStatus('Opened in new tab');
  };
  const executeQuickAction = (actionId: QuickActionId) => {
    setQuickSearchQuery('');

    if (ACCOUNT_ONLY_QUICK_ACTIONS.has(actionId) && !requireAuthenticatedAction(actionId)) return;

    if (actionId === 'symbol') {
      openSymbolSearch();
      return;
    }

    if (actionId === 'timeframe') {
      openToolbarMenu('timeframe');
      return;
    }

    if (actionId === 'chartStyle') {
      openToolbarMenu('chartStyle');
      return;
    }

    if (actionId === 'indicators') {
      openToolbarMenu('indicators');
      return;
    }

    if (actionId === 'alert') {
      openCreateAlert();
      return;
    }

    if (actionId === 'replay') {
      setOpenMenu(null);
      openReplay();
      return;
    }

    if (actionId === 'undo') {
      closeHeaderOverlays();
      undoChartHistory();
      return;
    }

    if (actionId === 'redo') {
      closeHeaderOverlays();
      redoChartHistory();
      return;
    }

    if (actionId === 'save') {
      openSaveLayoutDialog();
      return;
    }

    if (
      actionId === 'templates' ||
      actionId === 'layout' ||
      actionId === 'manageLayouts' ||
      actionId === 'settings' ||
      actionId === 'snapshot' ||
      actionId === 'trade' ||
      actionId === 'publish'
    ) {
      setOpenMenu(null);
      setHeaderPanel(actionId);
      return;
    }

    const widgetbarPageAction = QUICK_ACTION_WIDGETBAR_PAGES[actionId];
    if (widgetbarPageAction) {
      closeHeaderOverlays();
      setWidgetbarPage(widgetbarPageAction);
      setMobileWidgetDrawerOpen(true);
      return;
    }

    if (actionId === 'scanner') {
      closeHeaderOverlays();
      window.location.assign('/scanner');
      return;
    }

    if (actionId === 'strategy') {
      closeHeaderOverlays();
      setStrategyLabOpen(true);
      return;
    }

    if (actionId === 'help') {
      closeHeaderOverlays();
      window.location.assign('/docs');
      return;
    }

    if (actionId === 'signOut') {
      void handleSignOut();
      return;
    }

    if (actionId === 'fullscreen') {
      toggleFullscreen();
      return;
    }

    resetView();
    closeHeaderOverlays();
  };
  const renderInstrumentLegend = (paneIndex: number) => (
    <InstrumentLegend
      paneIndex={paneIndex}
      chartSettings={chartSettings}
      palette={palette}
      getPaneLegendSnapshot={getPaneLegendSnapshot}
      formatSymbol={(symbol) => formatSymbol(symbol, symbolSearchOptions)}
      formatTimeframeLabel={formatTimeframeLabel}
      stockSessions={stockSessions}
      // A pane under a what-if scenario ends on the user's bars, as a replayed pane ends on its
      // cursor: neither tail can say whether the feed is behind.
      replayTruncated={replayTruncated || activeCandleScenario?.paneIndex === paneIndex}
      setActivePaneIndex={setActivePaneIndex}
      setLegendMenu={setLegendMenu}
    />
  );
  const renderLegendContextMenu = () => (
    <LegendContextMenu
      legendMenu={legendMenu}
      chartSettings={chartSettings}
      updateChartSetting={updateChartSetting}
      setLegendMenu={setLegendMenu}
      setHeaderPanel={setHeaderPanel}
      setSettingsTab={setSettingsTab}
    />
  );
  // Settings fields for the indicator settings dialog (opened from the legend gear
  // button). Pure function of the indicator + its definition; edits live-apply via
  // updateIndicatorSettings.
  const renderIndicatorSettingsFields = (indicator: ActiveIndicator, tab: IndicatorSettingsTab) => (
    <IndicatorSettingsFields
      indicator={indicator}
      tab={tab}
      indicatorVisibilityControls={indicatorVisibilityControls}
      setIndicatorVisibilityControls={setIndicatorVisibilityControls}
      indicatorStyleDialogOptions={indicatorStyleDialogOptions}
      setIndicatorStyleDialogOptions={setIndicatorStyleDialogOptions}
      indicatorStyleRowsEnabled={indicatorStyleRowsEnabled}
      setIndicatorStyleRowsEnabled={setIndicatorStyleRowsEnabled}
      updateIndicatorSettings={updateIndicatorSettings}
      chartTimeframe={
        settingsTarget ? displayPanes[settingsTarget.paneIndex]?.timeframe : undefined
      }
    />
  );

  // The indicator whose settings dialog is open (opened from the legend gear button).
  const settingsTargetIndicator = settingsTarget
    ? activeIndicators.find((indicator) => indicator.id === settingsTarget.indicatorId) ?? null
    : null;
  const settingsTargetIndicatorName = settingsTargetIndicator
    ? settingsTargetIndicator.proScript?.title ??
      getIndicatorDefinition(settingsTargetIndicator.definitionId).shortName
    : '';

  const renderIndicatorLegend = (paneIndex: number, attachRef: boolean) => (
    <IndicatorLegend
      paneIndex={paneIndex}
      interactive={hasAuthenticatedSession()}
      attachRef={attachRef}
      chartSettings={chartSettings}
      palette={palette}
      getPaneLegendSnapshot={getPaneLegendSnapshot}
      paneIndicatorSeries={paneIndicatorSeries}
      getIndicatorsForPane={getIndicatorsForPane}
      getVisibleOscillatorIndicatorsForPane={getVisibleOscillatorIndicatorsForPane}
      getCollapsedPaneRowIds={getCollapsedPaneRowIds}
      getValidMaximizedPaneRowId={getValidMaximizedPaneRowId}
      getIndicatorLegendParts={getIndicatorLegendParts}
      getIndicatorLegendValues={getIndicatorLegendValues}
      indicatorLegendRef={indicatorLegendRef}
      indicatorPaneStackRefs={indicatorPaneStackRefs}
      indicatorPaneRowRefs={indicatorPaneRowRefs}
      indicatorSettingsTriggerRefs={indicatorSettingsTriggerRefs}
      settingsTarget={settingsTarget}
      setSettingsTarget={setSettingsTarget}
      moreTarget={moreTarget}
      setMoreTarget={setMoreTarget}
      favoriteIndicatorIds={favoriteIndicatorIds}
      openIndicatorSettings={openIndicatorSettings}
      toggleIndicatorVisibility={toggleIndicatorVisibility}
      toggleIndicatorFavorite={toggleIndicatorFavorite}
      duplicateIndicator={duplicateIndicator}
      removeIndicator={removeIndicator}
      moveIndicator={moveIndicator}
      isCandleScenarioActive={activeCandleScenario?.paneIndex === paneIndex}
      canStartCandleScenario={replay === null}
      startCandleScenario={startCandleScenario}
      closeCandleScenario={closeCandleScenario}
    />
  );
  const retryPane = (paneIndex: number) => {
    updatePaneState(paneIndex, (pane) => ({
      ...pane,
      candlesConfirmed: false,
      confirmedThrough: null,
      refreshNonce: pane.refreshNonce + 1,
    }));
  };
  const isDrawingOnPaneSymbol = (drawing: ChartDrawing, paneIndex: number) => {
    const pane = paneStatesRef.current[paneIndex];
    return (
      pane !== undefined &&
      isDrawingInIndicatorScope(drawing, indicatorScopeRef.current) &&
      hasDrawingPane(activeIndicatorsRef.current, drawing) &&
      shouldRenderDrawingForSymbol(drawing, pane.symbol)
    );
  };
  const getPaneDrawingCount = (paneIndex: number) =>
    drawings.filter((drawing) => drawing.paneIndex === paneIndex && isDrawingOnPaneSymbol(drawing, paneIndex)).length;
  const getPaneIndicatorCount = (paneIndex: number) => getIndicatorsForPane(paneIndex).length;
  const removePaneDrawings = (paneIndex: number) => {
    const drawingCount = drawingsRef.current.filter(
      (drawing) => drawing.paneIndex === paneIndex && isDrawingOnPaneSymbol(drawing, paneIndex),
    ).length;
    if (drawingCount === 0) return;

    clearDrawingInteractionForSurface(paneIndex);
    setDrawingsWithHistory(
      (current) =>
        current.filter(
          (drawing) =>
            drawing.paneIndex !== paneIndex || !isDrawingOnPaneSymbol(drawing, paneIndex),
        ),
      `remove ${drawingCount} drawing${drawingCount === 1 ? '' : 's'}`,
    );
  };
  const removePaneIndicators = (paneIndex: number) => {
    if (!hasAuthenticatedSession()) {
      openAuthPanel('signup', 'indicators');
      return;
    }

    const paneIndicators = activeIndicatorsRef.current.filter((indicator) =>
      isIndicatorAssignedToPane(indicator, paneIndex),
    );
    if (paneIndicators.length === 0) return;

    const indicatorIds = new Set(paneIndicators.map((indicator) => indicator.id));
    const oscillatorIndicatorIds = new Set(
      paneIndicators
        .filter((indicator) => getIndicatorPane(indicator) === 'oscillator')
        .map((indicator) => indicator.id),
    );
    recordChartHistory(
      `remove ${paneIndicators.length} indicator${paneIndicators.length === 1 ? '' : 's'}`,
    );

    paneIndicators.forEach((indicator) => {
      clearDrawingInteractionForSurface(paneIndex, indicator.id);
    });
    setAndPersistActiveIndicators((current) =>
      current.flatMap((indicator) => {
        if (!indicatorIds.has(indicator.id)) return [indicator];
        if (typeof indicator.paneIndex === 'number' || paneCount === 1) return [];

        const excludedPaneIndexes = Array.from(
          new Set([...(indicator.excludedPaneIndexes ?? []), paneIndex]),
        ).sort((leftPaneIndex, rightPaneIndex) => leftPaneIndex - rightPaneIndex);
        return excludedPaneIndexes.length >= paneCount
          ? []
          : [{ ...indicator, excludedPaneIndexes }];
      }),
    );
    setSettingsTarget((current) =>
      current?.paneIndex === paneIndex && indicatorIds.has(current.indicatorId) ? null : current,
    );
    setMoreTarget((current) =>
      current?.paneIndex === paneIndex && indicatorIds.has(current.indicatorId) ? null : current,
    );
    setCollapsedPaneRowIdsByPane((current) => {
      const rowIds = current[paneIndex];
      if (!rowIds || !Array.from(indicatorIds).some((indicatorId) => rowIds.has(indicatorId))) {
        return current;
      }

      return {
        ...current,
        [paneIndex]: new Set([...rowIds].filter((rowId) => !indicatorIds.has(rowId))),
      };
    });
    setMaximizedPaneRowIdByPane((current) =>
      current[paneIndex] && indicatorIds.has(current[paneIndex]!)
        ? { ...current, [paneIndex]: null }
        : current,
    );
    if (oscillatorIndicatorIds.size > 0) {
      const orderedOscillatorIds = getOscillatorIndicatorIdsForPane(paneIndex);
      setPricePaneRowIndexByPane((current) => {
        const priceRowIndex = clamp(
          Math.round(current[paneIndex] ?? 0),
          0,
          orderedOscillatorIds.length,
        );
        const removedRowsAbovePrice = orderedOscillatorIds
          .slice(0, priceRowIndex)
          .filter((indicatorId) => oscillatorIndicatorIds.has(indicatorId)).length;
        if (removedRowsAbovePrice === 0) return current;

        return { ...current, [paneIndex]: priceRowIndex - removedRowsAbovePrice };
      });
    }
    setPaneStackCommitToken((current) => current + 1);
    requestLegendRender();

    removeIndicatorDrawings(indicatorIds, paneIndex);
  };
  const openChartAlert = (paneIndex: number, price: number) => {
    setActivePaneIndex(paneIndex);
    openCreateAlert(price);
  };
  const openChartTrading = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    if (!requireAuthenticatedAction('trade')) return;
    closeHeaderOverlays();
    setHeaderPanel('trade');
  };
  const openChartTableView = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    if (!requireAuthenticatedAction('objectTree')) return;
    closeHeaderOverlays();
    setWidgetbarObjectTreeTab('data');
    setWidgetbarPage('objectTree');
  };
  const openChartObjectTree = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    if (!requireAuthenticatedAction('objectTree')) return;
    closeHeaderOverlays();
    setWidgetbarObjectTreeTab('tree');
    setWidgetbarPage('objectTree');
  };
  const openChartTemplateSave = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    if (!requireAuthenticatedAction('templates')) return;
    closeHeaderOverlays();
    setHeaderPanel('templateSave');
  };
  const openChartSettings = (paneIndex: number) => {
    setActivePaneIndex(paneIndex);
    closeHeaderOverlays();
    setSettingsTab('status');
    setHeaderPanel('settings');
  };
  const getIndicatorPaneDrawingCount = (paneIndex: number, indicatorId: string) =>
    drawings.filter(
      (drawing) =>
        drawing.paneIndex === paneIndex &&
        drawing.indicatorId === indicatorId &&
        isDrawingOnPaneSymbol(drawing, paneIndex)
    ).length;
  const getSelectedDrawingForPane = (paneIndex: number) =>
    drawings.find(
      (drawing) =>
        drawing.id === selectedDrawingId &&
        drawing.paneIndex === paneIndex &&
        isDrawingOnPaneSymbol(drawing, paneIndex)
    ) ?? null;
  const getSelectedDrawingStateLabel = (paneIndex: number) => {
    const drawing = getSelectedDrawingForPane(paneIndex);
    if (!drawing) return '';

    return [
      drawing.kind,
      drawing.locked ? 'locked' : 'unlocked',
      drawing.visible ? 'visible' : 'hidden',
      drawing.color,
      `opacity:${drawing.opacity.toFixed(2)}`,
      `${drawing.lineWidth}px`,
      drawing.lineStyle,
      `extend:${drawing.extend}`,
      `left:${drawing.leftEnd}`,
      `right:${drawing.rightEnd}`,
      drawing.showText ? `text:${drawing.text}` : 'text-off',
      `textColor:${drawing.textColor}`,
      `textSize:${drawing.textSize}`,
      drawing.textBold ? 'text-bold' : 'text-regular',
      drawing.textItalic ? 'text-italic' : 'text-normal',
      `textAlign:${drawing.textAlignment}`,
      `textVertical:${drawing.textVerticalAlignment}`,
      drawing.showMiddlePoint ? 'middle-on' : 'middle-off',
      drawing.showPriceLabels ? 'labels-on' : 'labels-off',
      drawing.stats.priceRange ? 'stats-price-on' : 'stats-price-off',
      drawing.stats.percentChange ? 'stats-percent-on' : 'stats-percent-off',
      drawing.stats.change ? 'stats-change-on' : 'stats-change-off',
      drawing.stats.barsRange ? 'stats-bars-on' : 'stats-bars-off',
      drawing.stats.dateTimeRange ? 'stats-time-on' : 'stats-time-off',
      drawing.stats.distance ? 'stats-distance-on' : 'stats-distance-off',
      drawing.stats.angle ? 'stats-angle-on' : 'stats-angle-off',
      drawing.stats.alwaysShow ? 'stats-always-on' : 'stats-always-off',
      `statsPosition:${drawing.stats.position}`,
      drawing.alertEnabled ? 'alert-on' : 'alert-off',
      `alertCondition:${drawing.alertCondition}`,
      `alertFrequency:${drawing.alertFrequency}`,
      `visibility:${drawing.visibility}`,
      ...DRAWING_TIMEFRAME_VALUES.map((timeframe) =>
        drawing.timeframeVisibility[timeframe] === false ? `${timeframe}:hidden` : `${timeframe}:visible`
      ),
      drawing.syncInLayout ? 'sync-layout-on' : 'sync-layout-off',
      drawing.syncGlobally ? 'sync-global-on' : 'sync-global-off',
      ...drawing.anchors.map(
        (anchor) => `${getCurrentAnchorLogicalIndex(paneIndex, anchor).toFixed(2)},${anchor.price.toFixed(2)}`
      ),
    ].join('|');
  };
  const getDrawingToolbarMetrics = (paneIndex: number) => {
    const canvas = canvasRefs.current[paneIndex];
    const rect = canvas?.getBoundingClientRect();
    if (!rect) return null;

    const toolbarWidth = Math.min(430, Math.max(220, rect.width - 20));
    const toolbarHeight =
      selectedDrawingToolbarRef.current?.getBoundingClientRect().height || DRAWING_FLOATING_TOOLBAR_HEIGHT;
    const margin = DRAWING_FLOATING_TOOLBAR_MARGIN;

    return {
      canvasRect: rect,
      toolbarWidth,
      toolbarHeight,
      minLeft: margin,
      minTop: margin,
      maxLeft: Math.max(margin, rect.width - toolbarWidth - margin),
      maxTop: Math.max(margin, rect.height - toolbarHeight - margin),
    };
  };
  const clampDrawingToolbarPosition = (
    paneIndex: number,
    left: number,
    top: number,
    toolbarWidth?: number,
    toolbarHeight?: number
  ): DrawingToolbarPosition | null => {
    const metrics = getDrawingToolbarMetrics(paneIndex);
    if (!metrics) return null;

    const maxLeft = Math.max(
      metrics.minLeft,
      metrics.canvasRect.width - (toolbarWidth ?? metrics.toolbarWidth) - DRAWING_FLOATING_TOOLBAR_MARGIN
    );
    const maxTop = Math.max(
      metrics.minTop,
      metrics.canvasRect.height - (toolbarHeight ?? metrics.toolbarHeight) - DRAWING_FLOATING_TOOLBAR_MARGIN
    );

    return {
      paneIndex,
      left: clamp(left, metrics.minLeft, maxLeft),
      top: clamp(top, metrics.minTop, maxTop),
    };
  };
  const getSelectedDrawingToolbarStyle = (paneIndex: number): CSSProperties | null => {
    const drawing = getSelectedDrawingForPane(paneIndex);
    const metrics = getDrawingToolbarMetrics(paneIndex);
    if (!drawing || !metrics) return null;

    if (drawingToolbarPosition?.paneIndex === paneIndex) {
      const position = clampDrawingToolbarPosition(
        paneIndex,
        drawingToolbarPosition.left,
        drawingToolbarPosition.top
      );
      if (position) {
        return { left: position.left, top: position.top, width: metrics.toolbarWidth };
      }
    }

    const bounds = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const chartArea = bounds.chartArea;

    const toolbarCenterX =
      chartArea.width > 0 ? chartArea.left + chartArea.width / 2 : metrics.canvasRect.width / 2;
    const left = clamp(
      toolbarCenterX - metrics.toolbarWidth / 2,
      metrics.minLeft,
      metrics.maxLeft
    );
    const top = clamp(
      chartArea.height > 0 ? chartArea.top + 14 : metrics.minTop,
      metrics.minTop,
      metrics.maxTop
    );

    return { left, top, width: metrics.toolbarWidth };
  };
  const handleDrawingToolbarDragStart = (paneIndex: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    const toolbarRect = selectedDrawingToolbarRef.current?.getBoundingClientRect();
    const style = getSelectedDrawingToolbarStyle(paneIndex);
    if (!toolbarRect || !style || typeof style.left !== 'number' || typeof style.top !== 'number') return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);

    drawingToolbarDragRef.current = {
      paneIndex,
      pointerId: event.pointerId,
      left: style.left,
      top: style.top,
      startClientX: event.clientX,
      startClientY: event.clientY,
      toolbarWidth: toolbarRect.width,
      toolbarHeight: toolbarRect.height,
    };
  };
  const handleDrawingToolbarDragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = drawingToolbarDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    event.preventDefault();
    event.stopPropagation();

    const position = clampDrawingToolbarPosition(
      drag.paneIndex,
      drag.left + event.clientX - drag.startClientX,
      drag.top + event.clientY - drag.startClientY,
      drag.toolbarWidth,
      drag.toolbarHeight
    );
    if (position) {
      setDrawingToolbarPosition(position);
    }
  };
  const handleDrawingToolbarDragEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = drawingToolbarDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.releasePointerCapture(event.pointerId);
    drawingToolbarDragRef.current = null;
  };
  const selectIconDrawingItem = (value: string, size: number) => {
    setSelectedIconDrawingValue(value);
    setSelectedIconDrawingSize(size);
    selectDrawingTool('emoji', { forceActive: true });
  };
  // Scroll the picker's scroll area so the chosen category's section aligns to the top.
  const scrollIconSectionIntoView = (catId: string) => {
    const container = iconToolScrollRef.current;
    const section = container?.querySelector<HTMLElement>(`[data-cat="${catId}"]`);
    if (!container || !section) return;
    container.scrollTo({ top: section.offsetTop, behavior: 'smooth' });
  };
  // Category-bar buttons act as scroll-to anchors (TradingView model), not switches.
  const selectIconCategory = (catId: string) => {
    if (activeIconToolTab === 'emojis') setActiveEmojiCategory(catId);
    else if (activeIconToolTab === 'icons') setActiveIconCategory(catId);
    scrollIconSectionIntoView(catId);
  };
  // Scroll-spy: highlight the category whose section is at the top of the viewport.
  const handleIconToolScroll = () => {
    const container = iconToolScrollRef.current;
    if (!container) return;
    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-cat]'));
    if (sections.length === 0) return;
    const threshold = container.scrollTop + 16;
    let currentId = sections[0].dataset.cat ?? '';
    for (const section of sections) {
      if (section.offsetTop <= threshold) currentId = section.dataset.cat ?? currentId;
      else break;
    }
    if (activeIconToolTab === 'emojis') {
      setActiveEmojiCategory((prev) => (prev === currentId ? prev : currentId));
    } else if (activeIconToolTab === 'icons') {
      setActiveIconCategory((prev) => (prev === currentId ? prev : currentId));
    }
  };
  // When the picker opens or the tab changes, reset the scroll + highlight to the top.
  useEffect(() => {
    if (activeDrawingMenu !== 'icon-tools') return;
    if (iconToolScrollRef.current) iconToolScrollRef.current.scrollTop = 0;
    if (activeIconToolTab === 'emojis') setActiveEmojiCategory(DEFAULT_EMOJI_CATEGORY_ID);
    else if (activeIconToolTab === 'icons') setActiveIconCategory(DEFAULT_ICON_CATEGORY_ID);
  }, [activeDrawingMenu, activeIconToolTab]);
  const renderIconToolMenu = () => (
    <IconToolMenu
      theme={theme}
      activeIconToolTab={activeIconToolTab}
      setActiveIconToolTab={setActiveIconToolTab}
      activeEmojiCategory={activeEmojiCategory}
      activeIconCategory={activeIconCategory}
      activeDrawingTool={activeDrawingTool}
      selectedIconDrawingValue={selectedIconDrawingValue}
      selectIconDrawingItem={selectIconDrawingItem}
      selectIconCategory={selectIconCategory}
      handleIconToolScroll={handleIconToolScroll}
      iconToolScrollRef={iconToolScrollRef}
    />
  );
  const renderDrawingToolRail = () => (
    <DrawingToolRail
      drawingToolsRef={drawingToolsRef}
      activeDrawingMenu={activeDrawingMenu}
      toggleDrawingMenu={toggleDrawingMenu}
      activeDrawingTool={activeDrawingTool}
      selectDrawingTool={selectDrawingTool}
      cursorTool={cursorTool}
      selectCursorTool={selectCursorTool}
      favoriteCursorTools={favoriteCursorTools}
      toggleCursorToolFavorite={toggleCursorToolFavorite}
      valuesTooltipOnLongPress={valuesTooltipOnLongPress}
      toggleValuesTooltipOnLongPress={toggleValuesTooltipOnLongPress}
      lastDrawingTool={lastDrawingTool}
      lastFibTool={lastFibTool}
      lastPatternTool={lastPatternTool}
      lastForecastTool={lastForecastTool}
      lastShapeTool={lastShapeTool}
      lastTextTool={lastTextTool}
      lastIconTool={lastIconTool}
      isClassicLineDrawingTool={isClassicLineDrawingTool}
      isFibDrawingTool={isFibDrawingTool}
      isPatternDrawingTool={isPatternDrawingTool}
      isForecastDrawingTool={isForecastDrawingTool}
      isShapeDrawingTool={isShapeDrawingTool}
      isTextMenuDrawingTool={isTextMenuDrawingTool}
      isIconDrawingTool={isIconDrawingTool}
      drawingMagnetMode={drawingMagnetMode}
      selectDrawingMagnetMode={selectDrawingMagnetMode}
      railZoomActive={railZoomActive}
      railZoomHistory={railZoomHistory}
      handleRailZoomToggle={handleRailZoomToggle}
      handleRailZoomOut={handleRailZoomOut}
      activePane={activePane}
      renderIconToolMenu={renderIconToolMenu}
    />
  );
  const renderSelectedDrawingToolbar = (paneIndex: number) => (
    <SelectedDrawingToolbar
      paneIndex={paneIndex}
      DRAWING_DEFAULT_COLOR={DRAWING_DEFAULT_COLOR}
      DRAWING_DEFAULT_TEXT_COLOR={DRAWING_DEFAULT_TEXT_COLOR}
      TIMEFRAME_OPTIONS={TIMEFRAME_OPTIONS}
      activeDrawingSettingsTab={activeDrawingSettingsTab}
      activeDrawingToolbarMenu={activeDrawingToolbarMenu}
      applyDrawingStylePreset={applyDrawingStylePreset}
      copySelectedDrawing={copySelectedDrawing}
      createDrawingStatsFromSelectValue={createDrawingStatsFromSelectValue}
      drawingToolbarPosition={drawingToolbarPosition}
      drawingToolbarStatus={drawingToolbarStatus}
      duplicateSelectedDrawing={duplicateSelectedDrawing}
      formatFibLevelValue={formatFibLevelValue}
      getCurrentAnchorLogicalIndex={getCurrentAnchorLogicalIndex}
      getDrawingStatsSelectValue={getDrawingStatsSelectValue}
      getFibLevelColor={getFibLevelColor}
      getSelectedDrawingForPane={getSelectedDrawingForPane}
      getSelectedDrawingToolbarStyle={getSelectedDrawingToolbarStyle}
      handleDrawingToolbarDragEnd={handleDrawingToolbarDragEnd}
      handleDrawingToolbarDragMove={handleDrawingToolbarDragMove}
      handleDrawingToolbarDragStart={handleDrawingToolbarDragStart}
      hasInlineTextEditor={hasInlineTextEditor}
      isChannelDrawingTool={isChannelDrawingTool}
      isClassicLineDrawingTool={isClassicLineDrawingTool}
      isContentDrawingTool={isContentDrawingTool}
      isFibDrawingTool={isFibDrawingTool}
      isTextDrawingTool={isTextDrawingTool}
      isTwoAnchorDrawingTool={isTwoAnchorDrawingTool}
      moveSelectedDrawingVisualOrder={moveSelectedDrawingVisualOrder}
      patchSelectedDrawing={patchSelectedDrawing}
      removeSelectedDrawing={removeSelectedDrawing}
      resetSelectedDrawingStyle={resetSelectedDrawingStyle}
      resizeTableCells={resizeTableCells}
      saveDrawingStylePreset={saveDrawingStylePreset}
      selectedDrawingToolbarRef={selectedDrawingToolbarRef}
      setActiveDrawingSettingsTab={setActiveDrawingSettingsTab}
      setActiveDrawingToolbarMenu={setActiveDrawingToolbarMenu}
      setDrawingToolbarStatus={setDrawingToolbarStatus}
      toggleDrawingToolbarMenu={toggleDrawingToolbarMenu}
      openDrawingAlert={openDrawingAlert}
      drawingAlertIds={drawingAlertIds}
      toggleSelectedDrawingLock={toggleSelectedDrawingLock}
      updateSelectedDrawingAnchor={updateSelectedDrawingAnchor}
    />
  );
  /**
   * The open earnings card over its marker (design/DESIGN.md § Chart earnings markers): centred on
   * it, its bottom 11px above it, kept inside the plot.
   */
  const renderEarningsCard = (paneIndex: number) => {
    if (openEarnings?.paneIndex !== paneIndex) return null;
    const event = earningsBySymbol[openEarnings.symbol]?.find(
      (candidate) => getChartEarningsKey(candidate) === openEarnings.key
    );
    const chartArea = chartBoundsRefs.current[paneIndex]?.chartArea;
    if (!event || !chartArea) return null;
    const { box } = openEarnings;
    const minLeft = chartArea.left + EARNINGS_CARD_HALF_WIDTH + EARNINGS_CARD_PLOT_INSET;
    const maxLeft =
      chartArea.left + chartArea.width - EARNINGS_CARD_HALF_WIDTH - EARNINGS_CARD_PLOT_INSET;
    const top = box.top - EARNINGS_CARD_GAP;
    return (
      <EarningsCard
        model={buildChartEarningsCard(event)}
        displaySymbol={stripExchangePrefix(openEarnings.symbol)}
        style={{
          left:
            minLeft > maxLeft
              ? chartArea.left + chartArea.width / 2
              : clamp((box.left + box.right) / 2, minLeft, maxLeft),
          top,
          maxHeight: Math.max(0, top - chartArea.top - EARNINGS_CARD_PLOT_INSET),
        }}
        onSeeAll={() => openFinancialsEarnings(paneIndex)}
        onClose={() => setSelectedEarnings(null)}
      />
    );
  };
  const renderDrawingTextEditor = (paneIndex: number, surfaceId: string | null = null) => (
    <DrawingTextEditor
      paneIndex={paneIndex}
      surfaceId={surfaceId}
      drawingTextEditor={drawingTextEditor}
      drawings={drawings}
      theme={theme}
      drawingTextEditorInputRef={drawingTextEditorInputRef}
      getDrawingPointForAnchor={getDrawingPointForAnchor}
      updateDrawingTextEditorValue={updateDrawingTextEditorValue}
      closeDrawingTextEditor={closeDrawingTextEditor}
    />
  );
  // ===== TradingView right widget bar =====
  const financialsViewOpen = workspaceView === 'financials';
  // The details pane already loads these asset details; only stocks ever carry an instrument.
  const activeAssetDetails = assetDetailsBySymbol[activeSymbol];
  const metricsEntry = getMetricsEntry(getSymbolVenue(activeSymbol), activeAssetDetails?.instrument);
  // A retarget (search, watchlist click) keeps the view open: an ETF turns it into Profile and a
  // stock into Financials. A symbol with no metrics opens as Financials, where the route's
  // `unsupported-instrument` answer shows the "No financials" fact. Once the view has a ready
  // answer for the symbol, its view kind decides.
  const openFinancialsKind: MetricsEntry =
    (financialsAnswerKind?.symbol === activeSymbol ? financialsAnswerKind.kind : null) ??
    metricsEntry ??
    'financials';
  // Until a stock's asset details settle its kind (fund or company), the view holds its request:
  // a fund would otherwise be fetched, and admitted, as a company first.
  const isFinancialsKindPending =
    getSymbolVenue(activeSymbol) === 'stocks' &&
    activeAssetDetails === undefined &&
    assetDetailsSettledSymbol !== activeSymbol;
  const renderWatchlistPage = () => (
    <WatchlistPage
      watchlistSyncStatus={watchlistPersistence.status}
      retryWatchlistSync={watchlistPersistence.controller.retry}
      watchlistReady={watchlistPersistence.ready}
      activeSymbol={activeSymbol}
      activeWatchlistList={activeWatchlistList}
      assetDetailsBySymbol={assetDetailsBySymbol}
      closeWatchlistMenu={closeWatchlistMenu}
      closeWatchlistSettingsMenu={closeWatchlistSettingsMenu}
      commitWatchlistSectionRename={commitWatchlistSectionRename}
      getSymbolAssetType={getSymbolAssetType}
      getSymbolMarketDescription={getSymbolMarketDescription}
      handleAddAlertOnList={handleAddAlertOnList}
      handleAddWatchlistSection={handleAddWatchlistSection}
      handleClearActiveWatchlist={handleClearActiveWatchlist}
      handleWatchlistSplitDrag={handleWatchlistSplitDrag}
      handleWatchlistUploadFile={handleWatchlistUploadFile}
      isAuthenticated={isAuthenticated}
      metricsEntry={metricsEntry}
      financialsViewKind={financialsViewOpen ? openFinancialsKind : null}
      openFinancialsView={openFinancialsView}
      requestFinancialsSignIn={requestFinancialsSignIn}
      openWatchlistAdvancedView={openWatchlistAdvancedView}
      openWatchlistNameDialog={openWatchlistNameDialog}
      openWatchlistPicker={openWatchlistPicker}
      openWatchlistSymbolSearch={openWatchlistSymbolSearch}
      recentWatchlists={recentWatchlists}
      selectRecentWatchlist={selectRecentWatchlist}
      moveWatchlistSection={moveActiveWatchlistSection}
      moveWatchlistSymbol={moveActiveWatchlistSymbol}
      removeSymbolFromActiveWatchlist={removeSymbolFromActiveWatchlist}
      resolveWatchlistSymbolOption={resolveWatchlistSymbolOption}
      resolveWatchlistQuote={resolveWatchlistQuote}
      liveQuotes={liveQuotes}
      isQuotePending={isQuotePending}
      assetDetailsLoading={assetDetailsLoading}
      selectSymbolSearchOption={selectSymbolSearchOption}
      selectedSymbolOption={selectedSymbolOption}
      setWatchlistSectionRenamingId={setWatchlistSectionRenamingId}
      setWatchlistSymbolDisplay={setWatchlistSymbolDisplay}
      startWatchlistColumnResize={startWatchlistColumnResize}
      stockSessions={stockSessions}
      toggleWatchlistColumn={toggleWatchlistColumn}
      toggleWatchlistMenu={toggleWatchlistMenu}
      toggleWatchlistSectionCollapsed={toggleWatchlistSectionCollapsed}
      toggleWatchlistSettingsMenu={toggleWatchlistSettingsMenu}
      toggleWatchlistShare={toggleWatchlistShare}
      toggleWatchlistShowLogo={toggleWatchlistShowLogo}
      toggleWatchlistTableView={toggleWatchlistTableView}
      triggerWatchlistUpload={triggerWatchlistUpload}
      watchlistBodyRef={watchlistBodyRef}
      watchlistDisplaySettings={watchlistDisplaySettings}
      watchlistMenuOpen={watchlistMenuOpen}
      watchlistResizingColumn={watchlistResizingColumn}
      watchlistSectionRenamingId={watchlistSectionRenamingId}
      watchlistSettingsMenuOpen={watchlistSettingsMenuOpen}
      watchlistShareStatus={watchlistShareStatus}
      watchlistSplit={watchlistSplit}
      watchlistUploadInputRef={watchlistUploadInputRef}
    />
  );

  const renderAlertsPage = () => (
    <WidgetbarAlertsPage
      alerts={chartAlerts}
      logs={chartAlertLogs}
      hydrated={chartAlertsHydrated}
      monitoredAlertIds={monitoredAlertIds}
      persistenceError={chartAlertPersistenceError}
      onCreateAlert={openCreateAlert}
      onEditAlert={openEditAlert}
      onTogglePaused={toggleChartAlertPaused}
      onDeleteAlert={deleteAlert}
      onClearLogs={clearChartAlertLogs}
      widgetbarAlertsTab={widgetbarAlertsTab}
      setWidgetbarAlertsTab={setWidgetbarAlertsTab}
    />
  );

  const updateObjectTreeDrawings = (
    nextDrawings: ChartDrawing[] | ((current: ChartDrawing[]) => ChartDrawing[]),
  ) => {
    const current = drawingsRef.current;
    const resolved = typeof nextDrawings === 'function' ? nextDrawings(current) : nextDrawings;
    const removedDrawing = current.find(
      (drawing) => !resolved.some((candidate) => candidate.id === drawing.id),
    );
    const visibilityChange = current.find((drawing) => {
      const next = resolved.find((candidate) => candidate.id === drawing.id);
      return next && next.visible !== drawing.visible;
    });
    const nextVisible = visibilityChange
      ? resolved.find((drawing) => drawing.id === visibilityChange.id)?.visible
      : undefined;
    const label = removedDrawing
      ? getDrawingHistoryLabel('delete', removedDrawing)
      : visibilityChange
        ? getDrawingHistoryLabel(nextVisible ? 'show' : 'hide', visibilityChange)
        : 'change drawing';
    setDrawingsWithHistory(resolved, label);
  };

  const renderObjectTreeRows = () => (
    <WidgetbarObjectTreeRows
      activePaneIndex={activePaneIndex}
      activeSymbol={activeSymbol}
      symbolLabel={formatSymbol(activeSymbol, symbolSearchOptions)}
      timeframeLabel={formatTimeframeLabel(activeTimeframe)}
      exchangeLabel={selectedSymbolOption.exchange}
      drawings={drawings}
      selectedDrawingId={selectedDrawingId}
      setDrawings={updateObjectTreeDrawings}
      setSelectedDrawingId={setSelectedDrawingId}
      isDrawingOnPaneSymbol={isDrawingOnPaneSymbol}
      getIndicatorsForPane={getIndicatorsForPane}
      getIndicatorLegendName={(indicator, symbol) =>
        getIndicatorLegendName(indicator, symbol, activeTimeframe)
      }
      toggleIndicatorVisibility={toggleIndicatorVisibility}
      removeIndicator={removeIndicator}
    />
  );

  const renderDataWindow = () => (
    <WidgetbarDataWindow
      activePaneIndex={activePaneIndex}
      activeSymbol={activeSymbol}
      activeTimeframe={activeTimeframe}
      symbolLabel={formatSymbol(activeSymbol, symbolSearchOptions)}
      timeframeLabel={formatTimeframeLabel(activeTimeframe)}
      exchangeLabel={selectedSymbolOption.exchange}
      timeZone={resolvedTimeZone}
      palette={palette}
      paneIndicatorSeries={paneIndicatorSeries}
      getPaneLegendSnapshot={getPaneLegendSnapshot}
      getIndicatorsForPane={getIndicatorsForPane}
      getIndicatorLegendName={(indicator, symbol) =>
        getIndicatorLegendName(indicator, symbol, activeTimeframe)
      }
      getIndicatorLegendValues={getIndicatorLegendValues}
    />
  );

  const renderObjectTreePage = () => (
    <WidgetbarObjectTreePage
      widgetbarObjectTreeTab={widgetbarObjectTreeTab}
      setWidgetbarObjectTreeTab={setWidgetbarObjectTreeTab}
      renderObjectTreeRows={renderObjectTreeRows}
      renderDataWindow={renderDataWindow}
    />
  );

  const renderWidgetbar = () => (
    <Widgetbar
      widgetbarPage={widgetbarPage}
      mobileDrawerOpen={mobileWidgetDrawerOpen}
      mobileDrawerReturnFocusRef={mobileWidgetReturnFocusRef}
      widgetbarWidth={widgetbarWidth}
      widgetbarPagesRef={widgetbarPagesRef}
      isAuthenticated={isAuthenticated}
      strategyLabOpen={strategyLabOpen}
      setWidgetbarPage={setWidgetbarPage}
      setStrategyLabOpen={setStrategyLabOpenFromWidgetbar}
      openAuthPanel={openAuthPanel}
      handleWidgetbarResizeDrag={handleWidgetbarResizeDrag}
      renderWatchlistPage={renderWatchlistPage}
      renderAlertsPage={renderAlertsPage}
      renderObjectTreePage={renderObjectTreePage}
    />
  );

  const renderCandleScenarioPanel = () => {
    const scenarioPane = activeCandleScenario
      ? displayPanes[activeCandleScenario.paneIndex]
      : undefined;

    return (
      <CandleScenarioPanel
        scenario={activeCandleScenario}
        barTimeLabels={
          activeCandleScenario && scenarioPane
            ? scenarioPane.candles
                .slice(getScenarioStartIndex(scenarioPane.candles.length, activeCandleScenario))
                .map((candle) =>
                  formatAxisTimeLabel(candle.time, scenarioPane.timeframe, resolvedTimeZone),
                )
            : []
        }
        onBarPriceChange={(barId: number, field: ScenarioPriceField, price: number) =>
          updateCandleScenario((scenario) => updateScenarioBar(scenario, barId, field, price))
        }
        onBarEditEnd={(barId) =>
          updateCandleScenario((scenario) => settleScenarioBar(scenario, barId))
        }
        onBarAdd={() => updateCandleScenario(appendScenarioBar)}
        onBarRemove={(barId) =>
          updateCandleScenario((scenario) => removeScenarioBar(scenario, barId))
        }
        onScenarioReset={() => updateCandleScenario(resetCandleScenario)}
        onScenarioClose={closeCandleScenario}
      />
    );
  };
  const renderReplayToolbar = () => (
    <ReplayToolbar
      replay={replay}
      paneTimeframe={(displayPanes[activePaneIndex] ?? activePane).timeframe}
      replayMenu={replayMenu}
      setReplayMenu={setReplayMenu}
      timeframeOptions={TIMEFRAME_OPTIONS}
      getReplayIntervalOptions={getReplayIntervalOptions}
      getReplayUpdateIntervalLabel={getReplayUpdateIntervalLabel}
      formatTimeframeLabel={formatTimeframeLabel}
      rearmReplayStartPoint={rearmReplayStartPoint}
      setReplayStartPointMode={setReplayStartPointMode}
      toggleReplayPlaying={toggleReplayPlaying}
      stepReplayForward={stepReplayForward}
      setReplaySpeed={setReplaySpeed}
      setReplayUpdateInterval={setReplayUpdateInterval}
      closeReplay={closeReplay}
      requestCloseReplay={requestCloseReplay}
    />
  );

  const renderReplayDialogs = () => (
    <ReplayDialogs
      replay={replay}
      replayDateDraft={replayDateDraft}
      setReplayDateDraft={setReplayDateDraft}
      replayLeaveOpen={replayLeaveOpen}
      setReplayLeaveOpen={setReplayLeaveOpen}
      replaySaveOnLeave={replaySaveOnLeave}
      setReplaySaveOnLeave={setReplaySaveOnLeave}
      closeReplay={closeReplay}
      activePaneIndex={activePaneIndex}
      livePaneStatesRef={livePaneStatesRef}
      startReplayAtDate={startReplayAtDate}
      formatReplayDateInput={formatReplayDateInput}
    />
  );

  const renderContentToolDialog = () => (
    <ContentToolDialog
      contentToolDialog={contentToolDialog}
      contentToolDialogValue={contentToolDialogValue}
      contentToolDialogError={contentToolDialogError}
      setContentToolDialogValue={setContentToolDialogValue}
      setContentToolDialogError={setContentToolDialogError}
      closeContentToolDialog={closeContentToolDialog}
      submitContentToolDialog={submitContentToolDialog}
      handleContentImageFile={handleContentImageFile}
    />
  );
  const renderPaneOverlays = (paneIndex: number, attachLegendRef: boolean) => (
    <PaneOverlays
      paneIndex={paneIndex}
      attachLegendRef={attachLegendRef}
      displayPanes={displayPanes}
      railZoomMarquee={railZoomMarquee}
      renderDrawingTextEditor={renderDrawingTextEditor}
      renderEarningsCard={renderEarningsCard}
      renderIndicatorLegend={renderIndicatorLegend}
      renderInstrumentLegend={renderInstrumentLegend}
      renderLegendContextMenu={renderLegendContextMenu}
      renderSelectedDrawingToolbar={renderSelectedDrawingToolbar}
      retryPane={retryPane}
    />
  );
  const drawingAlertIds = new Set(
    chartAlerts.flatMap((alert) => getAlertDrawings(alert, drawings).map((drawing) => drawing.id)),
  );
  const alertDialogSnapshot = editingAlert
    ? chartAlertSnapshots.find(
        (snapshot) => snapshot.symbol === editingAlert.symbol && snapshot.interval === editingAlert.interval
      )
    : chartAlertSnapshots[activePaneIndex] ?? chartAlertSnapshots[0];
  const alertDialogFallbackSources = editingAlert
    ? Array.from(
        new Map(
          [PRICE_CLOSE_ALERT_SOURCE, VOLUME_ALERT_SOURCE, ...editingAlert.conditions.map((condition) => condition.source)].map(
            (source) => [source.id, source]
          )
        ).values()
      )
    : [PRICE_CLOSE_ALERT_SOURCE, VOLUME_ALERT_SOURCE];
  const alertDialogSources = alertDialogSnapshot?.sources ?? alertDialogFallbackSources;
  const alertDialogPrice = alertDialogSnapshot?.current[PRICE_CLOSE_ALERT_SOURCE.id];
  const alertDialogCurrentPrice =
    alertDialogPriceOverride ??
    (typeof alertDialogPrice === 'number' && Number.isFinite(alertDialogPrice) ? alertDialogPrice : 0);
  const alertDialogPaneIndex = editingAlert
    ? displayPanes.findIndex(
        (pane) => pane.symbol === editingAlert.symbol && pane.timeframe === editingAlert.interval,
      )
    : activePaneIndex;
  const alertDialogLines =
    alertDialogOpen && alertDialogPaneIndex >= 0 ? getPaneAlertLineOptions(alertDialogPaneIndex) : [];
  const alertDialogSymbol = {
    symbol: editingAlert?.symbol ?? alertDialogSnapshot?.symbol ?? activeSymbol,
    exchange: editingAlert?.exchange ?? alertDialogSnapshot?.exchange,
    interval: editingAlert?.interval ?? alertDialogSnapshot?.interval ?? activeTimeframe,
    currency: editingAlert?.currency ?? alertDialogSnapshot?.currency,
  };

  const financialsView: FinancialsViewProps | null = financialsViewOpen
    ? {
        kind: openFinancialsKind,
        isKindPending: isFinancialsKindPending,
        initialTab: financialsInitialTab,
        chartSymbol: activeSymbol,
        displaySymbol: selectedSymbolOption.base,
        isDepositaryReceipt: activeAssetDetails?.instrument?.type === 'dr',
        getAccessToken: getFinancialsAccessToken,
        onBack: closeFinancialsView,
        onOpenSymbolSearch: openFinancialsSymbolSearch,
        onRequestSignIn: requestFinancialsViewSignIn,
        onAnswerKindChange: handleFinancialsAnswerKindChange,
      }
    : null;

  return (
    <main className="chart-terminal" data-theme={theme}>
      <header
        className="chart-topbar"
        data-workspace-view={workspaceView}
        aria-label="Chart command bar"
      >
        <div ref={controlRackRef} className="top-command-bar" aria-label="Chart controls">
          {/* Phone only, and pinned to the left end of the row it opens the menu for:
              destinations, account and sign-in, all of which used to cost a bottom bar. */}
          <button
            ref={mobileMenuButtonRef}
            type="button"
            className="tool-toggle icon-tool mobile-menu-command"
            aria-label="Menu"
            title="Menu"
            aria-haspopup="dialog"
            aria-expanded={accountMenuOpen}
            data-active={accountMenuOpen}
            onClick={openMobileMenu}
          >
            <HeaderIcon name="menu" />
          </button>
          <ChartPrimaryControls
            headerPanel={headerPanel}
            openSymbolSearch={openSymbolSearch}
            selectedSymbolOption={selectedSymbolOption}
            activeSymbol={activeSymbol}
            activeFeedStatus={activeFeedStatus}
            timeframeOptions={timeframeOptions}
            activeTimeframe={activeTimeframe}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            updateActiveTimeframe={updateActiveTimeframe}
            openAuthPanel={openAuthPanel}
            chartStyle={chartStyle}
            setChartStyle={updateChartStyle}
            indicatorCount={indicatorCount}
            isAuthenticated={isAuthenticated}
            activeIndicators={activeIndicators}
            addIndicator={addIndicator}
            favoriteIndicatorIds={favoriteIndicatorIds}
            toggleIndicatorFavorite={toggleIndicatorFavorite}
            savedProScriptIndicators={savedProScriptIndicators}
            sharedIndicatorCatalogStatus={sharedIndicatorCatalogStatus}
            openIndicatorEditor={openIndicatorEditor}
            addSavedProScriptIndicator={addSavedProScriptIndicator}
            editProScriptIndicator={editProScriptIndicator}
            deleteProScriptIndicator={requestProScriptIndicatorDelete}
            refreshSharedProScriptIndicators={refreshSharedProScriptIndicators}
          />

          {isAuthenticated && (
            <AuthenticatedChartCommands
              headerPanel={headerPanel}
              toggleHeaderPanel={toggleHeaderPanel}
              onCreateAlert={openCreateAlert}
              setHeaderPanel={setHeaderPanel}
              indicatorTemplates={indicatorTemplates}
              applyIndicatorTemplate={applyIndicatorTemplate}
              removeIndicatorTemplate={removeIndicatorTemplate}
              replay={replay}
              requestCloseReplay={requestCloseReplay}
              openReplay={openReplay}
              canUndo={chartHistoryStatus.canUndo}
              canRedo={chartHistoryStatus.canRedo}
              undoLabel={chartHistoryStatus.undoLabel}
              redoLabel={chartHistoryStatus.redoLabel}
              undo={undoChartHistory}
              redo={redoChartHistory}
            />
          )}

          <span className="header-spacer" aria-hidden="true" />

          <ChartAccountControls
            isAuthenticated={isAuthenticated}
            headerPanel={headerPanel}
            toggleHeaderPanel={toggleHeaderPanel}
            selectedLayoutId={selectedLayoutId}
            setSelectedLayoutId={selectChartLayout}
            setHeaderPanel={setHeaderPanel}
            layoutSync={layoutSync}
            updateLayoutSync={updateLayoutSync}
            openSaveLayoutDialog={openSaveLayoutDialog}
            activeSavedLayout={activeSavedLayout}
            savedChartLayouts={savedChartLayouts}
            copyCurrentChartLayout={copyCurrentChartLayout}
            layoutAutosave={layoutAutosave}
            setLayoutAutosave={setLayoutAutosave}
            layoutSaveStatus={layoutPersistence.status || layoutSaveStatus}
            canImportBrowserLayouts={layoutPersistence.canImport}
            onBrowserLayoutsImport={layoutPersistence.controller.importLegacy}
            canRetryLayoutSync={layoutPersistence.canRetry}
            onLayoutSyncRetry={layoutPersistence.controller.retry}
            activeSavedLayoutId={activeSavedLayoutId}
            applySavedChartLayout={applySavedChartLayout}
            formatSavedLayoutMetadata={formatSavedLayoutMetadata}
            removeSavedChartLayout={removeSavedChartLayout}
            openQuickSearch={openQuickSearch}
            mobileMoreActionsButtonRef={mobileMoreActionsButtonRef}
            toggleFullscreen={toggleFullscreen}
            downloadChartSnapshot={downloadChartSnapshot}
            copySnapshotImage={copySnapshotImage}
            copySnapshotLink={copySnapshotLink}
            openSnapshotInNewTab={openSnapshotInNewTab}
            snapshotStatus={snapshotStatus}
            closeHeaderOverlays={closeHeaderOverlays}
            authUserLabel={authUserLabel}
            handleSignOut={handleSignOut}
            openAuthPanel={openAuthPanel}
          />
          {settingsTargetIndicator && (
            <IndicatorSettingsDialog
              settingsTargetIndicator={settingsTargetIndicator}
              settingsTargetIndicatorName={settingsTargetIndicatorName}
              indicatorSettingsTab={indicatorSettingsTab}
              setIndicatorSettingsTab={setIndicatorSettingsTab}
              closeIndicatorSettings={closeIndicatorSettings}
              renderIndicatorSettingsFields={renderIndicatorSettingsFields}
              resetIndicatorSettings={resetIndicatorSettings}
              setIndicatorVisibilityControls={setIndicatorVisibilityControls}
              setIndicatorStyleDialogOptions={setIndicatorStyleDialogOptions}
              setIndicatorStyleRowsEnabled={setIndicatorStyleRowsEnabled}
            />
          )}
          {headerPanel === 'templateSave' && (
            <TemplateSaveDialog
              templateName={templateName}
              setTemplateName={setTemplateName}
              setHeaderPanel={setHeaderPanel}
              confirmIndicatorTemplateSave={confirmIndicatorTemplateSave}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
          {headerPanel === 'save' && (
            <LayoutSaveDialog
              layoutName={layoutName}
              setLayoutName={setLayoutName}
              selectedLayout={selectedLayout}
              paneCount={paneCount}
              activeIndicators={activeIndicators}
              activeSymbol={activeSymbol}
              activeTimeframe={activeTimeframe}
              formatTimeframeLabel={formatTimeframeLabel}
              confirmChartLayoutSave={confirmChartLayoutSave}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
          {authMode && (
            <AuthDialog
              mode={authMode}
              presentation={authPresentation}
              actionLabel={authActionLabel}
              onClose={closeHeaderOverlays}
              onTrackingIntent={(event) => {
                pendingAuthTrackingEventRef.current = event;
              }}
            />
          )}
      {accountMenuOpen ? (
        <AccountMenu
          isAuthenticated={isAuthenticated}
          userLabel={authUserLabel}
          activeDestination={
            mobileWidgetDrawerOpen && widgetbarPage === 'watchlist'
              ? 'watchlist'
              : mobileWidgetDrawerOpen && widgetbarPage === 'community'
                ? 'community'
                : 'chart'
          }
          signOutPending={signOutPending}
          signOutError={signOutError}
          onNavigate={navigateMobile}
          onClose={() => setAccountMenuOpen(false)}
          onSettings={() => {
            setAccountMenuOpen(false);
            toggleHeaderPanel('settings');
          }}
          onSignOut={handleSignOut}
          onAuth={(mode) => openAuthPanel(mode, '', 'menu')}
        />
      ) : null}
          {watchlistNameDialog && (
            <WatchlistNameDialog
              watchlistNameDialog={watchlistNameDialog}
              setWatchlistNameDialog={setWatchlistNameDialog}
              confirmWatchlistNameDialog={confirmWatchlistNameDialog}
            />
          )}
          {watchlistOpenPickerOpen && (
            <WatchlistOpenPicker
              watchlistLists={watchlistLists}
              activeWatchlistId={activeWatchlistId}
              switchActiveWatchlist={switchActiveWatchlist}
              deleteWatchlistList={deleteWatchlistList}
              setWatchlistOpenPickerOpen={setWatchlistOpenPickerOpen}
            />
          )}
          {watchlistAdvancedViewOpen && (
            <WatchlistAdvancedView
              activeWatchlistList={activeWatchlistList}
              watchlistAdvancedSort={watchlistAdvancedSort}
              toggleWatchlistAdvancedSort={toggleWatchlistAdvancedSort}
              toggleWatchlistShare={toggleWatchlistShare}
              resolveWatchlistSymbolOption={resolveWatchlistSymbolOption}
              resolveWatchlistQuote={resolveWatchlistQuote}
              liveQuotes={liveQuotes}
              isQuotePending={isQuotePending}
              selectSymbolSearchOption={selectSymbolSearchOption}
              closeWatchlistAdvancedView={closeWatchlistAdvancedView}
            />
          )}
          {headerPanel === 'trade' && (
            <BrokerDialog
              selectedBroker={selectedBroker}
              setSelectedBroker={setSelectedBroker}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
          {headerPanel === 'symbolSearch' && (
            <SymbolSearchPanel
              symbolSearchQuery={symbolSearchQuery}
              setSymbolSearchQuery={setSymbolSearchQuery}
              deferredSymbolSearchQuery={deferredSymbolSearchQuery}
              symbolSearchCategory={symbolSearchCategory}
              setSymbolSearchCategory={setSymbolSearchCategory}
              symbolSearchPending={symbolSearchPending}
              symbolSearchMatchTotal={symbolSearchMatchTotal}
              hasRecentSymbols={visibleRecentSymbols.length > 0}
              symbolSearchInputRef={symbolSearchInputRef}
              filteredSymbolOptions={filteredSymbolOptions}
              buildSymbolSearchOptions={buildSymbolSearchOptions}
              activeSymbolSearchIndex={activeSymbolSearchIndex}
              setActiveSymbolSearchIndex={setActiveSymbolSearchIndex}
              activeSymbol={activeSymbol}
              symbolSearchMode={symbolSearchMode}
              addedSymbols={activeWatchlistSymbols}
              watchlistName={activeWatchlistList.name}
              selectSymbolSearchOption={handleSymbolSearchSelect}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
          {headerPanel === 'quickSearch' && (
            <QuickSearchPanel
              quickSearchQuery={quickSearchQuery}
              setQuickSearchQuery={setQuickSearchQuery}
              filteredQuickActions={filteredQuickActions}
              executeQuickAction={executeQuickAction}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
          {headerPanel === 'settings' && (
            <ChartSettingsDialog
              settingsTab={settingsTab}
              setSettingsTab={setSettingsTab}
              chartSettings={chartSettings}
              updateChartSetting={updateChartSetting}
              chartTimezone={chartTimezone}
              updateChartTimezone={updateChartTimezone}
              exchangeTimeZone={activeExchangeTimeZone}
              chartStyle={chartStyle}
              setChartStyle={updateChartStyle}
              theme={theme}
              setTheme={updateTheme}
              activeSymbol={activeSymbol}
              symbolSearchOptions={symbolSearchOptions}
              formatSymbol={formatSymbol}
              activeFeedStatus={activeFeedStatus}
              activePane={activePane}
              activePaneIndex={activePaneIndex}
              setPaneTradingHours={setPaneTradingHours}
              setPriceScaleAppearanceValue={setPriceScaleAppearanceValue}
              setLastPriceLineStyle={setLastPriceLineStyle}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
        </div>
        {financialsViewOpen ? (
          <FinancialsHeader
            title={selectedSymbolOption.name || selectedSymbolOption.base}
            ticker={selectedSymbolOption.base}
            kind={openFinancialsKind}
            logo={
              <SymbolLogo option={selectedSymbolOption} className="wb-details-logo fin-header-logo" />
            }
            // The widget bar column (widgetbar.tsx), so the header is as wide as the analysis area.
            rightInset={getWidgetbarColumnWidth(widgetbarPage !== null, widgetbarWidth)}
            onBack={closeFinancialsView}
          />
        ) : null}
      </header>

      {alertDialogOpen && isAuthenticated ? (
        <ChartAlertDialog
          currentSymbol={alertDialogSymbol}
          currentPrice={alertDialogCurrentPrice}
          sources={alertDialogSources}
          existingAlert={editingAlert}
          lines={alertDialogLines}
          initialLine={alertDialogInitialLine}
          onSave={saveChartAlert}
          onClose={closeAlertDialog}
        />
      ) : null}

      <ChartStage
        activeDrawingTool={activeDrawingTool}
        activePane={activePane}
        activePaneIndex={activePaneIndex}
        accountId={authUser?.id ?? null}
        canvasRefs={canvasRefs}
        chartSettings={chartSettings}
        closeIndicatorEditor={closeIndicatorEditor}
        closeScaleSettingsMenu={closeScaleSettingsMenu}
        closeScaleSettingsSubmenu={closeScaleSettingsSubmenu}
        cursorTool={cursorTool}
        displayPanes={displayPanes}
        drawingDragRef={drawingDragRef}
        financialsView={financialsView}
        formatSymbol={formatSymbol}
        getCanvasCursor={getCanvasCursor}
        getCollapsedPaneRowIds={getCollapsedPaneRowIds}
        getCurrentPriceRange={getCurrentPriceRange}
        getCursorToolCanvasCursor={getCursorToolCanvasCursor}
        getIndicatorLegendName={getIndicatorLegendName}
        getIndicatorPaneDrawingCount={getIndicatorPaneDrawingCount}
        getPaneDrawingCount={getPaneDrawingCount}
        getPaneIndicatorCount={getPaneIndicatorCount}
        getPaneHoverState={getPaneHoverState}
        getPaneStackRowOrder={getPaneStackRowOrder}
        getPaneStackSizes={getPaneStackSizes}
        getPaneTimeScaleOwnerRowId={getPaneTimeScaleOwnerRowId}
        getPanePreviousClose={getPanePreviousClose}
        getSelectedDrawingStateLabel={getSelectedDrawingStateLabel}
        getValidMaximizedPaneRowId={getValidMaximizedPaneRowId}
        getVisibleOscillatorIndicatorsForPane={getVisibleOscillatorIndicatorsForPane}
        handleIndicatorPaneMouseLeave={handleIndicatorPaneMouseLeave}
        handleIndicatorPaneMouseMove={handleIndicatorPaneMouseMove}
        handleIndicatorPaneResizeStart={handleIndicatorPaneResizeStart}
        handleMouseDown={handleMouseDown}
        handleMouseLeave={handleMouseLeave}
        handleMouseMove={handleMouseMove}
        handleMouseUp={handleMouseUp}
        handlePaneRowDoubleClick={handlePaneRowDoubleClick}
        handleScaleSettingsMenuKeyDown={handleScaleSettingsMenuKeyDown}
        handleScaleSettingsSubmenuKeyDown={handleScaleSettingsSubmenuKeyDown}
        handleTouchCancel={handleTouchCancel}
        handleTouchEnd={handleTouchEnd}
        handleTouchMove={handleTouchMove}
        handleTouchStart={handleTouchStart}
        indicatorEditorOpen={indicatorEditorOpen}
        editingProScriptIndicator={editingProScriptIndicator}
        deletingProScriptIndicator={deletingProScriptIndicator}
        cancelProScriptIndicatorDelete={() => setDeletingProScriptIndicator(null)}
        confirmProScriptIndicatorDelete={confirmProScriptIndicatorDelete}
        indicatorPaneRowRefs={indicatorPaneRowRefs}
        indicatorPaneStackRefs={indicatorPaneStackRefs}
        legendRenderVersion={legendRenderVersion}
        movePaneRow={movePaneRow}
        movePriceScale={movePriceScale}
        openChartAlert={openChartAlert}
        openChartObjectTree={openChartObjectTree}
        openChartSettings={openChartSettings}
        openChartTableView={openChartTableView}
        openChartTemplateSave={openChartTemplateSave}
        openChartTrading={openChartTrading}
        openMorePriceScaleSettings={openMorePriceScaleSettings}
        openScaleSettingsSubmenu={openScaleSettingsSubmenu}
        removeIndicator={removeIndicator}
        removePaneDrawings={removePaneDrawings}
        removePaneIndicators={removePaneIndicators}
        renderContentToolDialog={renderContentToolDialog}
        renderDrawingTextEditor={renderDrawingTextEditor}
        renderDrawingToolRail={renderDrawingToolRail}
        mobileRailOpen={mobileRailOpen}
        toggleMobileRail={() => setMobileRailOpen((open) => !open)}
        renderPaneOverlays={renderPaneOverlays}
        renderReplayDialogs={renderReplayDialogs}
        renderReplayToolbar={renderReplayToolbar}
        renderCandleScenarioPanel={renderCandleScenarioPanel}
        renderWidgetbar={renderWidgetbar}
        resetView={resetView}
        saveProScriptIndicator={saveProScriptIndicator}
        scaleSettingsMenuPlacement={scaleSettingsMenuPlacement}
        scaleSettingsMenuRefs={scaleSettingsMenuRefs}
        scaleSettingsPaneIndex={scaleSettingsPaneIndex}
        scaleSettingsSubmenu={scaleSettingsSubmenu}
        scaleSettingsSubmenuMenuRefs={scaleSettingsSubmenuMenuRefs}
        scaleSettingsSubmenuPlacement={scaleSettingsSubmenuPlacement}
        scaleSettingsSubmenuTriggerRefs={scaleSettingsSubmenuTriggerRefs}
        scaleSettingsTriggerRefs={scaleSettingsTriggerRefs}
        scrollPaneView={scrollPaneView}
        selectPriceScaleMode={selectPriceScaleMode}
        selectedLayout={selectedLayout}
        selectedLayoutCells={selectedLayoutCells}
        setActivePaneIndex={setActivePaneIndex}
        setPaneTradingHours={setPaneTradingHours}
        setIndicatorCanvasRef={setIndicatorCanvasRef}
        setScaleSettingsMenuPlacement={setScaleSettingsMenuPlacement}
        setScaleSettingsPaneIndex={setScaleSettingsPaneIndex}
        setScaleSettingsSubmenu={setScaleSettingsSubmenu}
        setScaleSettingsSubmenuPlacement={setScaleSettingsSubmenuPlacement}
        setStrategyLabOpen={setStrategyLabOpen}
        strategyLabOpen={strategyLabOpen}
        symbolSearchOptions={symbolSearchOptions}
        toggleAutoPriceScale={toggleAutoPriceScale}
        toggleInvertPriceScale={toggleInvertPriceScale}
        togglePaneRowCollapsed={togglePaneRowCollapsed}
        togglePaneRowMaximized={togglePaneRowMaximized}
        togglePriceScaleAppearance={togglePriceScaleAppearance}
        togglePriceToBarRatioLock={togglePriceToBarRatioLock}
        toggleScalePriceChartOnly={toggleScalePriceChartOnly}
        zoomPaneView={zoomPaneView}
      />
      <ChartAlertToast toast={chartAlertToast} onDismiss={dismissChartAlertToast} />
    </main>
  );
}
