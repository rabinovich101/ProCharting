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
  getIndicatorDefinition,
  getIndicatorLegendSuffix,
  getIndicatorPane,
  hasIndicatorDefinition,
  migrateActiveIndicatorSettings,
  PROSCRIPT_INDICATOR_DEFINITION_ID,
  type ActiveIndicator,
  type IndicatorComputedSeries,
  type IndicatorDefinition,
  type IndicatorSettings,
} from '@/lib/indicators';
import { type CompiledProScriptIndicator } from '@/lib/strategy';
import {
  fetchSharedProScriptIndicators,
  publishSharedProScriptIndicator,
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
  isSavedReplay,
  REPLAY_STORAGE_KEY,
  type ReplayStartPointMode,
  type ReplayState,
  type SavedReplay,
} from '@/lib/replay';
import { parseSymbolExpression } from '@/lib/symbolExpressions';
import {
  getAssetIconUrl,
} from '@/lib/assetIcons';
import {
  isStockLogoIdentityMatch,
  stockCompanyNamesMatch,
  stockSymbolsMatch,
} from '@/lib/stockIdentity';
import { INDEX_SEEDS, STOCK_SEEDS, YAHOO_INSTRUMENT_SEEDS } from '@/lib/marketCatalog';
import {
  applyCanonicalStockCandle,
  applyLegacyStockMinuteCandle,
  createStockStreamSearchParams,
  parseCanonicalStockCandles,
  stockCandleRevision,
  stockSeriesKey,
} from '@/lib/stock-stream';
import {
  ASSET_DETAIL_STANDARDS,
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
import { getSupabaseBrowserClient } from '@/features/auth/lib/supabaseBrowserClient';
import {
  DEFAULT_LAYOUT_ID,
  MAX_DRAWING_STORAGE_PANE_COUNT,
  getLayoutOptionById,
  type ChartLayoutOption,
  type LayoutSyncKey,
} from '@/features/chart/lib/chart-layout-options';
import { PRICE_SCALE_MODE_OPTIONS } from '@/features/chart/data/price-scale-options';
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
  getSymbolVenue,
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
  sanitizeWatchlistSymbolMeta,
  upsertWatchlistSymbolMeta,
  watchlistSymbolSet,
  type WatchlistDropPosition,
} from '@/features/chart/lib/watchlist-symbols';
import {
  getCandleCloseTime,
  TIMELINE_STEPS,
  timeframeToMilliseconds,
  type TimeStep,
} from '@/features/chart/lib/timeframes';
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
  createSeriesRepairRegistry,
  type SeriesRepairRegistry,
} from '@/features/chart/lib/series-repair-registry';
import { startVisibilityAwareInterval } from '@/features/chart/lib/visibility-aware-interval';
import {
  MAX_CANDLE_SERIES_LENGTH,
  canEvaluateCandleAlerts,
  createCandleSeriesAuthorityTracker,
  mergeOrderedCandleSeries,
  reconcileSettledHorizon,
  reviseFormingCandleFromQuote,
  selectOpenBarClose,
  settledHorizonThrough,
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
import {
  candleSnapshotCache,
  createCandleSnapshotIdentity,
  selectSettledCandlePrefix,
  type CandleSnapshotIdentity,
} from '@/features/chart/lib/candle-snapshot-cache';
import { getCanvasFont, getUiFontStack } from '@/features/chart/lib/canvas-text';
import { colorToInputValue, hexToRgba } from '@/features/chart/lib/color';
import { formatChartDocumentTitle } from '@/features/chart/lib/document-title';
import { clamp, maxOf, minOf } from '@/features/chart/lib/math';
import { formatCompact } from '@/features/chart/lib/number-format';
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
import { clipToPlotArea, isVerticalPlotStrokeVisible } from '@/features/chart/lib/plot-geometry';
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
  TEXT_DRAWING_CARD_BORDER,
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
  DrawingAlertCondition,
  DrawingAlertFrequency,
  DrawingArrowEnd,
  DrawingExtendMode,
  DrawingFibLevel,
  DrawingLineStyle,
  DrawingMagnetMode,
  DrawingPatternBar,
  DrawingSettingsTab,
  DrawingStatsPosition,
  DrawingStatsSelectValue,
  DrawingStatsState,
  DrawingTextAlignment,
  DrawingTextEditorState,
  DrawingTextVerticalAlignment,
  DrawingToolbarMenuId,
  DrawingVisibilityMode,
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
  AutomaticTrendLineInputField,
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
  Palette,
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
  type SavedPaneStackState,
} from '@/lib/paneStackSizes';
import {
  persistWorkspaceUiState,
  readWorkspaceUiState,
} from '@/features/chart/lib/workspace-ui-state';
import { useDismissLayer } from '@/lib/useDismissLayer';
import {
  fromChartLayoutRow,
  isChartLayoutSnapshot,
  mergeChartLayouts,
  readChartLayoutTombstones,
  selectChartLayoutsToPush,
  toChartLayoutRow,
  type ChartLayoutSyncRow,
} from '@/lib/chartLayoutSync';
import type { AuthMode } from '@/features/auth/lib/authProviders';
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
import { ChartPrimaryControls } from './chart-primary-controls';
import { ChartStage } from './chart-stage';
import { QuickSearchPanel, SymbolSearchPanel } from './symbol-search-panel';
import { ChartSettingsDialog } from './chart-settings-dialog';
import { BrokerDialog } from './header-misc-dialogs';
import {
  WatchlistAdvancedView,
  WatchlistNameDialog,
  WatchlistOpenPicker,
} from './watchlist-dialogs';
import { PaneOverlays } from './pane-overlays';
import { SelectedDrawingToolbar } from './selected-drawing-toolbar';
import { WatchlistPage } from './watchlist-page';
import { DrawingTextEditor } from './drawing-text-editor';
import { DrawingToolRail } from './drawing-tool-rail';
import { LayoutSaveDialog, TemplateSaveDialog } from './header-save-dialogs';
import { IndicatorSettingsFields } from './indicator-settings-fields';
import { IndicatorSettingsDialog } from './indicator-settings-dialog';
import { IndicatorLegend } from './indicator-legend';
import { InstrumentLegend, LegendContextMenu } from './instrument-legend';
import {
  type MarketSession,
} from './market-session';
import { ReplayDialogs } from './replay-dialogs';
import { ReplayToolbar } from './replay-toolbar';
import { Widgetbar } from './widgetbar';
import { ContentToolDialog } from './content-tool-dialog';
import { ChartAlertToast } from './chart-alert-toast';
import { WidgetbarAlertsPage, type WidgetbarAlertsTab } from './widgetbar-alerts';
import { WidgetbarDataWindow } from './widgetbar-data-window';
import {
  WidgetbarObjectTreePage,
  WidgetbarObjectTreeRows,
  type WidgetbarObjectTreeTab,
} from './widgetbar-object-tree';
import {
  focusMenuItem,
  type MenuKey,
  type MenuOption,
} from './toolbar-dropdown';

const NON_STANDARD_CHART_STYLES: ReadonlySet<ChartStyle> = new Set([
  'renko',
  'line-break',
  'kagi',
  'point-figure',
  'range',
]);
type FeedStatus = 'connecting' | 'live' | 'degraded' | 'offline';
type ChartDragMode = 'none' | 'chart-pan' | 'price-scale';
type ChartTouchGestureMode = 'none' | 'pan' | 'pinch' | 'crosshair';
interface ChartDragState {
  mode: ChartDragMode;
  paneIndex: number;
  startX: number;
  startY: number;
  startViewRange: ViewRange;
  startPriceRange: PriceRange | null;
  anchorPrice: number;
}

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

interface DrawingRenderedSegment {
  start: { x: number; y: number };
  end: { x: number; y: number };
  muted?: boolean;
}

interface PendingDrawing {
  tool: DrawingToolId;
  paneIndex: number;
  indicatorId?: string;
  anchors: ChartDrawingAnchor[];
  preview: ChartDrawingAnchor;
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

interface DrawingStylePreset {
  color: string;
  opacity: number;
  lineWidth: number;
  lineStyle: DrawingLineStyle;
  extend: DrawingExtendMode;
  leftEnd: DrawingArrowEnd;
  rightEnd: DrawingArrowEnd;
}

interface PaneIndicatorSeriesCache {
  candles: Candle[];
  indicators: ActiveIndicator[];
  seriesById: Record<string, IndicatorComputedSeries>;
}

interface IndicatorTemplate {
  id: string;
  name: string;
  createdAt: number;
  indicators: ActiveIndicator[];
}

interface SavedChartPaneSnapshot {
  symbol: string;
  timeframe: string;
  priceScaleMode?: PriceScaleMode;
  priceScaleAppearance?: Partial<PriceScaleAppearance>;
  lockedPriceToBarRatio?: number | null;
  scalePriceChartOnly?: boolean;
  invertPriceScale?: boolean;
  manualPriceRange: PriceRange | null;
  viewRange: ViewRange;
  // Pane-stack row heights as `[pricePercent, oscillator0, oscillator1, …]` — positional,
  // not keyed by indicator id. See `paneStackSizesFromPercents`.
  paneStackPercents?: number[];
  // Pane chrome is positional for the same reason: restored indicators receive new ids.
  paneStackState?: SavedPaneStackState;
}

interface SavedChartLayout {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  selectedLayoutId: string;
  activePaneIndex: number;
  chartStyle: ChartStyle;
  theme: ThemeName;
  layoutSync: Record<LayoutSyncKey, boolean>;
  chartSettings: ChartSettingsState;
  indicators: ActiveIndicator[];
  // Legacy localStorage snapshots only; current layouts do not write or apply drawings.
  drawings?: ChartDrawing[];
  panes: SavedChartPaneSnapshot[];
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
  cachedApplied: boolean;
  networkApplied: boolean;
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
const CHART_LAYOUT_SCHEMA_VERSION = 2;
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
const DEFAULT_ACCOUNT_LAYOUT_THEME: ThemeName = 'light';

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
const DEFAULT_PRICE_SCALE_MODE: PriceScaleMode = 'regular';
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
});
const DRAWING_DEFAULT_COLOR = '#2962ff';
// TradingView's Measure tool tints the measured body by direction: blue up, red down.
const MEASURE_UP_COLOR = '#2962ff';
const MEASURE_DOWN_COLOR = '#f7525f';
const DRAWING_DEFAULT_LINE_STYLE: DrawingLineStyle = 'solid';
const DRAWING_DEFAULT_TEXT_COLOR = '#ffffff';
// TradingView's `linetoolparallelchannel.transparency` default. Its fill is also a tint of
// the line colour rather than the raw colour, so the channel painter mixes toward white by
// DRAWING_CHANNEL_FILL_TINT before applying this.
const DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY = 50;
const DRAWING_CHANNEL_FILL_TINT = 0.55;
const DRAWING_DEFAULT_OPACITY = 1;
const DRAWING_HANDLE_RADIUS = 4.5;
const DRAWING_HIT_TOLERANCE = 8;
const DRAWING_FLOATING_TOOLBAR_HEIGHT = 38;
const DRAWING_FLOATING_TOOLBAR_MARGIN = 8;
const FREEHAND_DRAWING_MAX_ANCHORS = 180;
const VARIABLE_SHAPE_DRAWING_MAX_ANCHORS = 12;
const FREEHAND_DRAWING_MIN_SAMPLE_DISTANCE = 4;
const DEFAULT_DRAWING_STYLE_PRESET: DrawingStylePreset = {
  color: DRAWING_DEFAULT_COLOR,
  opacity: DRAWING_DEFAULT_OPACITY,
  lineWidth: 2,
  lineStyle: DRAWING_DEFAULT_LINE_STYLE,
  extend: 'none',
  leftEnd: 'none',
  rightEnd: 'none',
};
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
const DRAWING_MAGNET_MODE_STORAGE_KEY = 'procharting.drawingMagnetMode';
const DRAWING_MAGNET_WEAK_TOLERANCE_PX = 18;
const FIB_DEFAULT_TREND_COLOR = '#787b86';
const POSITION_RISK_AMOUNT = 250;
const POSITION_PRICE_TICK = 0.01;
const formatPositionQty = (qty: number) => {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  return qty >= 10 ? Math.round(qty).toLocaleString() : Number(qty.toPrecision(4)).toString();
};
const FIB_LEVEL_VALUE_COLORS: Record<string, string> = {
  '0': '#787b86',
  '0.236': '#f23645',
  '0.25': '#f23645',
  '0.382': '#ff9800',
  '0.5': '#4caf50',
  '0.618': '#089981',
  '0.75': '#00bcd4',
  '0.786': '#00bcd4',
  '1': '#787b86',
  '1.382': '#2962ff',
  '1.618': '#2962ff',
  '2': '#089981',
  '2.382': '#f23645',
  '2.618': '#f23645',
  '3': '#9c27b0',
  '3.618': '#9c27b0',
  '4.236': '#e91e63',
};
const formatFibLevelValue = (value: number) => {
  const text = value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return text === '' || text === '-' ? '0' : text;
};
const getFibLevelColor = (value: number) => FIB_LEVEL_VALUE_COLORS[formatFibLevelValue(value)] ?? '#787b86';
const createFibLevels = (
  values: number[],
  isEnabled: (value: number) => boolean = () => true
): DrawingFibLevel[] => values.map((value) => ({ value, enabled: isEnabled(value), color: getFibLevelColor(value) }));
const FIB_RATIO_LEVEL_VALUES = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236];
const createDefaultFibLevels = (kind: DrawingToolId): DrawingFibLevel[] => {
  switch (kind) {
    case 'fib-retracement':
      return createFibLevels(FIB_RATIO_LEVEL_VALUES);
    // TradingView ships the trend-based extension with the levels past 1 listed but unchecked.
    case 'fib-extension':
      return createFibLevels(FIB_RATIO_LEVEL_VALUES, (value) => value <= 1);
    case 'fib-channel':
      return createFibLevels([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    case 'fib-time-zone':
      return [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89].map((value) => ({
        value,
        enabled: true,
        color: value === 0 ? '#787b86' : '#2962ff',
      }));
    case 'fib-trend-time':
      return createFibLevels([0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618]);
    case 'fib-speed-fan':
      return createFibLevels([0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]);
    case 'fib-circles':
      return createFibLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618]);
    case 'fib-arcs':
    case 'fib-wedge':
      return createFibLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    default:
      return [];
  }
};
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
  { id: 'chartStyle', label: 'Chart type', description: 'Switch candles, line, or area' },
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
  { id: 'help', label: 'Help', description: 'Open ProCharting documentation' },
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

const TIMEFRAME_OPTIONS: Array<MenuOption<string>> = [
  { value: '1m', label: '1m', description: '1 minute' },
  { value: '5m', label: '5m', description: '5 minutes' },
  { value: '15m', label: '15m', description: '15 minutes' },
  { value: '30m', label: '30m', description: '30 minutes' },
  { value: '1h', label: '1H', description: '1 hour' },
  { value: '4h', label: '4H', description: '4 hours' },
  { value: '8h', label: '8H', description: '8 hours' },
  { value: '12h', label: '12H', description: '12 hours' },
  { value: '1d', label: '1D', description: '1 day' },
  { value: '1w', label: '1W', description: '1 week' },
  { value: '1M', label: '1M', description: '1 month' },
];
const formatTimeframeLabel = (timeframe: string) =>
  TIMEFRAME_OPTIONS.find((option) => option.value === timeframe)?.label ?? timeframe;
/**
 * `YYYY-MM-DD` in UTC for the replay date picker. Candle times are UTC, so building the
 * string from local getters would shift the picked bar by the viewer's offset.
 */
const formatReplayDateInput = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const DRAWING_TIMEFRAME_VALUES = TIMEFRAME_OPTIONS.map((option) => option.value);
const createDefaultDrawingStats = (): DrawingStatsState => ({
  priceRange: false,
  percentChange: false,
  change: false,
  barsRange: false,
  dateTimeRange: false,
  distance: false,
  angle: false,
  alwaysShow: false,
  position: 'right',
});
const createDefaultDrawingTimeframeVisibility = () =>
  DRAWING_TIMEFRAME_VALUES.reduce<Record<string, boolean>>((visibilityByTimeframe, timeframe) => {
    visibilityByTimeframe[timeframe] = true;
    return visibilityByTimeframe;
  }, {});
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
  expression: [],
};
// TradingView fills a channel with a lightened tint of the line colour, not the raw colour
// (its default line rgb(119,52,153) pairs with fill rgb(180,167,214)), then applies
// `transparency`. Deriving the tint keeps that weight for any line colour the user picks.
const getChannelFillColor = (drawing: ChartDrawing) => {
  const input = colorToInputValue(drawing.color);
  const tint = (channel: number) => Math.round(channel + (255 - channel) * DRAWING_CHANNEL_FILL_TINT);
  const red = tint(parseInt(input.slice(1, 3), 16));
  const green = tint(parseInt(input.slice(3, 5), 16));
  const blue = tint(parseInt(input.slice(5, 7), 16));
  const alpha = clamp(1 - drawing.backgroundTransparency / 100, 0, 1) * drawing.opacity;

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};
// The canvas bull/bear pair is TradingView's `#089981`/`#f23645` in BOTH themes, on
// purpose: traders read those two colours as up/down without thinking. It deliberately
// diverges from the brand `--positive`/`--negative` tokens (lime/pink), which still own
// every non-canvas red/green — sell chrome, offline dot, danger states, watchlist change %.
const PALETTES: Record<ThemeName, Palette> = {
  dark: {
    canvasTop: '#1f1633',
    canvasBottom: '#150f23',
    grid: 'rgba(240, 243, 250, 0.07)',
    gridStrong: 'rgba(194, 239, 78, 0.22)',
    text: '#bdb8c0',
    textBright: '#fffaff',
    crosshair: 'rgba(194, 239, 78, 0.74)',
    axisBg: '#1b132d',
    axisBorder: '#362d59',
    green: '#089981',
    red: '#f23645',
    greenSoft: 'rgba(8, 153, 129, 0.18)',
    redSoft: 'rgba(242, 54, 69, 0.17)',
    wick: '#9d94ad',
    line: '#9dc1f5',
    ma: '#fae07a',
    volume: 'rgba(121, 98, 140, 0.34)',
  },
  light: {
    canvasTop: '#ffffff',
    canvasBottom: '#ffffff',
    grid: 'rgba(42, 46, 57, 0.07)',
    gridStrong: 'rgba(66, 32, 130, 0.2)',
    text: '#746783',
    textBright: '#1f1633',
    crosshair: 'rgba(66, 32, 130, 0.62)',
    axisBg: '#f0eef6',
    axisBorder: '#cfcfdb',
    green: '#089981',
    red: '#f23645',
    greenSoft: 'rgba(8, 153, 129, 0.15)',
    redSoft: 'rgba(242, 54, 69, 0.14)',
    wick: '#79628c',
    line: '#422082',
    ma: '#9a6b00',
    volume: 'rgba(121, 98, 140, 0.22)',
  },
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
const getDrawingHistoryLabel = (action: string, drawing: ChartDrawing) =>
  `${action} ${(DRAWING_TOOL_LABELS[drawing.kind] ?? 'drawing').toLowerCase()}`;
const CHART_HISTORY_COALESCE_MS = 450;
const isDrawingToolId = (value: unknown): value is DrawingToolId =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(DRAWING_TOOL_LABELS, value);
const isDrawingMagnetMode = (value: unknown): value is DrawingMagnetMode =>
  value === 'off' || value === 'weak' || value === 'strong';
const isFibDrawingTool = (kind: DrawingToolId) =>
  kind === 'fib-retracement' ||
  kind === 'fib-extension' ||
  kind === 'fib-channel' ||
  kind === 'fib-time-zone' ||
  kind === 'fib-speed-fan' ||
  kind === 'fib-trend-time' ||
  kind === 'fib-circles' ||
  kind === 'fib-spiral' ||
  kind === 'fib-arcs' ||
  kind === 'fib-wedge';
const isThreeAnchorFibDrawingTool = (kind: DrawingToolId) =>
  kind === 'fib-extension' || kind === 'fib-channel' || kind === 'fib-trend-time' || kind === 'fib-wedge';
const PATTERN_DRAWING_ANCHOR_COUNTS: Partial<Record<DrawingToolId, number>> = {
  'xabcd-pattern': 5,
  'cypher-pattern': 5,
  'head-and-shoulders': 7,
  'abcd-pattern': 4,
  'triangle-pattern': 4,
  'three-drives-pattern': 7,
  'elliott-impulse-wave': 6,
  'elliott-correction-wave': 4,
  'elliott-triangle-wave': 6,
  'elliott-double-combo-wave': 4,
  'elliott-triple-combo-wave': 6,
  'cyclic-lines': 2,
  'time-cycles': 2,
  'sine-line': 2,
};
const isPatternDrawingTool = (kind: DrawingToolId) => PATTERN_DRAWING_ANCHOR_COUNTS[kind] !== undefined;
const FORECAST_DRAWING_ANCHOR_COUNTS: Partial<Record<DrawingToolId, number>> = {
  'long-position': 4,
  'short-position': 4,
  forecast: 2,
  'bars-pattern': 2,
  'ghost-feed': 2,
  projection: 3,
  'anchored-vwap': 1,
  'fixed-volume-profile': 2,
  'anchored-volume-profile': 1,
  'price-range': 2,
  'date-range': 2,
  'date-price-range': 2,
};
const GHOST_FEED_MAX_ANCHORS = 16;
const isForecastDrawingTool = (kind: DrawingToolId) => FORECAST_DRAWING_ANCHOR_COUNTS[kind] !== undefined;
const isPositionDrawingTool = (kind: DrawingToolId) => kind === 'long-position' || kind === 'short-position';
const SHAPE_DRAWING_TOOL_IDS: ReadonlySet<DrawingToolId> = new Set([
  'brush',
  'highlighter',
  'arrow-marker',
  'arrow',
  'arrow-mark-up',
  'arrow-mark-down',
  'rectangle',
  'rotated-rectangle',
  'path',
  'circle',
  'ellipse',
  'polyline',
  'triangle',
  'arc',
  'curve',
  'double-curve',
]);
const SHAPE_DRAWING_ANCHOR_COUNTS: Partial<Record<DrawingToolId, number>> = {
  'arrow-mark-up': 1,
  'arrow-mark-down': 1,
  'arrow-marker': 2,
  arrow: 2,
  rectangle: 2,
  circle: 2,
  curve: 2,
  'double-curve': 2,
  ellipse: 3,
  'rotated-rectangle': 3,
  triangle: 3,
  arc: 3,
};
const isShapeDrawingTool = (kind: DrawingToolId) => SHAPE_DRAWING_TOOL_IDS.has(kind);
const TEXT_DRAWING_TOOL_IDS: ReadonlySet<DrawingToolId> = new Set([
  'text',
  'note',
  'price-note',
  'pin',
  'table',
  'callout',
  'comment',
  'price-label',
  'signpost',
  'flag-mark',
  'image',
  'post',
  'idea',
]);
const ICON_DRAWING_TOOL_IDS: ReadonlySet<DrawingToolId> = new Set(['emoji']);
const TEXT_DRAWING_ANCHOR_COUNTS: Partial<Record<DrawingToolId, number>> = {
  text: 1,
  note: 2,
  'price-note': 2,
  pin: 1,
  table: 2,
  callout: 2,
  comment: 1,
  'price-label': 2,
  signpost: 1,
  'flag-mark': 1,
  image: 2,
  post: 1,
  idea: 1,
  emoji: 1,
};
const isIconDrawingTool = (kind: DrawingToolId): kind is IconDrawingToolId => ICON_DRAWING_TOOL_IDS.has(kind);
const isTextMenuDrawingTool = (kind: DrawingToolId) => TEXT_DRAWING_TOOL_IDS.has(kind);
const isTextDrawingTool = (kind: DrawingToolId) => isTextMenuDrawingTool(kind) || isIconDrawingTool(kind);
// Content tools collect their payload (file, link, title) in a dialog before the drawing is created.
const isContentDrawingTool = (kind: DrawingToolId): kind is 'image' | 'post' | 'idea' =>
  kind === 'image' || kind === 'post' || kind === 'idea';
// Tools whose double-click opens the inline text editor.
const hasInlineTextEditor = (kind: DrawingToolId) =>
  kind === 'text' ||
  kind === 'note' ||
  kind === 'pin' ||
  kind === 'table' ||
  kind === 'callout' ||
  kind === 'comment' ||
  kind === 'signpost' ||
  kind === 'idea';
const CONTENT_IMAGE_MAX_DIMENSION = 1024;
const CONTENT_IMAGE_MAX_PLACED_WIDTH = 240;
const CONTENT_IMAGE_MAX_DATA_URL_LENGTH = 2_400_000;
const textDrawingImageCache = new Map<string, HTMLImageElement>();
const getTextDrawingImage = (src: string): HTMLImageElement | null => {
  if (typeof document === 'undefined') return null;
  let image = textDrawingImageCache.get(src);
  if (!image) {
    image = document.createElement('img');
    image.src = src;
    textDrawingImageCache.set(src, image);
  }
  return image.complete && image.naturalWidth > 0 ? image : null;
};
// These tools drop straight into inline text editing once placed (TradingView behavior).
const isInlineEditTextDrawingTool = (kind: DrawingToolId) =>
  kind === 'text' || kind === 'callout' || kind === 'comment' || kind === 'signpost' || kind === 'pin';
// Single-click tools that store a second, independently draggable label anchor.
const isAutoLabelTextDrawingTool = (kind: DrawingToolId) => kind === 'note' || kind === 'price-label';
const createDefaultTableCells = (rows: number, cols: number): string[][] =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
const resizeTableCells = (cells: string[][] | undefined, rows: number, cols: number): string[][] =>
  Array.from({ length: rows }, (_, rowIndex) =>
    Array.from({ length: cols }, (_, colIndex) => cells?.[rowIndex]?.[colIndex] ?? '')
  );
const isFreehandDrawingTool = (kind: DrawingToolId) => kind === 'brush' || kind === 'highlighter';
const isVariableAnchorShapeDrawingTool = (kind: DrawingToolId) => kind === 'path' || kind === 'polyline';
// Curve tools complete after two clicks; their bend handles are appended automatically and dragged afterwards.
const isAutoControlCurveDrawingTool = (kind: DrawingToolId) => kind === 'curve' || kind === 'double-curve';
const isMeasureDrawingTool = (kind: DrawingToolId) => kind === 'measure';
// Tools that read candle OHLCV data and therefore only make sense on the price
// pane — TradingView likewise restricts them to the main series pane.
const PRICE_PANE_ONLY_DRAWING_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'bars-pattern',
  'ghost-feed',
  'anchored-vwap',
  'fixed-volume-profile',
  'anchored-volume-profile',
] as DrawingToolId[]);
const isClassicLineDrawingTool = (kind: DrawingToolId) =>
  !isFibDrawingTool(kind) &&
  !isPatternDrawingTool(kind) &&
  !isForecastDrawingTool(kind) &&
  !isMeasureDrawingTool(kind) &&
  !isShapeDrawingTool(kind) &&
  !isTextDrawingTool(kind);
const getMaxDrawingAnchorCount = (kind: DrawingToolId) =>
  kind === 'ghost-feed'
    ? GHOST_FEED_MAX_ANCHORS
    : isFreehandDrawingTool(kind)
      ? FREEHAND_DRAWING_MAX_ANCHORS
      : isVariableAnchorShapeDrawingTool(kind)
        ? VARIABLE_SHAPE_DRAWING_MAX_ANCHORS + 1
        : kind === 'curve'
          ? 3
          : kind === 'double-curve'
            ? 4
            : getRequiredDrawingAnchorCount(kind);
const PATTERN_POINT_LABELS: Partial<Record<DrawingToolId, Array<string | null>>> = {
  'xabcd-pattern': ['X', 'A', 'B', 'C', 'D'],
  'cypher-pattern': ['X', 'A', 'B', 'C', 'D'],
  'head-and-shoulders': [null, 'Left Shoulder', null, 'Head', null, 'Right Shoulder', null],
  'abcd-pattern': ['A', 'B', 'C', 'D'],
  'triangle-pattern': ['A', 'B', 'C', 'D'],
  'three-drives-pattern': [null, '1', 'A', '2', 'B', '3', 'C'],
  'elliott-impulse-wave': ['(0)', '(1)', '(2)', '(3)', '(4)', '(5)'],
  'elliott-correction-wave': ['(0)', '(A)', '(B)', '(C)'],
  'elliott-triangle-wave': ['(0)', '(A)', '(B)', '(C)', '(D)', '(E)'],
  'elliott-double-combo-wave': ['(0)', '(W)', '(X)', '(Y)'],
  'elliott-triple-combo-wave': ['(0)', '(W)', '(X)', '(Y)', '(X)', '(Z)'],
};
const isOneAnchorDrawingTool = (kind: DrawingToolId) =>
  SHAPE_DRAWING_ANCHOR_COUNTS[kind] === 1 ||
  kind === 'horizontal-line' ||
  kind === 'horizontal-ray' ||
  kind === 'vertical-line' ||
  kind === 'cross-line' ||
  kind === 'anchored-vwap' ||
  kind === 'anchored-volume-profile' ||
  // Single-click text tools; note/price-label derive their label anchor automatically.
  kind === 'text' ||
  kind === 'pin' ||
  kind === 'comment' ||
  kind === 'signpost' ||
  kind === 'flag-mark' ||
  isIconDrawingTool(kind) ||
  isAutoLabelTextDrawingTool(kind) ||
  isContentDrawingTool(kind);
const isTwoAnchorDrawingTool = (kind: DrawingToolId) =>
  kind === 'trend-line' ||
  kind === 'ray' ||
  kind === 'info-line' ||
  kind === 'extended-line' ||
  kind === 'trend-angle' ||
  kind === 'measure';
const isChannelDrawingTool = (kind: DrawingToolId) =>
  kind === 'parallel-channel' ||
  kind === 'regression-trend' ||
  kind === 'flat-top-bottom' ||
  kind === 'disjoint-channel';
const isMultiAnchorDrawingTool = (kind: DrawingToolId) => !isOneAnchorDrawingTool(kind);
const isHorizontalDrawingTool = (kind: DrawingToolId) => kind === 'horizontal-line' || kind === 'horizontal-ray';
const isVerticalDrawingTool = (kind: DrawingToolId) => kind === 'vertical-line';
const getRequiredDrawingAnchorCount = (kind: DrawingToolId) =>
  SHAPE_DRAWING_ANCHOR_COUNTS[kind] ??
  TEXT_DRAWING_ANCHOR_COUNTS[kind] ??
  (isFreehandDrawingTool(kind) || isVariableAnchorShapeDrawingTool(kind)
    ? 2
    : PATTERN_DRAWING_ANCHOR_COUNTS[kind] ??
      FORECAST_DRAWING_ANCHOR_COUNTS[kind] ??
      (kind === 'disjoint-channel'
        ? 4
        : isChannelDrawingTool(kind) || isThreeAnchorFibDrawingTool(kind)
          ? 3
          : isTwoAnchorDrawingTool(kind) || isFibDrawingTool(kind)
            ? 2
            : 1));
const SHAPE_TOOL_DEFAULT_COLORS: Partial<Record<DrawingToolId, string>> = {
  brush: '#2962ff',
  highlighter: '#f23645',
  'arrow-marker': '#2962ff',
  arrow: '#2962ff',
  'arrow-mark-up': '#089981',
  'arrow-mark-down': '#f23645',
  rectangle: '#9c27b0',
  'rotated-rectangle': '#089981',
  path: '#2962ff',
  circle: '#ff9800',
  ellipse: '#f23645',
  polyline: '#00bcd4',
  triangle: '#089981',
  arc: '#e91e63',
  curve: '#2962ff',
  'double-curve': '#9c27b0',
};
const TEXT_TOOL_DEFAULT_COLORS: Partial<Record<DrawingToolId, string>> = {
  text: '#2962ff',
  note: '#2962ff',
  'price-note': '#2962ff',
  pin: '#2962ff',
  table: '#2962ff',
  callout: '#00bcd4',
  comment: '#2962ff',
  'price-label': '#2962ff',
  signpost: '#787b86',
  'flag-mark': '#2962ff',
  image: '#2962ff',
  post: '#2962ff',
  idea: '#2962ff',
  emoji: '#2962ff',
};
const getDefaultDrawingColor = (kind: DrawingToolId) =>
  isMeasureDrawingTool(kind)
    ? '#2962ff'
    : isFibDrawingTool(kind)
    ? kind === 'fib-spiral'
      ? DRAWING_DEFAULT_COLOR
      : FIB_DEFAULT_TREND_COLOR
    : SHAPE_TOOL_DEFAULT_COLORS[kind] ?? TEXT_TOOL_DEFAULT_COLORS[kind] ?? DRAWING_DEFAULT_COLOR;
const getDefaultDrawingOpacity = (kind: DrawingToolId) =>
  kind === 'highlighter' ? 0.3 : kind === 'callout' ? 0.75 : DRAWING_DEFAULT_OPACITY;
const getDefaultDrawingLineWidth = (kind: DrawingToolId) =>
  kind === 'highlighter' ? 20 : kind === 'brush' ? 3 : 2;
const getDefaultDrawingLeftEnd = (_kind: DrawingToolId): DrawingArrowEnd => 'none';
const getDefaultDrawingRightEnd = (kind: DrawingToolId): DrawingArrowEnd => (kind === 'arrow' ? 'arrow' : 'none');
const DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX = ['start', 'end', 'third', 'fourth', 'fifth', 'sixth', 'seventh'] as const;
const getDrawingHitTargetForAnchorIndex = (index: number): DrawingHitTarget | null =>
  DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX[index] ?? null;
const getDrawingAnchorIndexForHitTarget = (target: DrawingDragMode) => {
  const index = DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX.indexOf(
    target as (typeof DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX)[number]
  );
  return index >= 0 ? index : null;
};
const isDrawingLineStyle = (value: unknown): value is DrawingLineStyle =>
  value === 'solid' || value === 'dashed' || value === 'dotted';
const isDrawingExtendMode = (value: unknown): value is DrawingExtendMode =>
  value === 'none' || value === 'left' || value === 'right' || value === 'both';
const isDrawingVisibilityMode = (value: unknown): value is DrawingVisibilityMode =>
  value === 'all' || value === 'intraday' || value === 'daily-plus';
const isDrawingArrowEnd = (value: unknown): value is DrawingArrowEnd => value === 'none' || value === 'arrow';
const isDrawingTextAlignment = (value: unknown): value is DrawingTextAlignment =>
  value === 'left' || value === 'center' || value === 'right';
const isDrawingTextVerticalAlignment = (value: unknown): value is DrawingTextVerticalAlignment =>
  value === 'top' || value === 'middle' || value === 'bottom';
const isDrawingStatsPosition = (value: unknown): value is DrawingStatsPosition =>
  value === 'above' || value === 'below' || value === 'right';
const isDrawingAlertCondition = (value: unknown): value is DrawingAlertCondition =>
  value === 'crossing' ||
  value === 'crossing-up' ||
  value === 'crossing-down' ||
  value === 'greater-than' ||
  value === 'less-than';
const isDrawingAlertFrequency = (value: unknown): value is DrawingAlertFrequency =>
  value === 'only-once' || value === 'once-per-bar' || value === 'once-per-bar-close';
const isDailyPlusTimeframe = (timeframe: string) => timeframe === '1d' || timeframe === '1w' || timeframe === '1M';
// Pre-scoping records carry an empty symbol until the one-shot migration stamps them; keep
// them visible in the meantime so nothing silently disappears before it runs.
const shouldRenderDrawingForSymbol = (drawing: ChartDrawing, symbol: string) =>
  drawing.syncGlobally || drawing.symbol === '' || drawing.symbol === symbol;
const shouldRenderDrawingForTimeframe = (drawing: ChartDrawing, timeframe: string) => {
  if (!drawing.visible) return false;
  if (drawing.timeframeVisibility[timeframe] === false) return false;
  if (drawing.visibility === 'all') return true;

  const dailyPlus = isDailyPlusTimeframe(timeframe);
  return drawing.visibility === 'daily-plus' ? dailyPlus : !dailyPlus;
};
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
const sanitizeSavedDrawings = (drawings: unknown, paneCount: number): ChartDrawing[] => {
  if (!Array.isArray(drawings)) return [];

  return drawings
    .filter(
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
    )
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
        id: typeof drawing.id === 'string' && drawing.id.length > 0 ? drawing.id : `${drawing.kind}-${timestamp}-${index}`,
        kind: drawing.kind,
        paneIndex: drawing.paneIndex,
        symbol: typeof drawing.symbol === 'string' ? drawing.symbol : '',
        ...(typeof drawing.indicatorId === 'string' && drawing.indicatorId.length > 0
          ? { indicatorId: drawing.indicatorId }
          : {}),
        anchors,
        locked: drawing.locked === true,
        visible: drawing.visible !== false,
        color: typeof drawing.color === 'string' ? drawing.color : getDefaultDrawingColor(drawing.kind),
        opacity: Number.isFinite(drawing.opacity) ? clamp(drawing.opacity!, 0.1, 1) : getDefaultDrawingOpacity(drawing.kind),
        lineWidth: Number.isFinite(drawing.lineWidth)
          ? clamp(drawing.lineWidth!, 1, isFreehandDrawingTool(drawing.kind) ? 24 : 6)
          : getDefaultDrawingLineWidth(drawing.kind),
        lineStyle: isDrawingLineStyle(drawing.lineStyle) ? drawing.lineStyle : DRAWING_DEFAULT_LINE_STYLE,
        extend: isDrawingExtendMode(drawing.extend) ? drawing.extend : 'none',
        leftEnd: isDrawingArrowEnd(drawing.leftEnd) ? drawing.leftEnd : getDefaultDrawingLeftEnd(drawing.kind),
        rightEnd: isDrawingArrowEnd(drawing.rightEnd) ? drawing.rightEnd : getDefaultDrawingRightEnd(drawing.kind),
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
        stats: sanitizeDrawingStats(drawing.stats),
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
};
const extractLegacyLayoutDrawings = (layouts: unknown): ChartDrawing[] => {
  if (!Array.isArray(layouts)) return [];

  const drawingsById = new Map<string, ChartDrawing>();

  layouts.forEach((layout) => {
    if (!layout || typeof layout !== 'object') return;

    const legacyDrawings = sanitizeSavedDrawings(
      (layout as { drawings?: unknown }).drawings,
      MAX_DRAWING_STORAGE_PANE_COUNT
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
const getDistanceToSegment = (
  x: number,
  y: number,
  start: { x: number; y: number },
  end: { x: number; y: number }
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(x - start.x, y - start.y);

  const t = clamp(((x - start.x) * dx + (y - start.y) * dy) / lengthSquared, 0, 1);
  return Math.hypot(x - (start.x + t * dx), y - (start.y + t * dy));
};
const isPointInPolygon = (x: number, y: number, polygon: Array<{ x: number; y: number }>) => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index]!;
    const before = polygon[previous]!;
    if (
      current.y > y !== before.y > y &&
      x < ((before.x - current.x) * (y - current.y)) / (before.y - current.y) + current.x
    ) {
      inside = !inside;
    }
  }
  return inside;
};
const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
interface GhostFeedCandle {
  logicalIndex: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
const buildGhostFeedCandles = (anchors: ChartDrawingAnchor[], seed: number): GhostFeedCandle[] => {
  const random = mulberry32(Number.isFinite(seed) ? Math.floor(Math.abs(seed)) : 7);
  const candles: GhostFeedCandle[] = [];
  let previousClose: number | null = null;

  for (let segment = 0; segment < anchors.length - 1; segment += 1) {
    const start = anchors[segment]!;
    const end = anchors[segment + 1]!;
    const span = end.logicalIndex - start.logicalIndex;
    if (span < 0.5) continue;

    const count = Math.max(1, Math.round(span));
    const step = (end.price - (previousClose ?? start.price)) / count;
    const amplitude = Math.abs(step) * 0.9 + Math.abs(end.price - start.price) * 0.03;
    let open = previousClose ?? start.price;

    for (let index = 0; index < count; index += 1) {
      const close = index === count - 1 ? end.price : open + step * (0.2 + 1.6 * random());
      const high = Math.max(open, close) + amplitude * random();
      const low = Math.min(open, close) - amplitude * random();
      candles.push({
        logicalIndex: start.logicalIndex + (index / count) * span,
        open,
        high,
        low,
        close,
      });
      open = close;
    }
    previousClose = end.price;
  }

  return candles;
};
const captureBarsPatternData = (candles: Candle[], anchors: ChartDrawingAnchor[]): DrawingPatternBar[] => {
  const [first, second] = anchors;
  if (!first || !second || candles.length === 0) return [];

  const leftAnchor = first.logicalIndex <= second.logicalIndex ? first : second;
  const rightAnchor = first.logicalIndex <= second.logicalIndex ? second : first;
  const startIndex = clamp(Math.round(leftAnchor.logicalIndex), 0, candles.length - 1);
  const endIndex = clamp(Math.round(rightAnchor.logicalIndex), 0, candles.length - 1);
  if (endIndex < startIndex) return [];

  const basePrice = leftAnchor.price;
  return candles.slice(startIndex, Math.min(endIndex + 1, startIndex + 500)).map((candle) => ({
    open: candle.open - basePrice,
    high: candle.high - basePrice,
    low: candle.low - basePrice,
    close: candle.close - basePrice,
  }));
};
const createPositionDrawingAnchors = (
  kind: DrawingToolId,
  anchor: ChartDrawingAnchor,
  candlesPerView: number,
  visiblePriceSpan: number,
  priceScaleMode: PriceScaleMode = DEFAULT_PRICE_SCALE_MODE,
  priceScaleBase = 1
): ChartDrawingAnchor[] => {
  const barSpan = Math.max(4, Math.round(candlesPerView * 0.16));
  const anchorScaleValue = priceToScaleValue(anchor.price, priceScaleMode, priceScaleBase);
  const priceDelta = Math.max(visiblePriceSpan * 0.16, Math.abs(anchorScaleValue) * 0.0001);
  const direction = kind === 'long-position' ? 1 : -1;

  return [
    { logicalIndex: anchor.logicalIndex, price: anchor.price },
    { logicalIndex: anchor.logicalIndex + barSpan, price: anchor.price },
    {
      logicalIndex: anchor.logicalIndex,
      price: translatePriceByScaleDelta(anchor.price, priceDelta * direction, priceScaleMode, priceScaleBase),
    },
    {
      logicalIndex: anchor.logicalIndex,
      price: translatePriceByScaleDelta(anchor.price, -priceDelta * direction, priceScaleMode, priceScaleBase),
    },
  ];
};
const normalizePositionDrawingAnchors = (
  kind: DrawingToolId,
  anchors: ChartDrawingAnchor[],
  draggedIndex: number
) => {
  const entry = anchors[0];
  const entryEnd = anchors[1];
  const target = anchors[2];
  const stop = anchors[3];
  if (!entry || !entryEnd || !target || !stop) return;

  const direction = kind === 'long-position' ? 1 : -1;
  entryEnd.price = entry.price;
  entryEnd.logicalIndex = Math.max(entryEnd.logicalIndex, entry.logicalIndex + 1);
  target.logicalIndex = entry.logicalIndex;
  stop.logicalIndex = entry.logicalIndex;
  if (draggedIndex === 2) {
    target.price = direction === 1 ? Math.max(target.price, entry.price) : Math.min(target.price, entry.price);
  } else if (draggedIndex === 3) {
    stop.price = direction === 1 ? Math.min(stop.price, entry.price) : Math.max(stop.price, entry.price);
  } else {
    target.price = direction === 1 ? Math.max(target.price, entry.price) : Math.min(target.price, entry.price);
    stop.price = direction === 1 ? Math.min(stop.price, entry.price) : Math.max(stop.price, entry.price);
  }
};
const sampleForecastCurve = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  segments = 24
): Array<{ x: number; y: number }> => {
  const control = { x: start.x + (end.x - start.x) * 0.55, y: start.y };
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
    });
  }
  return points;
};
const buildProjectionSectorPolygon = (
  apex: { x: number; y: number },
  first: { x: number; y: number },
  second: { x: number; y: number },
  segments = 32
): Array<{ x: number; y: number }> => {
  const firstRadius = Math.hypot(first.x - apex.x, first.y - apex.y);
  const secondRadius = Math.hypot(second.x - apex.x, second.y - apex.y);
  const firstAngle = Math.atan2(first.y - apex.y, first.x - apex.x);
  const secondAngle = Math.atan2(second.y - apex.y, second.x - apex.x);
  let sweep = secondAngle - firstAngle;
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  if (sweep < -Math.PI) sweep += Math.PI * 2;

  const polygon: Array<{ x: number; y: number }> = [{ x: apex.x, y: apex.y }];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const angle = firstAngle + sweep * t;
    const radius = firstRadius + (secondRadius - firstRadius) * t;
    polygon.push({ x: apex.x + Math.cos(angle) * radius, y: apex.y + Math.sin(angle) * radius });
  }
  return polygon;
};
const computeAnchoredVwap = (candles: Candle[], anchorIndex: number): Array<{ logicalIndex: number; value: number }> => {
  const startIndex = clamp(Math.round(anchorIndex), 0, Math.max(0, candles.length - 1));
  const series: Array<{ logicalIndex: number; value: number }> = [];
  let cumulativeVolume = 0;
  let cumulativeTypicalVolume = 0;

  for (let index = startIndex; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    const volume = Math.max(0, candle.volume);
    cumulativeVolume += volume;
    cumulativeTypicalVolume += typicalPrice * volume;
    series.push({
      logicalIndex: index,
      value: cumulativeVolume > 0 ? cumulativeTypicalVolume / cumulativeVolume : typicalPrice,
    });
  }
  return series;
};
interface VolumeProfileRow {
  priceLow: number;
  priceHigh: number;
  upVolume: number;
  downVolume: number;
}
interface VolumeProfileData {
  rows: VolumeProfileRow[];
  minPrice: number;
  maxPrice: number;
  maxRowVolume: number;
  totalVolume: number;
  pocIndex: number;
  valueAreaLow: number;
  valueAreaHigh: number;
}
const VOLUME_PROFILE_ROW_COUNT = 24;
const computeVolumeProfile = (candles: Candle[], fromIndex: number, toIndex: number): VolumeProfileData | null => {
  if (candles.length === 0) return null;

  const startIndex = clamp(Math.round(Math.min(fromIndex, toIndex)), 0, candles.length - 1);
  const endIndex = clamp(Math.round(Math.max(fromIndex, toIndex)), 0, candles.length - 1);
  const slice = candles.slice(startIndex, endIndex + 1);
  if (slice.length === 0) return null;

  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = Number.NEGATIVE_INFINITY;
  slice.forEach((candle) => {
    minPrice = Math.min(minPrice, candle.low);
    maxPrice = Math.max(maxPrice, candle.high);
  });
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return null;
  if (maxPrice - minPrice <= 0) {
    maxPrice = minPrice + Math.max(Math.abs(minPrice) * 0.001, 0.0001);
  }

  const rowHeight = (maxPrice - minPrice) / VOLUME_PROFILE_ROW_COUNT;
  const rows: VolumeProfileRow[] = Array.from({ length: VOLUME_PROFILE_ROW_COUNT }, (_, index) => ({
    priceLow: minPrice + rowHeight * index,
    priceHigh: minPrice + rowHeight * (index + 1),
    upVolume: 0,
    downVolume: 0,
  }));

  slice.forEach((candle) => {
    const span = Math.max(candle.high - candle.low, rowHeight * 0.01);
    const volume = Math.max(0, candle.volume);
    const isUp = candle.close >= candle.open;
    const firstRow = clamp(Math.floor((candle.low - minPrice) / rowHeight), 0, VOLUME_PROFILE_ROW_COUNT - 1);
    const lastRow = clamp(Math.floor((candle.high - minPrice) / rowHeight), 0, VOLUME_PROFILE_ROW_COUNT - 1);
    for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex += 1) {
      const row = rows[rowIndex]!;
      const overlap = Math.min(candle.high, row.priceHigh) - Math.max(candle.low, row.priceLow);
      const portion = volume * clamp(overlap / span, 0, 1);
      if (isUp) {
        row.upVolume += portion;
      } else {
        row.downVolume += portion;
      }
    }
  });

  let maxRowVolume = 0;
  let totalVolume = 0;
  let pocIndex = 0;
  rows.forEach((row, index) => {
    const rowTotal = row.upVolume + row.downVolume;
    totalVolume += rowTotal;
    if (rowTotal > maxRowVolume) {
      maxRowVolume = rowTotal;
      pocIndex = index;
    }
  });
  if (maxRowVolume <= 0) return null;

  let valueAreaLow = pocIndex;
  let valueAreaHigh = pocIndex;
  let coveredVolume = rows[pocIndex]!.upVolume + rows[pocIndex]!.downVolume;
  while (coveredVolume < totalVolume * 0.7 && (valueAreaLow > 0 || valueAreaHigh < rows.length - 1)) {
    const lowerRow = valueAreaLow > 0 ? rows[valueAreaLow - 1]! : null;
    const upperRow = valueAreaHigh < rows.length - 1 ? rows[valueAreaHigh + 1]! : null;
    const lowerTotal = lowerRow ? lowerRow.upVolume + lowerRow.downVolume : -1;
    const upperTotal = upperRow ? upperRow.upVolume + upperRow.downVolume : -1;
    if (upperTotal >= lowerTotal && upperRow) {
      valueAreaHigh += 1;
      coveredVolume += upperTotal;
    } else if (lowerRow) {
      valueAreaLow -= 1;
      coveredVolume += lowerTotal;
    } else {
      break;
    }
  }

  return { rows, minPrice, maxPrice, maxRowVolume, totalVolume, pocIndex, valueAreaLow, valueAreaHigh };
};
const getRayBoundaryPoint = (
  start: { x: number; y: number },
  control: { x: number; y: number },
  chartArea: ChartCanvasArea
) => {
  const dx = control.x - start.x;
  const dy = control.y - start.y;
  if (Math.hypot(dx, dy) < 0.01) return control;

  const right = chartArea.left + chartArea.width;
  const bottom = chartArea.top + chartArea.height;
  const candidates = [
    dx > 0 ? (right - start.x) / dx : dx < 0 ? (chartArea.left - start.x) / dx : Number.POSITIVE_INFINITY,
    dy > 0 ? (bottom - start.y) / dy : dy < 0 ? (chartArea.top - start.y) / dy : Number.POSITIVE_INFINITY,
  ].filter((value) => Number.isFinite(value) && value >= 1);
  const t = candidates.length > 0 ? Math.min(...candidates) : 1;

  return {
    x: start.x + dx * t,
    y: start.y + dy * t,
  };
};
const getRenderedDrawingLinePoints = (
  drawing: ChartDrawing,
  start: { x: number; y: number },
  second: { x: number; y: number },
  chartArea: ChartCanvasArea
) => {
  if (drawing.kind === 'ray') {
    return {
      start,
      end: getRayBoundaryPoint(start, second, chartArea),
    };
  }

  if (drawing.kind === 'trend-line') {
    return {
      start:
        drawing.extend === 'left' || drawing.extend === 'both'
          ? getRayBoundaryPoint(second, start, chartArea)
          : start,
      end:
        drawing.extend === 'right' || drawing.extend === 'both'
          ? getRayBoundaryPoint(start, second, chartArea)
          : second,
    };
  }

  if (drawing.kind === 'extended-line') {
    return {
      start: getRayBoundaryPoint(second, start, chartArea),
      end: getRayBoundaryPoint(start, second, chartArea),
    };
  }

  return { start, end: second };
};
const getProjectedChannelOffset = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  control: { x: number; y: number }
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 0.01) {
    return { x: control.x - start.x, y: control.y - start.y };
  }

  const projection = ((control.x - start.x) * dx + (control.y - start.y) * dy) / lengthSquared;
  const projectedPoint = {
    x: start.x + dx * projection,
    y: start.y + dy * projection,
  };

  return {
    x: control.x - projectedPoint.x,
    y: control.y - projectedPoint.y,
  };
};
// The two segments bounding a channel's filled interior. Shared by the painter and the hit
// test so the clickable area is exactly the area that gets filled.
const getChannelFillSegments = (drawing: ChartDrawing, segments: DrawingRenderedSegment[]) =>
  drawing.kind === 'regression-trend' && segments[1] && segments[2]
    ? [segments[1], segments[2]]
    : segments[0] && segments[1]
      ? [segments[0], segments[1]]
      : null;
const getPolylineHit = (
  points: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]!;
    const end = points[index + 1]!;
    if (getDistanceToSegment(x, y, start, end) <= tolerance) return true;
  }

  return false;
};
const getRectangleCorners = (start: { x: number; y: number }, end: { x: number; y: number }) => [
  { x: start.x, y: start.y },
  { x: end.x, y: start.y },
  { x: end.x, y: end.y },
  { x: start.x, y: end.y },
];
const getRotatedRectangleCorners = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  control: { x: number; y: number }
) => {
  const offset = getProjectedChannelOffset(start, end, control);
  return [
    start,
    end,
    { x: end.x + offset.x, y: end.y + offset.y },
    { x: start.x + offset.x, y: start.y + offset.y },
  ];
};
const sampleQuadraticCurve = (
  start: { x: number; y: number },
  control: { x: number; y: number },
  end: { x: number; y: number },
  segments = 32
): Array<{ x: number; y: number }> => {
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
    });
  }
  return points;
};
const sampleCubicCurve = (
  start: { x: number; y: number },
  controlA: { x: number; y: number },
  controlB: { x: number; y: number },
  end: { x: number; y: number },
  segments = 36
): Array<{ x: number; y: number }> => {
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x:
        inverse * inverse * inverse * start.x +
        3 * inverse * inverse * t * controlA.x +
        3 * inverse * t * t * controlB.x +
        t * t * t * end.x,
      y:
        inverse * inverse * inverse * start.y +
        3 * inverse * inverse * t * controlA.y +
        3 * inverse * t * t * controlB.y +
        t * t * t * end.y,
    });
  }
  return points;
};
const getPointAlongWithPerpOffset = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  t: number,
  offsetRatio: number
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  const perpX = -dy / length;
  const perpY = dx / length;
  return {
    x: start.x + dx * t + perpX * offsetRatio * length,
    y: start.y + dy * t + perpY * offsetRatio * length,
  };
};
// Default bend handles used while previewing and when a curve completes after its two clicks.
const getDefaultShapeCurveControls = (
  kind: DrawingToolId,
  start: { x: number; y: number },
  end: { x: number; y: number }
) =>
  kind === 'double-curve'
    ? [
        getPointAlongWithPerpOffset(start, end, 1 / 3, 0.18),
        getPointAlongWithPerpOffset(start, end, 2 / 3, -0.18),
      ]
    : [getPointAlongWithPerpOffset(start, end, 0.5, 0.18)];
// Quadratic curve that PASSES THROUGH the apex point (apex = point on curve at t=0.5).
const sampleQuadraticThroughPoints = (
  start: { x: number; y: number },
  apex: { x: number; y: number },
  end: { x: number; y: number }
) =>
  sampleQuadraticCurve(
    start,
    { x: 2 * apex.x - (start.x + end.x) / 2, y: 2 * apex.y - (start.y + end.y) / 2 },
    end
  );
// Cubic curve that passes through two on-curve handles at t=1/3 and t=2/3.
const sampleCubicThroughPoints = (
  start: { x: number; y: number },
  handleA: { x: number; y: number },
  handleB: { x: number; y: number },
  end: { x: number; y: number }
) =>
  sampleCubicCurve(
    start,
    {
      x: (-5 * start.x + 18 * handleA.x - 9 * handleB.x + 2 * end.x) / 6,
      y: (-5 * start.y + 18 * handleA.y - 9 * handleB.y + 2 * end.y) / 6,
    },
    {
      x: (2 * start.x - 9 * handleA.x + 18 * handleB.x - 5 * end.x) / 6,
      y: (2 * start.y - 9 * handleA.y + 18 * handleB.y - 5 * end.y) / 6,
    },
    end
  );
const getShapeCurvePoints = (kind: DrawingToolId, points: Array<{ x: number; y: number }>) => {
  const [first, second, third, fourth] = points;
  if (!first || !second) return points;

  if (kind === 'arc') {
    return third ? sampleQuadraticThroughPoints(first, third, second) : points;
  }

  if (kind === 'curve') {
    const apex = third ?? getDefaultShapeCurveControls(kind, first, second)[0]!;
    return sampleQuadraticThroughPoints(first, apex, second);
  }

  if (kind === 'double-curve') {
    const defaults = getDefaultShapeCurveControls(kind, first, second);
    const handleA = third ?? defaults[0]!;
    const handleB = fourth ?? defaults[1]!;
    return sampleCubicThroughPoints(first, handleA, handleB, second);
  }

  return points;
};
const getArrowMarkerPolygon = (
  from: { x: number; y: number },
  to: { x: number; y: number },
  lineWidth: number
) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 2) return null;

  const dirX = dx / length;
  const dirY = dy / length;
  const perpX = -dirY;
  const perpY = dirX;
  const headLength = clamp(length * 0.42, 8, 18 + lineWidth * 6);
  const tailHalfWidth = Math.max(2, lineWidth * 1.1);
  const baseHalfWidth = Math.max(5.5, lineWidth * 2.8);
  const headHalfWidth = baseHalfWidth * 1.9;
  const baseX = to.x - dirX * headLength;
  const baseY = to.y - dirY * headLength;

  return [
    { x: from.x + perpX * tailHalfWidth, y: from.y + perpY * tailHalfWidth },
    { x: baseX + perpX * baseHalfWidth, y: baseY + perpY * baseHalfWidth },
    { x: baseX + perpX * headHalfWidth, y: baseY + perpY * headHalfWidth },
    { x: to.x, y: to.y },
    { x: baseX - perpX * headHalfWidth, y: baseY - perpY * headHalfWidth },
    { x: baseX - perpX * baseHalfWidth, y: baseY - perpY * baseHalfWidth },
    { x: from.x - perpX * tailHalfWidth, y: from.y - perpY * tailHalfWidth },
  ];
};
// Ellipse: first two anchors are the ends of the major axis, third sets the perpendicular radius.
const getEllipseGeometry = (
  first: { x: number; y: number },
  second: { x: number; y: number },
  third: { x: number; y: number } | undefined
) => {
  const centerX = (first.x + second.x) / 2;
  const centerY = (first.y + second.y) / 2;
  const radiusX = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y) / 2);
  const rotation = Math.atan2(second.y - first.y, second.x - first.x);
  let radiusY = 1;
  if (third) {
    const length = Math.hypot(second.x - first.x, second.y - first.y) || 1;
    radiusY = Math.max(
      1,
      Math.abs(
        ((second.x - first.x) * (first.y - third.y) - (second.y - first.y) * (first.x - third.x)) / length
      )
    );
  }
  return { centerX, centerY, radiusX, radiusY, rotation };
};
const arePolylinePointsClosed = (points: Array<{ x: number; y: number }>) => {
  if (points.length < 4) return false;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return Math.hypot(last.x - first.x, last.y - first.y) <= 1.5;
};
const isPointNearEllipse = (
  x: number,
  y: number,
  centerX: number,
  centerY: number,
  radiusX: number,
  radiusY: number,
  tolerance: number
) => {
  if (radiusX < 1 || radiusY < 1) {
    return Math.abs(x - centerX) <= Math.max(radiusX, tolerance) && Math.abs(y - centerY) <= Math.max(radiusY, tolerance);
  }

  const normalizedX = (x - centerX) / radiusX;
  const normalizedY = (y - centerY) / radiusY;
  const normalizedDistance = normalizedX * normalizedX + normalizedY * normalizedY;
  if (normalizedDistance <= 1) return true;

  const edgeDistance = Math.abs(Math.sqrt(normalizedDistance) - 1) * Math.max(radiusX, radiusY);
  return edgeDistance <= tolerance;
};
const hitTestPolygonBody = (
  polygon: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  if (polygon.length < 3) return false;
  return isPointInPolygon(x, y, polygon) || getPolylineHit([...polygon, polygon[0]!], x, y, tolerance);
};
const hitTestShapeDrawingAt = (
  drawing: ChartDrawing,
  points: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  const [first, second, third] = points;
  if (!first) return false;

  if (drawing.kind === 'arrow-mark-up' || drawing.kind === 'arrow-mark-down') {
    const sign = drawing.kind === 'arrow-mark-up' ? 1 : -1;
    const top = sign === 1 ? first.y - tolerance : first.y - 22 - tolerance;
    const bottom = sign === 1 ? first.y + 22 + tolerance : first.y + tolerance;
    return Math.abs(x - first.x) <= 11 + tolerance && y >= top && y <= bottom;
  }

  if (drawing.kind === 'brush' || drawing.kind === 'highlighter') {
    return getPolylineHit(points, x, y, Math.max(tolerance, drawing.lineWidth * 0.85));
  }

  if (drawing.kind === 'path') {
    return getPolylineHit(points, x, y, tolerance);
  }

  if (drawing.kind === 'polyline') {
    return arePolylinePointsClosed(points)
      ? hitTestPolygonBody(points.slice(0, -1), x, y, tolerance)
      : getPolylineHit(points, x, y, tolerance);
  }

  if (!second) return false;

  if (drawing.kind === 'arrow-marker') {
    const polygon = getArrowMarkerPolygon(first, second, drawing.lineWidth);
    return polygon ? hitTestPolygonBody(polygon, x, y, tolerance) : Math.hypot(x - first.x, y - first.y) <= tolerance;
  }

  if (drawing.kind === 'arrow') {
    return getDistanceToSegment(x, y, first, second) <= tolerance;
  }

  if (drawing.kind === 'rectangle') {
    return hitTestPolygonBody(getRectangleCorners(first, second), x, y, tolerance);
  }

  if (drawing.kind === 'rotated-rectangle') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    return hitTestPolygonBody(getRotatedRectangleCorners(first, second, third), x, y, tolerance);
  }

  if (drawing.kind === 'circle') {
    const radius = Math.hypot(second.x - first.x, second.y - first.y);
    return Math.hypot(x - first.x, y - first.y) <= radius + tolerance;
  }

  if (drawing.kind === 'ellipse') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    const { centerX, centerY, radiusX, radiusY, rotation } = getEllipseGeometry(first, second, third);
    const cos = Math.cos(-rotation);
    const sin = Math.sin(-rotation);
    const localX = (x - centerX) * cos - (y - centerY) * sin;
    const localY = (x - centerX) * sin + (y - centerY) * cos;
    return isPointNearEllipse(localX + centerX, localY + centerY, centerX, centerY, radiusX, radiusY, tolerance);
  }

  if (drawing.kind === 'triangle') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    return hitTestPolygonBody([first, second, third], x, y, tolerance);
  }

  if (drawing.kind === 'arc') {
    const curvePoints = getShapeCurvePoints(drawing.kind, points);
    if (third && curvePoints.length > 2) {
      return hitTestPolygonBody(curvePoints, x, y, tolerance);
    }
    return getPolylineHit(curvePoints, x, y, tolerance);
  }

  if (drawing.kind === 'curve' || drawing.kind === 'double-curve') {
    return getPolylineHit(getShapeCurvePoints(drawing.kind, points), x, y, tolerance);
  }

  return false;
};
const getDrawingRenderedSegments = (
  drawing: ChartDrawing,
  points: Array<{ x: number; y: number }>,
  chartArea: ChartCanvasArea
): DrawingRenderedSegment[] => {
  const start = points[0];
  if (!start) return [];

  if (isFibDrawingTool(drawing.kind) || isPatternDrawingTool(drawing.kind) || isShapeDrawingTool(drawing.kind)) return [];

  const right = chartArea.left + chartArea.width;
  const bottom = chartArea.top + chartArea.height;

  if (drawing.kind === 'horizontal-line') {
    return [{ start: { x: chartArea.left, y: start.y }, end: { x: right, y: start.y } }];
  }

  if (drawing.kind === 'horizontal-ray') {
    return [{ start, end: { x: right, y: start.y } }];
  }

  if (drawing.kind === 'vertical-line') {
    return [{ start: { x: start.x, y: chartArea.top }, end: { x: start.x, y: bottom } }];
  }

  if (drawing.kind === 'cross-line') {
    return [
      { start: { x: chartArea.left, y: start.y }, end: { x: right, y: start.y } },
      { start: { x: start.x, y: chartArea.top }, end: { x: start.x, y: bottom } },
    ];
  }

  const second = points[1];
  if (!second) return [];

  if (isTwoAnchorDrawingTool(drawing.kind)) {
    return [getRenderedDrawingLinePoints(drawing, start, second, chartArea)];
  }

  if (drawing.kind === 'flat-top-bottom') {
    const third = points[2];
    if (!third) return [{ start, end: second }];

    const leftX = clamp(Math.min(start.x, second.x), chartArea.left, right);
    const rightX = clamp(Math.max(start.x, second.x), chartArea.left, right);
    const topY = Math.min(start.y, third.y);
    const bottomY = Math.max(start.y, third.y);

    return [
      { start: { x: leftX, y: topY }, end: { x: rightX, y: topY } },
      { start: { x: leftX, y: bottomY }, end: { x: rightX, y: bottomY } },
      { start: { x: leftX, y: topY }, end: { x: leftX, y: bottomY }, muted: true },
      { start: { x: rightX, y: topY }, end: { x: rightX, y: bottomY }, muted: true },
    ];
  }

  if (drawing.kind === 'disjoint-channel') {
    const third = points[2];
    const fourth = points[3];
    if (!third || !fourth) return [{ start, end: second }];

    return [
      { start, end: second },
      { start: third, end: fourth },
      { start, end: third, muted: true },
      { start: second, end: fourth, muted: true },
    ];
  }

  const third = points[2];
  // Before the width click lands there is only a base line to show; returning it keeps the
  // in-progress channel visible instead of blanking the preview.
  if (!third) return [{ start, end: second }];

  // The offset comes from the raw anchors, before any extension: it is the perpendicular
  // component, which is invariant along the base line, so extending first would not change
  // it. Both lines are then extended by the same amount or the channel stops looking
  // parallel at the pane edges.
  const offset = getProjectedChannelOffset(start, second, third);
  const baseStart =
    drawing.extend === 'left' || drawing.extend === 'both'
      ? getRayBoundaryPoint(second, start, chartArea)
      : start;
  const baseEnd =
    drawing.extend === 'right' || drawing.extend === 'both'
      ? getRayBoundaryPoint(start, second, chartArea)
      : second;
  const upperStart = { x: baseStart.x + offset.x, y: baseStart.y + offset.y };
  const upperEnd = { x: baseEnd.x + offset.x, y: baseEnd.y + offset.y };

  if (drawing.kind === 'regression-trend') {
    const lowerStart = { x: baseStart.x - offset.x, y: baseStart.y - offset.y };
    const lowerEnd = { x: baseEnd.x - offset.x, y: baseEnd.y - offset.y };

    return [
      { start: baseStart, end: baseEnd },
      { start: upperStart, end: upperEnd },
      { start: lowerStart, end: lowerEnd },
    ];
  }

  return [
    { start: baseStart, end: baseEnd },
    { start: upperStart, end: upperEnd },
    // TradingView's `showMidline` defaults to false; we used to draw this unconditionally.
    ...(drawing.showMidline
      ? [
          {
            start: { x: (baseStart.x + upperStart.x) / 2, y: (baseStart.y + upperStart.y) / 2 },
            end: { x: (baseEnd.x + upperEnd.x) / 2, y: (baseEnd.y + upperEnd.y) / 2 },
            muted: true,
          },
        ]
      : []),
  ];
};
const createPaneHoverState = (): PaneHoverState => ({
  mousePos: null,
  pointerArea: 'outside',
  pointerX: null,
  pointerY: null,
  drawingHoverTarget: null,
  indicatorId: null,
});
const KNOWN_VENUE_PREFIXES = new Set(Object.values(VENUE_PREFIXES));
const DEEP_LINKABLE_SYMBOL_PATTERN = /^(?:([A-Z_]+):)?[\^A-Z0-9._=-]{1,40}$/;
/**
 * The `?symbol=` values the chart can round-trip: exactly the shape a pane stores, carrying
 * a venue prefix this build knows. An unknown prefix is not harmless — `getSymbolVenue`
 * falls back to `binance-spot`, so `FOO:AAPL` would quietly be charted as a Binance pair
 * named `FOO:AAPL`. Symbol expressions are out of scope: they carry characters the pattern
 * rejects, so they are dropped from the URL rather than written back unreadably.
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
  panes: Array<{ symbol: string; timeframe: string }>;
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
        ? [{ symbol: pane.symbol, timeframe: pane.timeframe }]
        : [],
    );
    if (panes.length === 0) return null;

    return {
      theme: layout.theme === 'dark' || layout.theme === 'light' ? layout.theme : null,
      chartStyle: isStoredChartStyle(layout.chartStyle) ? layout.chartStyle : null,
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
  candles: [],
  candlesConfirmed: false,
  confirmedThrough: null,
  settledHorizon: null,
  loading: true,
  error: null,
  feedStatus: 'connecting',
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
 * Bring stored layouts up to `CHART_LAYOUT_SCHEMA_VERSION`, returning true when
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

const createPaneCandleSnapshotIdentity = (
  symbol: string,
  timeframe: string,
): CandleSnapshotIdentity =>
  createCandleSnapshotIdentity({
    venue: getSymbolVenue(symbol),
    symbol,
    interval: timeframe,
  });

/**
 * The cached series a pane can paint with immediately, or `[]` when memory has none.
 *
 * Read synchronously so a symbol or timeframe switch can commit *with bars in it*.
 * The asynchronous `candleSnapshotCache.get` in the load effect cannot do that job:
 * React has committed and painted the emptied pane long before even an L1 hit
 * resolves, which is the 283 ms and 517 ms of blank plot in the 2026-09-01
 * recording.
 *
 * These rows are the settled prefix and carry no authority. The load effect still
 * fetches and still confirms, and `selectOpenBarClose` keeps this tail out of
 * the live price.
 */
const peekCachedPaneCandles = (symbol: string, timeframe: string): Candle[] => {
  try {
    return (
      candleSnapshotCache.peek(createPaneCandleSnapshotIdentity(symbol, timeframe))?.candles ?? []
    );
  } catch {
    // A venue with no snapshot identity simply starts the pane empty.
    return [];
  }
};

const paneCandleSeriesKey = (symbol: string, timeframe: string) =>
  `${getSymbolVenue(symbol)}\u0000${stripExchangePrefix(symbol).toUpperCase()}\u0000${timeframe}`;

/** The read one pane is currently making: its series, plus the refresh that asked for it. */
const paneCandleLoadSignature = (symbol: string, timeframe: string, refreshNonce: number) =>
  `${paneCandleSeriesKey(symbol, timeframe)}\u0000${refreshNonce}`;

/**
 * Identity of the series a settled horizon describes.
 *
 * `refreshNonce` is part of it because an explicit refresh re-bootstraps the
 * pane: until that lands, nothing about the new read is proven, so the old
 * horizon must not vouch for it.
 */
const paneSettledSeriesKey = (pane: {
  symbol: string;
  timeframe: string;
  refreshNonce: number;
}) => `${paneCandleSeriesKey(pane.symbol, pane.timeframe)}\u0000${pane.refreshNonce}`;

/** The newest bar of this pane proven closed, or `null` if none is. */
const getPaneSettledThrough = (pane: ChartPaneState): number | null =>
  settledHorizonThrough(pane.settledHorizon, paneSettledSeriesKey(pane));

const getLastClosedCandleTime = (
  candles: readonly Candle[],
  timeframe: string,
  now = Date.now(),
): number | null => {
  for (let index = candles.length - 1; index >= 0; index -= 1) {
    const candle = candles[index]!;
    if (getCandleCloseTime(candle.time, timeframe) <= now) return candle.time;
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

interface FibModelPoint {
  x: number;
  y: number;
}
interface FibModelLabel {
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  color: string;
}
interface FibModelLine {
  start: FibModelPoint;
  end: FibModelPoint;
  color: string;
  dashed?: boolean;
  muted?: boolean;
}
interface FibModelPolygon {
  points: FibModelPoint[];
  color: string;
}
interface FibModelArc {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  color: string;
}
interface FibModelBand {
  cx: number;
  cy: number;
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
  color: string;
}
interface FibModelPolyline {
  points: FibModelPoint[];
  color: string;
}
interface FibRenderModel {
  connectors: FibModelLine[];
  lines: FibModelLine[];
  polygons: FibModelPolygon[];
  arcs: FibModelArc[];
  bands: FibModelBand[];
  polylines: FibModelPolyline[];
  labels: FibModelLabel[];
}

const FIB_GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2;
const createEmptyFibModel = (): FibRenderModel => ({
  connectors: [],
  lines: [],
  polygons: [],
  arcs: [],
  bands: [],
  polylines: [],
  labels: [],
});
const buildFibLevelLabelText = (drawing: ChartDrawing, value: number, price: number | null) => {
  if (!drawing.fibShowLevelLabels) return null;

  // TradingView labels the trend-based extension in percents ("61.80% (53.52)") and every
  // other fib in bare coefficients.
  const asPercent = drawing.kind === 'fib-extension';
  const valueText = asPercent ? `${(value * 100).toFixed(2)}%` : formatFibLevelValue(value);
  if (price === null || !drawing.fibShowPriceLabels) return valueText;

  return asPercent ? `${valueText} (${formatPrice(price)})` : `${valueText}(${formatPrice(price)})`;
};
const getSortedEnabledFibLevels = (drawing: ChartDrawing) =>
  drawing.fibLevels.filter((level) => level.enabled).slice().sort((first, second) => first.value - second.value);
const getFibRenderModel = (
  drawing: ChartDrawing,
  points: FibModelPoint[],
  chartArea: ChartCanvasArea
): FibRenderModel => {
  const model = createEmptyFibModel();
  const first = points[0];
  const second = points[1];
  if (!first || !second) return model;

  const chartLeft = chartArea.left;
  const chartRight = chartArea.left + chartArea.width;
  const chartTop = chartArea.top;
  const chartBottom = chartArea.top + chartArea.height;
  const enabledLevels = getSortedEnabledFibLevels(drawing);
  const anchors = drawing.anchors;
  const firstPrice = anchors[0]?.price ?? 0;
  const secondPrice = anchors[1]?.price ?? 0;
  const extendLeft = drawing.extend === 'left' || drawing.extend === 'both';
  const extendRight = drawing.extend === 'right' || drawing.extend === 'both';
  const pushHorizontalLevelLabel = (
    text: string | null,
    xLeft: number,
    xRight: number,
    y: number,
    color: string,
    side: 'left' | 'right'
  ) => {
    if (!text) return;

    if (side === 'right') {
      // `extend: 'right'` pins xRight to the chart edge, so fold the label back inside there.
      if (chartRight - xRight < 84) {
        model.labels.push({ text, x: xRight - 6, y, align: 'right', baseline: 'middle', color });
      } else {
        model.labels.push({ text, x: xRight + 6, y, align: 'left', baseline: 'middle', color });
      }
      return;
    }

    if (xLeft - chartLeft < 84) {
      model.labels.push({ text, x: xLeft + 6, y: y - 4, align: 'left', baseline: 'bottom', color });
    } else {
      model.labels.push({ text, x: xLeft - 8, y, align: 'right', baseline: 'middle', color });
    }
  };
  const pushHorizontalLevels = (
    levelOrigin: FibModelPoint,
    priceOrigin: number,
    deltaY: number,
    deltaPrice: number,
    xLeftRaw: number,
    xRightRaw: number,
    labelSide: 'left' | 'right' = 'left'
  ) => {
    const xLeft = extendLeft ? chartLeft : Math.min(xLeftRaw, xRightRaw);
    const xRight = extendRight ? chartRight : Math.max(xLeftRaw, xRightRaw);
    const levelLines = enabledLevels.map((level) => ({
      level,
      y: levelOrigin.y + deltaY * level.value,
      price: priceOrigin + deltaPrice * level.value,
    }));

    levelLines.forEach((line) => {
      model.lines.push({
        start: { x: xLeft, y: line.y },
        end: { x: xRight, y: line.y },
        color: line.level.color,
      });
      pushHorizontalLevelLabel(
        buildFibLevelLabelText(drawing, line.level.value, line.price),
        xLeft,
        xRight,
        line.y,
        line.level.color,
        labelSide
      );
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < levelLines.length - 1; index += 1) {
        const current = levelLines[index]!;
        const next = levelLines[index + 1]!;
        model.polygons.push({
          points: [
            { x: xLeft, y: current.y },
            { x: xRight, y: current.y },
            { x: xRight, y: next.y },
            { x: xLeft, y: next.y },
          ],
          color: next.level.color,
        });
      }
    }
  };
  const pushVerticalLevels = (origin: FibModelPoint, unit: number) => {
    if (Math.abs(unit) < 0.01) return;

    enabledLevels.forEach((level) => {
      const x = origin.x + unit * level.value;
      if (x < chartLeft - 1 || x > chartRight + 1) return;

      model.lines.push({
        start: { x, y: chartTop },
        end: { x, y: chartBottom },
        color: level.color,
      });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: x + 4,
          y: chartBottom - 6,
          align: 'left',
          baseline: 'bottom',
          color: level.color,
        });
      }
    });
  };

  if (drawing.kind === 'fib-retracement') {
    const zeroPoint = drawing.fibReverse ? first : second;
    const onePoint = drawing.fibReverse ? second : first;
    const zeroPrice = drawing.fibReverse ? firstPrice : secondPrice;
    const onePrice = drawing.fibReverse ? secondPrice : firstPrice;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    pushHorizontalLevels(
      zeroPoint,
      zeroPrice,
      onePoint.y - zeroPoint.y,
      onePrice - zeroPrice,
      Math.min(first.x, second.x),
      Math.max(first.x, second.x)
    );
    return model;
  }

  if (drawing.kind === 'fib-extension') {
    // The 1 -> 2 leg previews on its own between the first and second click, the way it does
    // on TradingView, so this connector is pushed before the third anchor exists.
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });

    const third = points[2];
    const thirdPrice = anchors[2]?.price ?? 0;
    if (!third) return model;

    const moveStart = drawing.fibReverse ? second : first;
    const moveEnd = drawing.fibReverse ? first : second;
    const moveStartPrice = drawing.fibReverse ? secondPrice : firstPrice;
    const moveEndPrice = drawing.fibReverse ? firstPrice : secondPrice;

    model.connectors.push({ start: second, end: third, color: drawing.color, dashed: true, muted: true });
    // TradingView spans the levels from the second anchor to the third, leaving the first
    // outside the box, and prints the labels past the box's right edge.
    pushHorizontalLevels(
      third,
      thirdPrice,
      moveEnd.y - moveStart.y,
      moveEndPrice - moveStartPrice,
      second.x,
      third.x,
      'right'
    );
    return model;
  }

  if (drawing.kind === 'fib-channel') {
    const third = points[2];
    if (!third) return model;

    const offset = getProjectedChannelOffset(first, second, third);
    const levelEnds = enabledLevels.map((level) => {
      const startPoint = { x: first.x + offset.x * level.value, y: first.y + offset.y * level.value };
      const endPoint = { x: second.x + offset.x * level.value, y: second.y + offset.y * level.value };
      return { level, startPoint, endPoint };
    });

    levelEnds.forEach(({ level, startPoint, endPoint }) => {
      const renderStart = extendLeft ? getRayBoundaryPoint(endPoint, startPoint, chartArea) : startPoint;
      const renderEnd = extendRight ? getRayBoundaryPoint(startPoint, endPoint, chartArea) : endPoint;
      model.lines.push({ start: renderStart, end: renderEnd, color: level.color });
      if (drawing.fibShowLevelLabels) {
        const labelPoint = renderStart.x <= renderEnd.x ? renderStart : renderEnd;
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: Math.max(labelPoint.x - 8, chartLeft + 6),
          y: labelPoint.y,
          align: labelPoint.x - 8 <= chartLeft + 6 ? 'left' : 'right',
          baseline: 'middle',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < levelEnds.length - 1; index += 1) {
        const current = levelEnds[index]!;
        const next = levelEnds[index + 1]!;
        const currentStart = extendLeft ? getRayBoundaryPoint(current.endPoint, current.startPoint, chartArea) : current.startPoint;
        const currentEnd = extendRight ? getRayBoundaryPoint(current.startPoint, current.endPoint, chartArea) : current.endPoint;
        const nextStart = extendLeft ? getRayBoundaryPoint(next.endPoint, next.startPoint, chartArea) : next.startPoint;
        const nextEnd = extendRight ? getRayBoundaryPoint(next.startPoint, next.endPoint, chartArea) : next.endPoint;
        model.polygons.push({
          points: [currentStart, currentEnd, nextEnd, nextStart],
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-time-zone') {
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    pushVerticalLevels(first, second.x - first.x);
    return model;
  }

  if (drawing.kind === 'fib-trend-time') {
    const third = points[2];
    if (!third) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    model.connectors.push({ start: second, end: third, color: drawing.color, dashed: true, muted: true });
    pushVerticalLevels(third, second.x - first.x);
    return model;
  }

  if (drawing.kind === 'fib-speed-fan') {
    const spanX = second.x - first.x;
    const spanY = second.y - first.y;
    if (Math.abs(spanX) < 0.01 || Math.abs(spanY) < 0.01) {
      model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
      return model;
    }

    const gridColor = FIB_DEFAULT_TREND_COLOR;
    const yMin = Math.min(first.y, second.y);
    const yMax = Math.max(first.y, second.y);
    const xMin = Math.min(first.x, second.x);
    const xMax = Math.max(first.x, second.x);
    enabledLevels.forEach((level) => {
      const x = first.x + spanX * level.value;
      const y = first.y + spanY * level.value;
      model.lines.push({ start: { x, y: yMin }, end: { x, y: yMax }, color: gridColor, muted: true });
      model.lines.push({ start: { x: xMin, y }, end: { x: xMax, y }, color: gridColor, muted: true });
    });

    const priceFanTargets = enabledLevels.map((level) => ({
      level,
      point: { x: second.x, y: first.y + spanY * level.value },
    }));
    priceFanTargets.forEach(({ level, point }) => {
      model.lines.push({ start: first, end: point, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: point.x + (spanX >= 0 ? 6 : -6),
          y: point.y,
          align: spanX >= 0 ? 'left' : 'right',
          baseline: 'middle',
          color: level.color,
        });
      }
    });
    enabledLevels.forEach((level) => {
      const point = { x: first.x + spanX * level.value, y: second.y };
      model.lines.push({ start: first, end: point, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: point.x,
          y: point.y + (spanY >= 0 ? 6 : -6),
          align: 'center',
          baseline: spanY >= 0 ? 'top' : 'bottom',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < priceFanTargets.length - 1; index += 1) {
        const current = priceFanTargets[index]!;
        const next = priceFanTargets[index + 1]!;
        model.polygons.push({
          points: [first, current.point, next.point],
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-circles') {
    const cx = (first.x + second.x) / 2;
    const cy = (first.y + second.y) / 2;
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y) / 2;
    if (baseRadius < 0.5) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    const radii = enabledLevels.map((level) => ({ level, radius: baseRadius * level.value }));
    radii.forEach(({ level, radius }) => {
      if (radius <= 0) return;

      model.arcs.push({ cx, cy, radius, startAngle: 0, endAngle: Math.PI * 2, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: cx,
          y: cy + radius + 4,
          align: 'center',
          baseline: 'top',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx,
          cy,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle: 0,
          endAngle: Math.PI * 2,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-spiral') {
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y);
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    if (baseRadius < 2) return model;

    const baseAngle = Math.atan2(second.y - first.y, second.x - first.x);
    const rotationDirection = drawing.fibReverse ? -1 : 1;
    const maxRadius = Math.hypot(chartArea.width, chartArea.height) * 1.2;
    const spiralPoints: FibModelPoint[] = [];
    for (let theta = -6 * Math.PI; theta <= 4 * Math.PI; theta += 0.06) {
      const radius = baseRadius * FIB_GOLDEN_RATIO ** (theta / (Math.PI / 2));
      if (radius > maxRadius) break;

      spiralPoints.push({
        x: first.x + Math.cos(baseAngle + rotationDirection * theta) * radius,
        y: first.y + Math.sin(baseAngle + rotationDirection * theta) * radius,
      });
    }
    model.polylines.push({ points: spiralPoints, color: drawing.color });
    return model;
  }

  if (drawing.kind === 'fib-arcs') {
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y);
    if (baseRadius < 0.5) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    const faceAngle = Math.atan2(first.y - second.y, first.x - second.x);
    const startAngle = faceAngle - Math.PI / 2;
    const endAngle = faceAngle + Math.PI / 2;
    const radii = enabledLevels.map((level) => ({ level, radius: baseRadius * level.value }));
    radii.forEach(({ level, radius }) => {
      if (radius <= 0) return;

      model.arcs.push({ cx: second.x, cy: second.y, radius, startAngle, endAngle, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: second.x + Math.cos(faceAngle) * radius,
          y: second.y + Math.sin(faceAngle) * radius - 4,
          align: 'center',
          baseline: 'bottom',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx: second.x,
          cy: second.y,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle,
          endAngle,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-wedge') {
    const third = points[2];
    if (!third) return model;

    const radius = Math.hypot(second.x - first.x, second.y - first.y);
    if (radius < 0.5) return model;

    const firstRayAngle = Math.atan2(second.y - first.y, second.x - first.x);
    const secondRayAngleRaw = Math.atan2(third.y - first.y, third.x - first.x);
    let sweep = secondRayAngleRaw - firstRayAngle;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    const startAngle = sweep >= 0 ? firstRayAngle : firstRayAngle + sweep;
    const endAngle = sweep >= 0 ? firstRayAngle + sweep : firstRayAngle;

    model.lines.push({ start: first, end: second, color: drawing.color });
    model.lines.push({
      start: first,
      end: { x: first.x + Math.cos(secondRayAngleRaw) * radius, y: first.y + Math.sin(secondRayAngleRaw) * radius },
      color: drawing.color,
    });

    const radii = enabledLevels.map((level) => ({ level, radius: radius * level.value }));
    radii.forEach((entry) => {
      if (entry.radius <= 0) return;

      model.arcs.push({
        cx: first.x,
        cy: first.y,
        radius: entry.radius,
        startAngle,
        endAngle,
        color: entry.level.color,
      });
      if (drawing.fibShowLevelLabels) {
        const labelDistance = entry.radius + 8;
        model.labels.push({
          text: formatFibLevelValue(entry.level.value),
          x: first.x + Math.cos(secondRayAngleRaw) * labelDistance,
          y: first.y + Math.sin(secondRayAngleRaw) * labelDistance,
          align: 'center',
          baseline: 'middle',
          color: entry.level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx: first.x,
          cy: first.y,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle,
          endAngle,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  return model;
};
const isAngleWithinFibArc = (angle: number, startAngle: number, endAngle: number) => {
  const sweep = endAngle - startAngle;
  if (sweep >= Math.PI * 2 - 0.0001) return true;

  const normalized = ((angle - startAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  return normalized <= sweep;
};
const hitTestFibRenderModel = (model: FibRenderModel, x: number, y: number, tolerance: number) => {
  if (
    [...model.lines, ...model.connectors].some(
      (line) => getDistanceToSegment(x, y, line.start, line.end) <= tolerance
    )
  ) {
    return true;
  }

  if (
    model.arcs.some((arc) => {
      const distance = Math.hypot(x - arc.cx, y - arc.cy);
      if (Math.abs(distance - arc.radius) > tolerance) return false;

      return isAngleWithinFibArc(Math.atan2(y - arc.cy, x - arc.cx), arc.startAngle, arc.endAngle);
    })
  ) {
    return true;
  }

  return model.polylines.some((polyline) => {
    for (let index = 0; index < polyline.points.length - 1; index += 1) {
      if (getDistanceToSegment(x, y, polyline.points[index]!, polyline.points[index + 1]!) <= tolerance) {
        return true;
      }
    }
    return false;
  });
};

interface PatternModelPolyline extends FibModelPolyline {
  muted?: boolean;
}
interface PatternRenderModel {
  lines: FibModelLine[];
  polygons: FibModelPolygon[];
  arcs: FibModelArc[];
  polylines: PatternModelPolyline[];
  labels: FibModelLabel[];
}

const PATTERN_CYCLE_REPEAT_LIMIT = 400;
const formatPatternRatio = (numerator: number, denominator: number): string | null => {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (Math.abs(denominator) < 1e-9) return null;

  const ratio = Math.abs(numerator) / Math.abs(denominator);
  if (!Number.isFinite(ratio)) return null;

  return String(Math.round(ratio * 1000) / 1000);
};
const getPatternRenderModel = (
  drawing: ChartDrawing,
  points: FibModelPoint[],
  chartArea: ChartCanvasArea
): PatternRenderModel => {
  const model: PatternRenderModel = { lines: [], polygons: [], arcs: [], polylines: [], labels: [] };
  const color = drawing.color;
  const anchors = drawing.anchors;
  const chartLeft = chartArea.left;
  const chartRight = chartArea.left + chartArea.width;
  const chartTop = chartArea.top;
  const chartBottom = chartArea.top + chartArea.height;
  const first = points[0];
  const second = points[1];
  if (!first) return model;

  const pushPointLabel = (index: number, text: string | null | undefined) => {
    const point = points[index];
    if (!point || !text) return;

    const previous = points[index - 1];
    const next = points[index + 1];
    const neighborYs = [previous?.y, next?.y].filter((value): value is number => Number.isFinite(value));
    const above =
      neighborYs.length > 0
        ? neighborYs.reduce((sum, value) => sum + value, 0) / neighborYs.length >= point.y
        : true;
    model.labels.push({
      text,
      x: point.x,
      y: above ? point.y - 9 : point.y + 9,
      align: 'center',
      baseline: above ? 'bottom' : 'top',
      color,
    });
  };
  const pushPointLabels = () => {
    const labels = PATTERN_POINT_LABELS[drawing.kind];
    if (!labels) return;

    labels.forEach((text, index) => pushPointLabel(index, text));
  };
  const pushZigzag = (zigzagPoints: FibModelPoint[], muted = false) => {
    if (zigzagPoints.length < 2) return;

    model.polylines.push({ points: zigzagPoints, color, muted });
  };
  const pushRatioLabel = (
    start: FibModelPoint,
    end: FibModelPoint,
    numerator: number | null,
    denominator: number | null
  ) => {
    if (numerator === null || denominator === null) return;

    const text = formatPatternRatio(numerator, denominator);
    if (!text) return;

    model.labels.push({
      text,
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2 - 5,
      align: 'center',
      baseline: 'bottom',
      color,
    });
  };
  const priceDelta = (firstIndex: number, secondIndex: number): number | null => {
    const firstAnchor = anchors[firstIndex];
    const secondAnchor = anchors[secondIndex];
    if (!firstAnchor || !secondAnchor) return null;

    return secondAnchor.price - firstAnchor.price;
  };

  switch (drawing.kind) {
    case 'xabcd-pattern':
    case 'cypher-pattern': {
      pushZigzag(points.slice(0, 5));
      const [pointX, pointA, pointB, pointC, pointD] = points;
      if (pointX && pointA && pointB) {
        model.lines.push({ start: pointX, end: pointB, color, dashed: true });
        model.polygons.push({ points: [pointX, pointA, pointB], color });
        pushRatioLabel(pointX, pointB, priceDelta(1, 2), priceDelta(0, 1));
      }
      if (pointB && pointC && pointD) {
        model.lines.push({ start: pointB, end: pointD, color, dashed: true });
        model.polygons.push({ points: [pointB, pointC, pointD], color });
        pushRatioLabel(pointB, pointD, priceDelta(3, 4), priceDelta(2, 3));
      }
      pushPointLabels();
      break;
    }
    case 'abcd-pattern': {
      const [pointA, pointB, pointC, pointD] = points;
      if (pointA && pointB) model.lines.push({ start: pointA, end: pointB, color });
      if (pointB && pointC) {
        model.lines.push({ start: pointB, end: pointC, color, dashed: true });
        pushRatioLabel(pointB, pointC, priceDelta(1, 2), priceDelta(0, 1));
      }
      if (pointC && pointD) model.lines.push({ start: pointC, end: pointD, color });
      pushPointLabels();
      break;
    }
    case 'triangle-pattern': {
      const [pointA, pointB, pointC, pointD] = points;
      if (pointA && pointB && pointC && pointD) {
        const minX = Math.min(pointA.x, pointB.x, pointC.x, pointD.x);
        const maxX = Math.max(pointA.x, pointB.x, pointC.x, pointD.x);
        const lineYAt = (start: FibModelPoint, end: FibModelPoint, x: number) => {
          const run = end.x - start.x;
          if (Math.abs(run) < 0.01) return start.y;

          return start.y + ((end.y - start.y) / run) * (x - start.x);
        };
        const upperStart = { x: minX, y: lineYAt(pointA, pointC, minX) };
        const upperEnd = { x: maxX, y: lineYAt(pointA, pointC, maxX) };
        const lowerStart = { x: minX, y: lineYAt(pointB, pointD, minX) };
        const lowerEnd = { x: maxX, y: lineYAt(pointB, pointD, maxX) };
        model.polygons.push({ points: [upperStart, upperEnd, lowerEnd, lowerStart], color });
        model.lines.push({ start: upperStart, end: upperEnd, color });
        model.lines.push({ start: lowerStart, end: lowerEnd, color });
        pushZigzag(points.slice(0, 4), true);
      } else {
        pushZigzag(points.slice(0, 4));
      }
      pushPointLabels();
      break;
    }
    case 'three-drives-pattern': {
      pushZigzag(points.slice(0, 7));
      pushPointLabels();
      break;
    }
    case 'head-and-shoulders': {
      pushZigzag(points.slice(0, 7));
      const leftTrough = points[2];
      const rightTrough = points[4];
      if (leftTrough && rightTrough) {
        const minX = Math.min(...points.map((point) => point.x));
        const maxX = Math.max(...points.map((point) => point.x));
        const run = rightTrough.x - leftTrough.x;
        const slope = Math.abs(run) < 0.01 ? 0 : (rightTrough.y - leftTrough.y) / run;
        const neckYAt = (x: number) => leftTrough.y + slope * (x - leftTrough.x);
        model.lines.push({
          start: { x: minX, y: neckYAt(minX) },
          end: { x: maxX, y: neckYAt(maxX) },
          color,
          dashed: true,
        });
        if (points.length >= 7) {
          model.polygons.push({ points: points.slice(0, 7), color });
        }
      }
      pushPointLabels();
      break;
    }
    case 'elliott-impulse-wave':
    case 'elliott-correction-wave':
    case 'elliott-triangle-wave':
    case 'elliott-double-combo-wave':
    case 'elliott-triple-combo-wave': {
      pushZigzag(points.slice(0, getRequiredDrawingAnchorCount(drawing.kind)));
      pushPointLabels();
      break;
    }
    case 'cyclic-lines': {
      if (!second) {
        model.lines.push({ start: { x: first.x, y: chartTop }, end: { x: first.x, y: chartBottom }, color });
        break;
      }

      const interval = second.x - first.x;
      if (Math.abs(interval) < 2) {
        model.lines.push({ start: { x: first.x, y: chartTop }, end: { x: first.x, y: chartBottom }, color });
        break;
      }

      const step = Math.abs(interval);
      const startX = Math.min(first.x, second.x);
      for (let index = 0; index < PATTERN_CYCLE_REPEAT_LIMIT; index += 1) {
        const x = startX + step * index;
        if (x > chartRight) break;
        if (x < chartLeft) continue;

        model.lines.push({ start: { x, y: chartTop }, end: { x, y: chartBottom }, color });
      }
      break;
    }
    case 'time-cycles': {
      if (!second) break;

      const width = Math.abs(second.x - first.x);
      if (width < 4) break;

      const baselineY = first.y;
      const startX = Math.min(first.x, second.x);
      for (let index = 0; index < PATTERN_CYCLE_REPEAT_LIMIT; index += 1) {
        const segmentLeft = startX + width * index;
        if (segmentLeft > chartRight) break;
        if (segmentLeft + width < chartLeft) continue;

        model.arcs.push({
          cx: segmentLeft + width / 2,
          cy: baselineY,
          radius: width / 2,
          startAngle: Math.PI,
          endAngle: Math.PI * 2,
          color,
        });
      }
      break;
    }
    case 'sine-line': {
      if (!second) break;

      const halfPeriod = second.x - first.x;
      if (Math.abs(halfPeriod) < 2) break;

      const midY = (first.y + second.y) / 2;
      const amplitude = (first.y - second.y) / 2;
      const sampleStep = 3;
      const wavePoints: FibModelPoint[] = [];
      for (let x = chartLeft; x <= chartRight; x += sampleStep) {
        wavePoints.push({ x, y: midY + amplitude * Math.cos((Math.PI * (x - first.x)) / halfPeriod) });
      }
      model.polylines.push({ points: wavePoints, color });
      break;
    }
    default:
      break;
  }

  return model;
};
const hitTestPatternRenderModel = (model: PatternRenderModel, x: number, y: number, tolerance: number) => {
  if (model.lines.some((line) => getDistanceToSegment(x, y, line.start, line.end) <= tolerance)) {
    return true;
  }

  if (
    model.arcs.some((arc) => {
      const distance = Math.hypot(x - arc.cx, y - arc.cy);
      if (Math.abs(distance - arc.radius) > tolerance) return false;

      return isAngleWithinFibArc(Math.atan2(y - arc.cy, x - arc.cx), arc.startAngle, arc.endAngle);
    })
  ) {
    return true;
  }

  return model.polylines.some((polyline) => {
    for (let index = 0; index < polyline.points.length - 1; index += 1) {
      if (getDistanceToSegment(x, y, polyline.points[index]!, polyline.points[index + 1]!) <= tolerance) {
        return true;
      }
    }
    return false;
  });
};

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

// Closed sessions never become slots on the logical-index axis, so a bar advances far more
// wall clock than its nominal interval: a US equity 1D bar really steps ~34.8h and a 4H bar
// ~17.2h, not 24h/4h. Extrapolating past either end of the loaded range at the nominal rate
// stretches the projection by a different factor on every timeframe (x1.45 on 1D against
// x4.29 on 4H), which drags a drawing's future anchor off the levels it was drawn on. Measure
// the rate off the bars instead; a continuous market returns exactly intervalMs, so crypto is
// unaffected. Sampled over a trailing window so an old halt or listing change cannot skew the
// current rate. Inside the loaded range both helpers interpolate real bar times and need none
// of this.
const EFFECTIVE_BAR_SPACING_SAMPLE = 200;
const getEffectiveBarSpacingMs = (candles: Candle[], intervalMs: number) => {
  const sampleCount = Math.min(candles.length - 1, EFFECTIVE_BAR_SPACING_SAMPLE);
  if (sampleCount <= 0) return intervalMs;

  const span = candles[candles.length - 1]!.time - candles[candles.length - 1 - sampleCount]!.time;
  return span > 0 ? span / sampleCount : intervalMs;
};
const getTimeAtVirtualIndex = (index: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0) return 0;

  // Must match getLogicalIndexAtTime's spacing exactly: drags and duplicates round-trip
  // index -> time -> index through attachAnchorTime, so the two have to stay inverses.
  const spacingMs = getEffectiveBarSpacingMs(candles, intervalMs);

  if (index < 0) {
    return candles[0].time + index * spacingMs;
  }

  const wholeIndex = Math.floor(index);
  const fraction = index - wholeIndex;

  if (wholeIndex < candles.length) {
    const currentTime = candles[wholeIndex].time;
    // On the last bar there is no next one, so this is the boundary into the future region —
    // it has to use the same spacing as the branch below or the two disagree across index+1.
    const nextTime = candles[wholeIndex + 1]?.time ?? currentTime + spacingMs;

    return currentTime + (nextTime - currentTime) * fraction;
  }

  return candles[candles.length - 1].time + (index - candles.length + 1) * spacingMs;
};
const getLogicalIndexAtTime = (timestamp: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0 || !Number.isFinite(timestamp)) return 0;

  const firstCandle = candles[0]!;
  const lastIndex = candles.length - 1;
  const lastCandle = candles[lastIndex]!;
  const spacingMs = getEffectiveBarSpacingMs(candles, intervalMs);

  if (timestamp <= firstCandle.time) {
    return (timestamp - firstCandle.time) / Math.max(1, spacingMs);
  }

  if (timestamp >= lastCandle.time) {
    return lastIndex + (timestamp - lastCandle.time) / Math.max(1, spacingMs);
  }

  let low = 0;
  let high = lastIndex;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const midTime = candles[mid]!.time;
    if (midTime === timestamp) return mid;
    if (midTime < timestamp) low = mid + 1;
    else high = mid - 1;
  }

  const beforeIndex = Math.max(0, high);
  const afterIndex = Math.min(lastIndex, low);
  const before = candles[beforeIndex]!;
  const after = candles[afterIndex]!;
  const span = Math.max(1, after.time - before.time);

  return beforeIndex + (timestamp - before.time) / span;
};
const getDrawingAnchorTime = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? anchor.time!
    : getTimeAtVirtualIndex(anchor.logicalIndex, candles, intervalMs);
const getDrawingAnchorLogicalIndex = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? getLogicalIndexAtTime(anchor.time!, candles, intervalMs)
    : anchor.logicalIndex;

const getTimelineBucket = (timestamp: number, step: TimeStep) => {
  const date = new Date(timestamp);

  if (step.unit === 'month') {
    const monthIndex = date.getUTCFullYear() * 12 + date.getUTCMonth();
    return Math.floor(monthIndex / step.step);
  }
  if (step.unit === 'year') {
    return Math.floor(date.getUTCFullYear() / step.step);
  }

  return Math.floor(timestamp / step.durationMs);
};

const formatTimelineLabel = (timestamp: number, step: TimeStep) => {
  const date = new Date(timestamp);

  if (step.unit === 'year') {
    return date.toLocaleDateString(undefined, { year: 'numeric' });
  }
  if (step.unit === 'month') {
    if (date.getUTCMonth() === 0) {
      return date.toLocaleDateString(undefined, { year: 'numeric' });
    }
    return date.toLocaleDateString(undefined, { month: 'short' });
  }
  if (step.unit === 'week' || step.unit === 'day') {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  if (date.getUTCHours() === 0 && date.getUTCMinutes() === 0) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};

const getTimelineLabelEmphasis = (timestamp: number, step: TimeStep): 'none' | 'month' | 'year' => {
  const date = new Date(timestamp);

  if (step.unit === 'year' || (step.unit === 'month' && date.getUTCMonth() === 0)) {
    return 'year';
  }

  const showsCalendarDate =
    step.unit === 'week' || step.unit === 'day' || (date.getUTCHours() === 0 && date.getUTCMinutes() === 0);

  return showsCalendarDate && date.getUTCDate() === 1 ? 'month' : 'none';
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
  compact: boolean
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
    const bucket = getTimelineBucket(time, step);
    const x = ((index - viewRange.startIndex) / viewRange.candlesPerView) * chartWidth;

    if (bucket !== lastBucket && x - lastX >= minLabelSpacing) {
      const date = new Date(time);
      ticks.push({
        index,
        time,
        label: formatTimelineLabel(time, step),
        major: date.getUTCHours() === 0 && date.getUTCMinutes() === 0,
        emphasis: getTimelineLabelEmphasis(time, step),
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
const isIndicatorAssignedToPane = (indicator: ActiveIndicator, paneIndex: number) =>
  typeof indicator.paneIndex === 'number'
    ? indicator.paneIndex === paneIndex
    : !indicator.excludedPaneIndexes?.includes(paneIndex);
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
// The account sync merges against localStorage read fresh rather than against
// `savedChartLayouts` state: the mount hydrator and the sync effect race, and the hydrator
// is the one holding the user's real layouts.
const readStoredChartLayouts = (): SavedChartLayout[] => {
  try {
    const raw = window.localStorage.getItem(CHART_LAYOUT_STORAGE_KEY);
    if (!raw) return [];

    const parsed = JSON.parse(raw) as unknown;

    return Array.isArray(parsed)
      ? parsed
          .filter((layout): layout is SavedChartLayout => isChartLayoutSnapshot(layout))
          .map(copySavedChartLayoutWithMigrations)
      : [];
  } catch {
    return [];
  }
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
    indicators: createDefaultActiveIndicators(),
    panes: [createSavedPaneSnapshot(pane)],
  };
};
const projectSavedChartLayoutForGuest = (layout: SavedChartLayout): SavedChartLayout => ({
  ...layout,
  indicators: createGuestActiveIndicators(),
  panes: layout.panes.map((pane) => ({ ...pane, timeframe: GUEST_TIMEFRAME })),
});

const getIndicatorLegendName = (indicator: ActiveIndicator, symbol: string) => {
  if (indicator.proScript) return indicator.proScript.title;

  const definition = getIndicatorDefinition(indicator.definitionId);

  if (definition.formula === 'volume') return `Vol · ${formatSymbol(symbol).split('/')[0]}`;
  if (definition.formula === 'vwap') return 'VWAP Session';

  const suffix = getIndicatorLegendSuffix(definition, indicator.settings);
  return suffix ? `${definition.shortName} ${suffix}` : definition.shortName;
};

// Title and inputs (parameter suffix) as separate pieces so the legend can
// toggle them independently like TradingView's "Indicator titles"/"Indicator inputs".
const getIndicatorLegendParts = (indicator: ActiveIndicator, symbol: string) => {
  if (indicator.proScript) return { title: indicator.proScript.title, inputs: '' };

  const definition = getIndicatorDefinition(indicator.definitionId);

  if (definition.formula === 'volume') return { title: `Vol · ${formatSymbol(symbol).split('/')[0]}`, inputs: '' };
  if (definition.formula === 'vwap') return { title: 'VWAP Session', inputs: '' };

  return { title: definition.shortName, inputs: getIndicatorLegendSuffix(definition, indicator.settings) };
};

const getIndicatorLegendValues = ({
  indicator,
  definition,
  computed,
  legendIndex,
  legendCandle,
  defaultColor,
  positiveColor,
  negativeColor,
}: {
  indicator: ActiveIndicator;
  definition: IndicatorDefinition;
  computed: IndicatorComputedSeries | undefined;
  legendIndex: number;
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

  const values: IndicatorLegendValue[] =
    computed?.lines
      .filter((line) => !line.hidden)
      .map((line) => ({
        label: line.label,
        color: line.color,
        value: legendIndex >= 0 ? line.values[legendIndex] : null,
      })) ?? [];
  const histogramValue = legendIndex >= 0 ? computed?.histogram?.[legendIndex] : null;

  if (computed?.histogram) {
    values.push({
      label: 'Histogram',
      color:
        histogramValue !== null && histogramValue !== undefined && histogramValue < 0
          ? computed.histogramNegative ?? negativeColor
          : computed.histogramPositive ?? positiveColor,
      value: histogramValue,
    });
  }

  return values;
};

// ===== TradingView right widget bar (watchlist / alerts / object tree / data window) =====

const WIDGETBAR_QUOTE_POLL_MS = 5000;
const WATCHLIST_DEFAULT_SYMBOLS = SYMBOL_SEARCH_OPTIONS.map((option) => option.symbol);
const WATCHLIST_LISTS_STORAGE_KEY = 'procharting:watchlist-lists:v1';
const ACTIVE_WATCHLIST_STORAGE_KEY = 'procharting:watchlist-active:v1';
// The catalog row (name, exchange, logo) behind every symbol added from search. Remote
// search results only ever live in memory, so without this a reload turns an added
// stock back into a bare ticker. See `watchlist-symbols.ts`.
const WATCHLIST_SYMBOL_META_STORAGE_KEY = 'procharting:watchlist-symbol-meta:v1';
const DEFAULT_WATCHLIST_ID = 'default';
const MAX_WATCHLIST_LISTS = 20;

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

const sanitizeWatchlistLists = (raw: unknown): WatchlistList[] => {
  if (!Array.isArray(raw)) return [];

  const sanitized: WatchlistList[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<WatchlistList>;
    if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') continue;

    const rawSections = Array.isArray(candidate.sections) ? candidate.sections : [];
    const sections: WatchlistSection[] = [];
    for (const rawSection of rawSections) {
      if (!rawSection || typeof rawSection !== 'object') continue;
      const sectionCandidate = rawSection as Partial<WatchlistSection>;
      if (typeof sectionCandidate.id !== 'string' || typeof sectionCandidate.name !== 'string') continue;
      sections.push({
        id: sectionCandidate.id,
        name: sectionCandidate.name,
        collapsed: sectionCandidate.collapsed === true,
        symbols: Array.isArray(sectionCandidate.symbols)
          ? sectionCandidate.symbols.filter((symbol): symbol is string => typeof symbol === 'string')
          : [],
      });
    }

    sanitized.push({
      id: candidate.id,
      name: candidate.name,
      shared: candidate.shared === true,
      createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now(),
      sections,
    });
  }

  return sanitized.slice(0, MAX_WATCHLIST_LISTS);
};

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
  const chartDirtyRef = useRef(true);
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
  const stockEventSourceRef = useRef<EventSource | null>(null);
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
  /**
   * Whether an arriving live bar should scroll the view to keep the newest candle in
   * frame. During replay the view is pinned to the replay cursor instead, so a bar
   * closing in the real market must not drag the chart forward under the trader.
   */
  const shouldFollowLatestCandle = (viewRange: ViewRange, candleCount: number) =>
    !replayActiveRef.current && isLatestCandleVisible(viewRange, candleCount);
  const historyBackfillRef = useRef<Map<string, { loading: boolean; exhausted: boolean }>>(new Map());
  const paneCandleLoadsRef = useRef<Map<number, PaneCandleLoad>>(new Map());
  const paneCandleLoadGenerationRef = useRef(0);
  /**
   * Per pane, the load signature `openPaneSeries` seeded from the snapshot tier.
   *
   * The load effect reads it to start that load as already-displaying, exactly as
   * if its own asynchronous cache read had won the race — so the network response
   * carries the viewport over instead of resetting it. Keyed by signature rather
   * than a bare flag so a later refresh of the same series is not mistaken for it.
   */
  const seededPaneSeriesRef = useRef<Map<number, string>>(new Map());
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
  const drawingDragRef = useRef<DrawingDragState>(createDrawingDragState());
  const freehandDrawingRef = useRef<FreehandDrawingState | null>(null);
  const measureDrawingDragRef = useRef<MeasureDrawingDragState | null>(null);
  const drawingToolbarDragRef = useRef<DrawingToolbarDragState | null>(null);
  const paneDoubleClickSuppressRef = useRef(Number.NEGATIVE_INFINITY);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  // Latest geometry of each separate indicator sub-pane, written every painted frame.
  // Keyed by [paneIndex][indicatorId]; drawings on indicator panes convert between
  // pointer pixels and indicator values through these bounds.
  const indicatorPaneBoundsRefs = useRef<
    Array<Record<string, { chartArea: ChartCanvasArea; minValue: number; maxValue: number }>>
  >([]);
  /** Mirrors activeIndicators so setAndPersistActiveIndicators can resolve updaters. */
  const activeIndicatorsRef = useRef<ActiveIndicator[]>([]);
  const selectedDrawingIdRef = useRef<string | null>(null);
  const pendingDrawingRef = useRef<PendingDrawing | null>(null);
  const drawingTextEditorRef = useRef<DrawingTextEditorState | null>(null);
  const drawingTextEditorInputRef = useRef<HTMLTextAreaElement | null>(null);
  const activePaneIndexRef = useRef(0);
  const indicatorSeriesCacheRef = useRef<PaneIndicatorSeriesCache[]>([]);
  const paneHoverStatesRef = useRef<PaneHoverState[]>([createPaneHoverState()]);
  const legendRenderFrameRef = useRef<number | undefined>(undefined);
  const authSessionRef = useRef<Session | null>(null);
  const pendingAuthTrackingEventRef = useRef<UserTrackingEventType | null>(null);
  const trackedAuthEventsRef = useRef<Set<string>>(new Set());
  const drawingsStorageLoadedRef = useRef(false);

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
   */
  const setChartPanes: typeof setChartPanesState = (update) => {
    setChartPanesState((current) => {
      const next = typeof update === 'function' ? update(current) : update;
      if (next === current) return current;

      let changed = false;
      const reconciled = next.map((pane) => {
        const settledHorizon = reconcileSettledHorizon(
          pane.settledHorizon,
          paneSettledSeriesKey(pane),
          pane.confirmedThrough,
          pane.candles,
        );
        if (settledHorizon === pane.settledHorizon) return pane;
        changed = true;
        return { ...pane, settledHorizon };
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

  // The single seam between live state and everything that draws. Truncating from the
  // right preserves index space, so view ranges, drawing anchors and indicator series all
  // stay valid — no consumer below this line needs to know replay exists.
  const displayPanes = useMemo(() => {
    // While a start point is being picked the whole series is shown again — the reference
    // veils the future rather than hiding it, so any bar stays pickable.
    if (!replay || replay.cursorTime === null || replay.picking) return chartPanes;

    return chartPanes.map((pane) => {
      const subBarKey = replay.updateInterval
        ? getReplaySubBarKey(pane.symbol, pane.timeframe, replay.updateInterval, replay.cursorTime!)
        : null;
      const candles = getReplayCandles(
        pane.candles,
        replay,
        subBarKey ? replaySubBars[subBarKey] : undefined
      );

      return candles === pane.candles ? pane : { ...pane, candles };
    });
  }, [chartPanes, replay, replaySubBars]);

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
  // TradingView right widget bar (watchlist / alerts / object tree + data window).
  const widgetbarPage = useChartWorkspaceStore((state) => state.widgetbarPage);
  const storeSetWidgetbarPage = useChartWorkspaceStore((state) => state.setWidgetbarPage);
  const widgetbarPageRef = useRef(widgetbarPage);
  widgetbarPageRef.current = widgetbarPage;
  const [mobileWidgetDrawerOpen, setMobileWidgetDrawerOpen] = useState(false);
  const mobileMoreActionsButtonRef = useRef<HTMLButtonElement>(null);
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
  // Multiple named/sectioned watchlists behind the "Watchlist ⌄" dropdown menu.
  const [watchlistLists, setWatchlistLists] = useState<WatchlistList[]>(() => [createDefaultWatchlistList()]);
  const [activeWatchlistId, setActiveWatchlistId] = useState<string>(DEFAULT_WATCHLIST_ID);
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
  const activeWatchlistList = watchlistLists.find((list) => list.id === activeWatchlistId) ?? watchlistLists[0];

  // Stock rows: unlike the crypto poll above (which only ever refreshes a hardcoded
  // default symbol list), there's no fixed default list for stocks, so this recomputes
  // which stock symbols are actually present in the active watchlist on every change.

  // The extended print is opt-in on the wire too: with the columns off the poll never
  // asks for it, so nobody pays for an intraday request they are not going to see.
  const watchlistExtendedHours = watchlistDisplaySettings.columns.extendedChangePercent;

  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;

    const yahooSymbols = Array.from(
      new Set(
        activeWatchlistList.sections
          .flatMap((section) => section.symbols)
          .filter((symbol) => isYahooFinanceVenue(getSymbolVenue(symbol)))
      )
    );
    if (yahooSymbols.length === 0) {
      // Nothing to wait for, so no row may sit on a skeleton.
      setWatchlistStockQuotesSettled(true);
      return;
    }

    let cancelled = false;
    const loadStockQuotes = async () => {
      try {
        const symbolByTicker = new Map(yahooSymbols.map((symbol) => [stripExchangePrefix(symbol), symbol]));
        const tickers = Array.from(symbolByTicker.keys()).join(',');
        const response = await fetch(
          `${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${tickers}${watchlistExtendedHours ? '&extended=1' : ''}`
        );
        if (!response.ok) return;
        const data = await response.json();
        if (cancelled || !Array.isArray(data?.tickers)) return;

        setWatchlistQuotes((current) => {
          const next = { ...current };
          for (const ticker of data.tickers) {
            const symbol = symbolByTicker.get(ticker.symbol);
            if (!symbol) continue;
            next[symbol] = {
              last: ticker.lastPrice,
              change: ticker.priceChange,
              changePercent: ticker.priceChangePercent,
              high: ticker.highPrice,
              low: ticker.lowPrice,
              volume: ticker.volume,
              quoteVolume: ticker.quoteVolume,
              session: ticker.session,
              extendedChangePercent: ticker.extendedChangePercent,
            };
          }
          return next;
        });
      } catch {
        // Keep the previous quotes on transient network errors.
      } finally {
        // Settled means answered, not answered well: a failed poll must still retire
        // the skeletons, or a dead venue shimmers forever.
        if (!cancelled) setWatchlistStockQuotesSettled(true);
      }
    };

    loadStockQuotes();
    const stopPolling = startVisibilityAwareInterval(loadStockQuotes, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
    // Turning the switch on refetches immediately rather than waiting out a poll tick.
  }, [widgetbarPage, activeWatchlistList, watchlistExtendedHours]);

  const persistWatchlistLists = (lists: WatchlistList[]) => {
    const nextLists = lists.slice(0, MAX_WATCHLIST_LISTS);
    setWatchlistLists(nextLists);
    try {
      window.localStorage.setItem(WATCHLIST_LISTS_STORAGE_KEY, JSON.stringify(nextLists));
    } catch {
      // ignore storage failures (private browsing, quota, etc.)
    }
  };

  const setPersistedActiveWatchlistId = (id: string) => {
    setActiveWatchlistId(id);
    try {
      window.localStorage.setItem(ACTIVE_WATCHLIST_STORAGE_KEY, id);
    } catch {
      // ignore storage failures
    }
  };

  // Watchlist management mirrors TV: browsing the menu is free, but every
  // mutating action (rename, create, copy, clear, share, upload, open) requires
  // an account — same gate TV shows when you click these while signed out.
  const requireWatchlistAuth = () => {
    if (isAuthenticated) return true;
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
              const textRoot = element.querySelector('.price-flash') ?? element;
              const textNode = Array.from(textRoot.childNodes).find(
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
      setPersistedActiveWatchlistId(clone.id);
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
      setPersistedActiveWatchlistId(created.id);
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
    setPersistedActiveWatchlistId(id);
    setWatchlistOpenPickerOpen(false);
  };

  const deleteWatchlistList = (id: string) => {
    if (watchlistLists.length <= 1) return;
    const next = watchlistLists.filter((list) => list.id !== id);
    persistWatchlistLists(next);
    if (activeWatchlistId === id) {
      setPersistedActiveWatchlistId(next[0].id);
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
      const seen = new Set<string>();
      const symbols: string[] = [];
      for (const token of tokens) {
        const match = catalog.find((option) => option.symbol === token || option.base === token);
        if (match && !seen.has(match.symbol)) {
          seen.add(match.symbol);
          symbols.push(match.symbol);
        }
      }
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
      setPersistedActiveWatchlistId(created.id);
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
  const [automaticTrendLineInputDrafts, setAutomaticTrendLineInputDrafts] = useState<
    Partial<Record<AutomaticTrendLineInputField, string>>
  >({});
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
  const [savedChartLayouts, setSavedChartLayouts] = useState<SavedChartLayout[]>(() => [
    createDefaultSavedChartLayout(),
  ]);
  const [layoutName, setLayoutName] = useState(DEFAULT_ACCOUNT_LAYOUT_NAME);
  const [activeSavedLayoutId, setActiveSavedLayoutId] = useState<string | null>(DEFAULT_ACCOUNT_LAYOUT_ID);
  // Account-sync bookkeeping. The sync effects key off `authUser` alone, so they read the
  // active layout id and their own push history through refs instead of stale closures.
  const activeSavedLayoutIdRef = useRef<string | null>(DEFAULT_ACCOUNT_LAYOUT_ID);
  const chartLayoutSyncAppliedRef = useRef(false);
  const seededDefaultChartLayoutRef = useRef(false);
  const chartLayoutHydratedRef = useRef(false);
  const chartLayoutPushedUpdatedAtRef = useRef(new Map<string, number>());
  const pushedActiveLayoutIdRef = useRef<string | null>(null);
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
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [authActionLabel, setAuthActionLabel] = useState('');
  // True once getSession() has settled. Guest-only state normalization (forcing
  // 1D, closing the widget bar) must wait for it, or a signed-in reload would
  // clobber the restored layout during the pre-session tick.
  const [authResolved, setAuthResolved] = useState(false);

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
  if (supabaseRef.current === null) {
    supabaseRef.current = getSupabaseBrowserClient();
  }

  const supabase = supabaseRef.current;
  const isAuthenticated = authUser !== null;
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
  const selectedLayout = getLayoutOptionById(selectedLayoutId);
  const selectedLayoutCells = selectedLayout.cells;
  const paneCount = selectedLayoutCells.length;
  const activeSavedLayout = savedChartLayouts.find((layout) => layout.id === activeSavedLayoutId) ?? null;
  // Replay-truncated view of the active pane: legends, the status line and the symbol
  // header all read OHLC off this, so they show the replay bar rather than the live one.
  const activePane = displayPanes[activePaneIndex] ?? displayPanes[0] ?? createChartPaneState();
  const activeSymbol = activePane.symbol;
  const activeTimeframe = activePane.timeframe;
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
  // Only the *forming* bar qualifies. A pane repeatedly holds a settled-only tail —
  // on a cache-seeded switch, and whenever the server answers `x-candle-cache:
  // stale` — and publishing that bar's close here would overwrite a fresher quote
  // with a previous session's price. That is exactly the jump in the 2026-09-01
  // recording: `470.07` was 2026-08-31's daily close and `470.52` was the last
  // settled weekly close, each shown for a moment as if it were the price now.
  const liveLastBySymbol = useMemo(() => {
    const live: Record<string, number> = {};
    for (const pane of chartPanes) {
      const close = selectOpenBarClose(pane.candles, pane.timeframe);
      if (close !== null) live[pane.symbol] = close;
    }
    return live;
  }, [chartPanes]);

  // Polled quote + the streamed last price. `change`/`changePercent` are recomputed
  // against the 24h open (polled last minus polled change) so the change column
  // stays consistent with the price shown next to it.
  const resolveWatchlistQuote = (symbol: string): WatchlistQuote | null => {
    const quote = watchlistQuotes[symbol] ?? null;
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
      if (isYahooFinanceVenue(venue) || venue === 'expression') continue;
      const list = byVenue.get(venue) ?? [];
      list.push(symbol);
      byVenue.set(venue, list);
    }
    // Serialized so the effect re-runs on membership changes, not on every render.
    return JSON.stringify(Array.from(byVenue.entries()).sort(([a], [b]) => a.localeCompare(b)));
  }, [activeWatchlistList, activeSymbol]);

  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;
    const groups = JSON.parse(watchlistCryptoSymbols) as [Venue, string[]][];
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
            return { tickers: data.tickers, keyByTicker };
          } catch {
            return null;
          }
        })
      );
      if (cancelled) return;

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
  }, [widgetbarPage, watchlistCryptoSymbols]);

  // Which pane the venue quote poll may drive when a stream goes silent, and to what, is
  // decided by `reviseFormingCandleFromQuote`. This effect only owns the quiet-poll count
  // that feeds it — per series, not per symbol, because two panes on one symbol at
  // different timeframes are different intervals. Duplicate panes also need independent counters.
  const paneStreamWatchRef = useRef<Map<string, { close: number; stale: number }>>(new Map());

  useEffect(() => {
    const quoteBySymbol = watchlistQuotes;
    const watch = paneStreamWatchRef.current;

    setChartPanes((current) => {
      let changed = false;
      const next = current.map((pane, paneIndex) => {
        const latest = pane.candles[pane.candles.length - 1];
        if (!latest) return pane;

        const watchKey = `${paneIndex}\u0000${pane.symbol}\u0000${pane.timeframe}`;
        const seen = watch.get(watchKey);
        const quietPolls = seen && seen.close === latest.close ? seen.stale + 1 : 0;
        watch.set(watchKey, { close: latest.close, stale: quietPolls });

        const candles = reviseFormingCandleFromQuote(pane.candles, {
          streamed: isCryptoWebSocketVenue(getSymbolVenue(pane.symbol)),
          timeframe: pane.timeframe,
          quote: quoteBySymbol[pane.symbol]?.last,
          quietPolls,
        });
        if (!candles) return pane;

        changed = true;
        watch.set(watchKey, { close: candles[candles.length - 1]!.close, stale: 0 });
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
  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;
    if (getSymbolVenue(activeSymbol) === 'expression' || getSymbolVenue(activeSymbol) === 'indices') {
      // These two venues have no provider metadata at all, so their rows are not
      // waiting on anything and must not shimmer.
      setAssetDetailsLoading(false);
      return;
    }

    setAssetDetailsLoading(true);
    const controller = new AbortController();
    const venue = getSymbolVenue(activeSymbol);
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
        if (!isObjectRecord(data?.details)) return;

        const details = data.details as unknown as AssetDetails;
        setAssetDetailsBySymbol((current) => ({
          ...current,
          [activeSymbol]: details,
        }));
        if (details.quote && venue !== 'binance-spot' && !isYahooFinanceVenue(venue)) {
          setWatchlistQuotes((current) => ({ ...current, [activeSymbol]: details.quote! }));
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        // Metadata is supplementary; quote/chart data remains usable when it is unavailable.
      } finally {
        if (!controller.signal.aborted) setAssetDetailsLoading(false);
      }
    };

    void loadAssetDetails();
    const pollMs = getSymbolAssetType(activeSymbol) === 'futures' ? 15_000 : 60_000;
    const stopPolling = startVisibilityAwareInterval(() => void loadAssetDetails(), pollMs);
    return () => {
      controller.abort();
      stopPolling();
    };
  }, [activeSymbol, selectedSymbolOption.base, widgetbarPage]);
  useEffect(() => {
    const venue = getSymbolVenue(activeSymbol);
    if (venue === 'expression') return;

    let cancelled = false;
    const loadSelectedQuote = async () => {
      try {
        const ticker = stripExchangePrefix(activeSymbol);
        const endpoint = isYahooFinanceVenue(venue)
          ? `${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${ticker}`
          : `/api/crypto/quotes?venue=${venue}&symbols=${ticker}`;
        const response = await fetch(endpoint);
        if (!response.ok) return;
        const data = await response.json();
        const entry = Array.isArray(data?.tickers) ? data.tickers[0] : null;
        if (cancelled || !entry) return;

        setWatchlistQuotes((current) => ({
          ...current,
          [activeSymbol]: {
            last: entry.lastPrice,
            change: entry.priceChange,
            changePercent: entry.priceChangePercent,
            high: entry.highPrice,
            low: entry.lowPrice,
            volume: entry.volume,
            quoteVolume: entry.quoteVolume,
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
  }, [activeSymbol]);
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
  const paneIndicatorSeries = useMemo(() => {
    const nextCache = displayPanes.map((pane, paneIndex) => {
      const paneIndicators = paneIndicatorsByPane[paneIndex] ?? [];
      const cached = indicatorSeriesCacheRef.current[paneIndex];
      if (cached?.candles === pane.candles && cached.indicators === paneIndicators) {
        return cached;
      }

      return {
        candles: pane.candles,
        indicators: paneIndicators,
        seriesById: paneIndicators.reduce<Record<string, IndicatorComputedSeries>>((seriesById, indicator) => {
          seriesById[indicator.id] = computeIndicatorSeries(indicator, pane.candles);
          return seriesById;
        }, {}),
      };
    });

    indicatorSeriesCacheRef.current = nextCache;
    return nextCache.map((cache) => cache.seriesById);
  }, [displayPanes, paneIndicatorsByPane]);
  const chartAlertSnapshots = useMemo<ChartAlertRuntimeSnapshot[]>(() => {
    return displayPanes.flatMap((pane, paneIndex) => {
      if (!canEvaluateCandleAlerts(pane.candlesConfirmed, pane.candles.length)) return [];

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
        const indicatorLabel = getIndicatorLegendName(indicator, pane.symbol);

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
          currentValues[sourceId] = line.values[currentIndex];
          previousValues[sourceId] = line.values[previousIndex];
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
          currentValues[sourceId] = computed.histogram[currentIndex];
          previousValues[sourceId] = computed.histogram[previousIndex];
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
    isAuthenticated && !replay ? chartAlertSnapshots : EMPTY_CHART_ALERT_SNAPSHOTS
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
  pendingDrawingRef.current = pendingDrawing;
  selectedDrawingIdRef.current = selectedDrawingId;
  drawingTextEditorRef.current = drawingTextEditor;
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
    setAutomaticTrendLineInputDrafts({});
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

        const restored = symbolChanged ? openPaneSeries(pane, paneIndex, { symbol }) : pane;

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
    return resolved;
  };
  const hasDrawingChangedSince = (transaction: PendingChartHistoryTransaction) => {
    const before =
      transaction.snapshot.drawings.find((drawing) => drawing.id === transaction.drawingId) ?? null;
    const after =
      drawingsRef.current.find((drawing) => drawing.id === transaction.drawingId) ?? null;
    return JSON.stringify(before) !== JSON.stringify(after);
  };
  /**
   * Scoring and sorting the whole catalogue — which grows without bound as live
   * search appends — sits on the keystroke path of an input inside a very large
   * render. The list is therefore built from a deferred query so typing stays
   * ahead of it; the `<input value>` keeps the immediate state.
   */
  const rankSymbolSearchOptions = useCallback(
    (query: string): RankedSymbolOptions => {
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
    [symbolSearchCategory, symbolSearchOptions],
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
    .map((pane, index) => `${index}:${pane.symbol}:${pane.timeframe}:${pane.refreshNonce}`)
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
        ? [`${index}:${paneCandleSeriesKey(pane.symbol, pane.timeframe)}`]
        : [];
    })
    .join('|');
  const stockSeriesRequestKey = Array.from(
    new Set(
      chartPanes
        .filter((pane) => isYahooFinanceVenue(getSymbolVenue(pane.symbol)))
        .map((pane) =>
          stockSeriesKey({
            symbol: stripExchangePrefix(pane.symbol),
            timeframe: pane.timeframe,
          }),
        ),
    ),
  )
    .sort()
    .join(',');
  const persistDrawingsToStorage = (nextDrawings: ChartDrawing[]) => {
    try {
      window.localStorage.setItem(CHART_DRAWINGS_STORAGE_KEY, JSON.stringify(nextDrawings.map(cloneDrawing)));
    } catch {
      // storage unavailable
    }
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
    const timeTicks = createTimelineTicks(viewRange, candles, timeframe, chartArea.width, compactChart)
      .map((tick) => ({
        ...tick,
        x: xForIndex(tick.index),
      }))
      .filter((tick) => isVerticalPlotStrokeVisible(tick.x, chartArea, dpr));

    ctx.save();
    clipToPlotArea(ctx, chartArea, dpr);
    ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
    ctx.fillRect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);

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
    paintDrawingsOnSurface({
      ctx,
      paneIndex,
      surfaceId: indicator.id,
      chartArea,
      candles,
      intervalMs: timeframeToMilliseconds(timeframe),
      viewRange,
      candleSpacing,
      priceToY: valueToY,
      xForIndex,
      formatValue: formatIndicatorNumber,
      timeframe,
      drawingPriceLabels: indicatorDrawingValueLabels,
      drawingTimeLabels: indicatorDrawingTimeLabels,
    });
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
      timeTicks.forEach((tick) => {
        const emphasized = tick.emphasis !== 'none';
        ctx.font = getCanvasFont(axisFontSize, getUiFontStack(), emphasized ? '600' : '400');
        ctx.fillStyle = emphasized ? palette.textBright : palette.text;
        const labelWidth = ctx.measureText(tick.label).width;
        if (tick.x - labelWidth / 2 < chartArea.left || tick.x + labelWidth / 2 > chartArea.left + chartArea.width) return;
        ctx.fillText(tick.label, tick.x, timeScaleTop + 23);
      });

      indicatorDrawingTimeLabels.forEach((label) => {
        if (label.x < chartArea.left || label.x > chartArea.left + chartArea.width) return;

        const labelText = formatTime(label.time, true);
        const labelWidth = ctx.measureText(labelText).width + 18;
        const labelX = clamp(label.x - labelWidth / 2, chartArea.left, chartArea.left + chartArea.width - labelWidth);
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
        const timeLabel = formatTime(
          getTimeAtVirtualIndex(crosshairPosition.logicalIndex, candles, timeframeToMilliseconds(timeframe)),
          true
        );
        const timeLabelWidth = ctx.measureText(timeLabel).width + 18;
        const labelX = clamp(
          crosshairPosition.x - timeLabelWidth / 2,
          chartArea.left,
          chartArea.left + chartArea.width - timeLabelWidth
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

      // Preserve Yahoo entries already in the catalog (seed lists and live search
      // results) because this effect only resolves crypto exchange tickers.
      setSymbolSearchOptions((current) => {
        const yahooOptions = current.filter((option) => isYahooFinanceVenue(getSymbolVenue(option.symbol)));
        const catalog = yahooOptions.length > 0
          ? yahooOptions
          : [...STOCK_SEED_OPTIONS, ...INDEX_SEED_SYMBOL_OPTIONS, ...YAHOO_INSTRUMENT_SEED_OPTIONS];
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

    setChartPanes((current) => {
      if (current.length === paneCount) return current;

      if (current.length > paneCount) {
        return current.slice(0, paneCount);
      }

      const source = current[activePaneIndex] ?? current[0] ?? createChartPaneState();
      const next = [...current];
      while (next.length < paneCount) {
        next.push(cloneChartPaneState(source));
      }

      return next;
    });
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
    setAutomaticTrendLineInputDrafts({});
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

      const rawWatchlistLists = window.localStorage.getItem(WATCHLIST_LISTS_STORAGE_KEY);
      if (rawWatchlistLists) {
        const parsedWatchlistLists = sanitizeWatchlistLists(JSON.parse(rawWatchlistLists));
        if (parsedWatchlistLists.length > 0) {
          setWatchlistLists(parsedWatchlistLists);
          const rawActiveWatchlistId = window.localStorage.getItem(ACTIVE_WATCHLIST_STORAGE_KEY);
          setActiveWatchlistId(
            rawActiveWatchlistId && parsedWatchlistLists.some((list) => list.id === rawActiveWatchlistId)
              ? rawActiveWatchlistId
              : parsedWatchlistLists[0].id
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
      const rawDrawings = window.localStorage.getItem(CHART_DRAWINGS_STORAGE_KEY);
      if (rawDrawings !== null) {
        nextDrawings = sanitizeSavedDrawings(JSON.parse(rawDrawings), MAX_DRAWING_STORAGE_PANE_COUNT);
      } else {
        const rawLayouts = window.localStorage.getItem(CHART_LAYOUT_STORAGE_KEY);
        nextDrawings = rawLayouts ? extractLegacyLayoutDrawings(JSON.parse(rawLayouts)) : [];
        if (nextDrawings.length > 0) {
          persistDrawingsToStorage(nextDrawings);
        }
      }
    } catch {
      nextDrawings = [];
    }

    setDrawings(nextDrawings);
    drawingsStorageLoadedRef.current = true;
  }, []);

  useEffect(() => {
    if (!drawingsStorageLoadedRef.current) return;

    const handle = window.setTimeout(() => {
      persistDrawingsToStorage(drawings);
    }, 250);

    return () => window.clearTimeout(handle);
  }, [drawings]);

  useEffect(() => {
    const flushDrawings = () => {
      if (drawingsStorageLoadedRef.current) {
        persistDrawingsToStorage(drawingsRef.current);
      }
    };

    window.addEventListener('pagehide', flushDrawings);
    return () => window.removeEventListener('pagehide', flushDrawings);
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
      const indicators = await fetchSharedProScriptIndicators();
      if (sharedIndicatorRequestIdRef.current !== requestId) return;
      setSavedProScriptIndicators(indicators);
      setSharedIndicatorCatalogStatus('ready');
    } catch {
      if (sharedIndicatorRequestIdRef.current !== requestId) return;
      setSharedIndicatorCatalogStatus('error');
    }
  }, []);

  useEffect(() => {
    void refreshSharedProScriptIndicators();
    return () => {
      sharedIndicatorRequestIdRef.current += 1;
    };
  }, [refreshSharedProScriptIndicators]);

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
    const presentation = readStoredChartPresentation();
    if (!presentation) return;

    if (presentation.theme) setTheme(presentation.theme);
    if (presentation.chartStyle) setChartStyle(presentation.chartStyle);
    setChartPanes((current) =>
      current.map((pane, index) => {
        // A deep link outranks storage, and applying it here means a `?symbol=`
        // visitor gets their first paint on the right symbol too.
        const stored = presentation.panes[index] ?? presentation.panes[0]!;
        const symbol = index === 0 ? requestedChartSymbol ?? stored.symbol : stored.symbol;
        if (symbol === pane.symbol && stored.timeframe === pane.timeframe) return pane;
        return { ...pane, symbol, timeframe: stored.timeframe };
      }),
    );
    // Mount only: later layout changes belong to the restore and the layout menu.
  }, []);

  useEffect(() => {
    if (!authResolved) return;

    const restoreForCurrentSession = (layout: SavedChartLayout) => {
      restoreSavedChartLayout(
        isAuthenticated ? layout : projectSavedChartLayoutForGuest(layout),
        false,
      );
    };
    const seedDefaultSavedChartLayout = () => {
      const defaultLayout = createDefaultSavedChartLayout();
      const defaultLayouts = [defaultLayout];
      window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(defaultLayouts));
      setSavedChartLayouts(defaultLayouts);
      setPersistedActiveSavedLayoutId(defaultLayout.id);
      setLayoutName(defaultLayout.name);
      // A first-run seed is a placeholder, not something the user did. It is stamped with
      // the current time, so without this marker last-write-wins would rank it above every
      // layout already on the account and a signed-in machine with empty browser storage
      // would overwrite the user's real layouts with an empty default.
      seededDefaultChartLayoutRef.current = true;
      restoreForCurrentSession(defaultLayout);
    };

    try {
      const rawLayouts = window.localStorage.getItem(CHART_LAYOUT_STORAGE_KEY);
      if (!rawLayouts) {
        seedDefaultSavedChartLayout();
        return;
      }

      const parsedLayouts = JSON.parse(rawLayouts) as SavedChartLayout[];
      if (!Array.isArray(parsedLayouts)) {
        seedDefaultSavedChartLayout();
        return;
      }

      const storedSchemaVersion = readChartLayoutSchemaVersion();
      if (storedSchemaVersion < CHART_LAYOUT_SCHEMA_VERSION) {
        if (migrateStoredChartLayouts(parsedLayouts, storedSchemaVersion)) {
          window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(parsedLayouts));
        }
        window.localStorage.setItem(
          CHART_LAYOUT_SCHEMA_VERSION_STORAGE_KEY,
          String(CHART_LAYOUT_SCHEMA_VERSION)
        );
        window.localStorage.removeItem(LEGACY_COUNTDOWN_MIGRATION_STORAGE_KEY);
      }

      const validLayoutsBeforeMigration = parsedLayouts
        .filter(
          (layout) =>
            typeof layout.id === 'string' &&
            typeof layout.name === 'string' &&
            typeof layout.selectedLayoutId === 'string' &&
            Array.isArray(layout.panes) &&
            Array.isArray(layout.indicators)
        )
        .slice(0, MAX_SAVED_CHART_LAYOUTS);
      const layoutMigrationNeeded = validLayoutsBeforeMigration.some((layout) =>
        hasPendingIndicatorSettingsMigration(layout.indicators)
      );
      const validLayouts = validLayoutsBeforeMigration.map(copySavedChartLayoutWithMigrations);

      if (validLayouts.length === 0) {
        seedDefaultSavedChartLayout();
        return;
      }

      if (layoutMigrationNeeded) {
        window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(validLayouts));
      }

      const storedActiveLayoutId = window.localStorage.getItem(ACTIVE_CHART_LAYOUT_STORAGE_KEY);
      const layoutToRestore =
        validLayouts.find((layout) => layout.id === storedActiveLayoutId) ??
        validLayouts.find((layout) => layout.id === DEFAULT_ACCOUNT_LAYOUT_ID) ??
        validLayouts[0]!;

      setSavedChartLayouts(validLayouts);
      restoreForCurrentSession(layoutToRestore);
    } catch {
      seedDefaultSavedChartLayout();
    } finally {
      // `finally`, so the early returns above still honour the deep link. Each of them
      // seeds the BTCUSDT default, which is what a `?symbol=` visitor used to land on.
      if (!chartLayoutHydratedRef.current) {
        chartLayoutHydratedRef.current = true;
        applyRequestedChartSymbol();
      }
    }
  }, [authResolved, isAuthenticated]);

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
   * The pane used to commit `candles: []` and stay blank until the network
   * answered — a third to half a second of nothing on the switches in the
   * 2026-09-01 recording. Seeding from the synchronous snapshot tier removes the
   * empty frame entirely for any series already read this session, which is what
   * flipping through a watchlist is. A series never seen still commits empty, and
   * lands on the pane's loading skeleton.
   *
   * The seed is display-only: `candlesConfirmed` stays false, so the load effect's
   * response replaces these rows wholesale rather than merging with them.
   */
  const openPaneSeries = (
    pane: ChartPaneState,
    paneIndex: number,
    next: { symbol?: string; timeframe?: string },
  ): ChartPaneState => {
    const symbol = next.symbol ?? pane.symbol;
    const timeframe = next.timeframe ?? pane.timeframe;
    const candles = peekCachedPaneCandles(symbol, timeframe);
    const seeded = candles.length > 0;
    if (seeded) {
      seededPaneSeriesRef.current.set(
        paneIndex,
        paneCandleLoadSignature(symbol, timeframe, pane.refreshNonce),
      );
    } else {
      seededPaneSeriesRef.current.delete(paneIndex);
    }

    return {
      ...pane,
      symbol,
      timeframe,
      candles,
      candlesConfirmed: false,
      confirmedThrough: null,
      loading: !seeded,
      error: null,
      mousePos: null,
      lockedPriceToBarRatio: null,
      manualPriceRange: null,
      // A seeded pane draws immediately, so its view has to be the new series'
      // own default; the outgoing symbol's range indexes a different array.
      ...(seeded
        ? {
            feedStatus: 'connecting' as const,
            viewRange: createResetViewRange(candles.length, paneIndex),
          }
        : null),
    };
  };

  const updatePaneState = (paneIndex: number, updater: (pane: ChartPaneState) => ChartPaneState) => {
    setChartPanes((current) => current.map((pane, index) => (index === paneIndex ? updater(pane) : pane)));
  };

  /** Only the settled prefix is history; the forming bar stays live-only. */
  const persistCanonicalPaneSnapshot = (
    symbol: string,
    timeframe: string,
    candles: readonly Candle[],
    confirmedThrough: number | null,
  ) => {
    const settled = selectSettledCandlePrefix(candles, confirmedThrough);
    if (settled.length === 0 || confirmedThrough === null) return;
    void candleSnapshotCache.put(createPaneCandleSnapshotIdentity(symbol, timeframe), {
      candles: settled,
      confirmedAt: Date.now(),
      confirmedThrough,
    });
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

    setHeaderPanel(null);
    setOpenMenu(null);
    setReplayMenu(null);
    setReplayLeaveOpen(false);

    const pane = getReplayCandleSource();
    const saved = readSavedReplay();

    // Resume only when the saved replay belongs to what is on screen — a cursor from a
    // different symbol or interval would land on an unrelated bar.
    if (saved && pane && saved.symbol === pane.symbol && saved.timeframe === pane.timeframe) {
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
      const key = getReplaySubBarKey(pane.symbol, pane.timeframe, updateInterval, bar.time);
      if (replaySubBarsRef.current[key] || replayPendingSubBarsRef.current.has(key)) return;

      replayPendingSubBarsRef.current.add(key);

      const loadSubBars = async () => {
        try {
          const subBars = await fetchMarketCandles(pane.symbol, updateInterval, {
            // `endTime` is inclusive on these feeds, so stop one ms inside the bar.
            endTime: bar.time + chartIntervalMs - 1,
            limit: Math.min(1000, Math.ceil(chartIntervalMs / updateIntervalMs)),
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
        .map((bar) => getReplaySubBarKey(pane.symbol, pane.timeframe, replay.updateInterval!, bar.time))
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
    setIndicatorEditorOpen(true);
  };

  const saveProScriptIndicator = async (program: CompiledProScriptIndicator) => {
    const currentSession =
      authSessionRef.current ?? (supabase ? (await supabase.auth.getSession()).data.session : null);
    if (!currentSession?.access_token) {
      throw new Error('Log in again to publish this indicator.');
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
    // Removing an indicator removes its pane — and, like TradingView, every drawing
    // that lived on that pane goes with it.
    const nextDrawings = drawingsRef.current.filter(
      (drawing) => drawing.indicatorId !== indicatorId,
    );
    if (nextDrawings.length !== drawingsRef.current.length) {
      drawingsRef.current = nextDrawings;
      setDrawings(nextDrawings);
      persistDrawingsToStorage(nextDrawings);
    }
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

    setAutomaticTrendLineInputDrafts({});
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
            pendingEscapedDrawing.anchors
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
    // One limit per series, not per pane: panes sharing a symbol and timeframe must agree
    // or the request-pool key splits and each pays its own round-trip. The widest pane's
    // requirement is a superset of the others'.
    const seriesRequestLimits = new Map<string, number>();
    chartPanes.forEach((pane, index) => {
      const key = paneCandleSeriesKey(pane.symbol, pane.timeframe);
      const limit = getInitialCandleLoadBars(getEstimatedChartWidth(index), {
        warmupBars: getIndicatorsWarmupBars(getIndicatorsForPane(index)),
        maxRequestBars: getVenueRequestBarCeiling(getSymbolVenue(pane.symbol)),
      });
      seriesRequestLimits.set(key, Math.max(seriesRequestLimits.get(key) ?? 0, limit));
    });

    const retainedPaneIndexes = new Set<number>();
    chartPanes.forEach((requestPane, index) => {
      retainedPaneIndexes.add(index);
      const seriesKey = paneCandleSeriesKey(requestPane.symbol, requestPane.timeframe);
      const requestLimit = seriesRequestLimits.get(seriesKey) ?? TV_MIN_LOAD_BARS;
      const signature = paneCandleLoadSignature(
        requestPane.symbol,
        requestPane.timeframe,
        requestPane.refreshNonce,
      );
      const previousLoad = paneCandleLoadsRef.current.get(index);
      if (previousLoad?.signature === signature) return;
      previousLoad?.controller.abort();

      const controller = new AbortController();
      // A pane seeded by `openPaneSeries` is already showing a cached series, so
      // this load starts where the asynchronous cache read below would have left
      // it — and the response preserves the viewport rather than resetting it.
      const seededFromCache = seededPaneSeriesRef.current.get(index) === signature;
      seededPaneSeriesRef.current.delete(index);
      const load: PaneCandleLoad = {
        signature,
        requestLimit,
        generation: ++paneCandleLoadGenerationRef.current,
        authorityGeneration: candleSeriesAuthorityTracker.capture(seriesKey),
        controller,
        cachedApplied: seededFromCache,
        networkApplied: false,
      };
      paneCandleLoadsRef.current.set(index, load);
      const identity = createPaneCandleSnapshotIdentity(requestPane.symbol, requestPane.timeframe);
      const isCurrentLoad = () =>
        !controller.signal.aborted &&
        paneCandleLoadsRef.current.get(index) === load &&
        candleSeriesAuthorityTracker.isCurrent(seriesKey, load.authorityGeneration);

      updatePaneState(index, (pane) =>
        pane.symbol === requestPane.symbol &&
        pane.timeframe === requestPane.timeframe &&
        pane.refreshNonce === requestPane.refreshNonce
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

      // IndexedDB and the network start together. The cache usually wins first paint,
      // but a slow storage backend can never hold up an already-finished response.
      void candleSnapshotCache.get(identity).then((snapshot) => {
        if (!snapshot || snapshot.candles.length === 0 || !isCurrentLoad() || load.networkApplied) {
          return;
        }
        setChartPanes((current) =>
          current.map((pane, paneIndex) => {
            if (
              paneIndex !== index ||
              pane.symbol !== requestPane.symbol ||
              pane.timeframe !== requestPane.timeframe ||
              pane.refreshNonce !== requestPane.refreshNonce ||
              pane.candles.length > 0 ||
              !isCurrentLoad() ||
              load.networkApplied
            ) {
              return pane;
            }
            load.cachedApplied = true;
            return {
              ...pane,
              candles: snapshot.candles,
              candlesConfirmed: false,
              confirmedThrough: null,
              loading: false,
              error: null,
              feedStatus: 'connecting',
              lockedPriceToBarRatio: null,
              manualPriceRange: null,
              viewRange: createResetViewRange(snapshot.candles.length, paneIndex),
            };
          }),
        );
      });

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
                signal,
              }),
          );
          if (!isCurrentLoad()) return;
          load.networkApplied = true;
          const formattedCandles = mergeOrderedCandleSeries([], batch.candles, {
            maximumLength: MAX_CANDLE_SERIES_LENGTH,
          }).candles;
          const confirmedThrough = batch.confirmed
            ? getLastClosedCandleTime(formattedCandles, requestPane.timeframe)
            : null;
          const isConfirmedExpression =
            batch.confirmed && getSymbolVenue(requestPane.symbol) === 'expression';
          // Fresh initial load drops previously backfilled history, so the
          // exhausted/loading flags for this feed must start over as well.
          historyBackfillRef.current.delete(`${requestPane.symbol}|${requestPane.timeframe}`);
          setChartPanes((current) =>
            current.map((pane, paneIndex) => {
              if (
                paneIndex !== loadPaneIndex ||
                pane.symbol !== requestPane.symbol ||
                pane.timeframe !== requestPane.timeframe ||
                pane.refreshNonce !== requestPane.refreshNonce ||
                !isCurrentLoad()
              ) {
                return pane;
              }

              // A socket/SSE repair can finish while this bootstrap is still in
              // flight. Preserve its newer canonical tail instead of allowing the
              // older HTTP response to roll the pane backward.
              const liveMerge = pane.candlesConfirmed && !isConfirmedExpression
                ? mergeOrderedCandleSeries(formattedCandles, pane.candles, {
                    maximumLength: MAX_CANDLE_SERIES_LENGTH,
                  })
                : null;
              const candles = isConfirmedExpression
                ? replaceCanonicalCandleSeriesSuffix(pane.candles, formattedCandles, {
                    maximumLength: MAX_CANDLE_SERIES_LENGTH,
                  })
                : (liveMerge?.candles ?? formattedCandles);
              const candlesConfirmed = batch.confirmed || pane.candlesConfirmed;
              const nextConfirmedThrough = candlesConfirmed
                ? isConfirmedExpression
                  ? getLastClosedCandleTime(candles, requestPane.timeframe)
                  : Math.max(confirmedThrough ?? 0, pane.confirmedThrough ?? 0) || null
                : null;
              const preserveSameIdentityViewport =
                candles.length > 0 &&
                pane.candles.length > 0 &&
                (liveMerge !== null || load.cachedApplied || isConfirmedExpression);
              return {
                ...pane,
                candles,
                candlesConfirmed,
                confirmedThrough: nextConfirmedThrough,
                loading: false,
                error: null,
                feedStatus:
                  getSymbolVenue(requestPane.symbol) === 'expression' && candlesConfirmed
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
          if (batch.confirmed) {
            if (formattedCandles.length === 0) {
              const currentPane = livePaneStatesRef.current[loadPaneIndex];
              const hasNewerConfirmedCandles =
                currentPane?.symbol === requestPane.symbol &&
                currentPane.timeframe === requestPane.timeframe &&
                currentPane.candlesConfirmed &&
                currentPane.candles.length > 0;
              if (isConfirmedExpression || !hasNewerConfirmedCandles) {
                void candleSnapshotCache.delete(identity);
              }
            } else {
              persistCanonicalPaneSnapshot(
                requestPane.symbol,
                requestPane.timeframe,
                formattedCandles,
                confirmedThrough,
              );
            }
          }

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
                    pane.symbol === requestPane.symbol &&
                    pane.timeframe === requestPane.timeframe &&
                    pane.refreshNonce === requestPane.refreshNonce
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
                historyBackfillRef.current.delete(
                  `${requestPane.symbol}|${requestPane.timeframe}`,
                );
                setChartPanes((current) =>
                  current.map((pane, paneIndex) =>
                    paneIndex === loadPaneIndex &&
                    pane.symbol === requestPane.symbol &&
                    pane.timeframe === requestPane.timeframe &&
                    pane.refreshNonce === requestPane.refreshNonce &&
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
                if (isCurrentLoad()) void candleSnapshotCache.delete(identity);
                return;
              }
              const confirmationThrough = getLastClosedCandleTime(
                confirmedCandles,
                requestPane.timeframe,
              );
              setChartPanes((current) =>
                current.map((pane, paneIndex) => {
                  if (
                    paneIndex !== loadPaneIndex ||
                    pane.symbol !== requestPane.symbol ||
                    pane.timeframe !== requestPane.timeframe ||
                    pane.refreshNonce !== requestPane.refreshNonce ||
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
              persistCanonicalPaneSnapshot(
                requestPane.symbol,
                requestPane.timeframe,
                confirmedCandles,
                confirmationThrough,
              );
            } catch (confirmationError) {
              if (isAbortError(confirmationError) || !isCurrentLoad()) return;
              updatePaneState(loadPaneIndex, (pane) =>
                pane.symbol === requestPane.symbol &&
                pane.timeframe === requestPane.timeframe &&
                pane.refreshNonce === requestPane.refreshNonce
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
              pane.symbol === requestPane.symbol &&
              pane.timeframe === requestPane.timeframe &&
              pane.refreshNonce === requestPane.refreshNonce
                ? pane.candlesConfirmed
                  ? { ...pane, loading: false, error: null }
                  : {
                      ...pane,
                      loading: false,
                      candlesConfirmed: false,
                      confirmedThrough: null,
                      feedStatus: pane.candles.length > 0 ? 'degraded' : 'offline',
                      error:
                        pane.candles.length > 0 || load.cachedApplied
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

      const backfillKey = `${pane.symbol}|${pane.timeframe}`;
      const backfillState = historyBackfillRef.current.get(backfillKey);
      if (backfillState?.loading || backfillState?.exhausted) return;

      const firstCandleTime = pane.candles[0]!.time;
      historyBackfillRef.current.set(backfillKey, { loading: true, exhausted: false });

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
          });
          const olderCandles = batch.candles.filter(
            (candle) => candle.time < firstCandleTime,
          );
          historyBackfillRef.current.set(backfillKey, { loading: false, exhausted: olderCandles.length === 0 });
          if (olderCandles.length === 0) return;

          setChartPanes((current) =>
            current.map((candidate, index) => {
              if (index !== paneIndex) return candidate;
              if (candidate.symbol !== pane.symbol || candidate.timeframe !== pane.timeframe) return candidate;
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
          // Leave the key retryable so the next pan/zoom can attempt the fetch again.
          historyBackfillRef.current.set(backfillKey, { loading: false, exhausted: false });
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
      subscriptions.set(paneCandleSeriesKey(pane.symbol, pane.timeframe), subscription);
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
      if (paneCandleSeriesKey(pane.symbol, pane.timeframe) !== seriesKey) continue;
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
        if (paneCandleSeriesKey(pane.symbol, pane.timeframe) !== repair.seriesKey) return pane;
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
          (pane) => paneCandleSeriesKey(pane.symbol, pane.timeframe) === repair.seriesKey,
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
      let snapshotResult: ReturnType<typeof mergeCryptoRepairForPane> | null = null;
      for (const [paneIndex, pane] of livePaneStatesRef.current.entries()) {
        if (paneCandleSeriesKey(pane.symbol, pane.timeframe) !== repair.seriesKey) continue;
        const result = mergeCryptoRepairForPane(pane, paneIndex, repair, repairCandles);
        resetHistory ||= result.replaceLatestWindow;
        if (!snapshotResult || result.candles.length > snapshotResult.candles.length) {
          snapshotResult = result;
        }
      }

      if (resetHistory) {
        historyBackfillRef.current.delete(
          `${repair.subscription.symbol}|${repair.subscription.timeframe}`,
        );
      }
      if (snapshotResult) {
        persistCanonicalPaneSnapshot(
          repair.subscription.symbol,
          repair.subscription.timeframe,
          snapshotResult.candles,
          snapshotResult.confirmedThrough,
        );
      }

      setChartPanes((current) =>
        current.map((pane, paneIndex) => {
          if (paneCandleSeriesKey(pane.symbol, pane.timeframe) !== repair.seriesKey) return pane;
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
    const seriesKey = paneCandleSeriesKey(subscription.symbol, subscription.timeframe);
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
        paneCandleSeriesKey(pane.symbol, pane.timeframe) === seriesKey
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
        (pane) => paneCandleSeriesKey(pane.symbol, pane.timeframe) === seriesKey,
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
        const seriesKey = paneCandleSeriesKey(pane.symbol, pane.timeframe);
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
    const seriesKey = paneCandleSeriesKey(event.symbol, event.timeframe);
    const activeRepair = cryptoRepairsRef.current.get(seriesKey);
    if (activeRepair) {
      bufferCryptoCandle(activeRepair, event);
      return;
    }

    const hasMatchingPane = livePaneStatesRef.current.some(
      (pane) => paneCandleSeriesKey(pane.symbol, pane.timeframe) === seriesKey,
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
              paneCandleSeriesKey(pane.symbol, pane.timeframe),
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
          paneCandleSeriesKey(pane.symbol, pane.timeframe) === seriesKey &&
          !pane.candlesConfirmed,
      );
      if (needsConfirmation) startCryptoSeriesRepair(subscription);
    }
  }, [cryptoPaneRequestKey]);

  // Stock panes subscribe to canonical symbol/timeframe rows. The server refreshes
  // and persists each tail before emitting it, so this client applies only
  // authoritative whole-candle replacements, missing rows, or appends.
  useEffect(() => {
    const nextSeriesByKey = new Map<
      string,
      { symbol: string; timeframe: string }
    >();
    const paneSymbolBySeriesKey = new Map<string, string>();
    for (const pane of livePaneStatesRef.current) {
      if (!isYahooFinanceVenue(getSymbolVenue(pane.symbol))) continue;
      const subscription = {
        symbol: stripExchangePrefix(pane.symbol),
        timeframe: pane.timeframe,
      };
      const seriesKey = stockSeriesKey(subscription);
      nextSeriesByKey.set(seriesKey, subscription);
      paneSymbolBySeriesKey.set(seriesKey, pane.symbol);
    }
    const nextSeriesKeys = Array.from(nextSeriesByKey.keys()).sort();
    stockEventSourceRef.current?.close();
    stockEventSourceRef.current = null;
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
      subscription: { symbol: string; timeframe: string };
    }

    let disposed = false;
    const repairs = createSeriesRepairRegistry<StockSeriesRepair>({
      isDisposed: () => disposed,
    });

    const paneStockSeriesKey = (pane: ChartPaneState) =>
      stockSeriesKey({
        symbol: stripExchangePrefix(pane.symbol),
        timeframe: pane.timeframe,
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
          load?.signature === paneCandleLoadSignature(pane.symbol, pane.timeframe, pane.refreshNonce)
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
      if (reset || nextCandles.length === 0) {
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
          `${paneCandleSeriesKey(repair.paneSymbol, repair.subscription.timeframe)}\u0000confirmed\u0000latest\u0000${repair.requestLimit}`,
          repair.controller.signal,
          (signal) =>
            fetchMarketCandleBatch(
              repair.paneSymbol,
              repair.subscription.timeframe,
              {
                limit: repair.requestLimit,
                requireConfirmation: true,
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
          candleSeriesAuthorityTracker.advance(
            paneCandleSeriesKey(repair.paneSymbol, repair.subscription.timeframe),
          );
          repairs.retire(repair);
          for (const pane of livePaneStatesRef.current) {
            if (paneMatchesSeries(pane, repair.seriesKey)) {
              historyBackfillRef.current.delete(`${pane.symbol}|${pane.timeframe}`);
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
          void candleSnapshotCache.delete(
            createPaneCandleSnapshotIdentity(
              repair.paneSymbol,
              repair.subscription.timeframe,
            ),
          );
          return;
        }
        const confirmedThrough = getLastClosedCandleTime(
          reconciledCandles,
          repair.subscription.timeframe,
        );
        if (confirmedThrough === null) {
          failStockRepair(repair);
          return;
        }

        candleSeriesAuthorityTracker.advance(
          paneCandleSeriesKey(repair.paneSymbol, repair.subscription.timeframe),
        );
        repairs.retire(repair);
        for (const pane of livePaneStatesRef.current) {
          if (
            paneMatchesSeries(pane, repair.seriesKey) &&
            !hasTimestampOverlap(pane.candles, latestCandles)
          ) {
            historyBackfillRef.current.delete(`${pane.symbol}|${pane.timeframe}`);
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
        persistCanonicalPaneSnapshot(
          repair.paneSymbol,
          repair.subscription.timeframe,
          reconciledCandles,
          confirmedThrough,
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
    const es = new EventSource(`${STOCK_STREAM_ENDPOINT}?${streamParams}`);
    stockEventSourceRef.current = es;

    const handleOnline = () => reconcileAllStockSeries();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcileAllStockSeries();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    es.onerror = () => {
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

    es.onmessage = (event) => {
      let payload: {
        type?: string;
        state?: 'live' | 'degraded';
        series?: Array<{ symbol: string; timeframe: string }>;
        message?: string;
        symbol?: string;
        timeframe?: string;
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
        const statusSymbol = payload.symbol;
        const statusTimeframe = payload.timeframe;
        const seriesKey = stockSeriesKey({
          symbol: statusSymbol,
          timeframe: statusTimeframe,
        });
        const repairInProgress = repairs.has(seriesKey);
        if (repairInProgress && payload.state === 'live') return;

        setChartPanes((current) => {
          let changed = false;
          const next = current.map((pane) => {
            if (
              !isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ||
              stripExchangePrefix(pane.symbol) !== statusSymbol ||
              pane.timeframe !== statusTimeframe
            ) {
              return pane;
            }
            const confirmedThrough =
              !repairInProgress && payload.state === 'live'
                ? getLastClosedCandleTime(pane.candles, pane.timeframe)
                : null;
            const candlesConfirmed =
              payload.state === 'live' &&
              (pane.candles.length === 0 || confirmedThrough !== null);
            const feedStatus = candlesConfirmed ? ('live' as const) : ('degraded' as const);
            if (
              pane.feedStatus === feedStatus &&
              pane.candlesConfirmed === candlesConfirmed &&
              pane.confirmedThrough === confirmedThrough
            ) {
              return pane;
            }
            changed = true;
            return {
              ...pane,
              candlesConfirmed,
              confirmedThrough,
              feedStatus,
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
          if (
            payload.timeframe !== undefined &&
            repair.subscription.timeframe !== payload.timeframe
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
              (payload.timeframe !== undefined && pane.timeframe !== payload.timeframe) ||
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
        const seriesKey = stockSeriesKey({
          symbol: payload.symbol,
          timeframe: payload.timeframe!,
        });
        const paneSymbol = paneSymbolBySeriesKey.get(seriesKey);
        if (paneSymbol) {
          candleSeriesAuthorityTracker.advance(
            paneCandleSeriesKey(paneSymbol, payload.timeframe!),
          );
          if (authoritativeReplaceFrom === 1 && bars.length === 0) {
            void candleSnapshotCache.delete(
              createPaneCandleSnapshotIdentity(paneSymbol, payload.timeframe!),
            );
          }
        }
      }
      if (!isLegacyBar) {
        const repair = repairs.get(
          stockSeriesKey({
            symbol: payload.symbol,
            timeframe: payload.timeframe!,
          }),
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
          return;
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
            (!isLegacyBar && pane.timeframe !== payload.timeframe)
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
            viewRange: getStockNextViewRange(pane, paneIndex, nextCandles, false),
          };
        });
        return panesChanged ? next : previous;
      });
    };
    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      repairs.abortAll();
      es.close();
      if (stockEventSourceRef.current === es) {
        stockEventSourceRef.current = null;
      }
    };
  }, [stockSeriesRequestKey]);

  const formatTime = (timestamp: number, detailed = false) => {
    const date = new Date(timestamp);

    if (detailed) {
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }

    if (activeTimeframe.includes('d') || activeTimeframe.includes('w') || activeTimeframe.includes('M')) {
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    if (activeTimeframe.includes('h')) {
      return date.toLocaleString(undefined, { day: 'numeric', hour: '2-digit', hourCycle: 'h23' });
    }

    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  };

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
  const getCurrentTimeframeAnchors = (paneIndex: number, anchors: ChartDrawingAnchor[]) =>
    cloneDrawingAnchors(anchors).map((anchor) => ({
      ...anchor,
      logicalIndex: getCurrentAnchorLogicalIndex(paneIndex, anchor),
    }));

  useEffect(() => {
    if (!drawingsStorageLoadedRef.current) return;

    setDrawings((current) => {
      let changed = false;
      const nextDrawings = current.map((drawing) => {
        const pane = paneStatesRef.current[drawing.paneIndex];
        // Candles only exist once the pane has fetched data for its settled symbol, so this
        // is also the earliest point at which a pre-scoping drawing can be attributed to the
        // right instrument. Waiting matters: the drawings hydrate effect runs before the
        // layout/?symbol= restore, where pane.symbol is still the initial default.
        if (!pane?.candles.length) return drawing;

        const needsSymbol = drawing.symbol.length === 0 && pane.symbol.length > 0;
        const needsAnchorTimes = !drawing.anchors.every((anchor) => Number.isFinite(anchor.time));
        if (!needsSymbol && !needsAnchorTimes) return drawing;

        changed = true;
        return {
          ...drawing,
          ...(needsSymbol ? { symbol: pane.symbol } : {}),
          ...(needsAnchorTimes
            ? {
                anchors: drawing.anchors.map((anchor) =>
                  Number.isFinite(anchor.time) ? anchor : attachAnchorTime(drawing.paneIndex, anchor)
                ),
              }
            : {}),
        };
      });

      return changed ? nextDrawings : current;
    });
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
    if (!pane || !currentPriceRange || chartArea.width <= 0 || chartArea.height <= 0) return null;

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
    const matchesSurface = (drawing: ChartDrawing) => (drawing.indicatorId ?? null) === indicatorId;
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
      for (let anchorIndex = 0; anchorIndex < selectedPoints.length; anchorIndex += 1) {
        const point = selectedPoints[anchorIndex]!;
        const target = getDrawingHitTargetForAnchorIndex(anchorIndex);
        if (target && Math.hypot(x - point.x, y - point.y) <= DRAWING_HIT_TOLERANCE) {
          return { drawing: selectedDrawing, target };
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

      for (let anchorIndex = 0; anchorIndex < points.length; anchorIndex += 1) {
        const point = points[anchorIndex]!;
        const target = getDrawingHitTargetForAnchorIndex(anchorIndex);
        if (target && Math.hypot(x - point.x, y - point.y) <= DRAWING_HIT_TOLERANCE) {
          return { drawing, target };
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
        const fillSegments = getChannelFillSegments(drawing, renderedSegments);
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
    const drawingHit =
      !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none'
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
      indicatorId: null,
    };
    // The crosshair follows the pointer continuously, but the legend below only changes
    // when the hovered bar does. Repaint every move; re-render React only on bar change.
    markChartDirty();

    if (canvas) {
      canvas.dataset.crosshairIndex = String(nextMousePos.logicalIndex);
      canvas.dataset.pointerArea = area;
      canvas.dataset.drawingHoverTarget = drawingHoverTarget ?? 'none';
      canvas.style.cursor =
        activeDrawingTool
          ? 'crosshair'
          : activeDrawingDrag.mode !== 'none' && activeDrawingDrag.paneIndex === paneIndex
            ? 'grabbing'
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
    const defaultStats =
      kind === 'info-line'
        ? { ...createDrawingStatsFromSelectValue(createDefaultDrawingStats(), 'all'), alwaysShow: true }
        : kind === 'trend-angle'
          ? { ...createDefaultDrawingStats(), angle: true, alwaysShow: true }
          : createDefaultDrawingStats();

    return {
      id: createDrawingId(kind),
      kind,
      paneIndex,
      symbol: paneStatesRef.current[paneIndex]?.symbol ?? '',
      ...(indicatorId ? { indicatorId } : {}),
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
      showMiddlePoint: kind === 'parallel-channel' || kind === 'regression-trend',
      showMidline: false,
      fillBackground: true,
      backgroundTransparency: DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY,
      showPriceLabels: kind === 'horizontal-line' || kind === 'horizontal-ray' || kind === 'cross-line',
      fibLevels: createDefaultFibLevels(kind),
      fibShowLevelLabels: true,
      fibShowPriceLabels: true,
      fibBackground: true,
      fibReverse: false,
      stats: defaultStats,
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
    const surfaceId = request.indicatorId ?? null;
    const anchors: ChartDrawingAnchor[] = [request.anchor];
    if (secondPoint) {
      const second = getDrawingAnchorAtPoint(request.paneIndex, secondPoint.x, secondPoint.y, drawingMagnetMode, surfaceId);
      anchors.push(second ?? { logicalIndex: request.anchor.logicalIndex + 10, price: request.anchor.price });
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
      return { ...drawing, anchors, updatedAt: Date.now() };
    });
  };
  const applyDrawingStylePreset = () => {
    patchSelectedDrawing({
      color: drawingStylePreset.color,
      opacity: drawingStylePreset.opacity,
      lineWidth: drawingStylePreset.lineWidth,
      lineStyle: drawingStylePreset.lineStyle,
      extend: drawingStylePreset.extend,
      leftEnd: drawingStylePreset.leftEnd,
      rightEnd: drawingStylePreset.rightEnd,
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
    const duplicate: ChartDrawing = {
      ...sourceDrawing,
      id: createDrawingId(sourceDrawing.kind),
      anchors: sourceAnchors.map((anchor) =>
        attachAnchorTime(sourceDrawing.paneIndex, {
          logicalIndex: anchor.logicalIndex + 3,
          price: translatePriceByScaleDelta(anchor.price, priceOffset, priceScaleMode, priceScaleBase),
        })
      ),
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
    event: React.MouseEvent<HTMLCanvasElement>,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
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

      if (isMeasureDrawingTool(activeDrawingTool)) {
        if (
          pendingDrawing?.tool === activeDrawingTool &&
          pendingDrawing.paneIndex === paneIndex &&
          (pendingDrawing.indicatorId ?? null) === surfaceId
        ) {
          const startAnchor = pendingDrawing.anchors[0];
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
          if (activeDrawingTool === 'polyline' && pendingDrawing.anchors.length >= 3) {
            const firstAnchor = pendingDrawing.anchors[0]!;
            const firstPoint = getDrawingPointForAnchor(paneIndex, firstAnchor, surfaceId);
            if (firstPoint && Math.hypot(x - firstPoint.x, y - firstPoint.y) <= DRAWING_HIT_TOLERANCE) {
              addCompletedDrawing(
                createChartDrawing(paneIndex, activeDrawingTool, [...pendingDrawing.anchors, { ...firstAnchor }], surfaceId)
              );
              event.preventDefault();
              return;
            }
          }
          const nextAnchors = [...pendingDrawing.anchors, anchor];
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
        if (
          pendingDrawing?.tool === activeDrawingTool &&
          pendingDrawing.paneIndex === paneIndex &&
          (pendingDrawing.indicatorId ?? null) === surfaceId
        ) {
          const nextAnchors = [...pendingDrawing.anchors, anchor];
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
            const completedDrawing = createChartDrawing(paneIndex, activeDrawingTool, nextAnchors, surfaceId);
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
            [measureDrawingDrag.startAnchor, measureDrawingDrag.previewAnchor],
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
            freehandDrawing.anchors,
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
    event: React.MouseEvent<HTMLCanvasElement>,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
    // Mobile browsers may emit compatibility mouse events after touchend. Ignore
    // that short synthetic tail so a tap that dismissed the pinned crosshair
    // cannot immediately recreate it through the desktop hover path.
    if (isRecentCanvasTouch(event.currentTarget)) return;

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
      const preview = getDrawingAnchorAtPoint(paneIndex, x, y, getEffectiveDrawingMagnetMode(event), surfaceId);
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

          let nextAnchors = cloneDrawingAnchors(drawingDrag.startAnchors);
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
    touchCrosshairTrackingRef.current = null;
    endTouchGesture(paneIndex);
    resetPaneHoverState(paneIndex);
    setCanvasTouchState(event.currentTarget, 'none', false);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
  };

  interface DrawingSurfacePaintEnv {
    ctx: CanvasRenderingContext2D;
    paneIndex: number;
    surfaceId: string | null;
    chartArea: ChartCanvasArea;
    candles: Candle[];
    intervalMs: number;
    viewRange: ViewRange;
    candleSpacing: number;
    priceToY: (price: number) => number;
    xForIndex: (index: number) => number;
    formatValue: (value: number) => string;
    timeframe: string;
    drawingPriceLabels: Array<{ y: number; price: number; color: string; selected: boolean }>;
    drawingTimeLabels: Array<{ x: number; time: number; color: string }>;
  }

  // Paints every drawing that belongs to one surface — the price pane
  // (surfaceId null) or a separate indicator sub-pane (surfaceId = indicator id).
  // Extracted verbatim from drawChart so the price chart and the indicator panes
  // share a single painter for all drawing tools.
  const paintDrawingsOnSurface = (env: DrawingSurfacePaintEnv) => {
    const {
      ctx,
      paneIndex,
      surfaceId,
      chartArea,
      candles,
      intervalMs,
      viewRange,
      candleSpacing,
      priceToY,
      xForIndex,
      formatValue,
      timeframe,
      drawingPriceLabels,
      drawingTimeLabels,
    } = env;
    const logicalIndexForDrawingAnchor = (anchor: ChartDrawingAnchor) =>
      getDrawingAnchorLogicalIndex(anchor, candles, intervalMs);
    const timeForDrawingAnchor = (anchor: ChartDrawingAnchor) =>
      getDrawingAnchorTime(anchor, candles, intervalMs);
    const pointForDrawingAnchor = (anchor: ChartDrawingAnchor) => ({
      x:
        chartArea.left +
        ((logicalIndexForDrawingAnchor(anchor) - viewRange.startIndex) / Math.max(1, viewRange.candlesPerView)) *
          chartArea.width,
      y: priceToY(anchor.price),
    });
    const applyDrawingLineStyle = (drawing: ChartDrawing) => {
      if (drawing.lineStyle === 'dashed') {
        ctx.setLineDash([drawing.lineWidth * 4, drawing.lineWidth * 2.5]);
      } else if (drawing.lineStyle === 'dotted') {
        ctx.setLineDash([drawing.lineWidth, drawing.lineWidth * 2.4]);
      } else {
        ctx.setLineDash([]);
      }
    };
    const getDrawingStrokeColor = (drawing: ChartDrawing) => hexToRgba(drawing.color, drawing.opacity);
    const drawDrawingArrowEnd = (
      drawing: ChartDrawing,
      tip: { x: number; y: number },
      tail: { x: number; y: number },
      endType: DrawingArrowEnd
    ) => {
      if (endType !== 'arrow') return;

      const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
      const size = Math.max(8, drawing.lineWidth * 4.2);
      ctx.save();
      ctx.fillStyle = getDrawingStrokeColor(drawing);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - Math.cos(angle - Math.PI / 6) * size, tip.y - Math.sin(angle - Math.PI / 6) * size);
      ctx.lineTo(tip.x - Math.cos(angle + Math.PI / 6) * size, tip.y - Math.sin(angle + Math.PI / 6) * size);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    const drawDrawingHandle = (point: { x: number; y: number }, selected: boolean) => {
      if (!selected) return;

      ctx.fillStyle = theme === 'dark' ? '#150f23' : '#ffffff';
      ctx.strokeStyle = DRAWING_DEFAULT_COLOR;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(point.x, point.y, DRAWING_HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };
    const getDrawingStatsLines = (drawing: ChartDrawing) => {
      if (drawing.anchors.length < 2 || isOneAnchorDrawingTool(drawing.kind) || !drawing.anchors[0] || !drawing.anchors[1]) {
        return [];
      }

      const [firstAnchor, secondAnchor] = drawing.anchors;
      const firstIndex = logicalIndexForDrawingAnchor(firstAnchor);
      const secondIndex = logicalIndexForDrawingAnchor(secondAnchor);
      const priceDelta = secondAnchor.price - firstAnchor.price;
      const barsDelta = secondIndex - firstIndex;
      const percentDelta = firstAnchor.price !== 0 ? (priceDelta / firstAnchor.price) * 100 : 0;
      const dateTimeDelta = Math.abs(timeForDrawingAnchor(secondAnchor) - timeForDrawingAnchor(firstAnchor));
      const days = Math.floor(dateTimeDelta / 86_400_000);
      const hours = Math.floor((dateTimeDelta % 86_400_000) / 3_600_000);
      const minutes = Math.round((dateTimeDelta % 3_600_000) / 60_000);
      const distance = Math.hypot(barsDelta, priceDelta);
      const angle = Math.atan2(priceDelta, Math.max(0.0001, Math.abs(barsDelta))) * (180 / Math.PI);

      return [
        drawing.stats.priceRange ? `Range ${formatValue(Math.abs(priceDelta))}` : null,
        drawing.stats.percentChange ? `${percentDelta >= 0 ? '+' : ''}${percentDelta.toFixed(2)}%` : null,
        drawing.stats.change ? `Change ${priceDelta >= 0 ? '+' : ''}${formatValue(priceDelta)}` : null,
        drawing.stats.barsRange ? `${Math.abs(barsDelta).toFixed(1)} bars` : null,
        drawing.stats.dateTimeRange
          ? `Time ${days > 0 ? `${days}d ` : ''}${hours > 0 ? `${hours}h ` : ''}${minutes}m`
          : null,
        drawing.stats.distance ? `Distance ${distance.toFixed(2)}` : null,
        drawing.stats.angle ? `Angle ${angle.toFixed(1)}deg` : null,
      ].filter((line): line is string => line !== null);
    };
    const drawDrawingStats = (
      drawing: ChartDrawing,
      start: { x: number; y: number },
      end: { x: number; y: number },
      selected: boolean
    ) => {
      if (!selected && !drawing.stats.alwaysShow) return;

      const lines = getDrawingStatsLines(drawing);
      if (lines.length === 0) return;

      ctx.font = getCanvasFont(11);
      const paddingX = 8;
      const paddingY = 6;
      const lineHeight = 15;
      const labelWidth = Math.min(260, Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2);
      const labelHeight = lines.length * lineHeight + paddingY * 2;
      const midX = (start.x + end.x) / 2;
      const midY = (start.y + end.y) / 2;
      const labelX = clamp(
        drawing.stats.position === 'right' ? midX + 14 : midX - labelWidth / 2,
        chartArea.left + 4,
        chartArea.left + chartArea.width - labelWidth - 4
      );
      const labelY = clamp(
        drawing.stats.position === 'above'
          ? midY - labelHeight - 14
          : drawing.stats.position === 'right'
            ? midY - labelHeight / 2
            : midY + 14,
        chartArea.top + 4,
        chartArea.top + chartArea.height - labelHeight - 4
      );

      ctx.fillStyle = theme === 'dark' ? 'rgba(15, 23, 42, 0.86)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
      ctx.strokeStyle = hexToRgba(drawing.color, 0.72);
      ctx.strokeRect(labelX, labelY, labelWidth, labelHeight);
      ctx.fillStyle = theme === 'dark' ? '#f8fafc' : '#1f2937';
      lines.forEach((line, index) => {
        ctx.fillText(line, labelX + paddingX, labelY + paddingY + 11 + index * lineHeight);
      });
    };
    const drawDrawingText = (drawing: ChartDrawing, start: { x: number; y: number }, end: { x: number; y: number }) => {
      const text = drawing.showText ? drawing.text.trim() : '';
      if (!text) return;

      const textAnchorRatio = drawing.textAlignment === 'left' ? 0.18 : drawing.textAlignment === 'right' ? 0.82 : 0.5;
      ctx.save();
      ctx.font = `${drawing.textItalic ? 'italic ' : ''}${drawing.textBold ? '700' : '500'} ${drawing.textSize}px ${getUiFontStack()}`;
      const paddingX = 6;
      const paddingY = 5;
      const textWidth = Math.min(220, ctx.measureText(text).width + paddingX * 2);
      const textHeight = drawing.textSize + paddingY * 2;
      const anchorX = start.x + (end.x - start.x) * textAnchorRatio;
      const anchorY = start.y + (end.y - start.y) * textAnchorRatio;
      const lineDeltaX = end.x - start.x;
      const lineDeltaY = end.y - start.y;
      const lineLength = Math.hypot(lineDeltaX, lineDeltaY) || 1;
      const normalX = -lineDeltaY / lineLength;
      const normalY = lineDeltaX / lineLength;
      const aboveNormalX = normalY <= 0 ? normalX : -normalX;
      const aboveNormalY = normalY <= 0 ? normalY : -normalY;
      const verticalDistance =
        drawing.textVerticalAlignment === 'top'
          ? textHeight / 2 + 8
          : drawing.textVerticalAlignment === 'bottom'
            ? -(textHeight / 2 + 8)
            : 0;
      const labelCenterX = anchorX + aboveNormalX * verticalDistance;
      const labelCenterY = anchorY + aboveNormalY * verticalDistance;
      const unclampedLabelX =
        drawing.textAlignment === 'left'
          ? labelCenterX + 4
          : drawing.textAlignment === 'right'
            ? labelCenterX - textWidth - 4
            : labelCenterX - textWidth / 2;
      const labelX = clamp(
        unclampedLabelX,
        chartArea.left + 4,
        chartArea.left + chartArea.width - textWidth - 4
      );
      const labelY = clamp(
        labelCenterY - textHeight / 2,
        chartArea.top + 4,
        chartArea.top + chartArea.height - textHeight - 4
      );

      ctx.fillStyle = theme === 'dark' ? 'rgba(15, 23, 42, 0.82)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(labelX, labelY, textWidth, textHeight);
      ctx.fillStyle = drawing.textColor;
      ctx.fillText(text, labelX + paddingX, labelY + paddingY + drawing.textSize, textWidth - paddingX * 2);
      ctx.restore();
    };
    const drawFibDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      const model = getFibRenderModel(drawing, points, chartArea);
      const fillAlpha = clamp(drawing.opacity * 0.14, 0.04, 0.4);

      model.polygons.forEach((polygon) => {
        if (polygon.points.length < 3) return;

        ctx.fillStyle = hexToRgba(polygon.color, fillAlpha);
        ctx.beginPath();
        polygon.points.forEach((point, index) => {
          if (index === 0) {
            ctx.moveTo(point.x, point.y);
          } else {
            ctx.lineTo(point.x, point.y);
          }
        });
        ctx.closePath();
        ctx.fill();
      });

      model.bands.forEach((band) => {
        if (band.outerRadius <= band.innerRadius) return;

        ctx.fillStyle = hexToRgba(band.color, fillAlpha);
        ctx.beginPath();
        ctx.arc(band.cx, band.cy, band.outerRadius, band.startAngle, band.endAngle);
        ctx.arc(band.cx, band.cy, band.innerRadius, band.endAngle, band.startAngle, true);
        ctx.closePath();
        ctx.fill();
      });

      model.connectors.forEach((line) => {
        ctx.strokeStyle = hexToRgba(line.color, drawing.opacity * 0.62);
        ctx.lineWidth = Math.max(1, drawing.lineWidth - 1);
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      model.lines.forEach((line) => {
        ctx.strokeStyle = hexToRgba(line.color, line.muted ? drawing.opacity * 0.38 : drawing.opacity);
        ctx.lineWidth = line.muted ? 1 : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        if (line.muted) {
          ctx.setLineDash([]);
        } else {
          applyDrawingLineStyle(drawing);
        }
        ctx.beginPath();
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      model.arcs.forEach((arc) => {
        ctx.strokeStyle = hexToRgba(arc.color, drawing.opacity);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        ctx.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      model.polylines.forEach((polyline) => {
        if (polyline.points.length < 2) return;

        ctx.strokeStyle = hexToRgba(polyline.color, drawing.opacity);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        polyline.points.forEach((point, index) => {
          if (index === 0) {
            ctx.moveTo(point.x, point.y);
          } else {
            ctx.lineTo(point.x, point.y);
          }
        });
        ctx.stroke();
        ctx.setLineDash([]);
      });

      if (model.labels.length > 0) {
        ctx.save();
        ctx.font = getCanvasFont(10);
        model.labels.forEach((label) => {
          ctx.fillStyle = hexToRgba(label.color, Math.min(1, drawing.opacity + 0.2));
          ctx.textAlign = label.align;
          ctx.textBaseline = label.baseline;
          ctx.fillText(label.text, label.x, label.y);
        });
        ctx.restore();
      }

      points.forEach((point) => drawDrawingHandle(point, selected));

      if (drawing.showPriceLabels || selected) {
        drawing.anchors.forEach((anchor, index) => {
          const point = points[index];
          if (!point) return;

          drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
        });
      }

      const connectorStart = points[0]!;
      const connectorEnd = points[1] ?? connectorStart;
      drawDrawingText(drawing, connectorStart, connectorEnd);
      drawDrawingStats(drawing, connectorStart, connectorEnd, selected);
    };
    const drawPatternDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      const model = getPatternRenderModel(drawing, points, chartArea);
      const fillAlpha = clamp(drawing.opacity * 0.16, 0.05, 0.4);

      model.polygons.forEach((polygon) => {
        if (polygon.points.length < 3) return;

        ctx.fillStyle = hexToRgba(polygon.color, fillAlpha);
        ctx.beginPath();
        polygon.points.forEach((point, index) => {
          if (index === 0) {
            ctx.moveTo(point.x, point.y);
          } else {
            ctx.lineTo(point.x, point.y);
          }
        });
        ctx.closePath();
        ctx.fill();
      });

      model.lines.forEach((line) => {
        ctx.strokeStyle = hexToRgba(line.color, line.dashed ? drawing.opacity * 0.72 : drawing.opacity);
        ctx.lineWidth = line.dashed ? Math.max(1, drawing.lineWidth - 1) : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        if (line.dashed) {
          ctx.setLineDash([5, 4]);
        } else {
          applyDrawingLineStyle(drawing);
        }
        ctx.beginPath();
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      model.arcs.forEach((arc) => {
        ctx.strokeStyle = hexToRgba(arc.color, drawing.opacity);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        ctx.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      model.polylines.forEach((polyline) => {
        if (polyline.points.length < 2) return;

        ctx.strokeStyle = hexToRgba(polyline.color, polyline.muted ? drawing.opacity * 0.4 : drawing.opacity);
        ctx.lineWidth = polyline.muted ? 1 : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        polyline.points.forEach((point, index) => {
          if (index === 0) {
            ctx.moveTo(point.x, point.y);
          } else {
            ctx.lineTo(point.x, point.y);
          }
        });
        ctx.stroke();
        ctx.setLineDash([]);
      });

      if (model.labels.length > 0) {
        ctx.save();
        ctx.font = getCanvasFont(10);
        model.labels.forEach((label) => {
          ctx.fillStyle = hexToRgba(label.color, Math.min(1, drawing.opacity + 0.2));
          ctx.textAlign = label.align;
          ctx.textBaseline = label.baseline;
          ctx.fillText(label.text, label.x, label.y);
        });
        ctx.restore();
      }

      points.forEach((point) => drawDrawingHandle(point, selected));

      if (drawing.showPriceLabels || selected) {
        drawing.anchors.forEach((anchor, index) => {
          const point = points[index];
          if (!point) return;

          drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
        });
      }

      const connectorStart = points[0]!;
      const connectorEnd = points[points.length - 1] ?? connectorStart;
      drawDrawingText(drawing, connectorStart, connectorEnd);
      drawDrawingStats(drawing, connectorStart, connectorEnd, selected);
    };
    const getShapeFillStyle = (drawing: ChartDrawing) =>
      hexToRgba(drawing.color, clamp(drawing.opacity * 0.2, 0.05, 0.4));
    const drawShapePath = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean,
      smooth: boolean,
      arrowEnd = false
    ) => {
      if (points.length < 2) return;

      ctx.save();
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      ctx.moveTo(points[0]!.x, points[0]!.y);
      if (smooth && points.length > 2) {
        for (let index = 1; index < points.length - 1; index += 1) {
          const current = points[index]!;
          const next = points[index + 1]!;
          ctx.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
        }
        const last = points[points.length - 1]!;
        ctx.lineTo(last.x, last.y);
      } else {
        points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      if (arrowEnd) {
        const tip = points[points.length - 1]!;
        const tail = points[points.length - 2]!;
        drawDrawingArrowEnd(drawing, tip, tail, 'arrow');
      }
    };
    const drawShapePolygon = (
      drawing: ChartDrawing,
      polygon: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      if (polygon.length < 3) return;

      ctx.save();
      ctx.fillStyle = getShapeFillStyle(drawing);
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      polygon.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };
    // Arrow mark glyph: the TIP sits exactly at the anchor (up arrow hangs below it, down arrow sits above it).
    const drawShapeArrowMarkGlyph = (
      drawing: ChartDrawing,
      point: { x: number; y: number },
      selected: boolean,
      direction: 'up' | 'down'
    ) => {
      const height = selected ? 22 : 20;
      const width = height * 0.78;
      const sign = direction === 'up' ? 1 : -1;

      ctx.save();
      ctx.translate(point.x, point.y);
      ctx.fillStyle = getDrawingStrokeColor(drawing);
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(sign * (width / 2), sign * (height * 0.45));
      ctx.lineTo(sign * (width * 0.2), sign * (height * 0.45));
      ctx.lineTo(sign * (width * 0.2), sign * height);
      ctx.lineTo(sign * (-width * 0.2), sign * height);
      ctx.lineTo(sign * (-width * 0.2), sign * (height * 0.45));
      ctx.lineTo(sign * (-width / 2), sign * (height * 0.45));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };
    // Arrow marker: fat solid tapered arrow from the first anchor to the second.
    const drawShapeArrowMarkerArrow = (
      drawing: ChartDrawing,
      from: { x: number; y: number },
      to: { x: number; y: number },
      selected: boolean
    ) => {
      const polygon = getArrowMarkerPolygon(from, to, selected ? drawing.lineWidth + 0.6 : drawing.lineWidth);
      if (!polygon) return;

      ctx.save();
      ctx.fillStyle = getDrawingStrokeColor(drawing);
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      polygon.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };
    const drawShapeDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const [first, second, third] = points;
      if (!first) return;

      const drawSegmentPreview = (from: { x: number; y: number }, to: { x: number; y: number }) => {
        ctx.save();
        ctx.strokeStyle = getDrawingStrokeColor(drawing);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        ctx.lineCap = 'round';
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      };

      if (drawing.kind === 'brush' || drawing.kind === 'highlighter') {
        drawShapePath(drawing, points, selected, true);
      } else if (drawing.kind === 'path') {
        drawShapePath(drawing, points, selected, false, true);
      } else if (drawing.kind === 'polyline') {
        if (arePolylinePointsClosed(points)) {
          drawShapePolygon(drawing, points.slice(0, -1), selected);
        } else {
          drawShapePath(drawing, points, selected, false);
        }
      } else if (drawing.kind === 'arrow-mark-up') {
        drawShapeArrowMarkGlyph(drawing, first, selected, 'up');
      } else if (drawing.kind === 'arrow-mark-down') {
        drawShapeArrowMarkGlyph(drawing, first, selected, 'down');
      } else if (drawing.kind === 'arrow-marker' && second) {
        drawShapeArrowMarkerArrow(drawing, first, second, selected);
      } else if (drawing.kind === 'arrow' && second) {
        drawSegmentPreview(first, second);
        drawDrawingArrowEnd(drawing, first, second, drawing.leftEnd);
        drawDrawingArrowEnd(drawing, second, first, drawing.rightEnd);
      } else if (drawing.kind === 'rectangle' && second) {
        drawShapePolygon(drawing, getRectangleCorners(first, second), selected);
      } else if (drawing.kind === 'rotated-rectangle' && second) {
        if (third) {
          drawShapePolygon(drawing, getRotatedRectangleCorners(first, second, third), selected);
        } else {
          drawSegmentPreview(first, second);
        }
      } else if (drawing.kind === 'circle' && second) {
        const radius = Math.hypot(second.x - first.x, second.y - first.y);
        ctx.save();
        ctx.fillStyle = getShapeFillStyle(drawing);
        ctx.strokeStyle = getDrawingStrokeColor(drawing);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        ctx.arc(first.x, first.y, Math.max(1, radius), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      } else if (drawing.kind === 'ellipse' && second) {
        if (third) {
          const { centerX, centerY, radiusX, radiusY, rotation } = getEllipseGeometry(first, second, third);
          ctx.save();
          ctx.fillStyle = getShapeFillStyle(drawing);
          ctx.strokeStyle = getDrawingStrokeColor(drawing);
          ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
          applyDrawingLineStyle(drawing);
          ctx.beginPath();
          ctx.ellipse(centerX, centerY, radiusX, radiusY, rotation, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        } else {
          drawSegmentPreview(first, second);
        }
      } else if (drawing.kind === 'triangle' && second) {
        if (third) {
          drawShapePolygon(drawing, [first, second, third], selected);
        } else {
          drawSegmentPreview(first, second);
        }
      } else if (drawing.kind === 'arc' && second) {
        if (third) {
          const curvePoints = getShapeCurvePoints(drawing.kind, points);
          ctx.save();
          ctx.fillStyle = getShapeFillStyle(drawing);
          ctx.beginPath();
          curvePoints.forEach((point, index) => {
            if (index === 0) {
              ctx.moveTo(point.x, point.y);
            } else {
              ctx.lineTo(point.x, point.y);
            }
          });
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          drawShapePath(drawing, curvePoints, selected, false);
        } else {
          drawSegmentPreview(first, second);
        }
      } else if ((drawing.kind === 'curve' || drawing.kind === 'double-curve') && second) {
        drawShapePath(drawing, getShapeCurvePoints(drawing.kind, points), selected, false);
      }

      if (isFreehandDrawingTool(drawing.kind)) {
        drawDrawingHandle(first, selected);
        const last = points[points.length - 1];
        if (last && last !== first) drawDrawingHandle(last, selected);
      } else {
        points.forEach((point) => drawDrawingHandle(point, selected));
      }

      if (drawing.showPriceLabels && !isFreehandDrawingTool(drawing.kind)) {
        drawing.anchors.forEach((anchor, index) => {
          const point = points[index];
          if (!point) return;
          drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
        });
      }

      const connectorStart = first;
      const connectorEnd = points[points.length - 1] ?? { x: first.x + 1, y: first.y };
      const textEnd = connectorStart === connectorEnd ? { x: connectorStart.x + 1, y: connectorStart.y } : connectorEnd;
      drawDrawingText(drawing, connectorStart, textEnd);
      drawDrawingStats(drawing, connectorStart, textEnd, selected);
    };
    const traceTextDrawingRoundedRect = (rect: { x: number; y: number; w: number; h: number }, radius: number) => {
      const r = Math.min(radius, rect.w / 2, rect.h / 2);
      ctx.beginPath();
      ctx.moveTo(rect.x + r, rect.y);
      ctx.lineTo(rect.x + rect.w - r, rect.y);
      ctx.arcTo(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + r, r);
      ctx.lineTo(rect.x + rect.w, rect.y + rect.h - r);
      ctx.arcTo(rect.x + rect.w, rect.y + rect.h, rect.x + rect.w - r, rect.y + rect.h, r);
      ctx.lineTo(rect.x + r, rect.y + rect.h);
      ctx.arcTo(rect.x, rect.y + rect.h, rect.x, rect.y + rect.h - r, r);
      ctx.lineTo(rect.x, rect.y + r);
      ctx.arcTo(rect.x, rect.y, rect.x + r, rect.y, r);
      ctx.closePath();
    };
    const drawTextDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      const editor = drawingTextEditor && drawingTextEditor.drawingId === drawing.id ? drawingTextEditor : null;
      const model = getTextDrawingRenderModel(drawing, points, {
        mutedTextColor: theme === 'dark' ? '#787b86' : '#9598a1',
        popupVisible: selected || editor !== null,
        editingCell:
          editor && editor.cellRow !== undefined && editor.cellCol !== undefined
            ? { row: editor.cellRow, col: editor.cellCol }
            : null,
      });

      ctx.save();
      if (drawing.kind === 'image' && model.selectionRect) {
        const rect = model.selectionRect;
        const bitmap = drawing.imageSrc ? getTextDrawingImage(drawing.imageSrc) : null;
        if (bitmap) {
          ctx.save();
          ctx.globalAlpha = clamp(drawing.opacity, 0.1, 1);
          ctx.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h);
          ctx.restore();
        } else {
          ctx.fillStyle = hexToRgba('#787b86', 0.12);
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
          ctx.strokeStyle = TEXT_DRAWING_CARD_BORDER;
          ctx.lineWidth = 1;
          ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
        }
      }
      model.lines.forEach((line) => {
        ctx.strokeStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.setLineDash(line.dash ?? []);
        ctx.beginPath();
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
      });
      model.boxes.forEach((box) => {
        if (box.shadow) {
          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
          ctx.shadowBlur = 10;
          ctx.shadowOffsetY = 2;
        }
        traceTextDrawingRoundedRect(box, box.r);
        if (box.fill) {
          ctx.fillStyle = box.fill;
          ctx.fill();
        }
        if (box.shadow) ctx.restore();
        if (box.stroke) {
          traceTextDrawingRoundedRect(box, box.r);
          ctx.strokeStyle = box.stroke;
          ctx.lineWidth = box.strokeWidth ?? 1;
          ctx.stroke();
        }
      });
      if (model.gridLines.length > 0) {
        ctx.strokeStyle = TEXT_DRAWING_CARD_BORDER;
        ctx.lineWidth = 1;
        ctx.beginPath();
        model.gridLines.forEach((line) => {
          ctx.moveTo(line.start.x, line.start.y);
          ctx.lineTo(line.end.x, line.end.y);
        });
        ctx.stroke();
      }
      model.polygons.forEach((polygon) => {
        if (polygon.points.length < 3) return;
        ctx.beginPath();
        polygon.points.forEach((point, index) => {
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.closePath();
        if (polygon.fill) {
          ctx.fillStyle = polygon.fill;
          ctx.fill();
        }
        if (polygon.stroke) {
          ctx.strokeStyle = polygon.stroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      });
      model.circles.forEach((circle) => {
        ctx.beginPath();
        ctx.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
        if (circle.fill) {
          ctx.fillStyle = circle.fill;
          ctx.fill();
        }
        if (circle.stroke) {
          ctx.strokeStyle = circle.stroke;
          ctx.lineWidth = circle.strokeWidth ?? 1;
          ctx.stroke();
        }
      });
      model.images.forEach((img) => {
        const bitmap = getTextDrawingImage(img.src);
        if (bitmap) {
          ctx.drawImage(bitmap, img.x, img.y, img.w, img.h);
        } else if (img.fallbackText) {
          // Twemoji SVG not decoded yet — show the native glyph for this frame.
          ctx.font = img.fallbackFont ?? ctx.font;
          ctx.fillStyle = img.fallbackColor ?? '#000000';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(img.fallbackText, img.x + img.w / 2, img.y + img.h / 2);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
        }
      });
      model.texts.forEach((block, index) => {
        // The inline textarea overlay replaces this block while editing.
        if (editor && model.editorTextIndex === index) return;
        if (block.placeholder && !selected && !editor) return;
        ctx.font = block.font;
        ctx.fillStyle = block.color;
        ctx.textAlign = block.align === 'center' ? 'center' : 'left';
        ctx.textBaseline = 'alphabetic';
        block.lines.forEach((line, lineIndex) => {
          ctx.fillText(line, block.x, block.y + lineIndex * block.lineHeight + block.lineHeight * 0.78);
        });
        ctx.textAlign = 'left';
      });
      if ((selected || editor) && model.selectionRect) {
        const outline = {
          x: model.selectionRect.x - 3,
          y: model.selectionRect.y - 3,
          w: model.selectionRect.w + 6,
          h: model.selectionRect.h + 6,
        };
        traceTextDrawingRoundedRect(outline, 5);
        ctx.strokeStyle = DRAWING_DEFAULT_COLOR;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const forecastPillTextColor = theme === 'dark' ? '#150f23' : '#ffffff';
    const drawForecastPill = (
      lines: string[],
      centerX: number,
      edgeY: number,
      background: string,
      placement: 'above' | 'below',
      textColor = forecastPillTextColor
    ) => {
      if (lines.length === 0) return null;

      ctx.save();
      ctx.font = getCanvasFont(11);
      const paddingX = 8;
      const paddingY = 5;
      const lineHeight = 14;
      const pillWidth = Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2;
      const pillHeight = lines.length * lineHeight + paddingY * 2;
      const pillX = clamp(centerX - pillWidth / 2, chartArea.left + 4, chartArea.left + chartArea.width - pillWidth - 4);
      const pillY = placement === 'above' ? edgeY - pillHeight - 6 : edgeY + 6;

      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(pillX, pillY, pillWidth, pillHeight, 4);
      } else {
        ctx.rect(pillX, pillY, pillWidth, pillHeight);
      }
      ctx.fillStyle = background;
      ctx.fill();
      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((line, index) => {
        ctx.fillText(line, pillX + pillWidth / 2, pillY + paddingY + lineHeight * index + lineHeight / 2);
      });
      ctx.restore();

      return { x: pillX, y: pillY, width: pillWidth, height: pillHeight };
    };
    const formatForecastDate = (ms: number) => {
      const date = new Date(ms);
      const datePart = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate()
      ).padStart(2, '0')}`;
      if (isDailyPlusTimeframe(timeframe)) return datePart;

      return `${datePart} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    };
    const drawForecastCandle = (
      centerX: number,
      bar: { open: number; high: number; low: number; close: number },
      width: number,
      bullColor: string,
      bearColor: string,
      alpha: number,
      hollow: boolean
    ) => {
      const isBullish = bar.close >= bar.open;
      const color = isBullish ? bullColor : bearColor;
      const highY = priceToY(bar.high);
      const lowY = priceToY(bar.low);
      const openY = priceToY(bar.open);
      const closeY = priceToY(bar.close);
      const bodyTop = Math.min(openY, closeY);
      const bodyHeight = Math.max(1, Math.abs(closeY - openY));

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(centerX, highY);
      ctx.lineTo(centerX, lowY);
      ctx.stroke();
      if (hollow) {
        ctx.fillStyle = hexToRgba(color.startsWith('#') ? color : DRAWING_DEFAULT_COLOR, 0.24);
        ctx.fillRect(centerX - width / 2, bodyTop, width, bodyHeight);
        ctx.strokeRect(centerX - width / 2, bodyTop, width, bodyHeight);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(centerX - width / 2, bodyTop, width, bodyHeight);
      }
      ctx.restore();
    };
    const drawPositionDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      const [entry, entryEnd, target, stop] = points;
      const entryAnchor = drawing.anchors[0];
      const targetAnchor = drawing.anchors[2];
      const stopAnchor = drawing.anchors[3];
      if (!entry || !entryEnd || !target || !stop || !entryAnchor || !targetAnchor || !stopAnchor) return;

      const isLong = drawing.kind === 'long-position';
      const left = Math.min(entry.x, entryEnd.x);
      const right = Math.max(entry.x, entryEnd.x);
      const zoneWidth = Math.max(1, right - left);

      ctx.save();
      ctx.fillStyle = palette.greenSoft;
      ctx.fillRect(left, Math.min(entry.y, target.y), zoneWidth, Math.max(1, Math.abs(target.y - entry.y)));
      ctx.fillStyle = palette.redSoft;
      ctx.fillRect(left, Math.min(entry.y, stop.y), zoneWidth, Math.max(1, Math.abs(stop.y - entry.y)));

      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, Math.min(1, drawing.opacity + 0.1));
      ctx.beginPath();
      ctx.moveTo(left, entry.y);
      ctx.lineTo(right, entry.y);
      ctx.stroke();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = palette.green;
      ctx.beginPath();
      ctx.moveTo(left, target.y);
      ctx.lineTo(right, target.y);
      ctx.stroke();
      ctx.strokeStyle = palette.red;
      ctx.beginPath();
      ctx.moveTo(left, stop.y);
      ctx.lineTo(right, stop.y);
      ctx.stroke();
      ctx.restore();

      const targetDelta = Math.abs(targetAnchor.price - entryAnchor.price);
      const stopDelta = Math.abs(entryAnchor.price - stopAnchor.price);
      const qty = stopDelta > 0 ? POSITION_RISK_AMOUNT / stopDelta : 0;
      const ratio = stopDelta > 0 ? targetDelta / stopDelta : 0;
      const lastClose = candles[candles.length - 1]?.close ?? entryAnchor.price;
      const openPnl = (lastClose - entryAnchor.price) * qty * (isLong ? 1 : -1);
      const centerX = (left + right) / 2;

      if (selected) {
        const targetPercent = entryAnchor.price !== 0 ? (targetDelta / entryAnchor.price) * 100 : 0;
        const stopPercent = entryAnchor.price !== 0 ? (stopDelta / entryAnchor.price) * 100 : 0;
        const targetTicks = Math.round(targetDelta / POSITION_PRICE_TICK).toLocaleString();
        const stopTicks = Math.round(stopDelta / POSITION_PRICE_TICK).toLocaleString();
        const zoneTop = Math.min(target.y, stop.y);
        const zoneBottom = Math.max(target.y, stop.y);

        drawForecastPill(
          [`Target: ${formatValue(targetDelta)} (${targetPercent.toFixed(2)}%) ${targetTicks}, Amount: ${formatValue(
            qty * targetDelta
          )}`],
          centerX,
          isLong ? zoneTop : zoneBottom,
          palette.green,
          isLong ? 'above' : 'below'
        );
        drawForecastPill(
          [`Stop: ${formatValue(stopDelta)} (${stopPercent.toFixed(2)}%) ${stopTicks}, Amount: ${formatValue(
            qty * stopDelta
          )}`],
          centerX,
          isLong ? zoneBottom : zoneTop,
          palette.red,
          isLong ? 'below' : 'above'
        );
        drawForecastPill(
          [`Open PnL: ${formatValue(openPnl)}, Qty: ${formatPositionQty(qty)}`, `Risk/reward ratio: ${ratio.toFixed(2)}`],
          centerX,
          entry.y,
          openPnl >= 0 ? palette.green : palette.red,
          'below'
        );

        drawingPriceLabels.push({ y: entry.y, price: entryAnchor.price, color: FIB_DEFAULT_TREND_COLOR, selected });
        drawingPriceLabels.push({ y: target.y, price: targetAnchor.price, color: palette.green, selected });
        drawingPriceLabels.push({ y: stop.y, price: stopAnchor.price, color: palette.red, selected });
      }

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawForecastArrowDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const [start, end] = points;
      const startAnchor = drawing.anchors[0];
      const endAnchor = drawing.anchors[1] ?? startAnchor;
      if (!start || !end || !startAnchor || !endAnchor) return;

      const curve = sampleForecastCurve(start, end);
      ctx.save();
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      curve.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = getDrawingStrokeColor(drawing);
      [start, end].forEach((point) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.6, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();

      drawForecastPill(
        [formatValue(startAnchor.price), formatForecastDate(timeForDrawingAnchor(startAnchor))],
        start.x,
        start.y,
        drawing.color,
        'below',
        '#ffffff'
      );

      const priceDelta = endAnchor.price - startAnchor.price;
      const percentDelta = startAnchor.price !== 0 ? (priceDelta / startAnchor.price) * 100 : 0;
      const startIndex = logicalIndexForDrawingAnchor(startAnchor);
      const endIndex = logicalIndexForDrawingAnchor(endAnchor);
      const timeDelta = Math.abs(timeForDrawingAnchor(endAnchor) - timeForDrawingAnchor(startAnchor));
      const dayCount = Math.round(timeDelta / 86_400_000);
      const barCount = Math.round(Math.abs(endIndex - startIndex));
      const durationText = dayCount >= 1 ? `${dayCount}d` : `${barCount} bars`;
      const sign = priceDelta >= 0 ? '' : '-';
      const targetPill = drawForecastPill(
        [
          `${sign}${formatValue(Math.abs(priceDelta))} (${percentDelta.toFixed(2)}%) in ${durationText}`,
          `${formatValue(endAnchor.price)} · ${formatForecastDate(timeForDrawingAnchor(endAnchor))}`,
        ],
        end.x,
        end.y,
        drawing.color,
        'above',
        '#ffffff'
      );

      const lastIndex = candles.length - 1;
      if (endIndex <= lastIndex + 0.0001 && lastIndex >= 0) {
        const fromIndex = Math.max(0, Math.ceil(Math.min(startIndex, endIndex)));
        const toIndex = Math.min(lastIndex, Math.floor(Math.max(startIndex, endIndex)));
        const isUp = endAnchor.price >= startAnchor.price;
        let reached = false;
        for (let index = fromIndex; index <= toIndex; index += 1) {
          const candle = candles[index];
          if (!candle) continue;
          if (isUp ? candle.high >= endAnchor.price : candle.low <= endAnchor.price) {
            reached = true;
            break;
          }
        }
        const badgeEdgeY = (targetPill ? targetPill.y : end.y) - 4;
        drawForecastPill([reached ? 'SUCCESS' : 'FAILURE'], end.x, badgeEdgeY, reached ? palette.green : palette.red, 'above');
      }

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawBarsPatternDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const [start, end] = points;
      const firstAnchor = drawing.anchors[0];
      const secondAnchor = drawing.anchors[1];
      if (!start || !end || !firstAnchor || !secondAnchor) return;

      const firstIndex = logicalIndexForDrawingAnchor(firstAnchor);
      const secondIndex = logicalIndexForDrawingAnchor(secondAnchor);
      const baseAnchor = firstIndex <= secondIndex ? firstAnchor : secondAnchor;
      const bars =
        drawing.patternBars && drawing.patternBars.length > 0
          ? drawing.patternBars
          : captureBarsPatternData(
              candles,
              drawing.anchors.map((anchor) => ({ ...anchor, logicalIndex: logicalIndexForDrawingAnchor(anchor) }))
            );
      const leftX = Math.min(start.x, end.x);
      const rightX = Math.max(start.x, end.x);

      if (bars.length === 0) {
        ctx.save();
        ctx.strokeStyle = hexToRgba(drawing.color, drawing.opacity * 0.6);
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.restore();
      } else {
        const step = (rightX - leftX) / bars.length;
        const barWidth = clamp(step * 0.64, 1, 12);
        bars.forEach((bar, index) => {
          drawForecastCandle(
            leftX + step * (index + 0.5),
            {
              open: baseAnchor.price + bar.open,
              high: baseAnchor.price + bar.high,
              low: baseAnchor.price + bar.low,
              close: baseAnchor.price + bar.close,
            },
            barWidth,
            drawing.color,
            drawing.color,
            Math.min(1, drawing.opacity + 0.1),
            true
          );
        });
      }

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawGhostFeedDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const ghostCandles = buildGhostFeedCandles(
        drawing.anchors.map((anchor) => ({ ...anchor, logicalIndex: logicalIndexForDrawingAnchor(anchor) })),
        drawing.seed ?? 7
      );
      const ghostWidth = clamp(candleSpacing * 0.64, 1, 12);

      ghostCandles.forEach((bar) => {
        drawForecastCandle(xForIndex(bar.logicalIndex), bar, ghostWidth, palette.green, palette.red, 0.45, false);
      });

      ctx.save();
      ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, selected ? 0.9 : 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.stroke();
      ctx.restore();

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawProjectionDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const [apex, first, second] = points;
      if (!apex || !first) return;

      ctx.save();
      if (!second) {
        ctx.strokeStyle = hexToRgba(drawing.color, drawing.opacity * 0.7);
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(apex.x, apex.y);
        ctx.lineTo(first.x, first.y);
        ctx.stroke();
        ctx.restore();
        points.forEach((point) => drawDrawingHandle(point, selected));
        return;
      }

      const polygon = buildProjectionSectorPolygon(apex, first, second);
      ctx.fillStyle = hexToRgba(drawing.color, clamp(drawing.opacity * 0.16, 0.05, 0.4));
      ctx.beginPath();
      polygon.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      polygon.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawAnchoredVwapDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const anchor = drawing.anchors[0];
      const anchorPoint = points[0];
      if (!anchor || !anchorPoint) return;

      const series = computeAnchoredVwap(candles, logicalIndexForDrawingAnchor(anchor));
      ctx.save();
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      series.forEach((sample, index) => {
        const x = xForIndex(sample.logicalIndex);
        const y = priceToY(sample.value);
        if (index === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = getDrawingStrokeColor(drawing);
      ctx.beginPath();
      ctx.arc(anchorPoint.x, anchorPoint.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawVolumeProfileDrawing = (
      drawing: ChartDrawing,
      points: Array<{ x: number; y: number }>,
      selected: boolean
    ) => {
      const firstAnchor = drawing.anchors[0];
      if (!firstAnchor || points.length === 0) return;

      const anchoredToEnd = drawing.kind === 'anchored-volume-profile';
      const secondAnchor = anchoredToEnd ? null : drawing.anchors[1];
      if (!anchoredToEnd && !secondAnchor) return;

      const fromIndex = logicalIndexForDrawingAnchor(firstAnchor);
      const toIndex = anchoredToEnd ? candles.length - 1 : logicalIndexForDrawingAnchor(secondAnchor!);
      const profile = computeVolumeProfile(candles, fromIndex, toIndex);
      const leftX = anchoredToEnd
        ? points[0]!.x
        : Math.min(points[0]!.x, points[1]!.x);
      const rightX = anchoredToEnd
        ? xForIndex(candles.length - 1) + candleSpacing / 2
        : Math.max(points[0]!.x, points[1]!.x);

      ctx.save();
      ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, 0.7);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(leftX, chartArea.top);
      ctx.lineTo(leftX, chartArea.top + chartArea.height);
      if (!anchoredToEnd) {
        ctx.moveTo(rightX, chartArea.top);
        ctx.lineTo(rightX, chartArea.top + chartArea.height);
      }
      ctx.stroke();

      if (profile && rightX - leftX > 2) {
        const topY = priceToY(profile.maxPrice);
        const bottomY = priceToY(profile.minPrice);
        if (!anchoredToEnd) {
          ctx.strokeStyle = hexToRgba(drawing.color, 0.35);
          ctx.strokeRect(leftX, topY, rightX - leftX, bottomY - topY);
        }

        profile.rows.forEach((row, index) => {
          const rowTotal = row.upVolume + row.downVolume;
          if (rowTotal <= 0) return;

          const rowTop = priceToY(row.priceHigh);
          const rowBottom = priceToY(row.priceLow);
          const rowHeight = Math.max(1, rowBottom - rowTop - 1);
          const rowWidth = (rowTotal / profile.maxRowVolume) * (rightX - leftX);
          const upWidth = rowWidth * (row.upVolume / rowTotal);
          const inValueArea = index >= profile.valueAreaLow && index <= profile.valueAreaHigh;
          const alpha = inValueArea ? 0.5 : 0.24;

          ctx.fillStyle = hexToRgba(palette.green, alpha);
          ctx.fillRect(leftX, rowTop, upWidth, rowHeight);
          ctx.fillStyle = hexToRgba(palette.red, alpha);
          ctx.fillRect(leftX + upWidth, rowTop, rowWidth - upWidth, rowHeight);
        });

        const pocRow = profile.rows[profile.pocIndex]!;
        const pocY = priceToY((pocRow.priceLow + pocRow.priceHigh) / 2);
        ctx.strokeStyle = palette.ma;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(leftX, pocY);
        ctx.lineTo(rightX, pocY);
        ctx.stroke();
      }
      ctx.restore();

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawMeasureArrowHead = (
      tip: { x: number; y: number },
      angle: number,
      color: string
    ) => {
      const size = 8;
      ctx.save();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - Math.cos(angle - Math.PI / 6) * size, tip.y - Math.sin(angle - Math.PI / 6) * size);
      ctx.lineTo(tip.x - Math.cos(angle + Math.PI / 6) * size, tip.y - Math.sin(angle + Math.PI / 6) * size);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    const drawMeasureLabel = (
      lines: string[],
      centerX: number,
      edgeY: number,
      placement: 'above' | 'below',
      color: string,
      variant: 'default' | 'measure' = 'default'
    ) => {
      if (lines.length === 0) return;

      ctx.save();
      ctx.font = getCanvasFont(variant === 'measure' ? 12 : 11);
      const paddingX = 9;
      const paddingY = 6;
      const lineHeight = 15;
      const labelWidth = Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2;
      const labelHeight = lines.length * lineHeight + paddingY * 2;
      const labelX = clamp(centerX - labelWidth / 2, chartArea.left + 4, chartArea.left + chartArea.width - labelWidth - 4);
      const labelY = clamp(
        placement === 'above' ? edgeY - labelHeight - 8 : edgeY + 8,
        chartArea.top + 4,
        chartArea.top + chartArea.height - labelHeight - 4
      );

      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(labelX, labelY, labelWidth, labelHeight, 4);
      } else {
        ctx.rect(labelX, labelY, labelWidth, labelHeight);
      }
      ctx.fillStyle =
        variant === 'measure'
          ? hexToRgba(color, 0.96)
          : theme === 'dark'
            ? 'rgba(15, 23, 42, 0.86)'
            : 'rgba(255, 255, 255, 0.94)';
      ctx.fill();
      if (variant === 'default') {
        ctx.strokeStyle = hexToRgba(color, 0.72);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = variant === 'measure' ? '#ffffff' : theme === 'dark' ? '#f8fafc' : '#1f2937';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((line, index) => {
        ctx.fillText(line, labelX + labelWidth / 2, labelY + paddingY + lineHeight * index + lineHeight / 2);
      });
      ctx.restore();
    };
    const drawMeasureDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      const [start, end] = points;
      const startAnchor = drawing.anchors[0];
      const endAnchor = drawing.anchors[1];
      if (!start || !end || !startAnchor || !endAnchor) return;

      const left = Math.min(start.x, end.x);
      const right = Math.max(start.x, end.x);
      const top = Math.min(start.y, end.y);
      const bottom = Math.max(start.y, end.y);
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;
      const fullMeasure = isMeasureDrawingTool(drawing.kind);
      // Measure tints its body by direction (blue up / red down) like TradingView; the other range
      // tools keep their own color. Axis labels below stay drawing.color so they read blue either way.
      const measureBodyColor = fullMeasure
        ? endAnchor.price >= startAnchor.price
          ? MEASURE_UP_COLOR
          : MEASURE_DOWN_COLOR
        : drawing.color;
      const strokeColor = fullMeasure ? hexToRgba(measureBodyColor, drawing.opacity) : getDrawingStrokeColor(drawing);
      const includesPrice = drawing.kind === 'price-range' || drawing.kind === 'date-price-range' || fullMeasure;
      const includesTime = drawing.kind === 'date-range' || drawing.kind === 'date-price-range' || fullMeasure;

      ctx.save();
      ctx.fillStyle = hexToRgba(measureBodyColor, fullMeasure ? 0.18 : 0.12);
      ctx.fillRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);

      if (includesPrice) {
        if (drawing.kind === 'price-range') {
          ctx.beginPath();
          ctx.moveTo(left, start.y);
          ctx.lineTo(right, start.y);
          ctx.moveTo(left, end.y);
          ctx.lineTo(right, end.y);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(centerX, start.y);
        ctx.lineTo(centerX, end.y);
        ctx.stroke();
        drawMeasureArrowHead({ x: centerX, y: end.y }, end.y >= start.y ? Math.PI / 2 : -Math.PI / 2, strokeColor);
      }
      if (includesTime) {
        if (drawing.kind === 'date-range') {
          ctx.beginPath();
          ctx.moveTo(start.x, top);
          ctx.lineTo(start.x, bottom);
          ctx.moveTo(end.x, top);
          ctx.lineTo(end.x, bottom);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(start.x, centerY);
        ctx.lineTo(end.x, centerY);
        ctx.stroke();
        drawMeasureArrowHead({ x: end.x, y: centerY }, end.x >= start.x ? 0 : Math.PI, strokeColor);
      }
      ctx.setLineDash([]);
      ctx.restore();

      const priceDelta = endAnchor.price - startAnchor.price;
      const percentDelta = startAnchor.price !== 0 ? (priceDelta / startAnchor.price) * 100 : 0;
      const priceSign = priceDelta >= 0 ? '' : '-';
      const startIndex = logicalIndexForDrawingAnchor(startAnchor);
      const endIndex = logicalIndexForDrawingAnchor(endAnchor);
      const signedTimeDelta = timeForDrawingAnchor(endAnchor) - timeForDrawingAnchor(startAnchor);
      // Measure keeps the sign on ticks/bars/duration (negative on a down or backwards drag) to match
      // TradingView; the other range tools keep reporting absolute spans.
      const tickCount = Math.round(Math.abs(priceDelta) / POSITION_PRICE_TICK);
      const ticks = `${fullMeasure && priceDelta < 0 ? '-' : ''}${tickCount.toLocaleString()}`;
      const barsDelta = fullMeasure ? Math.round(endIndex - startIndex) : Math.round(Math.abs(endIndex - startIndex));
      const timeDelta = Math.abs(signedTimeDelta);
      const dayCount = Math.floor(timeDelta / 86_400_000);
      const hourCount = Math.floor((timeDelta % 86_400_000) / 3_600_000);
      const minuteCount = Math.round((timeDelta % 3_600_000) / 60_000);
      const durationCore =
        dayCount >= 1 ? `${dayCount}d` : hourCount >= 1 ? `${hourCount}h ${minuteCount}m` : `${minuteCount}m`;
      const durationText = `${fullMeasure && signedTimeDelta < 0 ? '-' : ''}${durationCore}`;
      const volumeFrom = clamp(Math.ceil(Math.min(startIndex, endIndex)), 0, candles.length - 1);
      const volumeTo = clamp(Math.floor(Math.max(startIndex, endIndex)), 0, candles.length - 1);
      let rangeVolume = 0;
      for (let index = volumeFrom; index <= volumeTo; index += 1) {
        rangeVolume += candles[index]?.volume ?? 0;
      }

      const priceLine = `${priceSign}${formatValue(Math.abs(priceDelta))} (${percentDelta.toFixed(2)}%) ${ticks}`;
      const dateLine = `${barsDelta} bars, ${durationText}`;
      const volumeLine = `Vol ${formatCompact(rangeVolume)}`;
      const labelLines =
        drawing.kind === 'price-range'
          ? [priceLine]
          : drawing.kind === 'date-range'
            ? [dateLine, volumeLine]
            : [priceLine, dateLine, volumeLine];
      const placement: 'above' | 'below' = end.y <= start.y ? 'above' : 'below';
      drawMeasureLabel(
        labelLines,
        centerX,
        placement === 'above' ? top : bottom,
        placement,
        measureBodyColor,
        fullMeasure ? 'measure' : 'default'
      );

      if (fullMeasure) {
        drawingPriceLabels.push(
          { y: start.y, price: startAnchor.price, color: drawing.color, selected: true },
          { y: end.y, price: endAnchor.price, color: drawing.color, selected: true }
        );
        drawingTimeLabels.push(
          { x: start.x, time: timeForDrawingAnchor(startAnchor), color: drawing.color },
          { x: end.x, time: timeForDrawingAnchor(endAnchor), color: drawing.color }
        );
      }

      points.forEach((point) => drawDrawingHandle(point, selected));
    };
    const drawForecastDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
      if (isPositionDrawingTool(drawing.kind)) {
        drawPositionDrawing(drawing, points, selected);
      } else if (drawing.kind === 'forecast') {
        drawForecastArrowDrawing(drawing, points, selected);
      } else if (drawing.kind === 'bars-pattern') {
        drawBarsPatternDrawing(drawing, points, selected);
      } else if (drawing.kind === 'ghost-feed') {
        drawGhostFeedDrawing(drawing, points, selected);
      } else if (drawing.kind === 'projection') {
        drawProjectionDrawing(drawing, points, selected);
      } else if (drawing.kind === 'anchored-vwap') {
        drawAnchoredVwapDrawing(drawing, points, selected);
      } else if (drawing.kind === 'fixed-volume-profile' || drawing.kind === 'anchored-volume-profile') {
        drawVolumeProfileDrawing(drawing, points, selected);
      } else if (
        drawing.kind === 'price-range' ||
        drawing.kind === 'date-range' ||
        drawing.kind === 'date-price-range'
      ) {
        drawMeasureDrawing(drawing, points, selected);
      }
    };
    const drawDrawing = (drawing: ChartDrawing, selected: boolean) => {
      const points = drawing.anchors.map(pointForDrawingAnchor);
      if (isPatternDrawingTool(drawing.kind)) {
        if (points.length < 2) return;

        drawPatternDrawing(drawing, points, selected);
        return;
      }
      if (isForecastDrawingTool(drawing.kind)) {
        if (points.length < Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))) return;

        drawForecastDrawing(drawing, points, selected);
        return;
      }
      if (isShapeDrawingTool(drawing.kind)) {
        // Shape tools render stage previews (e.g. the baseline of an ellipse) before all anchors exist.
        if (points.length < Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))) return;

        drawShapeDrawing(drawing, points, selected);
        return;
      }

      if (isTextDrawingTool(drawing.kind)) {
        if (points.length < 1) return;

        drawTextDrawing(drawing, points, selected);
        return;
      }

      // Channels preview their base line, and the trend-based fib extension its 1 -> 2 leg,
      // from the second click - the same staged way the shape and forecast tools above do.
      const minimumDrawingPoints =
        isChannelDrawingTool(drawing.kind) || drawing.kind === 'fib-extension'
          ? Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))
          : getRequiredDrawingAnchorCount(drawing.kind);
      if (points.length < minimumDrawingPoints) return;

      if (isMeasureDrawingTool(drawing.kind)) {
        drawMeasureDrawing(drawing, points, selected);
        return;
      }

      if (isFibDrawingTool(drawing.kind)) {
        drawFibDrawing(drawing, points, selected);
        return;
      }

      const renderedSegments = getDrawingRenderedSegments(drawing, points, chartArea);
      const primarySegment = renderedSegments[0];
      if (!primarySegment) return;

      if (isChannelDrawingTool(drawing.kind) && drawing.fillBackground) {
        const fillSegments = getChannelFillSegments(drawing, renderedSegments);
        if (fillSegments) {
          ctx.save();
          ctx.fillStyle = getChannelFillColor(drawing);
          ctx.beginPath();
          ctx.moveTo(fillSegments[0].start.x, fillSegments[0].start.y);
          ctx.lineTo(fillSegments[0].end.x, fillSegments[0].end.y);
          ctx.lineTo(fillSegments[1].end.x, fillSegments[1].end.y);
          ctx.lineTo(fillSegments[1].start.x, fillSegments[1].start.y);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      renderedSegments.forEach((segment) => {
        ctx.strokeStyle = segment.muted ? hexToRgba(drawing.color, drawing.opacity * 0.56) : getDrawingStrokeColor(drawing);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        if (segment.muted && drawing.lineStyle === 'solid') {
          ctx.setLineDash([drawing.lineWidth * 2.5, drawing.lineWidth * 2.5]);
        }
        ctx.beginPath();
        ctx.moveTo(segment.start.x, segment.start.y);
        ctx.lineTo(segment.end.x, segment.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      if (!isChannelDrawingTool(drawing.kind)) {
        drawDrawingArrowEnd(drawing, primarySegment.start, primarySegment.end, drawing.leftEnd);
        drawDrawingArrowEnd(drawing, primarySegment.end, primarySegment.start, drawing.rightEnd);
      }

      points.forEach((point) => drawDrawingHandle(point, selected));
      if (drawing.showMiddlePoint && points[0] && points[1]) {
        drawDrawingHandle({ x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 }, true);
      }

      if ((drawing.showPriceLabels || (selected && !isVerticalDrawingTool(drawing.kind))) && !isVerticalDrawingTool(drawing.kind)) {
        drawing.anchors.forEach((anchor, index) => {
          const point = points[index];
          if (!point) return;
          drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
        });
      }

      drawDrawingText(drawing, primarySegment.start, primarySegment.end);
      drawDrawingStats(drawing, primarySegment.start, primarySegment.end, selected);
    };

    // Each pane is filtered against its own symbol, so a layout showing different
    // instruments side by side keeps every drawing on the chart it was drawn on.
    const paneSymbol = paneStatesRef.current[paneIndex]?.symbol ?? '';
    const visiblePaneDrawings = drawings.filter(
      (drawing) =>
        drawing.paneIndex === paneIndex &&
        (drawing.indicatorId ?? null) === surfaceId &&
        shouldRenderDrawingForSymbol(drawing, paneSymbol) &&
        shouldRenderDrawingForTimeframe(drawing, timeframe)
    );

    visiblePaneDrawings
      .forEach((drawing) => drawDrawing(drawing, drawing.id === selectedDrawingId));

    if (
      pendingDrawing &&
      isMultiAnchorDrawingTool(pendingDrawing.tool) &&
      pendingDrawing.paneIndex === paneIndex &&
      (pendingDrawing.indicatorId ?? null) === surfaceId
    ) {
      drawDrawing(
        {
          id: `pending-${pendingDrawing.tool}`,
          kind: pendingDrawing.tool,
          paneIndex,
          symbol: paneSymbol,
          anchors: [...pendingDrawing.anchors, pendingDrawing.preview],
          locked: false,
          visible: true,
          color: getDefaultDrawingColor(pendingDrawing.tool),
          opacity: getDefaultDrawingOpacity(pendingDrawing.tool),
          lineWidth: getDefaultDrawingLineWidth(pendingDrawing.tool),
          lineStyle: DRAWING_DEFAULT_LINE_STYLE,
          extend: 'none',
          leftEnd: getDefaultDrawingLeftEnd(pendingDrawing.tool),
          rightEnd: getDefaultDrawingRightEnd(pendingDrawing.tool),
          text: '',
          showText: false,
          textColor: DRAWING_DEFAULT_TEXT_COLOR,
          textSize: 12,
          textBold: false,
          textItalic: false,
          textAlignment: 'center',
          textVerticalAlignment: 'top',
          showMiddlePoint: false,
          showMidline: false,
          fillBackground: true,
          backgroundTransparency: DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY,
          showPriceLabels: false,
          fibLevels: createDefaultFibLevels(pendingDrawing.tool),
          fibShowLevelLabels: true,
          fibShowPriceLabels: true,
          fibBackground: true,
          fibReverse: false,
          stats: createDefaultDrawingStats(),
          timeframeVisibility: createDefaultDrawingTimeframeVisibility(),
          alertEnabled: false,
          alertCondition: 'crossing',
          alertFrequency: 'only-once',
          alertMessage: '',
          visibility: 'all',
          syncInLayout: false,
          syncGlobally: false,
          createdAt: 0,
          updatedAt: 0,
        },
        true
      );
    }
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

    const scaleValueToY = (value: number) =>
      priceToChartY(value, activePriceRange, chartArea, invertPriceScale);
    const priceToY = (price: number) =>
      scaleValueToY(priceToScaleValue(price, priceScaleMode, priceScaleBase));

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
    const timeTicks = createTimelineTicks(viewRange, candles, timeframe, chartArea.width, narrowChart)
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
        // All 20 ChartStyle members are handled above; `default` used to sit alongside
        // `candles`, so a 21st style would have silently painted candles instead of failing.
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
    const previousSessionClose = getPreviousSessionClose(candles, timeframe);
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
      paneShowVolume,
      priceScaleAppearance,
      priceScaleMode,
      priceScaleBase,
      priceDecimals,
      timeframe,
      latestCandle,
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
      formatTime,
      formatSymbolName: () => formatSymbol(pane.symbol, symbolSearchOptions),
    };

    drawPriceReferenceLines(chromeEnv);

    paintDrawingsOnSurface({
      ctx,
      paneIndex,
      surfaceId: null,
      chartArea,
      candles,
      intervalMs,
      viewRange,
      candleSpacing,
      priceToY,
      xForIndex,
      formatValue: (value: number) => formatPrice(value, priceDecimals),
      timeframe: pane.timeframe,
      drawingPriceLabels,
      drawingTimeLabels,
    });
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

      if (chartDirtyRef.current) {
        chartDirtyRef.current = false;
        countdownFrameAtRef.current = now;
        paintChartSurfaces();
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
  const getPaneLegendSnapshot = (paneIndex: number) => {
    // Replay-truncated, so the legend's OHLC is the replay bar's, not the live one's.
    const pane = displayPanes[paneIndex];
    if (!pane || pane.candles.length === 0) {
      return {
        pane,
        legendIndex: -1,
        legendCandle: null,
        legendChange: 0,
        legendChangePercent: 0,
        legendDayChange: 0,
        legendDayChangePercent: 0,
        legendTone: 'positive' as const,
      };
    }

    const latestCandle = pane.candles[pane.candles.length - 1] ?? null;
    const legendIndex =
      getHoverLegendIndex(paneIndex, pane, getCurrentHoverMousePosition(paneIndex)) ?? pane.candles.length - 1;
    const legendCandle = legendIndex >= 0 ? pane.candles[legendIndex] ?? latestCandle : latestCandle;
    const legendChange = legendCandle ? legendCandle.close - legendCandle.open : 0;
    const legendChangePercent =
      legendCandle && legendCandle.open !== 0 ? (legendChange / legendCandle.open) * 100 : 0;

    // TradingView "Last day change values": legend candle close vs the close of
    // the last candle before that candle's UTC day (candle.time is Binance ms).
    let legendDayChange = 0;
    let legendDayChangePercent = 0;
    if (legendCandle && legendIndex > 0) {
      const dayStart = Math.floor(legendCandle.time / 86400000) * 86400000;
      let previousDayCandle: Candle | null = null;
      for (let index = legendIndex - 1; index >= 0; index -= 1) {
        const candidate = pane.candles[index];
        if (candidate.time < dayStart) {
          previousDayCandle = candidate;
          break;
        }
      }
      if (previousDayCandle && previousDayCandle.close !== 0) {
        legendDayChange = legendCandle.close - previousDayCandle.close;
        legendDayChangePercent = (legendDayChange / previousDayCandle.close) * 100;
      }
    }

    return {
      pane,
      legendIndex,
      legendCandle,
      legendChange,
      legendChangePercent,
      legendDayChange,
      legendDayChangePercent,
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
  const openAuthPanel = (mode: AuthMode, actionLabel = '') => {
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
    setEditingAlert(null);
  };
  const openCreateAlert = (currentPrice?: number) => {
    if (!requireAuthenticatedAction('alert')) return;
    closeHeaderOverlays();
    setAlertDialogPriceOverride(
      typeof currentPrice === 'number' && Number.isFinite(currentPrice) ? currentPrice : null,
    );
    setEditingAlert(null);
    setAlertDialogOpen(true);
  };
  const openEditAlert = (alert: ChartAlert) => {
    if (!requireAuthenticatedAction('alert')) return;
    closeHeaderOverlays();
    setAlertDialogPriceOverride(null);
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
    // Drawings stay on the chart after signing out — drawing is part of the free
    // tier, so there is nothing here to tear down.
    closeHeaderOverlays();
    closeAlertDialog();
    dismissChartAlertToast();
    clearChartHistory();

    if (!supabase) {
      authSessionRef.current = null;
      resetIndicatorAccessForGuest();
      setAuthUser(null);
      return;
    }

    const currentSession = authSessionRef.current ?? (await supabase.auth.getSession()).data.session;
    await sendUserTrackingEvent(currentSession, 'sign_out');
    await supabase.auth.signOut();
    authSessionRef.current = null;
    resetIndicatorAccessForGuest();
    setAuthUser(null);
  };
  const openSymbolSearch = () => {
    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setSymbolSearchMode('chart');
    setSymbolSearchQuery(stripExchangePrefix(activeSymbol));
    setSymbolSearchCategory('all');
    setActiveSymbolSearchIndex(0);
    setHeaderPanel('symbolSearch');
  };

  /**
   * The watchlist's "+". Same dialog as the toolbar's symbol picker, but picking a
   * result adds to the list instead of charting it — so it opens on an *empty* query
   * rather than seeded with the charted symbol, which is a starting point for
   * "what do I want to chart", not for "what do I want to add".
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
            ? openPaneSeries(pane, index, { symbol: resolvedSymbol })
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
          ? openPaneSeries(pane, index, { timeframe: nextTimeframe })
          : pane
      )
    );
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

    setSettingsTarget(null);
    setMoreTarget(null);
    setOpenMenu(null);
    setHeaderPanel('quickSearch');
  };
  const persistSavedChartLayouts = (layouts: SavedChartLayout[]) => {
    const nextLayouts = layouts.slice(0, MAX_SAVED_CHART_LAYOUTS);
    setSavedChartLayouts(nextLayouts);
    window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(nextLayouts));
  };
  const setPersistedActiveSavedLayoutId = (layoutId: string | null) => {
    setActiveSavedLayoutId(layoutId);
    if (layoutId) {
      window.localStorage.setItem(ACTIVE_CHART_LAYOUT_STORAGE_KEY, layoutId);
    } else {
      window.localStorage.removeItem(ACTIVE_CHART_LAYOUT_STORAGE_KEY);
    }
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

    return {
      id: existingLayout?.id ?? `layout-${now}`,
      name,
      createdAt: existingLayout?.createdAt ?? now,
      updatedAt: now,
      selectedLayoutId: selectedLayout.id,
      activePaneIndex: clamp(activePaneIndex, 0, Math.max(0, paneCount - 1)),
      chartStyle,
      theme,
      layoutSync: { ...layoutSync },
      chartSettings: { ...chartSettings },
      indicators: copyActiveIndicatorsWithMigrations(indicatorsSnapshot),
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
      window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(nextLayouts));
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
    setAutomaticTrendLineInputDrafts({});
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
    setAutomaticTrendLineInputDrafts({});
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
  const confirmChartLayoutSave = () => {
    if (!requireAuthenticatedAction('save')) return;

    const trimmedName = layoutName.trim();
    const name = trimmedName.length > 0 ? trimmedName : `Chart layout ${savedChartLayouts.length + 1}`;
    const existingLayout = layoutSaveTargetId
      ? savedChartLayouts.find((layout) => layout.id === layoutSaveTargetId)
      : undefined;
    const nextLayout = buildSavedChartLayout(name, existingLayout);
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
const restoreSavedChartLayout = (layout: SavedChartLayout, closeOverlays = true) => {
  clearChartHistory();
  const layoutOption = getLayoutOptionById(layout.selectedLayoutId);
  const paneSnapshots = layout.panes.length > 0 ? layout.panes : [createSavedPaneSnapshot(createChartPaneState())];
  const restoreNonce = Date.now();
    const restoredPanes = Array.from({ length: layoutOption.cells.length }, (_unused, index) =>
      createChartPaneStateFromSnapshot(paneSnapshots[index] ?? paneSnapshots[0], restoreNonce)
    );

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
    const restoredIndicators = copyActiveIndicatorsWithMigrations(layout.indicators).map((indicator, index) => ({
      ...indicator,
      id: `${indicator.definitionId}-${restoreNonce}-${index}`,
    }));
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
setPendingDrawing(null);
setActiveDrawingTool(null);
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

  const nextLayouts = savedChartLayouts.filter((layout) => layout.id !== layoutId);
  persistSavedChartLayouts(nextLayouts);
  if (activeSavedLayoutId === layoutId) {
    setPersistedActiveSavedLayoutId(nextLayouts[0]?.id ?? null);
  }

  // A removal is invisible to the push effect, which only sees rows that are still in the
  // list, so the tombstone is written here. `is_autosave` is cleared with it so a deleted
  // layout cannot keep holding the one-active-row slot.
  const supabase = supabaseRef.current;
  chartLayoutPushedUpdatedAtRef.current.delete(layoutId);
  if (supabase && authUser) {
    void supabase
      .from('chart_layouts')
      .update({ deleted_at: new Date().toISOString(), is_autosave: false })
      .eq('user_id', authUser.id)
      .eq('client_id', layoutId);
  }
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
    if (!isAuthenticated || !layoutAutosave || !activeSavedLayoutId) return;

    const handle = window.setTimeout(() => {
      setSavedChartLayouts((current) => {
        const existingLayout = current.find((layout) => layout.id === activeSavedLayoutId);
        if (!existingLayout) return current;

        const nextLayout = buildSavedChartLayout(existingLayout.name, existingLayout);
        const nextLayouts = [nextLayout, ...current.filter((layout) => layout.id !== nextLayout.id)].slice(
          0,
          MAX_SAVED_CHART_LAYOUTS
        );

        window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(nextLayouts));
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
    indicatorPaneSizesByPane,
    isAuthenticated,
    layoutAutosave,
    layoutSync,
    paneCount,
    selectedLayoutId,
    theme,
  ]);
  useEffect(() => {
    activeSavedLayoutIdRef.current = activeSavedLayoutId;
  }, [activeSavedLayoutId]);
  // Pull saved layouts from the account. Local-first: the browser copy stays authoritative
  // until the server answers, and any failure degrades to the pre-existing
  // localStorage-only behavior rather than surfacing an error mid-chart.
  useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase || !authUser) return;

    let cancelled = false;

    const pullChartLayouts = async () => {
      const { data, error } = await supabase
        .from('chart_layouts')
        .select('client_id, name, snapshot, schema_version, is_autosave, deleted_at')
        .order('updated_at', { ascending: false })
        .limit(MAX_SAVED_CHART_LAYOUTS * 2);
      if (cancelled || error || !data) return;

      const rows = data as ChartLayoutSyncRow[];
      const remoteBeforeMigration = rows.flatMap((row) => {
        const layout = fromChartLayoutRow<SavedChartLayout>(row);
        return layout ? [layout] : [];
      });
      const remoteLayoutIdsNeedingMigration = new Set(
        remoteBeforeMigration
          .filter((layout) => hasPendingIndicatorSettingsMigration(layout.indicators))
          .map((layout) => layout.id)
      );
      const remote = remoteBeforeMigration.map(copySavedChartLayoutWithMigrations);
      // A browser that only holds the first-run seed has nothing of the user's to defend,
      // so the account's layouts are taken wholesale. If the account is empty too the
      // merge comes back empty and the seed simply stays.
      const local = seededDefaultChartLayoutRef.current ? [] : readStoredChartLayouts();
      const merged = mergeChartLayouts({
        local,
        remote,
        tombstones: readChartLayoutTombstones(rows),
        limit: MAX_SAVED_CHART_LAYOUTS,
      });
      if (cancelled || merged.length === 0) return;

      setSavedChartLayouts(merged);
      window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(merged));
      // Whatever arrived from the server is already there — record it as pushed so the
      // push effect does not immediately echo the entire list back.
      const remoteById = new Map(remote.map((layout) => [layout.id, layout.updatedAt]));
      for (const layout of merged) {
        if (
          remoteById.get(layout.id) === layout.updatedAt &&
          !remoteLayoutIdsNeedingMigration.has(layout.id)
        ) {
          chartLayoutPushedUpdatedAtRef.current.set(layout.id, layout.updatedAt);
        }
      }

      // Adopt the account's active layout, but only on the first sync of a page session,
      // so a later background sync can never yank a chart the user is working in. This is
      // additionally self-disarming: any local edit has already bumped the local
      // `updatedAt` to now, which outranks the remote copy and skips the restore.
      if (chartLayoutSyncAppliedRef.current) return;
      chartLayoutSyncAppliedRef.current = true;

      const remoteActiveId = rows.find((row) => row.is_autosave && row.deleted_at === null)?.client_id ?? null;
      const targetId = remoteActiveId ?? activeSavedLayoutIdRef.current;
      // The merge can drop the layout this browser had active — a first-run seed replaced
      // by the account's layouts, or a layout deleted elsewhere — so fall back to the most
      // recently edited one rather than leaving the active id pointing at nothing.
      const target = merged.find((layout) => layout.id === targetId) ?? merged[0];
      if (!target) return;

      const localTarget = local.find((layout) => layout.id === target.id);
      const remoteIsNewer = !localTarget || target.updatedAt > localTarget.updatedAt;
      if (remoteIsNewer || target.id !== activeSavedLayoutIdRef.current) {
        // Only re-assert the deep link while it is still what the chart shows: this lands
        // seconds after mount, and a symbol the user picked in the meantime is theirs.
        const deepLinkStillCharted = livePaneStatesRef.current[0]?.symbol === requestedChartSymbol;
        restoreSavedChartLayout(target, false);
        if (deepLinkStillCharted) applyRequestedChartSymbol();
      }
    };

    void pullChartLayouts();

    return () => {
      cancelled = true;
    };
  }, [authUser]);
  // Push locally changed layouts back to the account, debounced. This one effect covers
  // every local write path — `persistSavedChartLayouts`, `persistActiveSavedChartLayout`
  // and the autosave effect all land in `savedChartLayouts`.
  useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase || !authUser) return;

    const handle = window.setTimeout(() => {
      void (async () => {
        const activeId = activeSavedLayoutIdRef.current;
        const changed = selectChartLayoutsToPush(savedChartLayouts, chartLayoutPushedUpdatedAtRef.current);
        const activeChanged = pushedActiveLayoutIdRef.current !== activeId;
        const activeLayout = savedChartLayouts.find((layout) => layout.id === activeId);
        // Switching layouts without editing one still has to move the active marker, so
        // the active layout joins the batch even when its snapshot is unchanged.
        const pending =
          activeChanged && activeLayout && !changed.some((layout) => layout.id === activeId)
            ? [...changed, activeLayout]
            : changed;
        if (pending.length === 0) return;

        // `chart_layouts_one_autosave_per_user_idx` is a partial unique index, so the old
        // marker is cleared in its own statement first; a single multi-row upsert could
        // transiently hold two autosave rows and trip the index.
        if (activeId) {
          await supabase
            .from('chart_layouts')
            .update({ is_autosave: false })
            .eq('user_id', authUser.id)
            .eq('is_autosave', true)
            .neq('client_id', activeId);
        }

        const { error } = await supabase
          .from('chart_layouts')
          .upsert(
            pending.map((layout) => toChartLayoutRow(layout, authUser.id, layout.id === activeId)),
            { onConflict: 'user_id,client_id' }
          );
        if (error) return;

        for (const layout of pending) {
          chartLayoutPushedUpdatedAtRef.current.set(layout.id, layout.updatedAt);
        }
        pushedActiveLayoutIdRef.current = activeId;
      })();
    }, 800);

    return () => window.clearTimeout(handle);
  }, [activeSavedLayoutId, authUser, savedChartLayouts]);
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
      automaticTrendLineInputDrafts={automaticTrendLineInputDrafts}
      setAutomaticTrendLineInputDrafts={setAutomaticTrendLineInputDrafts}
      indicatorVisibilityControls={indicatorVisibilityControls}
      setIndicatorVisibilityControls={setIndicatorVisibilityControls}
      indicatorStyleDialogOptions={indicatorStyleDialogOptions}
      setIndicatorStyleDialogOptions={setIndicatorStyleDialogOptions}
      indicatorStyleRowsEnabled={indicatorStyleRowsEnabled}
      setIndicatorStyleRowsEnabled={setIndicatorStyleRowsEnabled}
      updateIndicatorSettings={updateIndicatorSettings}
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
    return pane !== undefined && shouldRenderDrawingForSymbol(drawing, pane.symbol);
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

    const nextDrawings = drawingsRef.current.filter(
      (drawing) =>
        drawing.paneIndex !== paneIndex ||
        !drawing.indicatorId ||
        !indicatorIds.has(drawing.indicatorId),
    );
    if (nextDrawings.length !== drawingsRef.current.length) {
      drawingsRef.current = nextDrawings;
      setDrawings(nextDrawings);
      persistDrawingsToStorage(nextDrawings);
    }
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
      toggleSelectedDrawingLock={toggleSelectedDrawingLock}
      updateSelectedDrawingAnchor={updateSelectedDrawingAnchor}
    />
  );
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
  const renderWatchlistPage = () => (
    <WatchlistPage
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
      openWatchlistAdvancedView={openWatchlistAdvancedView}
      openWatchlistNameDialog={openWatchlistNameDialog}
      openWatchlistPicker={openWatchlistPicker}
      openWatchlistSymbolSearch={openWatchlistSymbolSearch}
      moveWatchlistSection={moveActiveWatchlistSection}
      moveWatchlistSymbol={moveActiveWatchlistSymbol}
      removeSymbolFromActiveWatchlist={removeSymbolFromActiveWatchlist}
      resolveWatchlistSymbolOption={resolveWatchlistSymbolOption}
      resolveWatchlistQuote={resolveWatchlistQuote}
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
      getIndicatorLegendName={getIndicatorLegendName}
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
      palette={palette}
      paneIndicatorSeries={paneIndicatorSeries}
      getPaneLegendSnapshot={getPaneLegendSnapshot}
      getIndicatorsForPane={getIndicatorsForPane}
      getIndicatorLegendName={getIndicatorLegendName}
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
      mobileDrawerReturnFocusRef={mobileMoreActionsButtonRef}
      widgetbarWidth={widgetbarWidth}
      widgetbarPagesRef={widgetbarPagesRef}
      isAuthenticated={isAuthenticated}
      strategyLabOpen={strategyLabOpen}
      setWidgetbarPage={setWidgetbarPage}
      setStrategyLabOpen={setStrategyLabOpen}
      openAuthPanel={openAuthPanel}
      handleWidgetbarResizeDrag={handleWidgetbarResizeDrag}
      renderWatchlistPage={renderWatchlistPage}
      renderAlertsPage={renderAlertsPage}
      renderObjectTreePage={renderObjectTreePage}
    />
  );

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
      renderIndicatorLegend={renderIndicatorLegend}
      renderInstrumentLegend={renderInstrumentLegend}
      renderLegendContextMenu={renderLegendContextMenu}
      renderSelectedDrawingToolbar={renderSelectedDrawingToolbar}
      retryPane={retryPane}
    />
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
  const alertDialogSymbol = {
    symbol: editingAlert?.symbol ?? alertDialogSnapshot?.symbol ?? activeSymbol,
    exchange: editingAlert?.exchange ?? alertDialogSnapshot?.exchange,
    interval: editingAlert?.interval ?? alertDialogSnapshot?.interval ?? activeTimeframe,
    currency: editingAlert?.currency ?? alertDialogSnapshot?.currency,
  };

  return (
    <main className="chart-terminal" data-theme={theme}>
      <header className="chart-topbar" aria-label="Chart command bar">
        <div ref={controlRackRef} className="top-command-bar" aria-label="Chart controls">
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
            setSelectedLayoutId={setSelectedLayoutId}
            setHeaderPanel={setHeaderPanel}
            layoutSync={layoutSync}
            updateLayoutSync={updateLayoutSync}
            openSaveLayoutDialog={openSaveLayoutDialog}
            activeSavedLayout={activeSavedLayout}
            savedChartLayouts={savedChartLayouts}
            copyCurrentChartLayout={copyCurrentChartLayout}
            layoutAutosave={layoutAutosave}
            setLayoutAutosave={setLayoutAutosave}
            layoutSaveStatus={layoutSaveStatus}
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
              actionLabel={authActionLabel}
              onClose={closeHeaderOverlays}
              onTrackingIntent={(event) => {
                pendingAuthTrackingEventRef.current = event;
              }}
            />
          )}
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
              setPriceScaleAppearanceValue={setPriceScaleAppearanceValue}
              closeHeaderOverlays={closeHeaderOverlays}
            />
          )}
        </div>
      </header>

      {alertDialogOpen && isAuthenticated ? (
        <ChartAlertDialog
          currentSymbol={alertDialogSymbol}
          currentPrice={alertDialogCurrentPrice}
          sources={alertDialogSources}
          existingAlert={editingAlert}
          onSave={saveChartAlert}
          onClose={closeAlertDialog}
        />
      ) : null}

      <ChartStage
        activeDrawingTool={activeDrawingTool}
        activePane={activePane}
        activePaneIndex={activePaneIndex}
        canvasRefs={canvasRefs}
        chartSettings={chartSettings}
        closeIndicatorEditor={closeIndicatorEditor}
        closeScaleSettingsMenu={closeScaleSettingsMenu}
        closeScaleSettingsSubmenu={closeScaleSettingsSubmenu}
        cursorTool={cursorTool}
        displayPanes={displayPanes}
        drawingDragRef={drawingDragRef}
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
        getPreviousSessionClose={getPreviousSessionClose}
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
        renderPaneOverlays={renderPaneOverlays}
        renderReplayDialogs={renderReplayDialogs}
        renderReplayToolbar={renderReplayToolbar}
        renderWidgetbar={renderWidgetbar}
        requestLegendRender={requestLegendRender}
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
