'use client';

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CanvasHTMLAttributes,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  INDICATOR_DEFINITIONS,
  INDICATOR_MA_TYPE_OPTIONS,
  INDICATOR_SMOOTHING_OPTIONS,
  INDICATOR_SOURCE_OPTIONS,
  computeIndicatorSeries,
  getIndicatorColorLabel,
  getIndicatorDefinition,
  getIndicatorLegendSuffix,
  getIndicatorSettingLabel,
  sanitizePeriod,
  type ActiveIndicator,
  type IndicatorComputedSeries,
  type IndicatorDefinition,
  type IndicatorMaType,
  type IndicatorSettings,
  type IndicatorSmoothingType,
  type IndicatorSource,
} from '@/lib/indicators';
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
import { computeTimePriceOpportunityProfiles, getTimePriceOpportunityPeriod } from '@/lib/timePriceOpportunity';
import { computeVolumeFootprint } from '@/lib/volumeFootprint';
import { buildRatioCandles, parseSymbolExpression } from '@/lib/symbolExpressions';
import { INDEX_SEEDS, STOCK_SEEDS } from '@/lib/marketCatalog';
import {
  ASSET_DETAIL_STANDARDS,
  getAssetTypeForVenue,
  type AssetDetailFieldDefinition,
  type AssetDetails,
  type AssetType,
} from '@/lib/assetDetails';
import { EMOJI_CATEGORIES, twemojiSvgUrl } from './emoji-data';
import {
  ICON_CATEGORIES,
  ICON_TOKEN_PREFIX,
  STICKER_EMOJIS,
  getIconGlyphById,
  iconSvgDataUrl,
} from './icon-data';
import {
  Bell,
  Bookmark,
  ChevronLeft,
  Check,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Layers,
  Lock,
  Magnet,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Ruler,
  Settings,
  Trash2,
  Type,
  Unlock,
  X,
} from 'lucide-react';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const createSupabaseBrowserClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined' || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return null;
  }

  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
};

const getOrCreateUserTrackingDeviceId = (): string => {
  const existingDeviceId = window.localStorage.getItem(USER_TRACKING_DEVICE_STORAGE_KEY);
  if (existingDeviceId) {
    return existingDeviceId;
  }

  const nextDeviceId =
    typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  window.localStorage.setItem(USER_TRACKING_DEVICE_STORAGE_KEY, nextDeviceId);
  return nextDeviceId;
};

const getUserTrackingBrowserContext = () => ({
  devicePixelRatio: window.devicePixelRatio,
  language: navigator.language,
  languages: Array.from(navigator.languages ?? []).slice(0, 5),
  platform: navigator.platform,
  screen: {
    colorDepth: window.screen.colorDepth,
    height: window.screen.height,
    width: window.screen.width,
  },
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

const sendUserTrackingEvent = async (session: Session | null, eventType: UserTrackingEventType): Promise<void> => {
  if (!session?.access_token || typeof window === 'undefined') {
    return;
  }

  try {
    await fetch('/api/user-tracking', {
      body: JSON.stringify({
        browserContext: getUserTrackingBrowserContext(),
        deviceId: getOrCreateUserTrackingDeviceId(),
        eventType,
      }),
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
  } catch {
    // Tracking should never block account actions or chart rendering.
  }
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Real aggressor (taker) buy volume from Binance klines/WS — powers the volume
  // footprint's true buy/sell split. Absent for feeds that do not provide it.
  takerBuyVolume?: number;
}

interface MousePosition {
  x: number;
  y: number;
  dataY: number;
  logicalIndex: number;
}

interface ViewRange {
  startIndex: number;
  endIndex: number;
  candlesPerView: number;
}

interface PriceRange {
  minPrice: number;
  maxPrice: number;
}

interface TimeStep {
  unit: 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
  step: number;
  durationMs: number;
}

interface Palette {
  canvasTop: string;
  canvasBottom: string;
  grid: string;
  gridStrong: string;
  text: string;
  textBright: string;
  crosshair: string;
  axisBg: string;
  axisBorder: string;
  green: string;
  red: string;
  greenSoft: string;
  redSoft: string;
  wick: string;
  line: string;
  ma: string;
  volume: string;
}

type BinanceKline = [number, string, string, string, string, string, ...unknown[]];
type ChartStyle =
  | 'bars'
  | 'candles'
| 'hollow-candles'
| 'volume-candles'
| 'volume-footprint'
| 'time-price-opportunity'
| 'line'
  | 'line-markers'
  | 'step-line'
  | 'area'
  | 'hlc-area'
  | 'baseline'
  | 'columns'
  | 'high-low'
  | 'heikin-ashi'
  | 'renko'
  | 'line-break'
  | 'kagi'
  | 'point-figure'
  | 'range';

const NON_STANDARD_CHART_STYLES: ReadonlySet<ChartStyle> = new Set([
  'renko',
  'line-break',
  'kagi',
  'point-figure',
  'range',
]);
type ThemeName = 'dark' | 'light';
type PriceScaleMode = 'regular' | 'percent' | 'indexed-to-100' | 'logarithmic';
type FeedStatus = 'connecting' | 'live' | 'offline';
type MenuKey = 'timeframe' | 'chartStyle' | 'indicators';
type ChartPointerArea = 'plot' | 'price-scale' | 'time-scale' | 'outside';
type ChartDragMode = 'none' | 'chart-pan' | 'price-scale';
type ChartTouchGestureMode = 'none' | 'pan' | 'pinch';
type CursorToolId = 'cross' | 'dot' | 'arrow' | 'demonstration' | 'magic' | 'eraser';
type DrawingToolId =
  | 'trend-line'
  | 'ray'
  | 'info-line'
  | 'extended-line'
  | 'trend-angle'
  | 'horizontal-line'
  | 'horizontal-ray'
  | 'vertical-line'
  | 'cross-line'
  | 'parallel-channel'
  | 'regression-trend'
  | 'flat-top-bottom'
  | 'disjoint-channel'
  | 'fib-retracement'
  | 'fib-extension'
  | 'fib-channel'
  | 'fib-time-zone'
  | 'fib-speed-fan'
  | 'fib-trend-time'
  | 'fib-circles'
  | 'fib-spiral'
  | 'fib-arcs'
  | 'fib-wedge'
  | 'xabcd-pattern'
  | 'cypher-pattern'
  | 'head-and-shoulders'
  | 'abcd-pattern'
  | 'triangle-pattern'
  | 'three-drives-pattern'
  | 'elliott-impulse-wave'
  | 'elliott-correction-wave'
  | 'elliott-triangle-wave'
  | 'elliott-double-combo-wave'
  | 'elliott-triple-combo-wave'
  | 'cyclic-lines'
  | 'time-cycles'
  | 'sine-line'
  | 'long-position'
  | 'short-position'
  | 'forecast'
  | 'bars-pattern'
  | 'ghost-feed'
  | 'projection'
  | 'anchored-vwap'
  | 'fixed-volume-profile'
  | 'anchored-volume-profile'
  | 'price-range'
  | 'date-range'
  | 'date-price-range'
  | 'measure'
  | 'brush'
  | 'highlighter'
  | 'arrow-marker'
  | 'arrow'
  | 'arrow-mark-up'
  | 'arrow-mark-down'
  | 'rectangle'
  | 'rotated-rectangle'
  | 'path'
  | 'circle'
  | 'ellipse'
  | 'polyline'
  | 'triangle'
  | 'arc'
  | 'curve'
  | 'double-curve'
  | 'text'
  | 'note'
  | 'price-note'
  | 'pin'
  | 'table'
  | 'callout'
  | 'comment'
  | 'price-label'
  | 'signpost'
  | 'flag-mark'
  | 'image'
  | 'post'
  | 'idea'
  | 'emoji';
type IconDrawingToolId = 'emoji';
type DrawingMenuId =
  | 'cursor'
  | 'line-tools'
  | 'fib-tools'
  | 'pattern-tools'
  | 'forecast-tools'
  | 'shape-tools'
  | 'text-tools'
  | 'icon-tools'
  | 'magnet';
type IconToolTab = 'emojis' | 'stickers' | 'icons';
type DrawingLineStyle = 'solid' | 'dashed' | 'dotted';
type DrawingExtendMode = 'none' | 'left' | 'right' | 'both';
type DrawingVisibilityMode = 'all' | 'intraday' | 'daily-plus';
type DrawingMagnetMode = 'off' | 'weak' | 'strong';
type DrawingToolbarMenuId = 'templates' | 'color' | 'text' | 'width' | 'style' | 'settings' | 'alert' | 'more';
type DrawingSettingsTab = 'style' | 'text' | 'coordinates' | 'visibility';
type DrawingArrowEnd = 'none' | 'arrow';
type DrawingTextAlignment = 'left' | 'center' | 'right';
type DrawingTextVerticalAlignment = 'top' | 'middle' | 'bottom';
type DrawingStatsPosition = 'above' | 'below' | 'right';
type DrawingStatsSelectValue =
  | 'hidden'
  | 'priceRange'
  | 'percentChange'
  | 'change'
  | 'barsRange'
  | 'dateTimeRange'
  | 'distance'
  | 'angle'
  | 'all';
type DrawingAlertCondition = 'crossing' | 'crossing-up' | 'crossing-down' | 'greater-than' | 'less-than';
type DrawingAlertFrequency = 'only-once' | 'once-per-bar' | 'once-per-bar-close';
type DrawingDragMode = 'none' | 'body' | 'start' | 'end' | 'third' | 'fourth' | 'fifth' | 'sixth' | 'seventh';
type DrawingHitTarget = Exclude<DrawingDragMode, 'none'>;
type DrawingHoverTarget = DrawingHitTarget | null;
type AuthMode = 'login' | 'signup';
type AuthOAuthProvider = 'google' | 'github';
type UserTrackingEventType = 'session_seen' | 'sign_in' | 'sign_up' | 'token_refreshed' | 'sign_out';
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
  startViewRange: ViewRange;
  startDistance: number;
  startMidX: number;
}

interface ChartCanvasArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface CanvasDrawSize {
  width: number;
  height: number;
  dpr: number;
}

interface DrawingRenderedSegment {
  start: { x: number; y: number };
  end: { x: number; y: number };
  muted?: boolean;
}

interface ChartInteractionBounds {
  minPrice: number;
  maxPrice: number;
  priceScaleBase: number;
  chartArea: ChartCanvasArea;
  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
}

interface ChartDrawingAnchor {
  logicalIndex: number;
  price: number;
  time?: number;
}

interface DrawingPatternBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

interface DrawingFibLevel {
  value: number;
  enabled: boolean;
  color: string;
}

interface ChartDrawing {
  id: string;
  kind: DrawingToolId;
  paneIndex: number;
  // Sub-pane the drawing lives on: undefined = price pane, otherwise the id of an
  // oscillator indicator whose separate pane hosts the drawing. Anchor `price` is
  // then expressed in that indicator's value scale (e.g. 0-100 for RSI), which is
  // timeframe-independent — exactly how TradingView anchors pane drawings.
  indicatorId?: string;
  anchors: ChartDrawingAnchor[];
  locked: boolean;
  visible: boolean;
  color: string;
  opacity: number;
  lineWidth: number;
  lineStyle: DrawingLineStyle;
  extend: DrawingExtendMode;
  leftEnd: DrawingArrowEnd;
  rightEnd: DrawingArrowEnd;
  text: string;
  showText: boolean;
  textColor: string;
  textSize: number;
  textBold: boolean;
  textItalic: boolean;
  textAlignment: DrawingTextAlignment;
  textVerticalAlignment: DrawingTextVerticalAlignment;
  showMiddlePoint: boolean;
  showPriceLabels: boolean;
  fibLevels: DrawingFibLevel[];
  fibShowLevelLabels: boolean;
  fibShowPriceLabels: boolean;
  fibBackground: boolean;
  fibReverse: boolean;
  stats: DrawingStatsState;
  timeframeVisibility: Record<string, boolean>;
  alertEnabled: boolean;
  alertCondition: DrawingAlertCondition;
  alertFrequency: DrawingAlertFrequency;
  alertMessage: string;
  visibility: DrawingVisibilityMode;
  syncInLayout: boolean;
  syncGlobally: boolean;
  patternBars?: DrawingPatternBar[] | undefined;
  seed?: number | undefined;
  tableRows?: number | undefined;
  tableCols?: number | undefined;
  tableCells?: string[][] | undefined;
  imageSrc?: string | undefined;
  contentUrl?: string | undefined;
  contentMeta?: string | undefined;
  createdAt: number;
  updatedAt: number;
}

interface DrawingTextEditorState {
  drawingId: string;
  paneIndex: number;
  indicatorId?: string;
  cellRow?: number;
  cellCol?: number;
}

interface ContentToolDialogState {
  kind: 'image' | 'post' | 'idea';
  paneIndex: number;
  indicatorId?: string;
  anchor: ChartDrawingAnchor;
  x: number;
  y: number;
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

interface DrawingStatsState {
  priceRange: boolean;
  percentChange: boolean;
  change: boolean;
  barsRange: boolean;
  dateTimeRange: boolean;
  distance: boolean;
  angle: boolean;
  alwaysShow: boolean;
  position: DrawingStatsPosition;
}

interface DrawingMenuToolEntry {
  type: 'tool';
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  tool?: DrawingToolId;
  disabled?: boolean;
}

interface DrawingMenuSectionEntry {
  type: 'section';
  label: string;
}

type DrawingMenuEntry = DrawingMenuToolEntry | DrawingMenuSectionEntry;

interface OscillatorPaneArea extends ChartCanvasArea {
  indicator: ActiveIndicator;
}

interface ChartVisualLayout {
  chartArea: ChartCanvasArea;
  volumeArea: ChartCanvasArea;
  oscillatorPaneAreas: OscillatorPaneArea[];
  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
  rightAxisWidth: number;
  bottomAxisHeight: number;
  compactChart: boolean;
  narrowChart: boolean;
}
interface ChartPaneStackSize {
  id: string;
  percent: number;
}

interface MenuOption<T extends string> {
  value: T;
  label: string;
  shortLabel?: string;
  description?: string;
  group?: string;
}

interface IndicatorLegendTarget {
  indicatorId: string;
  paneIndex: number;
}

interface IndicatorLegendValue {
  label: string;
  color: string;
  value: number | null | undefined;
}

interface PaneIndicatorSeriesCache {
  candles: Candle[];
  indicators: ActiveIndicator[];
  seriesById: Record<string, IndicatorComputedSeries>;
}

interface PaneHoverState {
  mousePos: MousePosition | null;
  pointerArea: ChartPointerArea;
  pointerX: number | null;
  pointerY: number | null;
  drawingHoverTarget: DrawingHoverTarget;
  indicatorId: string | null;
}

type HeaderPanelKey =
  | 'symbolSearch'
  | 'templates'
  | 'templateSave'
  | 'templateOpen'
  | 'layout'
  | 'manageLayouts'
  | 'quickSearch'
  | 'settings'
  | 'snapshot'
  | 'alert'
  | 'replay'
  | 'save'
  | 'trade'
  | 'publish';
type LayoutSyncKey = 'symbol' | 'interval' | 'crosshair' | 'time' | 'dateRange';
type SettingsTab = 'symbol' | 'status' | 'scales' | 'canvas' | 'trading' | 'alerts' | 'events';

interface LayoutCellSpec {
  column: string;
  row: string;
}

interface ChartLayoutOption {
  id: string;
  count: number;
  label: string;
  columns: number;
  rows: number;
  cells: LayoutCellSpec[];
  templateColumns: string;
  templateRows: string;
}

interface ChartLayoutGroup {
  count: number;
  options: ChartLayoutOption[];
}

type QuickActionId =
  | 'symbol'
  | 'timeframe'
  | 'chartStyle'
  | 'indicators'
  | 'templates'
  | 'layout'
  | 'settings'
  | 'snapshot'
  | 'alert'
  | 'replay'
  | 'save'
  | 'trade'
  | 'publish'
  | 'fullscreen'
  | 'reset';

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
  lockedPriceToBarRatio?: number | null;
  scalePriceChartOnly?: boolean;
  invertPriceScale?: boolean;
  manualPriceRange: PriceRange | null;
  viewRange: ViewRange;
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

interface ChartSettingsState {
  backgroundBottomColor: string | null;
  backgroundMode: 'solid' | 'gradient';
  backgroundTopColor: string | null;
  candleDownBorderColor: string | null;
  candleDownColor: string | null;
  candleDownWickColor: string | null;
  candleUpBorderColor: string | null;
  candleUpColor: string | null;
  candleUpWickColor: string | null;
  colorBarsBasedOnPreviousClose: boolean;
  crosshairColor: string | null;
  horizontalGridColor: string | null;
  scaleTextSize: number;
  showBarChangeValues: boolean;
  showCandleBodies: boolean;
  showCandleBorders: boolean;
  showCandleWicks: boolean;
  showStatusLine: boolean;
  showStatusBackground: boolean;
  showInstrumentTitle: boolean;
  showOhlcValues: boolean;
  showIndicatorLegend: boolean;
  showIndicatorArguments: boolean;
  showIndicatorBackground: boolean;
  showIndicatorTitles: boolean;
  showIndicatorValues: boolean;
  showGridLines: boolean;
  showHorizontalGridLines: boolean;
  showVerticalGridLines: boolean;
  showCurrentPriceLine: boolean;
  showVolumePane: boolean;
  showCrosshair: boolean;
  showNavigationButtons: boolean;
  showWatermark: boolean;
  verticalGridColor: string | null;
  watermarkColor: string | null;
}

interface ChartPaneState {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  loading: boolean;
  error: string | null;
  feedStatus: FeedStatus;
  refreshNonce: number;
  mousePos: MousePosition | null;
  dragMode: ChartDragMode;
  pointerArea: ChartPointerArea;
  priceScaleMode: PriceScaleMode;
  lockedPriceToBarRatio: number | null;
  scalePriceChartOnly: boolean;
  invertPriceScale: boolean;
  manualPriceRange: PriceRange | null;
  viewRange: ViewRange;
}

interface QuickAction {
  id: QuickActionId;
  label: string;
  description: string;
}

interface AuthFormState {
  displayName: string;
  email: string;
  password: string;
}

interface PasswordSecurityRequirement {
  id: string;
  label: string;
  isMet: boolean;
}

interface PasswordSecurityReport {
  isValid: boolean;
  missingRequirements: string[];
  requirements: PasswordSecurityRequirement[];
}

type SymbolSearchCategory =
  | 'all'
  | 'stocks'
  | 'funds'
  | 'futures'
  | 'forex'
  | 'crypto'
  | 'indices'
  | 'bonds'
  | 'economy'
  | 'options';

interface SymbolSearchOption {
  symbol: string;
  base: string;
  quote: string;
  name: string;
  exchange: string;
  tags: string[];
  categories: SymbolSearchCategory[];
  color: string;
  iconUrl?: string;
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

const BINANCE_TICKERS_ENDPOINT = '/api/binance/tickers';
const BYBIT_TICKERS_ENDPOINT = '/api/bybit/tickers';
const BINANCE_FUTURES_TICKERS_ENDPOINT = '/api/binance/futures/tickers';
const BINANCE_COINM_TICKERS_ENDPOINT = '/api/binance/coinm/tickers';
const BYBIT_FUTURES_TICKERS_ENDPOINT = '/api/bybit/tickers?category=linear';
const BYBIT_INVERSE_TICKERS_ENDPOINT = '/api/bybit/tickers?category=inverse';
const STOCK_SEARCH_ENDPOINT = '/api/stocks/search';
const STOCK_SNAPSHOTS_ENDPOINT = '/api/stocks/snapshots';
const STOCK_STREAM_ENDPOINT = '/api/stocks/stream';
const FINNHUB_PROFILE_ENDPOINT = '/api/finnhub/profile';
const ASSET_DETAILS_ENDPOINT = '/api/asset-details';
const BYBIT_SYMBOL_PREFIX = 'BYBIT:';
const BINANCE_FUTURES_SYMBOL_PREFIX = 'BINANCE_FUTURES:';
const BINANCE_COINM_SYMBOL_PREFIX = 'BINANCE_COINM:';
const BYBIT_FUTURES_SYMBOL_PREFIX = 'BYBIT_FUTURES:';
const BYBIT_INVERSE_SYMBOL_PREFIX = 'BYBIT_INVERSE:';
const STOCK_SYMBOL_PREFIX = 'STOCK:';
const INDEX_SYMBOL_PREFIX = 'INDEX:';

type Venue =
  | 'binance-spot'
  | 'bybit-spot'
  | 'binance-futures'
  | 'binance-coinm'
  | 'bybit-futures'
  | 'bybit-inverse'
  | 'stocks'
  | 'indices'
  | 'expression';

const VENUE_PREFIXES: Partial<Record<Venue, string>> = {
  'bybit-spot': BYBIT_SYMBOL_PREFIX,
  'binance-futures': BINANCE_FUTURES_SYMBOL_PREFIX,
  'binance-coinm': BINANCE_COINM_SYMBOL_PREFIX,
  'bybit-futures': BYBIT_FUTURES_SYMBOL_PREFIX,
  'bybit-inverse': BYBIT_INVERSE_SYMBOL_PREFIX,
  stocks: STOCK_SYMBOL_PREFIX,
  indices: INDEX_SYMBOL_PREFIX,
};

const VENUE_KLINES_ENDPOINT: Record<Venue, string> = {
  'binance-spot': '/api/binance',
  'bybit-spot': '/api/bybit',
  'binance-futures': '/api/binance/futures',
  'binance-coinm': '/api/binance/coinm',
  'bybit-futures': '/api/bybit?category=linear',
  'bybit-inverse': '/api/bybit?category=inverse',
  stocks: '/api/stocks',
  indices: '/api/stocks',
  expression: '',
};

const VENUE_EXCHANGE_LABEL: Record<Venue, string> = {
  'binance-spot': 'Binance',
  'bybit-spot': 'Bybit',
  'binance-futures': 'Binance Futures',
  'binance-coinm': 'Binance COIN-M Futures',
  'bybit-futures': 'Bybit Futures',
  'bybit-inverse': 'Bybit Inverse',
  stocks: 'Yahoo Finance',
  indices: 'Yahoo Finance',
  expression: 'Expression',
};

const getSymbolVenue = (symbol: string): Venue => {
  if (parseSymbolExpression(symbol)) return 'expression';

  const match = (Object.entries(VENUE_PREFIXES) as [Venue, string][]).find(([, prefix]) =>
    symbol.startsWith(prefix)
  );
  return match ? match[0] : 'binance-spot';
};

const isYahooFinanceVenue = (venue: Venue) => venue === 'stocks' || venue === 'indices';
const INDICATOR_TEMPLATE_STORAGE_KEY = 'procharting.indicatorTemplates';
const CHART_LAYOUT_STORAGE_KEY = 'procharting.chartLayouts';
const ACTIVE_CHART_LAYOUT_STORAGE_KEY = 'procharting.activeChartLayoutId';
const CHART_DRAWINGS_STORAGE_KEY = 'procharting.drawings';
const USER_TRACKING_DEVICE_STORAGE_KEY = 'procharting.userTrackingDevice';
const MAX_SAVED_CHART_LAYOUTS = 12;
const DEFAULT_ACCOUNT_LAYOUT_ID = 'layout-default';
const DEFAULT_ACCOUNT_LAYOUT_NAME = 'Default';
const DEFAULT_ACCOUNT_LAYOUT_SYMBOL = 'BTCUSDT';
const DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME = '1d';
const DEFAULT_ACCOUNT_LAYOUT_THEME: ThemeName = 'light';
const LAYOUT_SYNC_LABELS: Record<LayoutSyncKey, string> = {
  symbol: 'Symbol',
  interval: 'Interval',
  crosshair: 'Crosshair',
  time: 'Time',
  dateRange: 'Date range',
};
const LAYOUT_SYNC_HINTS: Record<LayoutSyncKey, string> = {
  symbol: 'Symbol changes on all charts within the layout',
  interval: 'Interval changes on all charts within the layout',
  crosshair: 'Crosshair is synced across all charts within the layout',
  time: 'When a chart is clicked, all charts within the layout display the same point of time',
  dateRange: 'Date range changes on all charts within the layout',
};
const DEFAULT_LAYOUT_SYNC: Record<LayoutSyncKey, boolean> = {
  symbol: false,
  interval: false,
  crosshair: true,
  time: false,
  dateRange: false,
};
const DEFAULT_CHART_SETTINGS: ChartSettingsState = {
  backgroundBottomColor: null,
  backgroundMode: 'gradient',
  backgroundTopColor: null,
  candleDownBorderColor: null,
  candleDownColor: null,
  candleDownWickColor: null,
  candleUpBorderColor: null,
  candleUpColor: null,
  candleUpWickColor: null,
  colorBarsBasedOnPreviousClose: false,
  crosshairColor: null,
  horizontalGridColor: null,
  scaleTextSize: 14,
  showBarChangeValues: true,
  showCandleBodies: true,
  showCandleBorders: true,
  showCandleWicks: true,
  showStatusLine: true,
  showStatusBackground: true,
  showInstrumentTitle: true,
  showOhlcValues: true,
  showIndicatorLegend: true,
  showIndicatorArguments: true,
  showIndicatorBackground: false,
  showIndicatorTitles: true,
  showIndicatorValues: true,
  showGridLines: true,
  showHorizontalGridLines: true,
  showVerticalGridLines: true,
  showCurrentPriceLine: true,
  showVolumePane: true,
  showCrosshair: true,
  showNavigationButtons: true,
  showWatermark: false,
  verticalGridColor: null,
  watermarkColor: null,
};
const DEFAULT_PRICE_SCALE_MODE: PriceScaleMode = 'regular';
const PRICE_SCALE_MODE_OPTIONS: ReadonlyArray<{ value: PriceScaleMode; label: string }> = [
  { value: 'regular', label: 'Regular' },
  { value: 'percent', label: 'Percent' },
  { value: 'indexed-to-100', label: 'Indexed to 100' },
  { value: 'logarithmic', label: 'Logarithmic' },
];
const isPriceScaleMode = (value: unknown): value is PriceScaleMode =>
  PRICE_SCALE_MODE_OPTIONS.some((option) => option.value === value);
const DRAWING_DEFAULT_COLOR = '#2962ff';
// TradingView's Measure tool tints the measured body by direction: blue up, red down.
const MEASURE_UP_COLOR = '#2962ff';
const MEASURE_DOWN_COLOR = '#f7525f';
const DRAWING_DEFAULT_LINE_STYLE: DrawingLineStyle = 'solid';
const DRAWING_DEFAULT_TEXT_COLOR = '#ffffff';
const DRAWING_DEFAULT_OPACITY = 1;
const DRAWING_HANDLE_RADIUS = 4.5;
const DRAWING_HIT_TOLERANCE = 8;
const DRAWING_FLOATING_TOOLBAR_HEIGHT = 38;
const DRAWING_FLOATING_TOOLBAR_MARGIN = 8;
const FREEHAND_DRAWING_MAX_ANCHORS = 180;
const VARIABLE_SHAPE_DRAWING_MAX_ANCHORS = 12;
const FREEHAND_DRAWING_MIN_SAMPLE_DISTANCE = 4;
const DRAWING_COLOR_SWATCHES = ['#2962ff', '#089981', '#f23645', '#ff9800', '#9c27b0', '#ffffff', '#000000'];
const DRAWING_LINE_WIDTH_OPTIONS = [1, 2, 3, 4, 5, 6] as const;
const DRAWING_TEXT_SIZE_OPTIONS = [10, 12, 14, 16, 18, 20] as const;
const DRAWING_LINE_STYLE_OPTIONS: Array<{ value: DrawingLineStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];
const DRAWING_EXTEND_OPTIONS: Array<{ value: DrawingExtendMode; label: string }> = [
  { value: 'none', label: "Don't extend" },
  { value: 'left', label: 'Extend left' },
  { value: 'right', label: 'Extend right' },
  { value: 'both', label: 'Extend both' },
];
const DRAWING_ARROW_END_OPTIONS: Array<{ value: DrawingArrowEnd; label: string }> = [
  { value: 'none', label: 'Normal' },
  { value: 'arrow', label: 'Arrow' },
];
const DRAWING_TEXT_ALIGNMENT_OPTIONS: Array<{ value: DrawingTextAlignment; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const DRAWING_TEXT_VERTICAL_ALIGNMENT_OPTIONS: Array<{ value: DrawingTextVerticalAlignment; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];
const DRAWING_STATS_POSITION_OPTIONS: Array<{ value: DrawingStatsPosition; label: string }> = [
  { value: 'above', label: 'Above' },
  { value: 'below', label: 'Below' },
  { value: 'right', label: 'Right' },
];
const DRAWING_SETTINGS_TABS: Array<{ value: DrawingSettingsTab; label: string }> = [
  { value: 'style', label: 'Style' },
  { value: 'text', label: 'Text' },
  { value: 'coordinates', label: 'Coordinates' },
  { value: 'visibility', label: 'Visibility' },
];
const DRAWING_STATS_SELECT_OPTIONS: Array<{ value: DrawingStatsSelectValue; label: string }> = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'priceRange', label: 'Price range' },
  { value: 'percentChange', label: 'Percent change' },
  { value: 'change', label: 'Change' },
  { value: 'barsRange', label: 'Bars range' },
  { value: 'dateTimeRange', label: 'Date/time range' },
  { value: 'distance', label: 'Distance' },
  { value: 'angle', label: 'Angle' },
  { value: 'all', label: 'All stats' },
];
const DRAWING_ALERT_CONDITION_OPTIONS: Array<{ value: DrawingAlertCondition; label: string }> = [
  { value: 'crossing', label: 'Crossing' },
  { value: 'crossing-up', label: 'Crossing up' },
  { value: 'crossing-down', label: 'Crossing down' },
  { value: 'greater-than', label: 'Greater than' },
  { value: 'less-than', label: 'Less than' },
];
const DRAWING_ALERT_FREQUENCY_OPTIONS: Array<{ value: DrawingAlertFrequency; label: string }> = [
  { value: 'only-once', label: 'Only once' },
  { value: 'once-per-bar', label: 'Once per bar' },
  { value: 'once-per-bar-close', label: 'Once per bar close' },
];
const DRAWING_VISIBILITY_OPTIONS: Array<{ value: DrawingVisibilityMode; label: string; description: string }> = [
  { value: 'all', label: 'All intervals', description: 'Visible on every chart interval' },
  { value: 'intraday', label: 'Intraday only', description: '1m through 12H intervals' },
  { value: 'daily-plus', label: 'Daily and above', description: '1D, 1W, and 1M intervals' },
];
const DRAWING_VISIBILITY_GROUPS: Array<{
  id: string;
  label: string;
  min?: number;
  max?: number;
  timeframes: string[];
}> = [
  { id: 'ticks', label: 'Ticks', timeframes: [] },
  { id: 'seconds', label: 'Seconds', min: 1, max: 59, timeframes: [] },
  { id: 'minutes', label: 'Minutes', min: 1, max: 59, timeframes: ['1m', '5m', '15m', '30m'] },
  { id: 'hours', label: 'Hours', min: 1, max: 24, timeframes: ['1h', '4h', '8h', '12h'] },
  { id: 'days', label: 'Days', min: 1, max: 366, timeframes: ['1d'] },
  { id: 'weeks', label: 'Weeks', min: 1, max: 52, timeframes: ['1w'] },
  { id: 'months', label: 'Months', min: 1, max: 12, timeframes: ['1M'] },
  { id: 'ranges', label: 'Ranges', timeframes: [] },
];
const DEFAULT_DRAWING_STYLE_PRESET: DrawingStylePreset = {
  color: DRAWING_DEFAULT_COLOR,
  opacity: DRAWING_DEFAULT_OPACITY,
  lineWidth: 2,
  lineStyle: DRAWING_DEFAULT_LINE_STYLE,
  extend: 'none',
  leftEnd: 'none',
  rightEnd: 'none',
};
const CURSOR_TOOL_LABELS: Record<CursorToolId, string> = {
  cross: 'Cross',
  dot: 'Dot',
  arrow: 'Arrow',
  demonstration: 'Demonstration',
  magic: 'Magic',
  eraser: 'Eraser',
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
const DRAWING_MAGNET_MODE_STORAGE_KEY = 'procharting.drawingMagnetMode';
const DRAWING_MAGNET_WEAK_TOLERANCE_PX = 18;
const DRAWING_MAGNET_MODE_LABELS: Record<DrawingMagnetMode, string> = {
  off: 'Magnet mode off',
  weak: 'Weak magnet',
  strong: 'Strong magnet',
};
const DRAWING_MAGNET_MENU_ENTRIES: ReadonlyArray<{ mode: DrawingMagnetMode; label: string; description: string }> = [
  {
    mode: 'off',
    label: 'Off',
    description: 'Draw freely without OHLC snapping',
  },
  {
    mode: 'weak',
    label: 'Weak magnet',
    description: 'Snap when drawing near candle OHLC values',
  },
  {
    mode: 'strong',
    label: 'Strong magnet',
    description: 'Always pull anchors to candle OHLC values',
  },
];
const DRAWING_TOOL_LABELS: Record<DrawingToolId, string> = {
  'trend-line': 'Trendline',
  ray: 'Ray',
  'info-line': 'Info line',
  'extended-line': 'Extended line',
  'trend-angle': 'Trend angle',
  'horizontal-line': 'Horizontal line',
  'horizontal-ray': 'Horizontal ray',
  'vertical-line': 'Vertical line',
  'cross-line': 'Cross line',
  'parallel-channel': 'Parallel channel',
  'regression-trend': 'Regression trend',
  'flat-top-bottom': 'Flat top/bottom',
  'disjoint-channel': 'Disjoint channel',
  'fib-retracement': 'Fib retracement',
  'fib-extension': 'Trend-based fib extension',
  'fib-channel': 'Fib channel',
  'fib-time-zone': 'Fib time zone',
  'fib-speed-fan': 'Fib speed resistance fan',
  'fib-trend-time': 'Trend-based fib time',
  'fib-circles': 'Fib circles',
  'fib-spiral': 'Fib spiral',
  'fib-arcs': 'Fib speed resistance arcs',
  'fib-wedge': 'Fib wedge',
  'xabcd-pattern': 'XABCD pattern',
  'cypher-pattern': 'Cypher pattern',
  'head-and-shoulders': 'Head and shoulders',
  'abcd-pattern': 'ABCD pattern',
  'triangle-pattern': 'Triangle pattern',
  'three-drives-pattern': 'Three drives pattern',
  'elliott-impulse-wave': 'Elliott impulse wave (12345)',
  'elliott-correction-wave': 'Elliott correction wave (ABC)',
  'elliott-triangle-wave': 'Elliott triangle wave (ABCDE)',
  'elliott-double-combo-wave': 'Elliott double combo wave (WXY)',
  'elliott-triple-combo-wave': 'Elliott triple combo wave (WXYXZ)',
  'cyclic-lines': 'Cyclic lines',
  'time-cycles': 'Time cycles',
  'sine-line': 'Sine line',
  'long-position': 'Long position',
  'short-position': 'Short position',
  forecast: 'Position forecast',
  'bars-pattern': 'Bars pattern',
  'ghost-feed': 'Ghost feed',
  projection: 'Sector',
  'anchored-vwap': 'Anchored VWAP',
  'fixed-volume-profile': 'Fixed range volume profile',
  'anchored-volume-profile': 'Anchored volume profile',
  'price-range': 'Price range',
  'date-range': 'Date range',
  'date-price-range': 'Date and price range',
  measure: 'Measure',
  brush: 'Brush',
  highlighter: 'Highlighter',
  'arrow-marker': 'Arrow marker',
  arrow: 'Arrow',
  'arrow-mark-up': 'Arrow mark up',
  'arrow-mark-down': 'Arrow mark down',
  rectangle: 'Rectangle',
  'rotated-rectangle': 'Rotated rectangle',
  path: 'Path',
  circle: 'Circle',
  ellipse: 'Ellipse',
  polyline: 'Polyline',
  triangle: 'Triangle',
  arc: 'Arc',
  curve: 'Curve',
  'double-curve': 'Double curve',
  text: 'Text',
  note: 'Note',
  'price-note': 'Price note',
  pin: 'Pin',
  table: 'Table',
  callout: 'Callout',
  comment: 'Comment',
  'price-label': 'Price label',
  signpost: 'Signpost',
  'flag-mark': 'Flag mark',
  image: 'Image',
  post: 'Post',
  idea: 'Idea',
  emoji: 'Emoji',
};
const DEFAULT_EMOJI_DRAWING_VALUE = '😀';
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
const createFibLevels = (values: number[]): DrawingFibLevel[] =>
  values.map((value) => ({ value, enabled: true, color: getFibLevelColor(value) }));
const createDefaultFibLevels = (kind: DrawingToolId): DrawingFibLevel[] => {
  switch (kind) {
    case 'fib-retracement':
    case 'fib-extension':
      return createFibLevels([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]);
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
type CursorMenuEntry = { type: 'cursor'; id: CursorToolId } | { type: 'divider' };
const CURSOR_MENU_ENTRIES: CursorMenuEntry[] = [
  { type: 'cursor', id: 'cross' },
  { type: 'cursor', id: 'dot' },
  { type: 'cursor', id: 'arrow' },
  { type: 'cursor', id: 'demonstration' },
  { type: 'cursor', id: 'magic' },
  { type: 'divider' },
  { type: 'cursor', id: 'eraser' },
];
const CURSOR_TOOL_ICONS: Record<CursorToolId, ReactNode> = {
  cross: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <g fill="currentColor">
        <path d="M18 15h8v-1h-8z" />
        <path d="M14 18v8h1v-8zM14 3v8h1v-8zM3 15h8v-1h-8z" />
      </g>
    </svg>
  ),
  dot: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <circle fill="currentColor" cx="14" cy="14" r="3" />
    </svg>
  ),
  arrow: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        d="M11.682 16.09l3.504 6.068 1.732-1-3.497-6.057 3.595-2.1L8 7.74v10.512l3.682-2.163zm-.362 1.372L7 20V6l12 7-4.216 2.462 3.5 6.062-3.464 2-3.5-6.062z"
      />
    </svg>
  ),
  demonstration: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="currentColor">
      <path d="m11.26 21 3.65-4.78 6.09-.66L10 8zm3.09-5.71-2.33 3.05-.8-8.3 7.02 4.82z" />
      <path fillRule="evenodd" d="M25 14a11 11 0 1 1-22 0 11 11 0 0 1 22 0m-1 0a10 10 0 1 1-20 0 10 10 0 0 1 20 0" />
    </svg>
  ),
  magic: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="#BBD9FB"
        d="M19.18 8.06 5.24 21.76a2.38 2.38 0 1 0 3.63 3.05L19.95 8.7l-.77-.64Z"
      />
      <path
        fill="#FFB74D"
        d="M23.25 2.55a1 1 0 0 1 1.42 1.18l-.72 2.3a1 1 0 0 0 .25 1l1.7 1.69a1 1 0 0 1-.68 1.71l-2.4.03a1 1 0 0 0-.89.55l-1.07 2.15a1 1 0 0 1-1.84-.13l-.77-2.28a1 1 0 0 0-.8-.67l-2.37-.36a1 1 0 0 1-.45-1.79l1.93-1.43a1 1 0 0 0 .4-.96l-.4-2.37a1 1 0 0 1 1.56-.98l1.96 1.39a1 1 0 0 0 1.04.07l2.13-1.1Z"
      />
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M23.71 3.43 23 5.73a2 2 0 0 0 .5 2.02l1.72 1.68-2.4.03a2 2 0 0 0-1.77 1.1l-1.08 2.15-.76-2.28a2 2 0 0 0-1.6-1.34l-2.37-.36 1.93-1.43a2 2 0 0 0 .78-1.93L17.54 3l1.96 1.4a2 2 0 0 0 2.08.14l2.13-1.1Zm-.46-.88a1 1 0 0 1 1.42 1.18l-.72 2.3a1 1 0 0 0 .25 1l1.7 1.69a1 1 0 0 1-.68 1.71l-2.4.03a1 1 0 0 0-.89.55l-1.07 2.15a1 1 0 0 1-1.84-.13l-.48-1.41-9.26 13.47A2.88 2.88 0 1 1 4.9 21.4L16.55 9.95l-1.47-.23a1 1 0 0 1-.45-1.79l1.93-1.43a1 1 0 0 0 .4-.96l-.4-2.37a1 1 0 0 1 1.56-.98l1.96 1.39a1 1 0 0 0 1.04.07l2.13-1.1Zm-5.5 7.62L5.58 22.12a1.88 1.88 0 1 0 2.87 2.4l9.65-14.04a1 1 0 0 0-.37-.3Z"
      />
    </svg>
  ),
  eraser: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 31" width="29" height="31">
      <g fill="currentColor" fillRule="nonzero">
        <path d="M15.3 22l8.187-8.187c.394-.394.395-1.028.004-1.418l-4.243-4.243c-.394-.394-1.019-.395-1.407-.006l-11.325 11.325c-.383.383-.383 1.018.007 1.407l1.121 1.121h7.656zm-9.484-.414c-.781-.781-.779-2.049-.007-2.821l11.325-11.325c.777-.777 2.035-.78 2.821.006l4.243 4.243c.781.781.78 2.048-.004 2.832l-8.48 8.48h-8.484l-1.414-1.414z" />
        <path d="M13.011 22.999h7.999v-1h-7.999zM13.501 11.294l6.717 6.717.707-.707-6.717-6.717z" />
      </g>
    </svg>
  ),
};
const CURSOR_FAVORITE_OUTLINE_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" fill="none">
    <path
      stroke="currentColor"
      d="M9 2.13l1.903 3.855.116.236.26.038 4.255.618-3.079 3.001-.188.184.044.259.727 4.237-3.805-2L9 12.434l-.233.122-3.805 2.001.727-4.237.044-.26-.188-.183-3.079-3.001 4.255-.618.26-.038.116-.236L9 2.13z"
    />
  </svg>
);
const CURSOR_FAVORITE_FILLED_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" fill="none">
    <path fill="currentColor" d="M9 1l2.35 4.76 5.26.77-3.8 3.7.9 5.24L9 13l-4.7 2.47.9-5.23-3.8-3.71 5.25-.77L9 1z" />
  </svg>
);
const LINE_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Lines' },
  { type: 'tool', id: 'trend-line', label: 'Trendline', icon: 'trend-line', shortcut: 'T', tool: 'trend-line' },
  { type: 'tool', id: 'ray', label: 'Ray', icon: 'ray', shortcut: 'R', tool: 'ray' },
  { type: 'tool', id: 'info-line', label: 'Info line', icon: 'info-line', shortcut: 'I', tool: 'info-line' },
  { type: 'tool', id: 'extended-line', label: 'Extended line', icon: 'extended-line', shortcut: 'E', tool: 'extended-line' },
  { type: 'tool', id: 'trend-angle', label: 'Trend angle', icon: 'trend-angle', shortcut: 'A', tool: 'trend-angle' },
  { type: 'tool', id: 'horizontal-line', label: 'Horizontal line', icon: 'horizontal-line', shortcut: 'H', tool: 'horizontal-line' },
  {
    type: 'tool',
    id: 'horizontal-ray',
    label: 'Horizontal ray',
    icon: 'horizontal-ray',
    shortcut: 'J',
    tool: 'horizontal-ray',
  },
  { type: 'tool', id: 'vertical-line', label: 'Vertical line', icon: 'vertical-line', shortcut: 'V', tool: 'vertical-line' },
  { type: 'tool', id: 'cross-line', label: 'Cross line', icon: 'cross-line', shortcut: 'C', tool: 'cross-line' },
  { type: 'section', label: 'Channels' },
  { type: 'tool', id: 'parallel-channel', label: 'Parallel channel', icon: 'parallel-channel', shortcut: 'P', tool: 'parallel-channel' },
  { type: 'tool', id: 'regression-trend', label: 'Regression trend', icon: 'regression-trend', shortcut: 'G', tool: 'regression-trend' },
  { type: 'tool', id: 'flat-top-bottom', label: 'Flat top/bottom', icon: 'flat-channel', shortcut: 'F', tool: 'flat-top-bottom' },
  { type: 'tool', id: 'disjoint-channel', label: 'Disjoint channel', icon: 'disjoint-channel', shortcut: 'D', tool: 'disjoint-channel' },
];
const FIB_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Fibonacci' },
  { type: 'tool', id: 'fib-retracement', label: 'Fib retracement', icon: 'fib-retracement', shortcut: '⌥F', tool: 'fib-retracement' },
  { type: 'tool', id: 'fib-extension', label: 'Trend-based fib extension', icon: 'fib-extension', tool: 'fib-extension' },
  { type: 'tool', id: 'fib-channel', label: 'Fib channel', icon: 'fib-channel', tool: 'fib-channel' },
  { type: 'tool', id: 'fib-time-zone', label: 'Fib time zone', icon: 'fib-time-zone', tool: 'fib-time-zone' },
  { type: 'tool', id: 'fib-speed-fan', label: 'Fib speed resistance fan', icon: 'fib-speed-fan', tool: 'fib-speed-fan' },
  { type: 'tool', id: 'fib-trend-time', label: 'Trend-based fib time', icon: 'fib-trend-time', tool: 'fib-trend-time' },
  { type: 'tool', id: 'fib-circles', label: 'Fib circles', icon: 'fib-circles', tool: 'fib-circles' },
  { type: 'tool', id: 'fib-spiral', label: 'Fib spiral', icon: 'fib-spiral', tool: 'fib-spiral' },
  { type: 'tool', id: 'fib-arcs', label: 'Fib speed resistance arcs', icon: 'fib-arcs', tool: 'fib-arcs' },
  { type: 'tool', id: 'fib-wedge', label: 'Fib wedge', icon: 'fib-wedge', tool: 'fib-wedge' },
];
const FIB_TOOL_ICONS: Record<string, ReactNode> = {
  'fib-retracement': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M4 6.5h20M4 14h20M4 21.5h20" />
      <path stroke="currentColor" strokeWidth="1.4" strokeDasharray="2.6 2.4" d="M5 21.5 23 6.5" />
    </svg>
  ),
  'fib-extension': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m4 21 7-11 5 6" />
      <path stroke="currentColor" strokeWidth="2" d="M15 10.5h9M15 5.5h9" />
    </svg>
  ),
  'fib-channel': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M3 17 17 3M7 23 21 9M11 25 25 11" />
    </svg>
  ),
  'fib-time-zone': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M4.5 4v20M9.5 4v20M16 4v20M24 4v20" />
    </svg>
  ),
  'fib-speed-fan': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M4.5 23.5V4.5M4.5 23.5h19M4.5 23.5 23.5 4.5M4.5 23.5l19-9.5M4.5 23.5 14 4.5" />
    </svg>
  ),
  'fib-trend-time': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3.5 21 7.5-12 4 5" />
      <path stroke="currentColor" strokeWidth="2" d="M18 4v20M24 4v20" />
    </svg>
  ),
  'fib-circles': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <circle cx="14" cy="14" r="10" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="14" cy="14" r="5" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="14" cy="14" r="1.4" fill="currentColor" />
    </svg>
  ),
  'fib-spiral': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path
        stroke="currentColor"
        strokeWidth="1.6"
        d="M14.5 13a2 2 0 0 1 2 2 3.4 3.4 0 0 1-3.4 3.4A5.5 5.5 0 0 1 7.6 13 8.4 8.4 0 0 1 16 4.6 9.4 9.4 0 0 1 25.4 14c0 6-4.8 10.4-10.9 10.4"
      />
    </svg>
  ),
  'fib-arcs': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M2.5 22.5h23" />
      <path stroke="currentColor" strokeWidth="1.6" d="M8.5 22.5a5.5 5.5 0 0 1 11 0M4 22.5a10 10 0 0 1 20 0" />
    </svg>
  ),
  'fib-wedge': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M4 23.5 23 5M4 23.5 25 17" />
      <path stroke="currentColor" strokeWidth="1.6" d="M13.5 14.3a13 13 0 0 1 6.3 5.5" />
    </svg>
  ),
};
const PATTERN_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Patterns' },
  { type: 'tool', id: 'xabcd-pattern', label: 'XABCD pattern', icon: 'xabcd-pattern', tool: 'xabcd-pattern' },
  { type: 'tool', id: 'cypher-pattern', label: 'Cypher pattern', icon: 'cypher-pattern', tool: 'cypher-pattern' },
  {
    type: 'tool',
    id: 'head-and-shoulders',
    label: 'Head and shoulders',
    icon: 'head-and-shoulders',
    tool: 'head-and-shoulders',
  },
  { type: 'tool', id: 'abcd-pattern', label: 'ABCD pattern', icon: 'abcd-pattern', tool: 'abcd-pattern' },
  { type: 'tool', id: 'triangle-pattern', label: 'Triangle pattern', icon: 'triangle-pattern', tool: 'triangle-pattern' },
  {
    type: 'tool',
    id: 'three-drives-pattern',
    label: 'Three drives pattern',
    icon: 'three-drives-pattern',
    tool: 'three-drives-pattern',
  },
  { type: 'section', label: 'Elliott waves' },
  {
    type: 'tool',
    id: 'elliott-impulse-wave',
    label: 'Elliott impulse wave (12345)',
    icon: 'elliott-impulse-wave',
    tool: 'elliott-impulse-wave',
  },
  {
    type: 'tool',
    id: 'elliott-correction-wave',
    label: 'Elliott correction wave (ABC)',
    icon: 'elliott-correction-wave',
    tool: 'elliott-correction-wave',
  },
  {
    type: 'tool',
    id: 'elliott-triangle-wave',
    label: 'Elliott triangle wave (ABCDE)',
    icon: 'elliott-triangle-wave',
    tool: 'elliott-triangle-wave',
  },
  {
    type: 'tool',
    id: 'elliott-double-combo-wave',
    label: 'Elliott double combo wave (WXY)',
    icon: 'elliott-double-combo-wave',
    tool: 'elliott-double-combo-wave',
  },
  {
    type: 'tool',
    id: 'elliott-triple-combo-wave',
    label: 'Elliott triple combo wave (WXYXZ)',
    icon: 'elliott-triple-combo-wave',
    tool: 'elliott-triple-combo-wave',
  },
  { type: 'section', label: 'Cycles' },
  { type: 'tool', id: 'cyclic-lines', label: 'Cyclic lines', icon: 'cyclic-lines', tool: 'cyclic-lines' },
  { type: 'tool', id: 'time-cycles', label: 'Time cycles', icon: 'time-cycles', tool: 'time-cycles' },
  { type: 'tool', id: 'sine-line', label: 'Sine line', icon: 'sine-line', tool: 'sine-line' },
];
const PATTERN_TOOL_ICONS: Record<string, ReactNode> = {
  'xabcd-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3.5 22 5-14 5.5 9.5L19.5 6l5 15.5" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="M3.5 22 14 17.5l10.5 4" />
      <circle cx="3.5" cy="22" r="1.6" fill="currentColor" />
      <circle cx="8.5" cy="8" r="1.6" fill="currentColor" />
      <circle cx="14" cy="17.5" r="1.6" fill="currentColor" />
      <circle cx="19.5" cy="6" r="1.6" fill="currentColor" />
      <circle cx="24.5" cy="21.5" r="1.6" fill="currentColor" />
    </svg>
  ),
  'cypher-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3.5 19.5 5.5-13 5 9 6-11 4.5 17" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="m3.5 19.5 10.5-4M9 6.5l15.5 15" />
      <circle cx="3.5" cy="19.5" r="1.6" fill="currentColor" />
      <circle cx="9" cy="6.5" r="1.6" fill="currentColor" />
      <circle cx="14" cy="15.5" r="1.6" fill="currentColor" />
      <circle cx="20" cy="4.5" r="1.6" fill="currentColor" />
      <circle cx="24.5" cy="21.5" r="1.6" fill="currentColor" />
    </svg>
  ),
  'head-and-shoulders': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m2.5 23 3.5-9 3.5 6 4.5-15 4.5 15 3.5-6 3.5 9" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="M2 19h24" />
    </svg>
  ),
  'abcd-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m4 21.5 6-13M17.5 18.5l6.5-13" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="m10 8.5 7.5 10" />
      <circle cx="4" cy="21.5" r="1.6" fill="currentColor" />
      <circle cx="10" cy="8.5" r="1.6" fill="currentColor" />
      <circle cx="17.5" cy="18.5" r="1.6" fill="currentColor" />
      <circle cx="24" cy="5.5" r="1.6" fill="currentColor" />
    </svg>
  ),
  'triangle-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3 6 22 8.5M3 23l22-8.5" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="m6.5 7.5 4 13 5-9.5 4.5 6.5" />
    </svg>
  ),
  'three-drives-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m2.5 24 5-11 3 5.5 4.5-10 3 5.5L23 3.5l2.5 5" />
      <circle cx="7.5" cy="13" r="1.5" fill="currentColor" />
      <circle cx="15" cy="8.5" r="1.5" fill="currentColor" />
      <circle cx="23" cy="3.5" r="1.5" fill="currentColor" />
    </svg>
  ),
  'elliott-impulse-wave': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m2.5 24 5-9.5 3 4.5 5.5-10.5 3 4.5 5.5-10" />
      <text x="22" y="25" fill="currentColor" fontSize="9" fontFamily="sans-serif">5</text>
    </svg>
  ),
  'elliott-correction-wave': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3 19.5 6-13 4 8 7-11" />
      <text x="16" y="25" fill="currentColor" fontSize="9" fontFamily="sans-serif">abc</text>
    </svg>
  ),
  'elliott-triangle-wave': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m2.5 17 4.5-11 4 9.5L15.5 7l3.5 7.5 3.5-6" />
      <text x="13" y="25" fill="currentColor" fontSize="9" fontFamily="sans-serif">abcde</text>
    </svg>
  ),
  'elliott-double-combo-wave': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m3 20 6.5-13 4.5 9 7.5-12" />
      <text x="15" y="25" fill="currentColor" fontSize="9" fontFamily="sans-serif">wxy</text>
    </svg>
  ),
  'elliott-triple-combo-wave': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="m2.5 19 4.5-9.5 3.5 6.5 4.5-9 3.5 6.5 5-9.5" />
      <text x="11" y="25" fill="currentColor" fontSize="9" fontFamily="sans-serif">wxyxz</text>
    </svg>
  ),
  'cyclic-lines': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M5 4v20M14 4v20M23 4v20" />
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.4 2" d="M5 9a9 4.5 0 0 1 9 0M14 9a9 4.5 0 0 1 9 0" />
    </svg>
  ),
  'time-cycles': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M2.5 21.5h23" />
      <path stroke="currentColor" strokeWidth="1.6" d="M3.5 21.5a5.25 5.25 0 0 1 10.5 0M14 21.5a5.25 5.25 0 0 1 10.5 0" />
    </svg>
  ),
  'sine-line': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M2.5 14c3-7.5 6-7.5 8.5 0s5.5 7.5 8.5 0 4.5-5.5 6-2.5" />
    </svg>
  ),
};
const FORECAST_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Forecasting' },
  { type: 'tool', id: 'long-position', label: 'Long position', icon: 'long-position', tool: 'long-position' },
  { type: 'tool', id: 'short-position', label: 'Short position', icon: 'short-position', tool: 'short-position' },
  { type: 'tool', id: 'forecast', label: 'Position forecast', icon: 'forecast', tool: 'forecast' },
  { type: 'tool', id: 'bars-pattern', label: 'Bars pattern', icon: 'bars-pattern', tool: 'bars-pattern' },
  { type: 'tool', id: 'ghost-feed', label: 'Ghost feed', icon: 'ghost-feed', tool: 'ghost-feed' },
  { type: 'tool', id: 'projection', label: 'Sector', icon: 'projection', tool: 'projection' },
  { type: 'section', label: 'Volume-based' },
  { type: 'tool', id: 'anchored-vwap', label: 'Anchored VWAP', icon: 'anchored-vwap', tool: 'anchored-vwap' },
  {
    type: 'tool',
    id: 'fixed-volume-profile',
    label: 'Fixed range volume profile',
    icon: 'fixed-volume-profile',
    tool: 'fixed-volume-profile',
  },
  {
    type: 'tool',
    id: 'anchored-volume-profile',
    label: 'Anchored volume profile',
    icon: 'anchored-volume-profile',
    tool: 'anchored-volume-profile',
  },
  { type: 'section', label: 'Measurers' },
  { type: 'tool', id: 'price-range', label: 'Price range', icon: 'price-range', tool: 'price-range' },
  { type: 'tool', id: 'date-range', label: 'Date range', icon: 'date-range', tool: 'date-range' },
  {
    type: 'tool',
    id: 'date-price-range',
    label: 'Date and price range',
    icon: 'date-price-range',
    tool: 'date-price-range',
  },
];
const FORECAST_TOOL_ICONS: Record<string, ReactNode> = {
  'long-position': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M4 5.5h20M4 22.5h20" />
      <path stroke="currentColor" strokeWidth="1.6" d="M4 14h6M18 14h6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M14 19V9.6M10.6 12.8 14 9.4l3.4 3.4" />
    </svg>
  ),
  'short-position': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M4 5.5h20M4 22.5h20" />
      <path stroke="currentColor" strokeWidth="1.6" d="M4 14h6M18 14h6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M14 9v9.4M10.6 15.2 14 18.6l3.4-3.4" />
    </svg>
  ),
  forecast: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <circle cx="5" cy="21.5" r="1.8" fill="currentColor" />
      <path stroke="currentColor" strokeWidth="1.6" d="M6.8 21c6.2-1.4 12.2-5.4 15.5-13" />
      <path stroke="currentColor" strokeWidth="1.6" d="M17.6 8.4 22.5 7.6l.9 4.8" />
    </svg>
  ),
  'bars-pattern': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M7 4.5v4M7 17v4.5" />
      <rect x="5" y="8.5" width="4" height="8.5" stroke="currentColor" strokeWidth="1.6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M14 3v3M14 15v4" />
      <rect x="12" y="6" width="4" height="9" stroke="currentColor" strokeWidth="1.6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M21 7v4M21 19v4.5" />
      <rect x="19" y="11" width="4" height="8" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  ),
  'ghost-feed': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1" strokeDasharray="2.6 2.2" d="M3 18.5 25 8" />
      <path stroke="currentColor" strokeWidth="1.6" d="M7 9.5V12M7 19v2.5" />
      <rect x="5" y="12" width="4" height="7" stroke="currentColor" strokeWidth="1.6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M14 6.5V9M14 16v2.5" />
      <rect x="12" y="9" width="4" height="7" stroke="currentColor" strokeWidth="1.6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M21 3.5V6M21 13v2.5" />
      <rect x="19" y="6" width="4" height="7" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  ),
  projection: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M5 23 20.5 5.5M5 23l19.5-6" />
      <path stroke="currentColor" strokeWidth="1.6" d="M20.5 5.5A23.4 23.4 0 0 1 24.5 17" />
      <circle cx="5" cy="23" r="1.6" fill="currentColor" />
      <circle cx="20.5" cy="5.5" r="1.6" fill="currentColor" />
      <circle cx="24.5" cy="17" r="1.6" fill="currentColor" />
    </svg>
  ),
  'anchored-vwap': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M10 6v10M10 20v3M17 4v8M17 16v7" />
      <circle cx="5" cy="20" r="1.8" fill="currentColor" />
      <path stroke="currentColor" strokeWidth="1.6" d="M6.8 19.3C11.5 17.5 17.5 13.5 24 8" />
    </svg>
  ),
  'fixed-volume-profile': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.6" d="M4.5 4v20M23.5 4v20" />
      <path stroke="currentColor" strokeWidth="2" d="M7.5 9h9M7.5 14h13M7.5 19h6" />
    </svg>
  ),
  'anchored-volume-profile': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <circle cx="5" cy="23" r="1.8" fill="currentColor" />
      <path stroke="currentColor" strokeWidth="1.6" d="M5 21V4.5" />
      <path stroke="currentColor" strokeWidth="2" d="M8.5 7.5h10M8.5 12.5h14M8.5 17.5h7" />
    </svg>
  ),
  'price-range': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M5 4.5h18M5 23.5h18" />
      <path stroke="currentColor" strokeWidth="1.6" d="M14 8v12M10.8 10.6 14 7.4l3.2 3.2M10.8 17.4 14 20.6l3.2-3.2" />
    </svg>
  ),
  'date-range': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" d="M4.5 5v18M23.5 5v18" />
      <path stroke="currentColor" strokeWidth="1.6" d="M8 14h12M10.6 10.8 7.4 14l3.2 3.2M17.4 10.8 20.6 14l-3.2 3.2" />
    </svg>
  ),
  'date-price-range': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <rect x="4.5" y="5.5" width="19" height="17" stroke="currentColor" strokeWidth="1.6" />
      <path stroke="currentColor" strokeWidth="1.6" d="m8.5 19 10.5-9.5M14.4 9 19.6 8.6l.4 5.2" />
    </svg>
  ),
};
const SHAPE_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Brushes' },
  { type: 'tool', id: 'brush', label: 'Brush', icon: 'brush', tool: 'brush' },
  { type: 'tool', id: 'highlighter', label: 'Highlighter', icon: 'highlighter', tool: 'highlighter' },
  { type: 'section', label: 'Arrows' },
  { type: 'tool', id: 'arrow-marker', label: 'Arrow marker', icon: 'arrow-marker', tool: 'arrow-marker' },
  { type: 'tool', id: 'arrow', label: 'Arrow', icon: 'arrow', tool: 'arrow' },
  { type: 'tool', id: 'arrow-mark-up', label: 'Arrow mark up', icon: 'arrow-mark-up', tool: 'arrow-mark-up' },
  { type: 'tool', id: 'arrow-mark-down', label: 'Arrow mark down', icon: 'arrow-mark-down', tool: 'arrow-mark-down' },
  { type: 'section', label: 'Shapes' },
  { type: 'tool', id: 'rectangle', label: 'Rectangle', icon: 'rectangle', tool: 'rectangle' },
  { type: 'tool', id: 'rotated-rectangle', label: 'Rotated rectangle', icon: 'rotated-rectangle', tool: 'rotated-rectangle' },
  { type: 'tool', id: 'path', label: 'Path', icon: 'path', tool: 'path' },
  { type: 'tool', id: 'circle', label: 'Circle', icon: 'circle', tool: 'circle' },
  { type: 'tool', id: 'ellipse', label: 'Ellipse', icon: 'ellipse', tool: 'ellipse' },
  { type: 'tool', id: 'polyline', label: 'Polyline', icon: 'polyline', tool: 'polyline' },
  { type: 'tool', id: 'triangle', label: 'Triangle', icon: 'triangle', tool: 'triangle' },
  { type: 'tool', id: 'arc', label: 'Arc', icon: 'arc', tool: 'arc' },
  { type: 'tool', id: 'curve', label: 'Curve', icon: 'curve', tool: 'curve' },
  { type: 'tool', id: 'double-curve', label: 'Double curve', icon: 'double-curve', tool: 'double-curve' },
];
const SHAPE_TOOL_ICONS: Record<string, ReactNode> = {
  brush: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M4 20c3-9 8 5 11-4 2-6 6-5 9-9" />
      <path stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" d="M4 23c4-1 8-1 12 0" />
    </svg>
  ),
  highlighter: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="5" strokeLinecap="round" opacity="0.36" d="M5 19c4-8 8 4 12-4 2-4 4-5 7-7" />
      <path stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" d="M5 22h13" />
    </svg>
  ),
  'arrow-marker': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path fill="currentColor" d="M3.6 6.4 12.4 18.8 9.9 21.3 22 22 21.3 9.9 18.8 12.4 6.4 3.6Z" />
    </svg>
  ),
  arrow: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M5 22 22 5M16 5h6v6" />
    </svg>
  ),
  'arrow-mark-up': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path fill="currentColor" d="M14 5 23 19h-6v5h-6v-5H5z" />
    </svg>
  ),
  'arrow-mark-down': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path fill="currentColor" d="M14 23 5 9h6V4h6v5h6z" />
    </svg>
  ),
  rectangle: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <rect x="5" y="7" width="18" height="14" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  ),
  'rotated-rectangle': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" d="m9 5 15 7-5 11-15-7z" />
    </svg>
  ),
  path: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M4 21c5-14 9 5 13-7 2-6 5-5 7-7" />
      <circle cx="4" cy="21" r="1.8" fill="currentColor" />
      <circle cx="17" cy="14" r="1.8" fill="currentColor" />
      <circle cx="24" cy="7" r="1.8" fill="currentColor" />
    </svg>
  ),
  circle: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <circle cx="14" cy="14" r="9" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="14" cy="14" r="1.8" fill="currentColor" />
    </svg>
  ),
  ellipse: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <ellipse cx="14" cy="14" rx="10" ry="6.5" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  ),
  polyline: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="m4 21 6-11 6 6 8-10" />
      <circle cx="4" cy="21" r="1.6" fill="currentColor" />
      <circle cx="10" cy="10" r="1.6" fill="currentColor" />
      <circle cx="16" cy="16" r="1.6" fill="currentColor" />
      <circle cx="24" cy="6" r="1.6" fill="currentColor" />
    </svg>
  ),
  triangle: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" d="m14 5 10 18H4z" />
    </svg>
  ),
  arc: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M5 21c2-10 16-10 18 0" />
      <path stroke="currentColor" strokeWidth="1.2" strokeDasharray="2.5 2" d="M5 21h18" />
    </svg>
  ),
  curve: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M4 21c6-18 14 16 20-10" />
    </svg>
  ),
  'double-curve': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M4 20c5-15 9 11 14-4 2-6 4-7 6-6" />
      <path stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.55" d="M4 13c5-9 9 8 14-2 2-4 4-5 6-4" />
    </svg>
  ),
};
const TEXT_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
  { type: 'section', label: 'Text and notes' },
  { type: 'tool', id: 'text', label: 'Text', icon: 'text', tool: 'text' },
  { type: 'tool', id: 'note', label: 'Note', icon: 'note', tool: 'note' },
  { type: 'tool', id: 'price-note', label: 'Price note', icon: 'price-note', tool: 'price-note' },
  { type: 'tool', id: 'pin', label: 'Pin', icon: 'pin', tool: 'pin' },
  { type: 'tool', id: 'table', label: 'Table', icon: 'table', tool: 'table' },
  { type: 'tool', id: 'callout', label: 'Callout', icon: 'callout', tool: 'callout' },
  { type: 'tool', id: 'comment', label: 'Comment', icon: 'comment', tool: 'comment' },
  { type: 'tool', id: 'price-label', label: 'Price label', icon: 'price-label', tool: 'price-label' },
  { type: 'tool', id: 'signpost', label: 'Signpost', icon: 'signpost', tool: 'signpost' },
  { type: 'tool', id: 'flag-mark', label: 'Flag mark', icon: 'flag-mark', tool: 'flag-mark' },
  { type: 'section', label: 'Content' },
  { type: 'tool', id: 'image', label: 'Image', icon: 'image', tool: 'image' },
  { type: 'tool', id: 'post', label: 'Post', icon: 'post', tool: 'post' },
  { type: 'tool', id: 'idea', label: 'Idea', icon: 'idea', tool: 'idea' },
];
const TEXT_TOOL_ICONS: Record<string, ReactNode> = {
  text: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        d="M8 6.5c0-.28.22-.5.5-.5H14v16h-2v1h5v-1h-2V6h5.5c.28 0 .5.22.5.5V9h1V6.5c0-.83-.67-1.5-1.5-1.5h-12C7.67 5 7 5.67 7 6.5V9h1V6.5Z"
      />
    </svg>
  ),
  note: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M5 3h17v13H5V3Zm8 14H5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h17a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-8v4.05a2.5 2.5 0 1 1-1 0V17Zm.5 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM14 5h3a1 1 0 0 1 1 1v2h-1V6h-3v7h2v1h-5v-1h2V6h-3v2H9V6a1 1 0 0 1 1-1h4Z"
      />
    </svg>
  ),
  'price-note': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M22 3H5v13h17V3ZM5 17h8v4.05a2.5 2.5 0 1 0 1 0V17h8a1 1 0 0 0 1-1V3a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1Zm10 6.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM13 4h1v1h.5A2.5 2.5 0 0 1 17 7.5V8h-1v-.5c0-.83-.67-1.5-1.5-1.5H14v3h.5a2.5 2.5 0 0 1 0 5H14v1h-1v-1h-.5a2.5 2.5 0 0 1-2.5-2.5V11h1v.5c0 .83.67 1.5 1.5 1.5h.5v-3h-.5a2.5 2.5 0 0 1 0-5h.5V4Zm0 2h-.5a1.5 1.5 0 0 0 0 3h.5V6Zm1 4v3h.5a1.5 1.5 0 0 0 0-3H14Z"
      />
    </svg>
  ),
  pin: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M21 11.25c0 1.97-1.03 4.2-2.6 6.53a67.74 67.74 0 0 1-4.23 5.45l-.17.2-.17-.2a67.74 67.74 0 0 1-4.23-5.45C8.03 15.44 7 13.22 7 11.25A7.13 7.13 0 0 1 14 4c3.84 0 7 3.22 7 7.25Zm-6.07 12.63-.28.34L14 25l-.65-.78-.28-.34C9.9 20.06 6 15.4 6 11.25A8.13 8.13 0 0 1 14 3c4.42 0 8 3.7 8 8.25 0 4.14-3.89 8.81-7.07 12.63ZM17 11a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm1 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"
      />
    </svg>
  ),
  table: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M4 5a1 1 0 0 0-1 1v17a1 1 0 0 0 1 1h20a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H4Zm0 1h5v5H4V6Zm0 12v5h5v-5H4Zm6 0v5h14v-5H10Zm14-1v-5H10v5h14ZM9 17H4v-5h5v5Zm1-6V6h14v5H10Z"
      />
    </svg>
  ),
  callout: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="nonzero"
        d="M6 21.586l3.586-3.586h13.407c.004 0 .007-11.993.007-11.993 0-.007-17-.007-17-.007v15.586zm-1 2.414v-18.005c0-.549.451-.995.995-.995h17.01c.549 0 .995.45.995 1.007v11.986c0 .556-.45 1.007-1.007 1.007h-12.993l-5 5z"
      />
    </svg>
  ),
  comment: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path
        fill="currentColor"
        fillRule="nonzero"
        d="M12 8C8.68629 8 6 10.6863 6 14V20H18C21.3137 20 24 17.3137 24 14C24 10.6863 21.3137 8 18 8H12ZM5 14C5 10.134 8.13401 7 12 7H18C21.866 7 25 10.134 25 14C25 17.866 21.866 21 18 21H6C5.44772 21 5 20.5523 5 20V14Z"
      />
    </svg>
  ),
  'price-label': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <g fill="currentColor" fillRule="nonzero">
        <path d="M6.995 5c.008 0 .005 15.5.005 15.5h-1v-15.493c0-.556.451-1.007.995-1.007h17.01c.549 0 .995.45.995 1.007v11.986c0 .556-.45 1.007-1.007 1.007h-12.993l-3.104 3.104-.707-.707 3.397-3.397h13.407c.004 0 .007-11.993.007-11.993 0-.007-17.005-.007-17.005-.007z" />
        <path d="M6.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z" />
      </g>
    </svg>
  ),
  signpost: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <g fill="currentColor" fillRule="nonzero">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M14.48 5.46a.5.5 0 0 0-.96 0l-.98 3.03a.5.5 0 0 1-.47.35H8.88a.5.5 0 0 0-.3.9l2.58 1.87a.5.5 0 0 1 .18.56l-.98 3.03a.5.5 0 0 0 .77.56l2.58-1.87a.5.5 0 0 1 .58 0l2.58 1.87c.4.28.92-.1.77-.56l-.98-3.03a.5.5 0 0 1 .18-.56l2.57-1.87a.5.5 0 0 0-.3-.9h-3.18a.5.5 0 0 1-.47-.35l-.98-3.03zM14 7.24l-.5 1.56a1.5 1.5 0 0 1-1.43 1.04h-1.65l1.33.96c.53.39.75 1.06.55 1.68l-.51 1.57 1.33-.97a1.5 1.5 0 0 1 1.76 0l1.33.97-.5-1.57c-.2-.62.01-1.3.54-1.68l1.33-.96h-1.65a1.5 1.5 0 0 1-1.42-1.04L14 7.24z"
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M15 20.95a10 10 0 1 0-1 .05v6h1v-6.05zM14 20a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"
        />
      </g>
    </svg>
  ),
  'flag-mark': (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="nonzero"
        d="M7.382 16h14.483l-4.167-5 4.167-5h-15.865v12.764l1.382-2.764zm-2.382 7v-18h19l-5 6 5 6h-16l-3 6z"
      />
    </svg>
  ),
  image: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M21 5H7a3 3 0 0 0-3 3v12q0 .71.3 1.32l5.31-6.63.38-.48.4.47 2.6 3.15 4.61-6.13.4-.53.4.53 5.6 7.32V8a3 3 0 0 0-3-3m2.94 15.6L18 12.82l-4.36 5.8 3.6 4.37H21a3 3 0 0 0 2.94-2.4m-8 2.4-3.33-4.04-2.6-3.17-5.1 6.37c.54.52 1.28.84 2.09.84zM7 4a4 4 0 0 0-4 4v12a4 4 0 0 0 4 4h14a4 4 0 0 0 4-4V8a4 4 0 0 0-4-4zm3 7a1 1 0 1 0 0-2 1 1 0 0 0 0 2m0 1a2 2 0 1 0 0-4 2 2 0 0 0 0 4"
      />
    </svg>
  ),
  post: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="currentColor">
      <path
        fillRule="evenodd"
        d="m22.3 22 .7 1h-5.35l-4.95-7.04L6.54 23H5.2l6.9-7.88L5.71 6 5 5h5.35l4.73 6.73L20.96 5h1.33l-6.62 7.57L22.3 22Zm-8.92-6.82-.6-.84L6.94 6h2.9l11.24 16h-2.9l-4.79-6.82Z"
      />
    </svg>
  ),
  idea: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path
        fill="currentColor"
        d="M9.5 21H9h.5zm8 0H17h.5zm-6-10H11v1h.5v-1zm4 1h.5v-1h-.5v1zm-6 7.5h.5-.5zm8 0h.5-.5zm.29-1.59A7.97 7.97 0 0 0 21 11.5h-1a6.97 6.97 0 0 1-2.79 5.59l.58.82zM21 11.5A7.5 7.5 0 0 0 13.5 4v1a6.5 6.5 0 0 1 6.5 6.5h1zM13.5 4A7.5 7.5 0 0 0 6 11.5h1A6.5 6.5 0 0 1 13.5 5V4zM6 11.5a7.98 7.98 0 0 0 3.21 6.41l.57-.82A6.98 6.98 0 0 1 7 11.5H6zM9 21a1 1 0 0 0 1 1v-1H9zm8 1a1 1 0 0 0 1-1h-1v1zm-6-.5V23h1v-1.5h-1zm0 1.5a1 1 0 0 0 1 1v-1h-1zm1 1h3v-1h-3v1zm3 0a1 1 0 0 0 1-1h-1v1zm1-1v-1.5h-1V23h1zm-3-11.5v6h1v-6h-1zm-4 6v2h1v-2H9zm0 2V21h1v-1.5H9zm9 1.5v-1.5h-1V21h1zm0-1.5v-2h-1v2h1zM9.5 18h4v-1h-4v1zm4 0h4v-1h-4v1zm-2-6h2v-1h-2v1zm2 0h2v-1h-2v1zM10 22h1.5v-1H10v1zm1.5 0h4v-1h-4v1zm4 0H17v-1h-1.5v1z"
      />
    </svg>
  ),
};
const ICON_TOOL_TABS: Array<{ value: IconToolTab; label: string }> = [
  { value: 'emojis', label: 'Emojis' },
  { value: 'stickers', label: 'Stickers' },
  { value: 'icons', label: 'Icons' },
];
const ICON_TOOL_ICONS: Record<IconDrawingToolId, ReactNode> = {
  emoji: (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M14 4a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM5 14a9 9 0 1 1 18 0 9 9 0 0 1-18 0Zm6-2.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm6 0a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm-7 4.5h1a3 3 0 0 0 6 0h1a4 4 0 0 1-8 0Z"
      />
    </svg>
  ),
};
const ALL_DRAWING_MENU_ENTRIES = [
  ...LINE_TOOL_MENU_ENTRIES,
  ...FIB_TOOL_MENU_ENTRIES,
  ...PATTERN_TOOL_MENU_ENTRIES,
  ...FORECAST_TOOL_MENU_ENTRIES,
  ...SHAPE_TOOL_MENU_ENTRIES,
  ...TEXT_TOOL_MENU_ENTRIES,
];
const DRAWING_TOOL_SHORTCUTS = ALL_DRAWING_MENU_ENTRIES.reduce<Record<string, DrawingToolId>>((shortcuts, entry) => {
  if (entry.type === 'tool' && !entry.disabled && entry.shortcut && entry.tool) {
    shortcuts[entry.shortcut.toLowerCase()] = entry.tool;
  }

  return shortcuts;
}, {});
const isEditableKeyboardTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
};

const layoutCell = (column: number, row: number, columnSpan = 1, rowSpan = 1): LayoutCellSpec => ({
  column: `${column} / span ${columnSpan}`,
  row: `${row} / span ${rowSpan}`,
});

const gridLayoutCells = (columns: number, rows: number, count = columns * rows): LayoutCellSpec[] =>
  Array.from({ length: Math.min(count, columns * rows) }, (_, index) =>
    layoutCell((index % columns) + 1, Math.floor(index / columns) + 1)
  );

const createLayoutOption = (
  id: string,
  count: number,
  label: string,
  columns: number,
  rows: number,
  cells: LayoutCellSpec[] = gridLayoutCells(columns, rows, count),
  templateColumns = `repeat(${columns}, minmax(0, 1fr))`,
  templateRows = `repeat(${rows}, minmax(0, 1fr))`
): ChartLayoutOption => ({
  id,
  count,
  label,
  columns,
  rows,
  cells,
  templateColumns,
  templateRows,
});

const gcdOf = (a: number, b: number): number => (b === 0 ? a : gcdOf(b, a % b));
const lcmOf = (a: number, b: number): number => (a * b) / gcdOf(a, b);

// TradingView stacks unequal rows of charts (e.g. "2 top, 3 bottom") by giving every
// row a track count that's a multiple of its cell count, so each row's cells stay equal width.
const stackedRowsOption = (id: string, count: number, label: string, rowCounts: number[]): ChartLayoutOption => {
  const columns = rowCounts.reduce((acc, n) => lcmOf(acc, n), 1);
  const cells: LayoutCellSpec[] = [];
  rowCounts.forEach((rowCount, rowIndex) => {
    const span = columns / rowCount;
    for (let i = 0; i < rowCount; i += 1) {
      cells.push(layoutCell(i * span + 1, rowIndex + 1, span, 1));
    }
  });
  return createLayoutOption(id, count, label, columns, rowCounts.length, cells);
};

// TradingView's "big chart + stacked column" layouts: one large pane spans a full column,
// the other column is divided into `stackCount` equal stacked panes.
const bigPlusStackOption = (
  id: string,
  count: number,
  label: string,
  stackCount: number,
  bigFirst: boolean
): ChartLayoutOption => {
  const cells: LayoutCellSpec[] = bigFirst
    ? [layoutCell(1, 1, 1, stackCount), ...Array.from({ length: stackCount }, (_, i) => layoutCell(2, i + 1))]
    : [...Array.from({ length: stackCount }, (_, i) => layoutCell(1, i + 1)), layoutCell(2, 1, 1, stackCount)];
  return createLayoutOption(id, count, label, 2, stackCount, cells);
};

// TradingView's "N full-height columns + one column split into M rows" layouts.
const fullColsPlusSplitOption = (
  id: string,
  count: number,
  label: string,
  fullCols: number,
  splitRows: number,
  splitFirst: boolean
): ChartLayoutOption => {
  const columns = fullCols + 1;
  const cells: LayoutCellSpec[] = splitFirst
    ? [
        ...Array.from({ length: splitRows }, (_, r) => layoutCell(1, r + 1)),
        ...Array.from({ length: fullCols }, (_, c) => layoutCell(c + 2, 1, 1, splitRows)),
      ]
    : [
        ...Array.from({ length: fullCols }, (_, c) => layoutCell(c + 1, 1, 1, splitRows)),
        ...Array.from({ length: splitRows }, (_, r) => layoutCell(fullCols + 1, r + 1)),
      ];
  return createLayoutOption(id, count, label, columns, splitRows, cells);
};

const LAYOUT_GROUPS: ChartLayoutGroup[] = [
  { count: 1, options: [createLayoutOption('1-single', 1, '1 chart', 1, 1)] },
  {
    count: 2,
    options: [
      createLayoutOption('2-vertical', 2, '2 charts vertical split', 2, 1),
      createLayoutOption('2-horizontal', 2, '2 charts horizontal split', 1, 2),
    ],
  },
  {
    count: 3,
    options: [
      createLayoutOption('3-columns', 3, '3 charts in columns', 3, 1),
      createLayoutOption('3-rows', 3, '3 charts in rows', 1, 3),
      bigPlusStackOption('3-left', 3, 'Large chart left, two right', 2, true),
      bigPlusStackOption('3-right', 3, 'Two left, large chart right', 2, false),
      stackedRowsOption('3-bottom', 3, 'Two top, large chart bottom', [2, 1]),
      stackedRowsOption('3-top', 3, 'Large chart top, two bottom', [1, 2]),
    ],
  },
  {
    count: 4,
    options: [
      createLayoutOption('4-grid', 4, '4 charts grid', 2, 2),
      createLayoutOption('4-rows', 4, '4 charts in rows', 1, 4),
      createLayoutOption('4-columns', 4, '4 charts in columns', 4, 1),
      bigPlusStackOption('4-left', 4, 'Large chart left, three right', 3, true),
      bigPlusStackOption('4-right', 4, 'Three left, large chart right', 3, false),
      stackedRowsOption('4-top', 4, 'Large chart top, three bottom', [1, 3]),
      stackedRowsOption('4-bottom', 4, 'Three top, large chart bottom', [3, 1]),
      fullColsPlusSplitOption('4-cols-split-right', 4, 'Two columns, third split top and bottom', 2, 2, false),
      fullColsPlusSplitOption('4-cols-split-left', 4, 'Split column, two columns right', 2, 2, true),
      stackedRowsOption('4-bottom-wide', 4, 'Two top, two wide bottom', [2, 1, 1]),
    ],
  },
  {
    count: 5,
    options: [
      stackedRowsOption('5-top', 5, 'Large chart top, four bottom', [1, 4]),
      createLayoutOption('5-columns', 5, '5 charts in columns', 5, 1),
      createLayoutOption('5-rows', 5, '5 charts in rows', 1, 5),
      bigPlusStackOption('5-left', 5, 'Large chart left, four right', 4, true),
      bigPlusStackOption('5-right', 5, 'Four left, large chart right', 4, false),
      stackedRowsOption('5-two-three', 5, 'Two top, three bottom', [2, 3]),
      stackedRowsOption('5-three-two', 5, 'Three top, two bottom', [3, 2]),
      stackedRowsOption('5-bottom', 5, 'Four top, large chart bottom', [4, 1]),
      fullColsPlusSplitOption('5-cols-split-right', 5, 'Two columns, third split in three', 2, 3, false),
      fullColsPlusSplitOption('5-cols-split-left', 5, 'Split column in three, two columns right', 2, 3, true),
    ],
  },
  {
    count: 6,
    options: [
      createLayoutOption('6-3x2', 6, '6 charts grid', 3, 2),
      createLayoutOption('6-columns', 6, '6 charts in columns', 6, 1),
      createLayoutOption('6-rows', 6, '6 charts in rows', 1, 6),
      createLayoutOption('6-2x3', 6, '6 charts tall grid', 2, 3),
      stackedRowsOption('6-two-four', 6, 'Two top, four bottom', [2, 4]),
      stackedRowsOption('6-four-two', 6, 'Four top, two bottom', [4, 2]),
    ],
  },
  {
    count: 7,
    options: [
      stackedRowsOption('7-four-three', 7, 'Four top, three bottom', [4, 3]),
      createLayoutOption('7-columns', 7, '7 charts in columns', 7, 1),
      bigPlusStackOption('7-left', 7, 'Large chart left, six right', 6, true),
    ],
  },
  {
    count: 8,
    options: [
      createLayoutOption('8-4x2', 8, '8 charts grid', 4, 2),
      createLayoutOption('8-2x4', 8, '8 charts tall grid', 2, 4),
      createLayoutOption('8-columns', 8, '8 charts in columns', 8, 1),
      createLayoutOption('8-rows', 8, '8 charts in rows', 1, 8),
    ],
  },
  {
    count: 9,
    options: [
      createLayoutOption('9-3x3', 9, '9 charts grid', 3, 3),
      stackedRowsOption('9-five-four', 9, 'Five top, four bottom', [5, 4]),
      createLayoutOption('9-columns', 9, '9 charts in columns', 9, 1),
      createLayoutOption('9-rows', 9, '9 charts in rows', 1, 9),
    ],
  },
  {
    count: 10,
    options: [
      createLayoutOption('10-5x2', 10, '10 charts grid', 5, 2),
      createLayoutOption('10-columns', 10, '10 charts in columns', 10, 1),
      createLayoutOption('10-rows', 10, '10 charts in rows', 1, 10),
    ],
  },
  {
    count: 12,
    options: [
      createLayoutOption('12-6x2', 12, '12 charts grid', 6, 2),
      createLayoutOption('12-3x4', 12, '12 charts tall grid', 3, 4),
      createLayoutOption('12-columns', 12, '12 charts in columns', 12, 1),
    ],
  },
  {
    count: 14,
    options: [createLayoutOption('14-7x2', 14, '14 charts grid', 7, 2)],
  },
  {
    count: 16,
    options: [
      createLayoutOption('16-8x2', 16, '16 charts grid', 8, 2),
      createLayoutOption('16-4x4', 16, '16 charts wide grid', 4, 4),
    ],
  },
];
const ALL_LAYOUT_OPTIONS = LAYOUT_GROUPS.flatMap((group) => group.options);
const MAX_DRAWING_STORAGE_PANE_COUNT = Math.max(...ALL_LAYOUT_OPTIONS.map((option) => option.cells.length));
const DEFAULT_LAYOUT_ID = '1-single';
const getLayoutOptionById = (layoutId: string) =>
  ALL_LAYOUT_OPTIONS.find((option) => option.id === layoutId) ?? ALL_LAYOUT_OPTIONS[0]!;
const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'symbol', label: 'Symbol' },
  { id: 'status', label: 'Status line' },
  { id: 'scales', label: 'Scales and lines' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'trading', label: 'Trading' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'events', label: 'Events' },
];
const QUICK_ACTIONS: QuickAction[] = [
  { id: 'symbol', label: 'Symbol search', description: 'Change market symbol' },
  { id: 'timeframe', label: 'Change interval', description: 'Open timeframe menu' },
  { id: 'chartStyle', label: 'Chart type', description: 'Switch candles, line, or area' },
  { id: 'indicators', label: 'Indicators', description: 'Open indicators and strategies' },
  { id: 'templates', label: 'Indicator templates', description: 'Save or apply indicator sets' },
  { id: 'layout', label: 'Layout setup', description: 'Change layout and sync options' },
  { id: 'alert', label: 'Create alert', description: 'Set a market alert' },
  { id: 'replay', label: 'Bar replay', description: 'Replay historical candles' },
  { id: 'save', label: 'Save chart', description: 'Save the current chart layout' },
  { id: 'settings', label: 'Settings', description: 'Open chart settings' },
  { id: 'snapshot', label: 'Chart snapshot', description: 'Download, copy, or open image' },
  { id: 'trade', label: 'Trade', description: 'Choose a broker connection' },
  { id: 'publish', label: 'Publish idea', description: 'Share analysis with the community' },
  { id: 'fullscreen', label: 'Fullscreen mode', description: 'Toggle fullscreen chart' },
  { id: 'reset', label: 'Reset chart view', description: 'Restore automatic view' },
];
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
  'settings',
  'snapshot',
  'alert',
  'replay',
  'save',
  'trade',
  'publish',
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
const DEFAULT_AUTH_FORM_STATE: AuthFormState = {
  displayName: '',
  email: '',
  password: '',
};
const AUTH_OAUTH_PROVIDERS: Array<{ provider: AuthOAuthProvider; label: string; iconSrc: string }> = [
  { provider: 'google', label: 'Continue with Google', iconSrc: '/auth/google.svg' },
  { provider: 'github', label: 'Continue with GitHub', iconSrc: '/auth/github.svg' },
];
const PASSWORD_MIN_LENGTH = 15;
const PASSWORD_MAX_LENGTH = 128;
const PASSWORD_PASSPHRASE_LENGTH = 20;
const PASSWORD_SEQUENCE_LENGTH = 5;
const PASSWORD_CHARACTER_GROUPS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  number: '23456789',
  symbol: '!@#$%^&*()-_=+[]{};:,.?',
} as const;
const PASSWORD_GENERATOR_GROUPS = Object.values(PASSWORD_CHARACTER_GROUPS);
const PASSWORD_GENERATOR_POOL = PASSWORD_GENERATOR_GROUPS.join('');
const PASSWORD_GENERATOR_LENGTH = 20;
const PASSWORD_BLOCKED_TERMS = [
  'password',
  'passw0rd',
  'qwerty',
  'letmein',
  'welcome',
  'admin',
  'login',
  'changeme',
  'default',
  'procharting',
  'procharts',
  'binance',
  'tradingview',
];
const PASSWORD_SEQUENCE_SOURCES = [
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '0123456789',
];

const getPasswordCharacterTypeCount = (password: string) =>
  Number(/[a-z]/.test(password)) +
  Number(/[A-Z]/.test(password)) +
  Number(/[0-9]/.test(password)) +
  Number(/[^A-Za-z0-9]/.test(password));

const hasPasswordSequence = (password: string) => {
  const normalized = password.toLowerCase();

  return PASSWORD_SEQUENCE_SOURCES.some((source) => {
    const reversed = source.split('').reverse().join('');

    for (let index = 0; index <= source.length - PASSWORD_SEQUENCE_LENGTH; index += 1) {
      const forward = source.slice(index, index + PASSWORD_SEQUENCE_LENGTH);
      const backward = reversed.slice(index, index + PASSWORD_SEQUENCE_LENGTH);

      if (normalized.includes(forward) || normalized.includes(backward)) {
        return true;
      }
    }

    return false;
  });
};

const hasRepeatedPasswordRun = (password: string) => /(.)\1{4,}/.test(password);

const getPasswordContextTerms = (email: string, displayName: string) => {
  const terms = new Set<string>();
  const [emailLocalPart] = email.toLowerCase().split('@');

  for (const value of [emailLocalPart ?? '', displayName.toLowerCase()]) {
    value
      .split(/[^a-z0-9]+/)
      .filter((part) => part.length >= 3)
      .forEach((part) => terms.add(part));
  }

  return [...terms];
};

const getPasswordSecurityReport = (
  password: string,
  context: Pick<AuthFormState, 'displayName' | 'email'>
): PasswordSecurityReport => {
  const normalizedPassword = password.toLowerCase();
  const characterTypeCount = getPasswordCharacterTypeCount(password);
  const contextTerms = getPasswordContextTerms(context.email, context.displayName);
  const hasCommonTerm = PASSWORD_BLOCKED_TERMS.some((term) => normalizedPassword.includes(term));
  const hasContextTerm = contextTerms.some((term) => normalizedPassword.includes(term));
  const hasPassphraseLength = password.length >= PASSWORD_PASSPHRASE_LENGTH;

  const requirements: PasswordSecurityRequirement[] = [
    {
      id: 'visible',
      label: 'Use at least one visible character.',
      isMet: /\S/.test(password),
    },
    {
      id: 'length',
      label: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
      isMet: password.length >= PASSWORD_MIN_LENGTH,
    },
    {
      id: 'maximum',
      label: `Keep it ${PASSWORD_MAX_LENGTH} characters or fewer.`,
      isMet: password.length <= PASSWORD_MAX_LENGTH,
    },
    {
      id: 'variety',
      label: `Use at least 3 character types, or ${PASSWORD_PASSPHRASE_LENGTH}+ characters as a passphrase.`,
      isMet: characterTypeCount >= 3 || hasPassphraseLength,
    },
    {
      id: 'common',
      label: 'Avoid common words, defaults, and product names.',
      isMet: !hasCommonTerm,
    },
    {
      id: 'personal',
      label: 'Do not include your name or email.',
      isMet: !hasContextTerm,
    },
    {
      id: 'patterns',
      label: 'Avoid repeated characters and keyboard or number runs.',
      isMet: !hasRepeatedPasswordRun(password) && !hasPasswordSequence(password),
    },
  ];

  const missingRequirements = requirements
    .filter((requirement) => !requirement.isMet)
    .map((requirement) => requirement.label);

  return {
    isValid: missingRequirements.length === 0,
    missingRequirements,
    requirements,
  };
};

const formatPasswordSecurityMessage = (report: PasswordSecurityReport) =>
  `Secure password missing: ${report.missingRequirements.join(' ')}`;

const getSecureRandomIndex = (maxExclusive: number) => {
  const cryptoApi = globalThis.crypto;

  if (!cryptoApi?.getRandomValues) {
    throw new Error('Secure password generation is unavailable in this browser.');
  }

  const randomValues = new Uint32Array(1);
  const randomLimit = 0x100000000;
  const maxUnbiased = randomLimit - (randomLimit % maxExclusive);

  do {
    cryptoApi.getRandomValues(randomValues);
  } while (randomValues[0]! >= maxUnbiased);

  return randomValues[0]! % maxExclusive;
};

const pickSecurePasswordCharacter = (characters: string) => characters[getSecureRandomIndex(characters.length)]!;

const shuffleSecurePasswordCharacters = (characters: string[]) => {
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = getSecureRandomIndex(index + 1);
    [characters[index], characters[swapIndex]] = [characters[swapIndex]!, characters[index]!];
  }

  return characters;
};

const generateSecurePasswordCandidate = () => {
  const passwordCharacters = PASSWORD_GENERATOR_GROUPS.map(pickSecurePasswordCharacter);

  while (passwordCharacters.length < PASSWORD_GENERATOR_LENGTH) {
    passwordCharacters.push(pickSecurePasswordCharacter(PASSWORD_GENERATOR_POOL));
  }

  return shuffleSecurePasswordCharacters(passwordCharacters).join('');
};

const generateSecurePassword = () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const password = generateSecurePasswordCandidate();

    if (getPasswordSecurityReport(password, DEFAULT_AUTH_FORM_STATE).isValid) {
      return password;
    }
  }

  throw new Error('Secure password generation failed.');
};

const FEATURE_DIALOGS: Record<'alert' | 'replay', { title: string; eyebrow: string; body: string }> = {
  alert: {
    title: 'Never miss a trade again',
    eyebrow: 'Create alert',
    body: 'Get notified when price, indicators, or drawing levels meet the condition you care about.',
  },
  replay: {
    title: 'Unlock Bar Replay',
    eyebrow: 'Bar replay',
    body: 'Step through historical candles and practice decisions with the chart paused at any point in time.',
  },
};
const BROKER_OPTIONS = [
  'Paper Trading',
  'Fusion Markets',
  'OKX',
  'Gate',
  'Bybit',
  'Binance',
  'Capital.com',
  'TradeStation',
];
const PUBLISH_OPTIONS = [
  {
    label: 'Publish idea',
    description: 'Share your next big trade',
  },
  {
    label: 'Record video idea',
    description: 'Create market-moving videos',
  },
  {
    label: 'Speak your mind',
    description: 'Write public notes about your favorite symbols',
  },
];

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
const SYMBOL_SEARCH_TABS: Array<{ id: SymbolSearchCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'funds', label: 'Funds' },
  { id: 'futures', label: 'Futures' },
  { id: 'forex', label: 'Forex' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'indices', label: 'Indices' },
  { id: 'bonds', label: 'Bonds' },
  { id: 'economy', label: 'Economy' },
  { id: 'options', label: 'Options' },
];

const SYMBOL_ICON_BASE_URL = 'https://assets.coincap.io/assets/icons/';
const BINANCE_EXCHANGE_LOGO_URL =
  '/api/binance/asset-logo?url=https%3A%2F%2Fbin.bnbstatic.com%2Fstatic%2Fimages%2Fcommon%2Ffavicon.ico';
const SYMBOL_ICON_SLUG_OVERRIDES: Record<string, string> = {
  '1000BONK': 'bonk',
  '1000FLOKI': 'floki',
  '1000PEPE': 'pepe',
  '1000SHIB': 'shib',
};
const getSymbolIconSlug = (asset: string) => {
  const normalizedAsset = asset.trim().toUpperCase();

  if (!normalizedAsset) return '';

  return SYMBOL_ICON_SLUG_OVERRIDES[normalizedAsset] ?? normalizedAsset.toLowerCase();
};
const getSymbolIconUrl = (asset: string) => {
  const slug = getSymbolIconSlug(asset);

  return slug ? `${SYMBOL_ICON_BASE_URL}${slug}@2x.png` : undefined;
};
const withSymbolIcon = (option: SymbolSearchOption): SymbolSearchOption => ({
  ...option,
  iconUrl: option.iconUrl ?? getSymbolIconUrl(option.base),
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
// "Crypto") so stocks never leak into that default watchlist. No iconUrl here — logos are
// backfilled lazily from Finnhub once a symbol is actually selected (see
// backfillStockProfile), so SymbolLogo's existing fallback badge renders until then.
const STOCK_SEED_OPTIONS: SymbolSearchOption[] = STOCK_SEEDS.map((entry) => ({
  symbol: `${STOCK_SYMBOL_PREFIX}${entry.symbol}`,
  base: entry.symbol,
  quote: '',
  name: entry.name,
  exchange: entry.exchange,
  tags: ['stocks', 'equity'],
  categories: ['stocks'] as SymbolSearchCategory[],
  color: entry.color,
}));

const INDEX_SYMBOL_COLORS = ['#2962ff', '#ff6d00', '#00a67e', '#8e24aa', '#d81b60', '#546e7a'];

const INDEX_SEED_SYMBOL_OPTIONS: SymbolSearchOption[] = INDEX_SEEDS.map(([symbol, name, exchange], index) => ({
  symbol: `${INDEX_SYMBOL_PREFIX}${symbol}`,
  base: symbol,
  quote: '',
  name,
  exchange,
  tags: ['index', 'indices', 'yahoo-finance'],
  categories: ['indices'],
  color: INDEX_SYMBOL_COLORS[index % INDEX_SYMBOL_COLORS.length]!,
}));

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
  expression: [],
};
const CHART_STYLE_OPTIONS: Array<MenuOption<ChartStyle>> = [
  { value: 'bars', label: 'Bars', shortLabel: 'Bars', description: 'OHLC bars', group: 'Candlestick' },
  { value: 'candles', label: 'Candles', shortLabel: 'Candle', description: 'OHLC candles', group: 'Candlestick' },
{ value: 'hollow-candles', label: 'Hollow candles', shortLabel: 'Hollow', description: 'Outline candles', group: 'Candlestick' },
{ value: 'volume-candles', label: 'Volume candles', shortLabel: 'Vol candle', description: 'Width scaled by volume', group: 'Candlestick' },
  { value: 'volume-footprint', label: 'Volume footprint', shortLabel: 'Footprint', description: 'Buy/sell volume rows', group: 'Candlestick' },
  { value: 'time-price-opportunity', label: 'Time Price Opportunity', shortLabel: 'TPO', description: 'Market Profile time-at-price rows', group: 'Candlestick' },
{ value: 'line', label: 'Line', shortLabel: 'Line', description: 'Close price line', group: 'Line' },
  { value: 'line-markers', label: 'Line with markers', shortLabel: 'Line+', description: 'Line with point markers', group: 'Line' },
  { value: 'step-line', label: 'Step line', shortLabel: 'Step', description: 'Stepped close price line', group: 'Line' },
  { value: 'area', label: 'Area', shortLabel: 'Area', description: 'Filled close price line', group: 'Area' },
  { value: 'hlc-area', label: 'HLC area', shortLabel: 'HLC', description: 'High/low/close bands', group: 'Area' },
  { value: 'baseline', label: 'Baseline', shortLabel: 'Baseline', description: 'Split above/below a baseline', group: 'Area' },
  { value: 'columns', label: 'Columns', shortLabel: 'Columns', description: 'Close price columns', group: 'Bars' },
  { value: 'high-low', label: 'High-low', shortLabel: 'Hi-Lo', description: 'High/low range only', group: 'Bars' },
  { value: 'heikin-ashi', label: 'Heikin Ashi', shortLabel: 'HA', description: 'Smoothed trend candles', group: 'Heikin Ashi' },
  { value: 'renko', label: 'Renko', shortLabel: 'Renko', description: 'Fixed price-box bricks', group: 'Non-standard' },
  { value: 'line-break', label: 'Line break', shortLabel: 'LineBrk', description: '3-line break bricks', group: 'Non-standard' },
  { value: 'kagi', label: 'Kagi', shortLabel: 'Kagi', description: 'Reversal-based line', group: 'Non-standard' },
  { value: 'point-figure', label: 'Point & figure', shortLabel: 'P&F', description: 'X/O box columns', group: 'Non-standard' },
  { value: 'range', label: 'Range', shortLabel: 'Range', description: 'Fixed price-range bars', group: 'Non-standard' },
];

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const PRICE_PANE_STACK_ID = 'price';
const DEFAULT_INDICATOR_PANE_PERCENT = 22;
const MIN_PRICE_PANE_PERCENT = 36;
const MIN_INDICATOR_PANE_PERCENT = 10;

const createDefaultPaneStackSizes = (indicatorIds: string[]): ChartPaneStackSize[] => {
  if (indicatorIds.length === 0) {
    return [{ id: PRICE_PANE_STACK_ID, percent: 100 }];
  }

  const indicatorTotal = Math.min(100 - MIN_PRICE_PANE_PERCENT, indicatorIds.length * DEFAULT_INDICATOR_PANE_PERCENT);
  const indicatorPercent = indicatorTotal / indicatorIds.length;

  return [
    { id: PRICE_PANE_STACK_ID, percent: 100 - indicatorTotal },
    ...indicatorIds.map((id) => ({ id, percent: indicatorPercent })),
  ];
};

const normalizePaneStackSizes = (
  savedSizes: ChartPaneStackSize[] | undefined,
  indicatorIds: string[]
): ChartPaneStackSize[] => {
  const defaults = createDefaultPaneStackSizes(indicatorIds);
  const savedById = new Map(savedSizes?.map((size) => [size.id, size.percent]));
  const sizes = defaults.map((defaultSize, index) => {
    const savedPercent = savedById.get(defaultSize.id);
    const minPercent = index === 0 ? MIN_PRICE_PANE_PERCENT : MIN_INDICATOR_PANE_PERCENT;

    return {
      id: defaultSize.id,
      percent:
        savedPercent !== undefined && Number.isFinite(savedPercent)
          ? Math.max(minPercent, savedPercent)
          : defaultSize.percent,
    };
  });
  const total = sizes.reduce((sum, size) => sum + size.percent, 0) || 100;

  return sizes.map((size) => ({ ...size, percent: (size.percent / total) * 100 }));
};

const getPaneStackGridTemplateRows = (sizes: ChartPaneStackSize[]) =>
  sizes
    .flatMap((size, index) => {
      const rowMin = index === 0 ? '160px' : '54px';
      const row = `minmax(${rowMin}, ${Math.max(1, size.percent).toFixed(3)}fr)`;
      return index < sizes.length - 1 ? [row, 'var(--chart-pane-gap-height)'] : [row];
    })
    .join(' ');
const COLOR_INPUT_FALLBACK = '#2962ff';
const colorToInputValue = (color: string | undefined, fallback = COLOR_INPUT_FALLBACK) => {
  if (!color) return fallback;

  const hex = color.trim();
  const shortHexMatch = hex.match(/^#([0-9a-f]{3})$/i);
  if (shortHexMatch) {
    return `#${shortHexMatch[1]
      .split('')
      .map((char) => `${char}${char}`)
      .join('')}`;
  }

  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex;

  const rgbMatch = hex.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (!rgbMatch) return fallback;

  const [, r, g, b] = rgbMatch;
  return `#${[r, g, b]
    .map((channel) => clamp(Number(channel), 0, 255).toString(16).padStart(2, '0'))
    .join('')}`;
};
const hexToRgba = (hex: string, alpha: number) => {
  const input = colorToInputValue(hex);
  const red = parseInt(input.slice(1, 3), 16);
  const green = parseInt(input.slice(3, 5), 16);
  const blue = parseInt(input.slice(5, 7), 16);

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};
const resolveChartSettingColor = (value: string | null, fallback: string) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const getHexColorLuminance = (hex: string) => {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  );
  return red! * 0.2126 + green! * 0.7152 + blue! * 0.0722;
};
const getReadableChartLabelColor = (background: string) => {
  const backgroundLuminance = getHexColorLuminance(background);
  const darkLabel = '#150f23';
  const lightLabel = '#ffffff';
  const darkContrast =
    (Math.max(backgroundLuminance, getHexColorLuminance(darkLabel)) + 0.05) /
    (Math.min(backgroundLuminance, getHexColorLuminance(darkLabel)) + 0.05);
  const lightContrast = (1.05) / (backgroundLuminance + 0.05);
  return darkContrast >= lightContrast ? darkLabel : lightLabel;
};
const CHART_AXIS_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
const getCanvasFont = (fontSize: number, fontFamily = CHART_AXIS_FONT_FAMILY, fontWeight = '400') =>
  `${fontWeight} ${fontSize}px ${fontFamily}`;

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
    green: '#c2ef4e',
    red: '#fa7faa',
    greenSoft: 'rgba(194, 239, 78, 0.18)',
    redSoft: 'rgba(250, 127, 170, 0.17)',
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
    green: '#16846d',
    red: '#c84274',
    greenSoft: 'rgba(22, 132, 109, 0.15)',
    redSoft: 'rgba(200, 66, 116, 0.14)',
    wick: '#79628c',
    line: '#422082',
    ma: '#9a6b00',
    volume: 'rgba(121, 98, 140, 0.22)',
  },
};

const MIN_VISIBLE_BARS = 18;
const MAX_VISIBLE_BARS = 10000;
const MAX_FUTURE_BARS = 120;
const CHART_NAVIGATION_ZOOM_FACTOR = 0.8;
const CHART_NAVIGATION_SCROLL_FRACTION = 0.1;
// TradingView zoom-out parity: bars can shrink to half a CSS pixel before zoom-out stops.
const MIN_PLOT_BAR_SPACING_PX = 0.5;
const getMaxVisibleBarsForWidth = (chartWidth: number) =>
  Math.round(clamp(chartWidth / MIN_PLOT_BAR_SPACING_PX, MIN_VISIBLE_BARS, MAX_VISIBLE_BARS));
// Fetch another page of older candles once the view scrolls within this many bars of the start.
const HISTORY_BACKFILL_TRIGGER_BARS = 300;
const Y_AXIS_SCALE_SPEED = 1.7;
const CHART_LEFT_PLOT_GUTTER = 18;
const COMPACT_CHART_LEFT_PLOT_GUTTER = 12;
const CHART_RIGHT_PLOT_INSET = 6;
const COMPACT_CHART_RIGHT_PLOT_INSET = 2;
const PLOT_EDGE_STROKE_GUARD = 6;

const getChartLeftPlotGutter = (compactChart: boolean) =>
  compactChart ? COMPACT_CHART_LEFT_PLOT_GUTTER : CHART_LEFT_PLOT_GUTTER;

const getChartRightPlotInset = (compactChart: boolean) =>
  compactChart ? COMPACT_CHART_RIGHT_PLOT_INSET : CHART_RIGHT_PLOT_INSET;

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

const alignPlotAreaToDevicePixels = (area: ChartCanvasArea, dpr: number): ChartCanvasArea => {
  const left = Math.ceil(area.left * dpr) / dpr;
  const top = Math.ceil(area.top * dpr) / dpr;
  const right = Math.floor((area.left + area.width) * dpr) / dpr;
  const bottom = Math.floor((area.top + area.height) * dpr) / dpr;

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
};

const clipToPlotArea = (ctx: CanvasRenderingContext2D, area: ChartCanvasArea, dpr: number) => {
  const alignedArea = alignPlotAreaToDevicePixels(area, dpr);

  ctx.beginPath();
  ctx.rect(alignedArea.left, alignedArea.top, alignedArea.width, alignedArea.height);
  ctx.clip();

  return alignedArea;
};

const isVerticalPlotStrokeVisible = (x: number, area: ChartCanvasArea, dpr: number) => {
  const edgeGuard = Math.max(PLOT_EDGE_STROKE_GUARD, 1 / dpr);
  return x > area.left + edgeGuard && x < area.left + area.width - edgeGuard;
};

const getChartVisualLayout = ({
  width,
  height,
  showVolume,
  oscillatorIndicators,
}: {
  width: number;
  height: number;
  showVolume: boolean;
  oscillatorIndicators: ActiveIndicator[];
}): ChartVisualLayout => {
  const compactChart = width < 520;
  const narrowChart = width < 620;
  const rightAxisWidth = compactChart ? 82 : 102;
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
    left: leftPlotGutter,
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
  startViewRange: createDefaultViewRange(),
  startDistance: 0,
  startMidX: 0,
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
  patternBars: drawing.patternBars?.map((bar) => ({ ...bar })),
});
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
const TEXT_TABLE_DEFAULT_ROWS = 3;
const TEXT_TABLE_DEFAULT_COLS = 3;
const TEXT_TABLE_MAX_ROWS = 10;
const TEXT_TABLE_MAX_COLS = 10;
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
const isFibExtendableDrawingTool = (kind: DrawingToolId) =>
  kind === 'fib-retracement' || kind === 'fib-extension' || kind === 'fib-channel';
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
    if (!third) return [];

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
    if (!third || !fourth) return [];

    return [
      { start, end: second },
      { start: third, end: fourth },
      { start, end: third, muted: true },
      { start: second, end: fourth, muted: true },
    ];
  }

  const third = points[2];
  if (!third) return [];

  const offset = getProjectedChannelOffset(start, second, third);
  const upperStart = { x: start.x + offset.x, y: start.y + offset.y };
  const upperEnd = { x: second.x + offset.x, y: second.y + offset.y };

  if (drawing.kind === 'regression-trend') {
    const lowerStart = { x: start.x - offset.x, y: start.y - offset.y };
    const lowerEnd = { x: second.x - offset.x, y: second.y - offset.y };

    return [
      { start, end: second },
      { start: upperStart, end: upperEnd },
      { start: lowerStart, end: lowerEnd },
    ];
  }

  return [
    { start, end: second },
    { start: upperStart, end: upperEnd },
    { start: { x: (start.x + upperStart.x) / 2, y: (start.y + upperStart.y) / 2 }, end: { x: (second.x + upperEnd.x) / 2, y: (second.y + upperEnd.y) / 2 }, muted: true },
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
const getRequestedChartSymbol = () => {
  if (typeof window === 'undefined') return null;
  const symbol = new URLSearchParams(window.location.search).get('symbol')?.trim().toUpperCase() ?? '';
  return /^(?:[A-Z_]+:)?[\^A-Z0-9._-]{1,40}$/.test(symbol) ? symbol : null;
};
const createChartPaneState = (
  symbol = DEFAULT_ACCOUNT_LAYOUT_SYMBOL,
  timeframe = DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME
): ChartPaneState => ({
  symbol,
  timeframe,
  candles: [],
  loading: true,
  error: null,
  feedStatus: 'connecting',
  refreshNonce: 0,
  mousePos: null,
  dragMode: 'none',
  pointerArea: 'outside',
  priceScaleMode: DEFAULT_PRICE_SCALE_MODE,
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
  lockedPriceToBarRatio: pane.lockedPriceToBarRatio,
  scalePriceChartOnly: pane.scalePriceChartOnly,
  invertPriceScale: pane.invertPriceScale,
  manualPriceRange: pane.manualPriceRange ? { ...pane.manualPriceRange } : null,
  viewRange: { ...pane.viewRange },
});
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
  mousePos: null,
  dragMode: 'none',
  pointerArea: 'outside',
});
const getStreamKey = (symbol: string, timeframe: string) =>
  `${stripExchangePrefix(symbol).toLowerCase()}@kline_${timeframe}`;

const OUR_TO_BYBIT_INTERVAL: Record<string, string> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '8h': '480',
  '12h': '720',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
};
const BYBIT_TO_OUR_INTERVAL: Record<string, string> = Object.fromEntries(
  Object.entries(OUR_TO_BYBIT_INTERVAL).map(([ours, bybit]) => [bybit, ours])
);
const getBybitStreamTopic = (symbol: string, timeframe: string) =>
  `kline.${OUR_TO_BYBIT_INTERVAL[timeframe] ?? timeframe}.${stripExchangePrefix(symbol)}`;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

const TIMEFRAME_INTERVAL_MS: Record<string, number> = {
  '1m': MINUTE_MS,
  '5m': 5 * MINUTE_MS,
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '1h': HOUR_MS,
  '4h': 4 * HOUR_MS,
  '8h': 8 * HOUR_MS,
  '12h': 12 * HOUR_MS,
  '1d': DAY_MS,
  '1w': WEEK_MS,
  '1M': MONTH_MS,
};

const TIMELINE_STEPS: TimeStep[] = [
  { unit: 'minute', step: 5, durationMs: 5 * MINUTE_MS },
  { unit: 'minute', step: 15, durationMs: 15 * MINUTE_MS },
  { unit: 'minute', step: 30, durationMs: 30 * MINUTE_MS },
  { unit: 'hour', step: 1, durationMs: HOUR_MS },
  { unit: 'hour', step: 2, durationMs: 2 * HOUR_MS },
  { unit: 'hour', step: 4, durationMs: 4 * HOUR_MS },
  { unit: 'hour', step: 6, durationMs: 6 * HOUR_MS },
  { unit: 'hour', step: 12, durationMs: 12 * HOUR_MS },
  { unit: 'day', step: 1, durationMs: DAY_MS },
  { unit: 'day', step: 2, durationMs: 2 * DAY_MS },
  { unit: 'week', step: 1, durationMs: WEEK_MS },
  { unit: 'month', step: 1, durationMs: MONTH_MS },
  { unit: 'month', step: 3, durationMs: 3 * MONTH_MS },
  { unit: 'month', step: 6, durationMs: 6 * MONTH_MS },
  { unit: 'year', step: 1, durationMs: YEAR_MS },
  { unit: 'year', step: 2, durationMs: 2 * YEAR_MS },
  { unit: 'year', step: 5, durationMs: 5 * YEAR_MS },
];

const getMaxStartIndex = (candleCount: number, candlesPerView: number) =>
  Math.max(0, candleCount + MAX_FUTURE_BARS - candlesPerView);

const timeframeToMilliseconds = (value: string) => TIMEFRAME_INTERVAL_MS[value] ?? MINUTE_MS;

const scalePriceRange = (range: PriceRange, anchorPrice: number, scaleFactor: number): PriceRange => {
  const factor = clamp(scaleFactor, 0.05, 20);

  return {
    minPrice: anchorPrice - (anchorPrice - range.minPrice) * factor,
    maxPrice: anchorPrice + (range.maxPrice - anchorPrice) * factor,
  };
};

const priceToChartY = (
  price: number,
  range: PriceRange,
  chartArea: ChartCanvasArea,
  inverted: boolean
) => {
  const priceSpan = range.maxPrice - range.minPrice || 1;
  const priceRatio = (price - range.minPrice) / priceSpan;
  return chartArea.top + (inverted ? priceRatio : 1 - priceRatio) * chartArea.height;
};

const chartYToPrice = (
  y: number,
  range: PriceRange,
  chartArea: ChartCanvasArea,
  inverted: boolean
) => {
  const yRatio = clamp((y - chartArea.top) / Math.max(1, chartArea.height), 0, 1);
  const priceRatio = inverted ? yRatio : 1 - yRatio;
  return range.minPrice + priceRatio * (range.maxPrice - range.minPrice);
};

const normalizePriceScaleBase = (basePrice: number) =>
  Number.isFinite(basePrice) && Math.abs(basePrice) > Number.EPSILON ? basePrice : 1;

const priceToScaleValue = (price: number, mode: PriceScaleMode, basePrice: number) => {
  if (!Number.isFinite(price)) return Number.NaN;

  const base = normalizePriceScaleBase(basePrice);
  switch (mode) {
    case 'percent':
      return (price / base - 1) * 100;
    case 'indexed-to-100':
      return (price / base) * 100;
    case 'logarithmic':
      return price > 0 ? Math.log10(price) : Number.NaN;
    default:
      return price;
  }
};

const scaleValueToPrice = (value: number, mode: PriceScaleMode, basePrice: number) => {
  const base = normalizePriceScaleBase(basePrice);
  switch (mode) {
    case 'percent':
      return base * (1 + value / 100);
    case 'indexed-to-100':
      return base * (value / 100);
    case 'logarithmic':
      return 10 ** value;
    default:
      return value;
  }
};

const getPriceScaleBase = (candles: Candle[], viewRange: ViewRange) => {
  const firstVisibleIndex = clamp(Math.floor(viewRange.startIndex), 0, Math.max(0, candles.length - 1));
  const basePrice = candles[firstVisibleIndex]?.close ?? candles[0]?.close ?? 1;
  return normalizePriceScaleBase(basePrice);
};

const translatePriceByScaleDelta = (
  price: number,
  delta: number,
  mode: PriceScaleMode,
  basePrice: number
) => {
  const scaleValue = priceToScaleValue(price, mode, basePrice);
  return Number.isFinite(scaleValue)
    ? scaleValueToPrice(scaleValue + delta, mode, basePrice)
    : price;
};

const getPriceDeltaForScaleStep = (
  price: number,
  step: number,
  mode: PriceScaleMode,
  basePrice: number
) => {
  const translatedPrice = translatePriceByScaleDelta(price, step, mode, basePrice);
  const delta = Math.abs(translatedPrice - price);
  return Number.isFinite(delta) && delta > Number.EPSILON
    ? delta
    : Math.max(Number.EPSILON, Math.abs(price) * 0.0001);
};

const getVisibleBarCount = (viewRange: ViewRange) =>
  Math.max(1, viewRange.endIndex - viewRange.startIndex);

const getPriceToBarRatio = (range: PriceRange, viewRange: ViewRange) =>
  (range.maxPrice - range.minPrice) / getVisibleBarCount(viewRange);

const resizePriceRangeToBarRatio = (
  range: PriceRange,
  viewRange: ViewRange,
  priceToBarRatio: number
): PriceRange => {
  const centerPrice = (range.minPrice + range.maxPrice) / 2;
  const nextSpan = Math.max(Number.EPSILON, priceToBarRatio * getVisibleBarCount(viewRange));

  return {
    minPrice: centerPrice - nextSpan / 2,
    maxPrice: centerPrice + nextSpan / 2,
  };
};

const getLockedPriceRangeForView = (pane: ChartPaneState, viewRange: ViewRange) =>
  pane.lockedPriceToBarRatio && pane.manualPriceRange
    ? resizePriceRangeToBarRatio(pane.manualPriceRange, viewRange, pane.lockedPriceToBarRatio)
    : pane.manualPriceRange;

const formatPriceToBarRatio = (ratio: number | null) => {
  if (!ratio || !Number.isFinite(ratio)) return '—';
  const fractionDigits = ratio >= 1 ? 4 : ratio >= 0.01 ? 6 : 8;
  return ratio.toLocaleString(undefined, { maximumFractionDigits: fractionDigits });
};

const formatPrice = (price: number) => {
  if (!Number.isFinite(price)) return '-';
  return price.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const formatPriceScaleValue = (value: number, mode: PriceScaleMode, basePrice: number) => {
  if (!Number.isFinite(value)) return '-';
  if (mode === 'percent') {
    return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  }
  if (mode === 'indexed-to-100') {
    return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  const price = mode === 'logarithmic' ? scaleValueToPrice(value, mode, basePrice) : value;
  return formatPrice(price);
};

const formatPriceForScale = (price: number, mode: PriceScaleMode, basePrice: number) =>
  formatPriceScaleValue(priceToScaleValue(price, mode, basePrice), mode, basePrice);

const TEXT_DRAWING_FONT_STACK = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const EMOJI_DRAWING_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
// Resolves an icon-tool drawing's stored token to an image source. Emoji/sticker
// glyphs render through Twemoji (consistent across platforms); `icon:` tokens
// render the recolorable vector set. The native emoji char doubles as the
// fallback drawn while the Twemoji SVG is still loading.
const resolveIconDrawingImage = (drawing: ChartDrawing): { src: string; fallbackText: string | null } => {
  const token = (drawing.text || '').trim();
  if (token.startsWith(ICON_TOKEN_PREFIX)) {
    const glyph = getIconGlyphById(token.slice(ICON_TOKEN_PREFIX.length));
    if (glyph) {
      return { src: iconSvgDataUrl(glyph.svg, drawing.textColor || '#2962ff'), fallbackText: null };
    }
  }
  const emoji = token.length > 0 ? token : DEFAULT_EMOJI_DRAWING_VALUE;
  return { src: twemojiSvgUrl(emoji), fallbackText: emoji };
};
const TEXT_DRAWING_CARD_BG = '#ffffff';
const TEXT_DRAWING_CARD_BORDER = '#d1d4dc';
const TEXT_DRAWING_CARD_TEXT = '#131722';
const TEXT_DRAWING_PLACEHOLDER = 'Add text';
const TEXT_DRAWING_LINE_HEIGHT_RATIO = 1.35;
const TEXT_DRAWING_MAX_LINE_WIDTH = 400;

let textDrawingMeasureCtx: CanvasRenderingContext2D | null = null;
const measureTextDrawingWidth = (text: string, font: string) => {
  if (typeof document === 'undefined') return text.length * 7;
  if (!textDrawingMeasureCtx) {
    textDrawingMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  if (!textDrawingMeasureCtx) return text.length * 7;
  textDrawingMeasureCtx.font = font;
  return textDrawingMeasureCtx.measureText(text).width;
};

const buildTextDrawingFont = (drawing: ChartDrawing, sizeOverride?: number) =>
  `${drawing.textItalic ? 'italic ' : ''}${drawing.textBold ? '700' : '400'} ${sizeOverride ?? drawing.textSize}px ${TEXT_DRAWING_FONT_STACK}`;

interface TextDrawingPoint {
  x: number;
  y: number;
}

interface TextDrawingRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TextDrawingTextBlock {
  lines: string[];
  x: number;
  y: number;
  lineHeight: number;
  font: string;
  color: string;
  align: 'left' | 'center';
  placeholder: boolean;
}

interface TextDrawingRenderModel {
  boxes: Array<TextDrawingRect & { r: number; fill: string | null; stroke: string | null; strokeWidth?: number; shadow?: boolean }>;
  polygons: Array<{ points: TextDrawingPoint[]; fill: string | null; stroke: string | null }>;
  lines: Array<{ start: TextDrawingPoint; end: TextDrawingPoint; color: string; width: number; dash?: number[] }>;
  circles: Array<{ x: number; y: number; r: number; fill: string | null; stroke: string | null; strokeWidth?: number }>;
  texts: TextDrawingTextBlock[];
  images: Array<
    TextDrawingRect & { src: string; fallbackText: string | null; fallbackFont?: string; fallbackColor?: string }
  >;
  gridLines: Array<{ start: TextDrawingPoint; end: TextDrawingPoint }>;
  hitRects: TextDrawingRect[];
  hitSegments: Array<{ start: TextDrawingPoint; end: TextDrawingPoint }>;
  selectionRect: TextDrawingRect | null;
  editorRect: TextDrawingRect | null;
  editorTextIndex: number | null;
  tableCellRects: TextDrawingRect[][] | null;
}

interface TextDrawingModelOptions {
  mutedTextColor: string;
  popupVisible?: boolean;
  editingCell?: { row: number; col: number } | null;
}

const splitTextDrawingLines = (text: string) => {
  const lines = text.replace(/\r/g, '').split('\n');
  return lines.length > 0 ? lines : [''];
};

const measureTextDrawingBlock = (lines: string[], font: string, textSize: number) => {
  const lineHeight = Math.round(textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
  const width = Math.min(
    TEXT_DRAWING_MAX_LINE_WIDTH,
    Math.max(...lines.map((line) => measureTextDrawingWidth(line, font)), 8)
  );
  return { width, height: lines.length * lineHeight, lineHeight };
};

const nearestPointOnTextDrawingRect = (rect: TextDrawingRect, point: TextDrawingPoint): TextDrawingPoint => ({
  x: clamp(point.x, rect.x, rect.x + rect.w),
  y: clamp(point.y, rect.y, rect.y + rect.h),
});

const getTextDrawingRenderModel = (
  drawing: ChartDrawing,
  points: TextDrawingPoint[],
  options: TextDrawingModelOptions
): TextDrawingRenderModel => {
  const model: TextDrawingRenderModel = {
    boxes: [],
    polygons: [],
    lines: [],
    circles: [],
    texts: [],
    images: [],
    gridLines: [],
    hitRects: [],
    hitSegments: [],
    selectionRect: null,
    editorRect: null,
    editorTextIndex: null,
    tableCellRects: null,
  };
  const [p0, p1] = points;
  if (!p0) return model;

  const font = buildTextDrawingFont(drawing);
  const rawText =
    drawing.kind === 'emoji' && drawing.text.trim().length === 0 ? DEFAULT_EMOJI_DRAWING_VALUE : drawing.text;
  const hasText = rawText.trim().length > 0;
  const textLines = hasText ? splitTextDrawingLines(rawText) : [TEXT_DRAWING_PLACEHOLDER];

  if (drawing.kind === 'emoji') {
    // Emoji/sticker/icon glyphs render as square SVG images so they look identical
    // on every OS (Twemoji) and stay crisp at any size (vector icons).
    const size = Math.max(drawing.textSize, 10);
    const half = size / 2;
    const pad = 4;
    const { src, fallbackText } = resolveIconDrawingImage(drawing);
    const box: TextDrawingRect = {
      x: p0.x - half - pad,
      y: p0.y - half - pad,
      w: size + pad * 2,
      h: size + pad * 2,
    };
    model.images.push({
      x: p0.x - half,
      y: p0.y - half,
      w: size,
      h: size,
      src,
      fallbackText,
      fallbackFont: `${drawing.textBold ? '700' : '400'} ${size}px ${EMOJI_DRAWING_FONT_STACK}`,
      fallbackColor: drawing.textColor,
    });
    model.hitRects.push(box);
    model.selectionRect = box;
    return model;
  }

  if (drawing.kind === 'text') {
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const pad = 5;
    const box: TextDrawingRect = {
      x: p0.x - pad,
      y: p0.y - pad,
      w: block.width + pad * 2,
      h: block.height + pad * 2,
    };
    model.texts.push({
      lines: textLines,
      x: p0.x,
      y: p0.y,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(box);
    model.selectionRect = box;
    model.editorRect = { x: p0.x, y: p0.y, w: Math.max(block.width, 120), h: block.height };
    model.editorTextIndex = 0;
    return model;
  }

  if (drawing.kind === 'note') {
    const labelPoint = p1 ?? { x: p0.x + 36, y: p0.y };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 9;
    const padY = 7;
    const box: TextDrawingRect = {
      x: labelPoint.x,
      y: labelPoint.y - block.height / 2 - padY,
      w: block.width + padX * 2,
      h: block.height + padY * 2,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(box, p0),
      color: TEXT_DRAWING_CARD_BORDER,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.boxes.push({ ...box, r: 4, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
    model.texts.push({
      lines: textLines,
      x: box.x + padX,
      y: box.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(box);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = box;
    model.editorRect = { x: box.x + padX, y: box.y + padY, w: Math.max(block.width, 110), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'price-note') {
    const labelPoint = p1 ?? { x: p0.x + 40, y: p0.y - 24 };
    const priceText = formatPrice(drawing.anchors[0]?.price ?? 0);
    const userText = rawText.trim().replace(/\s*\n\s*/g, ' ');
    const pillText = userText.length > 0 ? `${priceText}  ${userText}` : priceText;
    const pillFont = buildTextDrawingFont(drawing);
    const textWidth = measureTextDrawingWidth(pillText, pillFont);
    const padX = 9;
    const dotRadius = 3;
    const pillHeight = drawing.textSize + 13;
    const pill: TextDrawingRect = {
      x: labelPoint.x,
      y: labelPoint.y - pillHeight / 2,
      w: textWidth + padX * 2 + dotRadius * 2 + 6,
      h: pillHeight,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(pill, p0),
      color: drawing.color,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 3, fill: null, stroke: drawing.color, strokeWidth: 1.4 });
    model.boxes.push({ ...pill, r: 4, fill: drawing.color, stroke: null });
    model.circles.push({
      x: pill.x + padX + dotRadius,
      y: pill.y + pill.h / 2,
      r: dotRadius,
      fill: '#ffffff',
      stroke: null,
    });
    model.texts.push({
      lines: [pillText],
      x: pill.x + padX + dotRadius * 2 + 6,
      y: pill.y + (pill.h - drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO) / 2,
      lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
      font: pillFont,
      color: '#ffffff',
      align: 'left',
      placeholder: false,
    });
    model.hitRects.push(pill);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = pill;
    return model;
  }

  if (drawing.kind === 'pin') {
    const balloonCenter = { x: p0.x, y: p0.y - 13 };
    const balloonRadius = 9;
    model.polygons.push({
      points: [
        { x: p0.x, y: p0.y },
        { x: p0.x - 5, y: balloonCenter.y + 6 },
        { x: p0.x + 5, y: balloonCenter.y + 6 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    model.circles.push({ x: balloonCenter.x, y: balloonCenter.y, r: balloonRadius, fill: drawing.color, stroke: null });
    model.circles.push({ x: balloonCenter.x, y: balloonCenter.y, r: 3, fill: '#ffffff', stroke: null });
    const balloonBox: TextDrawingRect = {
      x: balloonCenter.x - balloonRadius,
      y: balloonCenter.y - balloonRadius,
      w: balloonRadius * 2,
      h: balloonRadius * 2 + 13,
    };
    model.hitRects.push(balloonBox);
    model.selectionRect = balloonBox;

    if (options.popupVisible) {
      const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
      const padX = 10;
      const padY = 8;
      const popup: TextDrawingRect = {
        x: balloonCenter.x - Math.max(block.width + padX * 2, 130) * 0.3,
        y: balloonCenter.y - balloonRadius - block.height - padY * 2 - 8,
        w: Math.max(block.width + padX * 2, 130),
        h: block.height + padY * 2,
      };
      model.boxes.push({ ...popup, r: 6, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
      model.texts.push({
        lines: textLines,
        x: popup.x + padX,
        y: popup.y + padY,
        lineHeight: block.lineHeight,
        font,
        color: hasText ? drawing.textColor : options.mutedTextColor,
        align: 'left',
        placeholder: !hasText,
      });
      model.hitRects.push(popup);
      model.editorRect = { x: popup.x + padX, y: popup.y + padY, w: popup.w - padX * 2, h: block.height };
      model.editorTextIndex = model.texts.length - 1;
    }
    return model;
  }

  if (drawing.kind === 'table') {
    const corner = p1 ?? { x: p0.x + 160, y: p0.y + 90 };
    const rect: TextDrawingRect = {
      x: Math.min(p0.x, corner.x),
      y: Math.min(p0.y, corner.y),
      w: Math.max(24, Math.abs(corner.x - p0.x)),
      h: Math.max(24, Math.abs(corner.y - p0.y)),
    };
    const rows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
    const cols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
    model.boxes.push({ ...rect, r: 2, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER });
    const cellWidth = rect.w / cols;
    const cellHeight = rect.h / rows;
    for (let col = 1; col < cols; col += 1) {
      model.gridLines.push({
        start: { x: rect.x + col * cellWidth, y: rect.y },
        end: { x: rect.x + col * cellWidth, y: rect.y + rect.h },
      });
    }
    for (let row = 1; row < rows; row += 1) {
      model.gridLines.push({
        start: { x: rect.x, y: rect.y + row * cellHeight },
        end: { x: rect.x + rect.w, y: rect.y + row * cellHeight },
      });
    }
    const cellRects: TextDrawingRect[][] = [];
    const cellPad = 6;
    for (let row = 0; row < rows; row += 1) {
      const rowRects: TextDrawingRect[] = [];
      for (let col = 0; col < cols; col += 1) {
        const cellRect: TextDrawingRect = {
          x: rect.x + col * cellWidth,
          y: rect.y + row * cellHeight,
          w: cellWidth,
          h: cellHeight,
        };
        rowRects.push(cellRect);
        const cellText = drawing.tableCells?.[row]?.[col] ?? '';
        const isEditingCell = options.editingCell?.row === row && options.editingCell?.col === col;
        if (cellText.trim().length > 0 && !isEditingCell) {
          model.texts.push({
            lines: splitTextDrawingLines(cellText),
            x: cellRect.x + cellPad,
            y: cellRect.y + cellPad,
            lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
            font,
            color: drawing.textColor,
            align: 'left',
            placeholder: false,
          });
        }
        if (isEditingCell) {
          model.editorRect = {
            x: cellRect.x + cellPad,
            y: cellRect.y + cellPad,
            w: cellRect.w - cellPad * 2,
            h: cellRect.h - cellPad * 2,
          };
        }
      }
      cellRects.push(rowRects);
    }
    model.tableCellRects = cellRects;
    model.hitRects.push(rect);
    model.selectionRect = rect;
    return model;
  }

  if (drawing.kind === 'callout') {
    const bubbleCenter = p1 ?? { x: p0.x + 70, y: p0.y - 50 };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 12;
    const padY = 9;
    const bubble: TextDrawingRect = {
      x: bubbleCenter.x - Math.max(block.width + padX * 2, 76) / 2,
      y: bubbleCenter.y - (block.height + padY * 2) / 2,
      w: Math.max(block.width + padX * 2, 76),
      h: block.height + padY * 2,
    };
    const tailBase = nearestPointOnTextDrawingRect(bubble, p0);
    const tailDeltaX = p0.x - tailBase.x;
    const tailDeltaY = p0.y - tailBase.y;
    const tailLength = Math.hypot(tailDeltaX, tailDeltaY) || 1;
    const perpX = (-tailDeltaY / tailLength) * 7;
    const perpY = (tailDeltaX / tailLength) * 7;
    if (tailLength > 4) {
      model.polygons.push({
        points: [
          { x: p0.x, y: p0.y },
          { x: tailBase.x + perpX, y: tailBase.y + perpY },
          { x: tailBase.x - perpX, y: tailBase.y - perpY },
        ],
        fill: drawing.color,
        stroke: null,
      });
    }
    model.boxes.push({
      ...bubble,
      r: 6,
      fill: hexToRgba(drawing.color, drawing.opacity),
      stroke: drawing.color,
      strokeWidth: 1,
    });
    model.texts.push({
      lines: textLines,
      x: bubble.x + bubble.w / 2,
      y: bubble.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : 'rgba(255, 255, 255, 0.75)',
      align: 'center',
      placeholder: !hasText,
    });
    model.hitRects.push(bubble);
    model.hitSegments.push({ start: p0, end: tailBase });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.selectionRect = bubble;
    model.editorRect = { x: bubble.x + padX, y: bubble.y + padY, w: bubble.w - padX * 2, h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'comment') {
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 12;
    const padY = 8;
    const pill: TextDrawingRect = {
      x: p0.x - 6,
      y: p0.y - 10 - (block.height + padY * 2),
      w: Math.max(block.width + padX * 2, 60),
      h: block.height + padY * 2,
    };
    model.polygons.push({
      points: [
        { x: p0.x, y: p0.y },
        { x: p0.x + 4, y: pill.y + pill.h - 1 },
        { x: p0.x + 16, y: pill.y + pill.h - 1 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    model.boxes.push({ ...pill, r: Math.min(12, pill.h / 2), fill: drawing.color, stroke: null });
    model.texts.push({
      lines: textLines,
      x: pill.x + padX,
      y: pill.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : 'rgba(255, 255, 255, 0.75)',
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(pill);
    model.hitRects.push({ x: p0.x - 4, y: pill.y + pill.h - 2, w: 22, h: p0.y - (pill.y + pill.h) + 4 });
    model.selectionRect = pill;
    model.editorRect = { x: pill.x + padX, y: pill.y + padY, w: Math.max(block.width, 90), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'price-label') {
    const labelPoint = p1 ?? { x: p0.x + 34, y: p0.y - 30 };
    const priceText = formatPrice(drawing.anchors[0]?.price ?? 0);
    const labelFont = `${drawing.textItalic ? 'italic ' : ''}700 ${drawing.textSize}px ${TEXT_DRAWING_FONT_STACK}`;
    const textWidth = measureTextDrawingWidth(priceText, labelFont);
    const padX = 9;
    const labelHeight = drawing.textSize + 13;
    const box: TextDrawingRect = {
      x: labelPoint.x - (textWidth + padX * 2) / 2,
      y: labelPoint.y - labelHeight / 2,
      w: textWidth + padX * 2,
      h: labelHeight,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(box, p0),
      color: drawing.color,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 3, fill: null, stroke: drawing.color, strokeWidth: 1.4 });
    model.boxes.push({ ...box, r: 5, fill: drawing.color, stroke: null });
    model.texts.push({
      lines: [priceText],
      x: box.x + box.w / 2,
      y: box.y + (box.h - drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO) / 2,
      lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
      font: labelFont,
      color: '#ffffff',
      align: 'center',
      placeholder: false,
    });
    model.hitRects.push(box);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = box;
    return model;
  }

  if (drawing.kind === 'signpost') {
    const stemTop = { x: p0.x, y: p0.y - 44 };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const textRect: TextDrawingRect = {
      x: p0.x - block.width / 2 - 4,
      y: stemTop.y - block.height - 6,
      w: block.width + 8,
      h: block.height + 4,
    };
    model.lines.push({ start: p0, end: stemTop, color: drawing.color, width: 1 });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.texts.push({
      lines: textLines,
      x: p0.x,
      y: textRect.y + 2,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'center',
      placeholder: !hasText,
    });
    model.hitRects.push(textRect);
    model.hitSegments.push({ start: p0, end: stemTop });
    model.selectionRect = textRect;
    model.editorRect = { x: textRect.x + 4, y: textRect.y + 2, w: Math.max(block.width, 110), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'flag-mark') {
    const poleTop = { x: p0.x, y: p0.y - 20 };
    model.lines.push({ start: p0, end: poleTop, color: drawing.color, width: 1.6 });
    model.polygons.push({
      points: [
        { x: p0.x, y: poleTop.y },
        { x: p0.x + 14, y: poleTop.y + 4.5 },
        { x: p0.x, y: poleTop.y + 9 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    const flagBox: TextDrawingRect = { x: p0.x - 3, y: poleTop.y - 2, w: 19, h: 24 };
    model.hitRects.push(flagBox);
    model.selectionRect = flagBox;
    return model;
  }

  if (drawing.kind === 'image') {
    const corner = p1 ?? { x: p0.x + 120, y: p0.y + 90 };
    const rect: TextDrawingRect = {
      x: Math.min(p0.x, corner.x),
      y: Math.min(p0.y, corner.y),
      w: Math.max(16, Math.abs(corner.x - p0.x)),
      h: Math.max(16, Math.abs(corner.y - p0.y)),
    };
    model.hitRects.push(rect);
    model.selectionRect = rect;
    return model;
  }

  if (drawing.kind === 'post' || drawing.kind === 'idea') {
    const isIdea = drawing.kind === 'idea';
    const title = isIdea
      ? hasText
        ? splitTextDrawingLines(rawText)[0]!
        : 'Idea'
      : drawing.contentMeta && drawing.contentMeta.length > 0
        ? drawing.contentMeta
        : 'Post';
    const subtitle = isIdea
      ? drawing.contentMeta ?? ''
      : (drawing.contentUrl ?? '').replace(/^https?:\/\//, '').slice(0, 42);
    const titleFont = `${drawing.textItalic ? 'italic ' : ''}700 ${drawing.textSize}px ${TEXT_DRAWING_FONT_STACK}`;
    const subtitleSize = Math.max(10, drawing.textSize - 3);
    const subtitleFont = `400 ${subtitleSize}px ${TEXT_DRAWING_FONT_STACK}`;
    const padX = 12;
    const padY = 9;
    const glyphWidth = 26;
    const titleLineHeight = Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
    const subtitleLineHeight = Math.round(subtitleSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
    const textWidth = Math.min(
      260,
      Math.max(measureTextDrawingWidth(title, titleFont), measureTextDrawingWidth(subtitle, subtitleFont), 64)
    );
    const card: TextDrawingRect = {
      x: p0.x,
      y: p0.y,
      w: glyphWidth + textWidth + padX * 2,
      h: titleLineHeight + (subtitle ? subtitleLineHeight : 0) + padY * 2,
    };
    model.boxes.push({ ...card, r: 8, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
    model.texts.push({
      lines: [isIdea ? '💡' : 'X'],
      x: card.x + padX,
      y: card.y + padY + (subtitle ? subtitleLineHeight / 2 : 0),
      lineHeight: titleLineHeight,
      font: `700 ${drawing.textSize + 2}px ${TEXT_DRAWING_FONT_STACK}`,
      color: '#0f1419',
      align: 'left',
      placeholder: false,
    });
    const titleIndex = model.texts.length;
    model.texts.push({
      lines: [title],
      x: card.x + padX + glyphWidth,
      y: card.y + padY,
      lineHeight: titleLineHeight,
      font: titleFont,
      color: isIdea && !hasText ? options.mutedTextColor : TEXT_DRAWING_CARD_TEXT,
      align: 'left',
      placeholder: isIdea && !hasText,
    });
    if (subtitle) {
      model.texts.push({
        lines: [subtitle],
        x: card.x + padX + glyphWidth,
        y: card.y + padY + titleLineHeight,
        lineHeight: subtitleLineHeight,
        font: subtitleFont,
        color: options.mutedTextColor,
        align: 'left',
        placeholder: false,
      });
    }
    model.hitRects.push(card);
    model.selectionRect = card;
    if (isIdea) {
      model.editorRect = {
        x: card.x + padX + glyphWidth,
        y: card.y + padY,
        w: Math.max(textWidth, 110),
        h: titleLineHeight,
      };
      model.editorTextIndex = titleIndex;
    }
    return model;
  }

  return model;
};

const formatCompact = (value: number) => {
  if (!Number.isFinite(value)) return '-';

  return Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(value);
};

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

  const valueText = formatFibLevelValue(value);
  return price !== null && drawing.fibShowPriceLabels ? `${valueText}(${formatPrice(price)})` : valueText;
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
  const pushHorizontalLevelLabel = (text: string | null, xLeft: number, y: number, color: string) => {
    if (!text) return;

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
    xRightRaw: number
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
      pushHorizontalLevelLabel(buildFibLevelLabelText(drawing, line.level.value, line.price), xLeft, line.y, line.level.color);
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
    const third = points[2];
    const thirdPrice = anchors[2]?.price ?? 0;
    if (!third) return model;

    const moveStart = drawing.fibReverse ? second : first;
    const moveEnd = drawing.fibReverse ? first : second;
    const moveStartPrice = drawing.fibReverse ? secondPrice : firstPrice;
    const moveEndPrice = drawing.fibReverse ? firstPrice : secondPrice;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    model.connectors.push({ start: second, end: third, color: drawing.color, dashed: true, muted: true });
    pushHorizontalLevels(
      third,
      thirdPrice,
      moveEnd.y - moveStart.y,
      moveEndPrice - moveStartPrice,
      third.x,
      third.x + (second.x - first.x)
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

const parseCandles = (payload: unknown): Candle[] => {
  if (!Array.isArray(payload)) {
    throw new Error('The market data response was not a candle list.');
  }

  return payload.map((raw) => {
    if (!Array.isArray(raw) || raw.length < 6) {
      throw new Error('The market data response contained a malformed candle.');
    }

    const candle = raw as BinanceKline;
    const parsed = {
      time: Number(candle[0]),
      open: Number(candle[1]),
      high: Number(candle[2]),
      low: Number(candle[3]),
      close: Number(candle[4]),
      volume: Number(candle[5]),
    };

    if (Object.values(parsed).some((value) => !Number.isFinite(value))) {
      throw new Error('The market data response contained non-numeric values.');
    }

    // Kline field 9 = taker buy base asset volume (real aggressor buys).
    const takerBuyVolume = Number(candle[9]);
    if (Number.isFinite(takerBuyVolume) && takerBuyVolume >= 0) {
      return { ...parsed, takerBuyVolume } satisfies Candle;
    }

    return parsed;
  });
};

interface MarketCandleRequest {
  limit: number;
  endTime?: number;
  signal?: AbortSignal;
}

const fetchSingleSymbolCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest
): Promise<Candle[]> => {
  const marketDataEndpoint = VENUE_KLINES_ENDPOINT[getSymbolVenue(symbol)];
  if (!marketDataEndpoint) {
    throw new Error('Expression legs must resolve to real market symbols.');
  }

  const params = new URLSearchParams({
    symbol: stripExchangePrefix(symbol),
    interval: timeframe,
    limit: String(request.limit),
  });
  if (request.endTime !== undefined) {
    params.set('endTime', String(request.endTime));
  }

  const separator = marketDataEndpoint.includes('?') ? '&' : '?';
  const response = await fetch(`${marketDataEndpoint}${separator}${params.toString()}`, {
    signal: request.signal,
  });
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload?.error || `Market data request failed with ${response.status}.`);
  }

  return parseCandles(payload);
};

const fetchMarketCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest
): Promise<Candle[]> => {
  const expression = parseSymbolExpression(symbol);
  if (!expression) {
    return fetchSingleSymbolCandles(symbol, timeframe, request);
  }

  const [leftCandles, rightCandles] = await Promise.all([
    fetchSingleSymbolCandles(expression.left.symbol, timeframe, request),
    fetchSingleSymbolCandles(expression.right.symbol, timeframe, request),
  ]);
  const hasYahooFinanceLeg =
    isYahooFinanceVenue(getSymbolVenue(expression.left.symbol)) ||
    isYahooFinanceVenue(getSymbolVenue(expression.right.symbol));
  const ratioCandles = buildRatioCandles(leftCandles, rightCandles, {
    matchBy: hasYahooFinanceLeg ? 'utc-date' : 'time',
  });
  if (ratioCandles.length === 0) {
    throw new Error('No overlapping candles were available for this ratio expression.');
  }

  return ratioCandles;
};

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBybitSymbol = (symbol: string) => getSymbolVenue(symbol) === 'bybit-spot';

const stripExchangePrefix = (symbol: string) =>
  symbol.slice((VENUE_PREFIXES[getSymbolVenue(symbol)] ?? '').length);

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
  iconsByBase.get(ticker.base) ?? getSymbolIconUrl(ticker.base);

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
      tags: ['index', 'indices', 'yahoo-finance'],
      categories: ['indices'],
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
    iconUrl: getSymbolIconUrl(base),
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
      iconUrl: getSymbolIconUrl(ticker.base),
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
      iconUrl: getSymbolIconUrl(ticker.base),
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

const getSymbolMarketDescription = (symbol: string) =>
  getSymbolVenue(symbol) === 'indices'
    ? 'Indices · Yahoo Finance'
    : ASSET_DETAIL_STANDARDS[getSymbolAssetType(symbol)].marketDescription;

const getAssetStatusLabel = (assetType: AssetType) => {
  if (assetType === 'crypto') return '24/7 market';
  if (assetType === 'futures') return 'Contract trading';
  return 'Market open';
};

const getBaseVolumeLabel = (symbol: string, option: SymbolSearchOption) =>
  getSymbolVenue(symbol) === 'expression'
    ? 'Expression volume'
    : getSymbolVenue(symbol) === 'stocks'
      ? 'Volume (shares)'
      : getSymbolVenue(symbol) === 'indices'
        ? 'Volume'
      : `Volume (${option.base})`;

const getSymbolSearchOption = (
  symbol: string,
  options: readonly SymbolSearchOption[] = SYMBOL_SEARCH_OPTIONS
) => options.find((option) => option.symbol === symbol) ?? createFallbackSymbolSearchOption(symbol);

const SymbolLogo = ({ option, className }: { option: SymbolSearchOption; className: string }) => {
  const fallbackIconUrl = parseSymbolExpression(option.symbol) ? undefined : getSymbolIconUrl(option.base);
  const iconUrl = option.iconUrl ?? fallbackIconUrl;
  const fallbackSrc = option.iconUrl && fallbackIconUrl !== option.iconUrl ? fallbackIconUrl : undefined;

  return (
    <span className={className} style={{ '--symbol-color': option.color } as CSSProperties} aria-hidden="true">
      <span className="symbol-logo-fallback">{option.base.slice(0, 1) || option.symbol.slice(0, 1)}</span>
      {iconUrl && (
        <img
          key={iconUrl}
          src={iconUrl}
          alt=""
          data-fallback-src={fallbackSrc}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={(event) => {
            const image = event.currentTarget;
            const nextSrc = image.dataset.fallbackSrc;

            if (nextSrc) {
              image.removeAttribute('data-fallback-src');
              image.src = nextSrc;
              return;
            }

            image.style.display = 'none';
          }}
        />
      )}
    </span>
  );
};

const getSymbolSearchScore = (
  option: SymbolSearchOption,
  category: SymbolSearchCategory,
  query: string
) => {
  const matchesCategory = category === 'all' || option.categories.includes(category);
  const normalizedQuery = query.trim().toLowerCase();

  if (!matchesCategory) return null;
  if (normalizedQuery.length === 0) return 0;

  const publicSymbol = stripExchangePrefix(option.symbol).toLowerCase();
  const base = option.base.toLowerCase();
  const name = option.name.toLowerCase();
  const nameWords = name.split(/[^a-z0-9]+/).filter(Boolean);
  const stockPriority = option.categories.includes('stocks') ? 0 : 2;

  if (publicSymbol === normalizedQuery || base === normalizedQuery || name === normalizedQuery) return 0;
  if (name.startsWith(normalizedQuery)) return 5 + stockPriority;
  if (nameWords.some((word) => word.startsWith(normalizedQuery))) return 10 + stockPriority;
  if (publicSymbol.startsWith(normalizedQuery) || base.startsWith(normalizedQuery)) return 20;
  if (name.includes(normalizedQuery)) return 30 + stockPriority;
  if (publicSymbol.includes(normalizedQuery) || base.includes(normalizedQuery)) return 40;

  const metadata = [option.quote, option.exchange, ...option.tags].map((value) => value.toLowerCase());
  return metadata.some((value) => value.includes(normalizedQuery)) ? 50 : null;
};

const calculateNiceInterval = (range: number, targetTickCount = 8) => {
  if (!Number.isFinite(range) || range <= 0) return 1;

  const roughStep = range / Math.max(1, targetTickCount);
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  const candidates = [1, 2, 2.5, 5, 10];
  const closest = candidates.reduce((best, candidate) => {
    return Math.abs(candidate - normalized) < Math.abs(best - normalized) ? candidate : best;
  }, candidates[0]);

  return closest * magnitude;
};

const getRightOffsetBars = (chartWidth: number) =>
  Math.round(clamp(chartWidth / 140, 5, 12));

const getDefaultCandlesPerView = (candleCount: number, futureBars: number) =>
  Math.min(MAX_VISIBLE_BARS, candleCount + futureBars);

const normalizeViewRange = (
  startIndex: number,
  candlesPerView: number,
  candleCount: number,
  futureBars = MAX_FUTURE_BARS
): ViewRange => {
  const maxVisibleBars = Math.max(MIN_VISIBLE_BARS, Math.min(MAX_VISIBLE_BARS, candleCount + futureBars));
  const visibleBars = Math.round(clamp(candlesPerView, MIN_VISIBLE_BARS, maxVisibleBars));
  const maxStartIndex = Math.max(0, candleCount + futureBars - visibleBars);
  const nextStartIndex = clamp(startIndex, 0, maxStartIndex);

  return {
    startIndex: nextStartIndex,
    endIndex: nextStartIndex + visibleBars,
    candlesPerView: visibleBars,
  };
};

const getTimeAtVirtualIndex = (index: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0) return 0;

  if (index < 0) {
    return candles[0].time + index * intervalMs;
  }

  const wholeIndex = Math.floor(index);
  const fraction = index - wholeIndex;

  if (wholeIndex < candles.length) {
    const currentTime = candles[wholeIndex].time;
    const nextTime = candles[wholeIndex + 1]?.time ?? currentTime + intervalMs;

    return currentTime + (nextTime - currentTime) * fraction;
  }

  return candles[candles.length - 1].time + (index - candles.length + 1) * intervalMs;
};
const getLogicalIndexAtTime = (timestamp: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0 || !Number.isFinite(timestamp)) return 0;

  const firstCandle = candles[0]!;
  const lastIndex = candles.length - 1;
  const lastCandle = candles[lastIndex]!;

  if (timestamp <= firstCandle.time) {
    return (timestamp - firstCandle.time) / Math.max(1, intervalMs);
  }

  if (timestamp >= lastCandle.time) {
    return lastIndex + (timestamp - lastCandle.time) / Math.max(1, intervalMs);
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

const createPriceTicks = (minPrice: number, maxPrice: number, chartHeight: number) => {
  const range = maxPrice - minPrice || 1;
  const targetTickCount = Math.max(3, Math.round(chartHeight / 60));
  const step = calculateNiceInterval(range, targetTickCount);
  const ticks: number[] = [];
  const startPrice = Math.floor(minPrice / step) * step;

  for (let price = startPrice; price <= maxPrice + step; price += step) {
    if (price >= minPrice - step * 0.1 && price <= maxPrice + step * 0.1) {
      ticks.push(price);
    }
  }

  return { step, ticks };
};

const formatCountdown = (timeframe: string, candleOpenTime: number) => {
  const remainingMs = candleOpenTime + timeframeToMilliseconds(timeframe) - Date.now();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '';

  const totalSeconds = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};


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

const DEFAULT_ACTIVE_INDICATORS: ActiveIndicator[] = [
  createActiveIndicator('volume', 'default'),
  {
    ...createActiveIndicator('sma', 'default'),
    settings: { period: 20, source: 'close', color: '#f5c84b' },
  },
];
const createDefaultActiveIndicators = () =>
  DEFAULT_ACTIVE_INDICATORS.map((indicator) => ({
    ...indicator,
    settings: { ...indicator.settings },
  }));
const isIndicatorAssignedToPane = (indicator: ActiveIndicator, paneIndex: number) =>
  typeof indicator.paneIndex !== 'number' || indicator.paneIndex === paneIndex;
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


const getIndicatorLegendName = (indicator: ActiveIndicator, symbol: string) => {
  const definition = getIndicatorDefinition(indicator.definitionId);

  if (definition.formula === 'volume') return `Vol · ${formatSymbol(symbol).split('/')[0]}`;
  if (definition.formula === 'vwap') return 'VWAP Session';

  const suffix = getIndicatorLegendSuffix(definition, indicator.settings);
  return suffix ? `${definition.shortName} ${suffix}` : definition.shortName;
};

const formatIndicatorNumber = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  if (Math.abs(value) >= 1000) return formatCompact(value);
  return value.toFixed(Math.abs(value) < 10 ? 2 : 2);
};

type IndicatorComputedLine = IndicatorComputedSeries['lines'][number];

const lastDrawableIndex = (computed: IndicatorComputedSeries, candleCount: number, viewEndIndex: number) => {
  const longestLine = computed.lines.reduce((max, line) => Math.max(max, line.values.length), candleCount);
  return Math.min(longestLine - 1, Math.ceil(viewEndIndex) - 1);
};

const drawIndicatorSeriesLine = (
  ctx: CanvasRenderingContext2D,
  line: IndicatorComputedLine,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number,
  defaultLineWidth: number
) => {
  const style = line.style ?? 'line';
  const lineWidth = line.lineWidth ?? defaultLineWidth;
  const firstIndex = Math.max(0, startIndex);
  const maxIndex = Math.min(endIndex, line.values.length - 1);

  if (style === 'dots' || style === 'cross') {
    for (let index = firstIndex; index <= maxIndex; index += 1) {
      const value = line.values[index];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;

      const x = xForIndex(index);
      const y = valueToY(value);
      if (!Number.isFinite(y)) continue;
      const pointColor = line.colors?.[index] ?? line.color;

      if (style === 'dots') {
        ctx.fillStyle = pointColor;
        ctx.beginPath();
        ctx.arc(x, y, 1.7, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = pointColor;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x - 3, y);
        ctx.lineTo(x + 3, y);
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x, y + 3);
        ctx.stroke();
      }
    }
    return;
  }

  let pathColor: string | null = null;
  let pathPoints: Array<{ x: number; y: number }> = [];

  const flushPath = () => {
    if (pathColor !== null && pathPoints.length > 1) {
      ctx.strokeStyle = pathColor;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      pathPoints.forEach((point, pointIndex) => {
        if (pointIndex === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
    }
    pathColor = null;
    pathPoints = [];
  };

  for (let index = firstIndex; index <= maxIndex; index += 1) {
    const value = line.values[index];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      if (!line.connectNulls) flushPath();
      continue;
    }

    const x = xForIndex(index);
    const y = valueToY(value);
    if (!Number.isFinite(y)) {
      flushPath();
      continue;
    }
    const pointColor = line.colors?.[index] ?? line.color;

    if (pathColor !== null && pointColor !== pathColor) {
      flushPath();
    }

    if (pathColor === null) {
      pathColor = pointColor;
      pathPoints.push({ x, y });
      continue;
    }

    if (style === 'step') {
      const previous = pathPoints[pathPoints.length - 1];
      if (previous && previous.y !== y) {
        pathPoints.push({ x, y: previous.y });
      }
    }
    pathPoints.push({ x, y });
  }

  flushPath();
};

const drawIndicatorFills = (
  ctx: CanvasRenderingContext2D,
  computed: IndicatorComputedSeries,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number
) => {
  computed.fills?.forEach((fill) => {
    const upperLine = computed.lines[fill.upper];
    const lowerLine = computed.lines[fill.lower];
    if (!upperLine || !lowerLine) return;

    const firstIndex = Math.max(0, startIndex);
    const maxIndex = Math.min(endIndex, upperLine.values.length - 1, lowerLine.values.length - 1);
    let runColor: string | null = null;
    let topPoints: Array<{ x: number; y: number }> = [];
    let bottomPoints: Array<{ x: number; y: number }> = [];

    const flushRun = () => {
      if (runColor !== null && topPoints.length > 1) {
        ctx.fillStyle = runColor;
        ctx.beginPath();
        topPoints.forEach((point, pointIndex) => {
          if (pointIndex === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        for (let pointIndex = bottomPoints.length - 1; pointIndex >= 0; pointIndex -= 1) {
          ctx.lineTo(bottomPoints[pointIndex].x, bottomPoints[pointIndex].y);
        }
        ctx.closePath();
        ctx.fill();
      }
      runColor = null;
      topPoints = [];
      bottomPoints = [];
    };

    for (let index = firstIndex; index <= maxIndex; index += 1) {
      const upperValue = upperLine.values[index];
      const lowerValue = lowerLine.values[index];
      if (
        upperValue === null ||
        upperValue === undefined ||
        lowerValue === null ||
        lowerValue === undefined ||
        !Number.isFinite(upperValue) ||
        !Number.isFinite(lowerValue)
      ) {
        flushRun();
        continue;
      }

      const color = fill.color ?? (upperValue >= lowerValue ? fill.upColor : fill.downColor);
      if (!color) {
        flushRun();
        continue;
      }

      const upperY = valueToY(upperValue);
      const lowerY = valueToY(lowerValue);
      if (!Number.isFinite(upperY) || !Number.isFinite(lowerY)) {
        flushRun();
        continue;
      }

      const top = { x: xForIndex(index), y: upperY };
      const bottom = { x: xForIndex(index), y: lowerY };

      if (runColor !== null && color !== runColor) {
        topPoints.push(top);
        bottomPoints.push(bottom);
        flushRun();
      }

      if (runColor === null) runColor = color;
      topPoints.push(top);
      bottomPoints.push(bottom);
    }

    flushRun();
  });
};

const drawIndicatorMarkers = (
  ctx: CanvasRenderingContext2D,
  computed: IndicatorComputedSeries,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  priceToY: (price: number) => number,
  fontSize: number
) => {
  computed.markers?.forEach((marker) => {
    if (marker.index < startIndex || marker.index > endIndex) return;

    const x = xForIndex(marker.index);
    const baseY = priceToY(marker.price);
    if (!Number.isFinite(baseY)) return;
    ctx.fillStyle = marker.color;

    if (marker.shape === 'triangleUp' || marker.shape === 'triangleDown') {
      const y = marker.position === 'above' ? baseY - 9 : baseY + 9;
      ctx.beginPath();
      if (marker.shape === 'triangleUp') {
        ctx.moveTo(x, y - 3.5);
        ctx.lineTo(x - 4, y + 3.5);
        ctx.lineTo(x + 4, y + 3.5);
      } else {
        ctx.moveTo(x, y + 3.5);
        ctx.lineTo(x - 4, y - 3.5);
        ctx.lineTo(x + 4, y - 3.5);
      }
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (marker.shape === 'cross') {
      ctx.strokeStyle = marker.color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x - 4, baseY);
      ctx.lineTo(x + 4, baseY);
      ctx.moveTo(x, baseY - 4);
      ctx.lineTo(x, baseY + 4);
      ctx.stroke();
      return;
    }

    const text = marker.text ?? formatPrice(marker.price);
    ctx.font = getCanvasFont(Math.max(11, fontSize - 3));
    ctx.textAlign = 'center';
    ctx.fillText(text, x, marker.position === 'above' ? baseY - 7 : baseY + 15);
  });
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
    computed?.lines.map((line) => ({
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
// All icons below are TradingView's exact SVG paths captured from the live widget bar.
type WidgetbarPageId = 'watchlist' | 'alerts' | 'objectTree';
type WidgetbarAlertsTab = 'alerts' | 'log';
type WidgetbarObjectTreeTab = 'tree' | 'data';

interface WatchlistQuote {
  last: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  quoteVolume: number;
}

// Multiple named watchlists, each grouped into collapsible sections (TV's
// "Watchlist ⌄" menu: Create new list / Make a copy / Add section / etc).
interface WatchlistSection {
  id: string;
  name: string;
  collapsed: boolean;
  symbols: string[];
}

interface WatchlistList {
  id: string;
  name: string;
  shared: boolean;
  createdAt: number;
  updatedAt: number;
  sections: WatchlistSection[];
}

const WIDGETBAR_QUOTE_POLL_MS = 5000;
const WATCHLIST_DEFAULT_SYMBOLS = SYMBOL_SEARCH_OPTIONS.map((option) => option.symbol);
const WATCHLIST_LISTS_STORAGE_KEY = 'procharting:watchlist-lists:v1';
const ACTIVE_WATCHLIST_STORAGE_KEY = 'procharting:watchlist-active:v1';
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

// "Settings" (⋯) dropdown on the Watchlist widget — table view toggle, per-column
// visibility, and symbol/name + logo display, mirroring TV's watchlist settings menu.
interface WatchlistColumnSettings {
  last: boolean;
  change: boolean;
  changePercent: boolean;
  volume: boolean;
}

interface WatchlistDisplaySettings {
  tableView: boolean;
  columns: WatchlistColumnSettings;
  showLogo: boolean;
  symbolDisplay: 'symbol' | 'name';
}

const DEFAULT_WATCHLIST_DISPLAY_SETTINGS: WatchlistDisplaySettings = {
  tableView: true,
  columns: { last: true, change: true, changePercent: true, volume: false },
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
      volume:
        typeof rawColumns.volume === 'boolean' ? rawColumns.volume : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.columns.volume,
    },
    showLogo: typeof candidate.showLogo === 'boolean' ? candidate.showLogo : DEFAULT_WATCHLIST_DISPLAY_SETTINGS.showLogo,
    symbolDisplay: candidate.symbolDisplay === 'name' ? 'name' : 'symbol',
  };
};

type WatchlistSortColumn = 'symbol' | 'last' | 'change' | 'changePercent' | 'volume';
const WB_NARROW_SPACE = ' ';
const WB_MINUS = '−';

const formatWbPrice = (value: number) => {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const decimals = abs >= 1 ? 2 : abs >= 0.01 ? 4 : abs > 0 ? 6 : 2;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
};

const wbPriceDecimals = (value: number) => {
  const abs = Math.abs(value);
  return abs >= 1 ? 2 : abs >= 0.01 ? 4 : abs > 0 ? 6 : 2;
};

// Change cells use the precision of the symbol's last price (TV keeps them aligned).
const formatWbChange = (change: number, referencePrice: number, plus = false) => {
  if (!Number.isFinite(change)) return '—';
  const decimals = wbPriceDecimals(referencePrice);
  const text = Math.abs(change).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return change < 0 ? `${WB_MINUS}${text}` : `${plus ? '+' : ''}${text}`;
};

// Percent cells are always two decimals on TV.
const formatWbPercent = (value: number, plus = false) => {
  if (!Number.isFinite(value)) return '—';
  const text = `${Math.abs(value).toFixed(2)}%`;
  return value < 0 ? `${WB_MINUS}${text}` : `${plus ? '+' : ''}${text}`;
};

// Compact volume like TV's data window: "88.33 M" with a narrow no-break space.
const formatWbCompact = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? WB_MINUS : '';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}${WB_NARROW_SPACE}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}${WB_NARROW_SPACE}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}${WB_NARROW_SPACE}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)}${WB_NARROW_SPACE}K`;
  return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};

const formatAssetDetailValue = (
  field: AssetDetailFieldDefinition,
  value: number | string | null | undefined,
  details: AssetDetails | null,
) => {
  if (value === null || value === undefined || value === '') return '—';
  if (field.format === 'text') return String(value);

  const numericValue = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numericValue)) return '—';

  if (field.format === 'compact') {
    const suffix = field.suffix === 'base' && details?.base ? ` ${details.base}` : '';
    return `${formatWbCompact(numericValue)}${suffix}`;
  }
  if (field.format === 'compactCurrency') {
    const suffix = details?.currency ? ` ${details.currency}` : '';
    return `${formatWbCompact(numericValue)}${suffix}`;
  }
  if (field.format === 'priceCurrency') {
    const suffix = details?.currency ? ` ${details.currency}` : '';
    return `${formatWbPrice(numericValue)}${suffix}`;
  }
  if (field.format === 'percent') {
    const decimals = Math.abs(numericValue) > 0 && Math.abs(numericValue) < 0.01 ? 4 : 2;
    const sign = numericValue < 0 ? WB_MINUS : '';
    return `${sign}${Math.abs(numericValue).toFixed(decimals)}%`;
  }
  if (field.format === 'ratio') {
    return numericValue.toFixed(4);
  }
  if (field.format === 'dateTime') {
    return new Date(numericValue).toLocaleString('en-US', {
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      month: 'short',
    });
  }

  return numericValue.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

const formatWbDate = (timestamp: number) => {
  const date = new Date(timestamp);
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'short' });
  const day = date.getDate();
  const month = date.toLocaleDateString('en-GB', { month: 'short' });
  const year = String(date.getFullYear()).slice(-2);
  return `${weekday} ${day} ${month} '${year}`;
};

const formatWbTime = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const WB_INTRADAY_TIMEFRAMES = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h']);

const WB_ICON_PATHS: Record<string, ReactNode> = {
  'rail-watchlist': (
    <>
      <path fill="currentColor" d="M28 16H16v1h12v-1ZM28 20H16v1h12v-1ZM16 24h12v1H16v-1Z" />
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="m22 30-10 4V12a1 1 0 0 1 1-1h18a1 1 0 0 1 1 1v22l-10-4Zm-9 2.52V12h18v20.52l-9-3.6-9 3.6Z"
      />
    </>
  ),
  'rail-alerts': (
    <>
      <path fill="currentColor" d="M35 14.66 29.16 9l-.7.72 5.84 5.66.7-.72ZM9 14.66 14.84 9l.7.72-5.84 5.66-.7-.72ZM22 16v7h-5v1h6v-8h-1Z" />
      <path fill="currentColor" fillRule="evenodd" d="M22 33a11 11 0 1 0 0-22 11 11 0 0 0 0 22Zm0-1a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z" />
    </>
  ),
  'rail-object-tree': (
    <path
      fill="currentColor"
      d="M21.34 12.13a1 1 0 0 1 .98 0l10.41 5.93a1 1 0 0 1 0 1.73l-10.4 5.93a1 1 0 0 1-.99 0L10.78 19.8a1 1 0 0 1 0-1.75l10.56-5.92Zm.49.87-10.56 5.93 10.56 5.93 10.4-5.93L21.84 13ZM33.5 24.86l-11.66 6.8L10 25l.5-.87 11.33 6.38L32.99 24l.5.87Z"
    />
  ),
  'rail-screener': (
    <path
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      d="M22 8a14 14 0 1 0 0 28 14 14 0 0 0 0-28ZM9 22a13 13 0 0 1 22.03-9.35L27.5 16.2a8 8 0 1 0 .68.73l3.55-3.55A13 13 0 1 1 9 22Zm17.79-5.1a7 7 0 1 0 .68.74l-3.62 3.6A2 2 0 0 1 22 24a2 2 0 1 1 1.25-3.56l3.54-3.54Z"
    />
  ),
  'rail-pine': (
    <>
      <path
        fill="currentColor"
        d="M22.38 10.18a.5.5 0 0 0-.78.02l-9.5 12.5a.5.5 0 0 0 .57.77l6.85-2.4 5.72 4.81c.17.14.4.16.59.04l5.93-3.75a.5.5 0 0 0 .12-.74zm-8.47 11.8L22 11.3l8.73 10.33-5.14 3.25-5.65-4.76a.5.5 0 0 0-.5-.1z"
      />
      <path fill="currentColor" d="M13.64 26 9.1 32.2a.5.5 0 0 0 .4.8h25a.5.5 0 0 0 .4-.8L30.36 26l-.8.59 3.95 5.4H10.5l3.96-5.4z" />
    </>
  ),
  'rail-calendar': (
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M15 11h2v4h-2v-4Zm-1 0a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1h8v-1a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1h1a3 3 0 0 1 3 3v16a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3V15a3 3 0 0 1 3-3h1v-1Zm4 2h8v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2h1a2 2 0 0 1 2 2v4H11v-4c0-1.1.9-2 2-2h1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2Zm-7 7v11c0 1.1.9 2 2 2h18a2 2 0 0 0 2-2V20H11Zm18-9h-2v4h2v-4Z"
    />
  ),
  'rail-community': (
    <>
      <path
        fill="currentColor"
        d="M12 10c-.335 0-.669.008-1 .023v1.002c.331-.017.665-.025 1-.025 11.046 0 20 8.954 20 20 0 .335-.008.669-.025 1h1.002c.015-.331.023-.665.023-1 0-11.598-9.402-21-21-21Z"
      />
      <path
        fill="currentColor"
        d="M27 31c0 .336-.011.67-.033 1h-1.002c.023-.33.035-.664.035-1 0-7.732-6.268-14-14-14-.336 0-.67.012-1 .035v-1.002c.33-.022.664-.033 1-.033 8.284 0 15 6.716 15 15Z"
      />
      <path fill="currentColor" d="M21 31c0 .338-.019.672-.055 1h-1.007A8 8 0 0 0 11 23.062v-1.007A9 9 0 0 1 21 31Z" />
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M15 30a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-1 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z" />
    </>
  ),
  'rail-notifications': (
    <path
      fill="currentColor"
      d="M22 8a3.99 3.99 0 0 1 3.941 3.303A10 10 0 0 1 32 20.496v6.554a2.501 2.501 0 0 1-.5 4.95h-5.626a4.002 4.002 0 0 1-7.748 0H12.5a2.5 2.5 0 0 1-.5-4.95v-6.554c0-4.123 2.496-7.664 6.059-9.193A3.99 3.99 0 0 1 22 8m-2.83 24a3.001 3.001 0 0 0 5.66 0zm-6.67-4a1.5 1.5 0 0 0 0 3h19a1.5 1.5 0 0 0 0-3zM22 8.987a3 3 0 0 0-2.956 2.486L18.95 12l-.498.222A9 9 0 0 0 13 20.496V27h18v-6.504a9 9 0 0 0-5.453-8.274L25.049 12l-.093-.527A3 3 0 0 0 22 8.987"
    />
  ),
  'rail-products': (
    <path
      fill="currentColor"
      d="M22 5a17 17 0 1 1 0 34 17 17 0 0 1 0-34m-8 22a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm-14-7a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm-14-7a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1zm7 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1z"
    />
  ),
  'rail-help': (
    <path
      fill="currentColor"
      d="M22 8c7.732 0 14 6.268 14 14s-6.268 14-14 14S8 29.732 8 22 14.268 8 22 8m0 1C14.82 9 9 14.82 9 22s5.82 13 13 13 13-5.82 13-13S29.18 9 22 9m.201 18.01A2.016 2.016 0 0 1 24 29l-.01.204A2.017 2.017 0 0 1 22 31l-.201-.01a2.02 2.02 0 0 1-1.788-1.785L20 29c0-1.104.917-2 2-2zM22 28c-.537 0-1 .455-1 1s.462 1 1 1 1-.455 1-1-.462-1-1-1m.31-15C24.9 13 27 15.1 27 17.69a4.31 4.31 0 0 1-2.195 3.754l-.872.492a2.81 2.81 0 0 0-1.433 2.45V25h-1v-.614c0-1.377.743-2.647 1.942-3.322l.872-.49A3.31 3.31 0 0 0 26 17.688 3.69 3.69 0 0 0 22.31 14H22a4 4 0 0 0-4 4h-1a5 5 0 0 1 5-5z"
    />
  ),
  'wl-add': <path fill="currentColor" d="M7 13h7V6h1v7h7v1h-7v7h-1v-7H7v-1z" />,
  'wl-advanced': (
    <path
      fill="currentColor"
      d="M22.2 5.01A2 2 0 0 1 24 7v14a2 2 0 0 1-1.8 1.99L22 23h-9V10H6v4H5V7c0-1.1.9-2 2-2h15zM11 21h-1v-3.3L5.7 22l-.7-.73L9.3 17H6v-1h5zm3 1h4v-6h-4zm5 0h3a1 1 0 0 0 1-1v-5h-4zm-5-7h4v-5h-4zm5 0h4v-5h-4zM7 6a1 1 0 0 0-1 1v2h7V6zm7 3h9V7a1 1 0 0 0-1-1h-8z"
    />
  ),
  'wl-dots': (
    <path
      fill="currentColor"
      d="M7.5 13a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM5 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0zm9.5-1.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0zm9.5-1.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM19 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0z"
    />
  ),
  'al-plus': <path fill="currentColor" d="M13.9 14.1V22h1.2v-7.9H23v-1.2h-7.9V5h-1.2v7.9H6v1.2h7.9Z" />,
  'al-clear': (
    <>
      <path
        stroke="currentColor"
        fill="none"
        d="M5.5 16.5c1 3 7 7 11 7 2-4 2-8.5 2-8.5s-1-3.5-2-4-4.5.5-4.5.5-3 3.5-6.5 5z"
      />
      <path
        stroke="currentColor"
        fill="none"
        d="M15.5 11l3-6s.5-1 1.5-.5.5 1.5.5 1.5l-3 6M12 11.5l6.5 3.5M7.5 19c2-.5 4-2.5 4-2.5m0 5.5c2-1 3-3.5 3-3.5"
      />
    </>
  ),
  'al-search': <path stroke="currentColor" fill="none" d="M17.4 17.5a7 7 0 1 0-4.9 2c1.9 0 3.64-.76 4.9-2zm0 0l5.1 5" />,
  'al-sort': (
    <path
      stroke="currentColor"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M19.5 18.5h-3M21.5 13.5h-5M23.5 8.5h-7M8.5 7v13.5M4.5 16.5l4 4 4-4"
    />
  ),
  'ot-group': (
    <path
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      d="M5.5 6C4.67 6 4 6.67 4 7.5V20.5c0 .83.67 1.5 1.5 1.5H16v-1H5.5a.5.5 0 0 1-.5-.5V12h16v1h1V9.5c0-.83-.67-1.5-1.5-1.5h-8.8L9.86 6.15 9.71 6H5.5zM21 11H5V7.5c0-.28.22-.5.5-.5h3.8l1.85 1.85.14.15h9.21c.28 0 .5.22.5.5V11zm1 11v-3h3v-1h-3v-3h-1v3h-3v1h3v3h1z"
    />
  ),
  'ot-clone': (
    <path
      stroke="currentColor"
      fill="none"
      d="M8 9.5H6.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V20m-8-1.5h11a1 1 0 0 0 1-1v-11a1 1 0 0 0-1-1h-11a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1z"
    />
  ),
  'ot-move': (
    <path
      stroke="currentColor"
      fill="none"
      d="M21.106 12.5H6.894a.5.5 0 0 1-.318-.886L14 5.5l7.424 6.114a.5.5 0 0 1-.318.886zM21.106 16.5H6.894a.5.5 0 0 0-.318.886L14 23.5l7.424-6.114a.5.5 0 0 0-.318-.886z"
    />
  ),
  'ot-manage': (
    <>
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M4 6.5C4 5.67 4.67 5 5.5 5h4.2l.15.15L11.71 7h8.79c.83 0 1.5.67 1.5 1.5V11H5V20.5c0 .28.22.5.5.5H9v1H5.5A1.5 1.5 0 0 1 4 20.5V6.5zM5 10h16V8.5a.5.5 0 0 0-.5-.5h-9.2l-.15-.15L9.29 6H5.5a.5.5 0 0 0-.5.5V10z"
      />
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M14.85 16.85l3.5-3.5-.7-.7-3.5 3.5a1.5 1.5 0 1 0 0 2.7l1.64 1.65-1.64 1.65a1.5 1.5 0 1 0 .7.7l1.65-1.64 1.65 1.64a1.5 1.5 0 1 0 2.7 0l3.5-3.5-.7-.7-3.5 3.5a1.5 1.5 0 0 0-1.3 0l-1.64-1.65 4.14-4.15-.7-.7-4.15 4.14-1.65-1.64a1.5 1.5 0 0 0 0-1.3zm-.85.65a.5.5 0 1 1-1 0 .5.5 0 0 1 1 0zm6 6a.5.5 0 1 1-1 0 .5.5 0 0 1 1 0zm-6.5.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z"
      />
    </>
  ),
  'ot-series': (
    <>
      <path fill="currentColor" d="M17 11v6h3v-6h-3zm-.5-1h4a.5.5 0 0 1 .5.5v7a.5.5 0 0 1-.5.5h-4a.5.5 0 0 1-.5-.5v-7a.5.5 0 0 1 .5-.5z" />
      <path fill="currentColor" d="M18 7h1v3.5h-1zm0 10.5h1V21h-1z" />
      <path fill="currentColor" d="M9 8v12h3V8H9zm-.5-1h4a.5.5 0 0 1 .5.5v13a.5.5 0 0 1-.5.5h-4a.5.5 0 0 1-.5-.5v-13a.5.5 0 0 1 .5-.5z" />
      <path fill="currentColor" d="M10 4h1v3.5h-1zm0 16.5h1V24h-1z" />
    </>
  ),
  'ot-wave': (
    <path
      stroke="currentColor"
      fill="none"
      d="M5.5 16.5l4.586-4.586a2 2 0 0 1 2.828 0l3.172 3.172a2 2 0 0 0 2.828 0L23.5 10.5"
    />
  ),
  'ot-eye': (
    <path
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      d="M2.448 10.124a10.82 10.82 0 0 1-.336-.609L2.105 9.5l.007-.015a12.159 12.159 0 0 1 1.686-2.466C5.002 5.665 6.752 4.373 9.05 4.373c2.297 0 4.047 1.292 5.25 2.646a12.166 12.166 0 0 1 1.687 2.466l.007.015-.007.015a12.163 12.163 0 0 1-1.686 2.466c-1.204 1.354-2.954 2.646-5.251 2.646-2.298 0-4.048-1.292-5.252-2.646a12.16 12.16 0 0 1-1.35-1.857zm14.558-.827l-.456.203.456.203v.002l-.003.005-.006.015-.025.052a11.813 11.813 0 0 1-.461.857 13.163 13.163 0 0 1-1.463 2.011c-1.296 1.46-3.296 2.982-5.998 2.982-2.703 0-4.703-1.522-6-2.982a13.162 13.162 0 0 1-1.83-2.868l-.024-.052-.007-.015-.002-.005v-.002L1.643 9.5l-.456-.203v-.002l.003-.005.006-.015.025-.052a11.813 11.813 0 0 1 .461-.857 13.16 13.16 0 0 1 1.463-2.011c1.296-1.46 3.296-2.982 5.999-2.982 2.702 0 4.702 1.522 5.998 2.982a13.163 13.163 0 0 1 1.83 2.868l.024.052.007.015.002.005v.002zM9.05 11.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 1a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"
    />
  ),
  'ot-trash': (
    <path
      fill="currentColor"
      d="M12 4h3v1h-1.04l-.88 9.64a1.5 1.5 0 0 1-1.5 1.36H6.42a1.5 1.5 0 0 1-1.5-1.36L4.05 5H3V4h3v-.5C6 2.67 6.67 2 7.5 2h3c.83 0 1.5.67 1.5 1.5V4ZM7.5 3a.5.5 0 0 0-.5.5V4h4v-.5a.5.5 0 0 0-.5-.5h-3ZM5.05 5l.87 9.55a.5.5 0 0 0 .5.45h5.17a.5.5 0 0 0 .5-.45L12.94 5h-7.9Z"
    />
  ),
  'dt-grid': (
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M7 6h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM5 7c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7Zm12-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm-2 1c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V7Zm-4 9H7a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Zm-4-1a2 2 0 0 0-2 2v4c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H7Zm10 1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Zm-2 1c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-4Z"
    />
  ),
  'dt-edit': (
    <>
      <path
        fill="currentColor"
        d="M15 6H7.5C6.67 6 6 6.67 6 7.5v13c0 .83.67 1.5 1.5 1.5h13c.83 0 1.5-.67 1.5-1.5V16h1v4.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 5 20.5v-13A2.5 2.5 0 0 1 7.5 5H15v1Z"
      />
      <path
        fill="currentColor"
        d="M22.41 5.7a2 2 0 0 0-2.82 0L11 14.3V18h3.7l8.6-8.59a2 2 0 0 0 0-2.82l-.89-.88Zm-2.12.71a1 1 0 0 1 1.42 0l.88.88a1 1 0 0 1 0 1.42l-.59.58L19.7 7l.6-.59Zm1 3.59-7 7H12v-2.3l7-7 2.3 2.3Z"
      />
    </>
  ),
  'wb-collapse': <path fill="currentColor" d="m3.17 0 3.21 4-3.2 4L2 7.06 4.46 4 2 .94z" />,
  // "Watchlist ⌄" dropdown menu icons (verbatim TradingView SVG paths).
  'wl-menu-alert': (
    <>
      <path
        fill="currentColor"
        d="m19.54 4.5 3.96 4.32-.74.68-3.96-4.32.74-.68ZM7.46 4.5 3.5 8.82l.74.68L8.2 5.18l-.74-.68ZM19.74 10.33A7.5 7.5 0 0 1 21 14.5v.5h1v-.5a8.5 8.5 0 1 0-8.5 8.5h.5v-1h-.5a7.5 7.5 0 1 1 6.24-11.67Z"
      />
      <path fill="currentColor" d="M13 9v5h-3v1h4V9h-1ZM19 20v-4h1v4h4v1h-4v4h-1v-4h-4v-1h4Z" />
    </>
  ),
  'wl-menu-rename': (
    <path
      fill="currentColor"
      d="M16.73 6.56a2.5 2.5 0 0 1 3.54 0l1.17 1.17a2.5 2.5 0 0 1 0 3.54l-.59.58-9 9-1 1-.14.15H6v-4.7l.15-.15 1-1 9-9 .58-.59Zm2.83.7a1.5 1.5 0 0 0-2.12 0l-.23.24 3.29 3.3.23-.24a1.5 1.5 0 0 0 0-2.12l-1.17-1.17Zm.23 4.24L16.5 8.2l-8.3 8.3 3.3 3.3 8.3-8.3Zm-9 9L7.5 17.2l-.5.5V21h3.3l.5-.5Z"
    />
  ),
  'wl-menu-section': (
    <path
      fill="currentColor"
      d="M4 10h5V9H4v1zM11 10h6V9h-6v1zM24 10h-5V9h5v1zM6.5 14c-.83 0-1.5.67-1.5 1.5v3c0 .83.67 1.5 1.5 1.5h15c.83 0 1.5-.67 1.5-1.5v-3c0-.83-.67-1.5-1.5-1.5h-15zM6 15.5c0-.28.22-.5.5-.5h15c.28 0 .5.22.5.5v3a.5.5 0 0 1-.5.5h-15a.5.5 0 0 1-.5-.5v-3z"
    />
  ),
  'wl-menu-clear': (
    <>
      <path
        stroke="currentColor"
        fill="none"
        d="M5.5 16.5c1 3 7 7 11 7 2-4 2-8.5 2-8.5s-1-3.5-2-4-4.5.5-4.5.5-3 3.5-6.5 5z"
      />
      <path
        stroke="currentColor"
        fill="none"
        d="M15.5 11l3-6s.5-1 1.5-.5.5 1.5.5 1.5l-3 6M12 11.5l6.5 3.5M7.5 19c2-.5 4-2.5 4-2.5m0 5.5c2-1 3-3.5 3-3.5"
      />
    </>
  ),
  'wl-menu-create': (
    <path
      fill="currentColor"
      d="M23 13h-1V4H6v19.476L14 20l3.008 1.307-.42.907L14 21.09 5 25V3h18zm0 6h4v1h-4v4h-1v-4h-4v-1h4v-4h1zm-6-3H9v-1h8zm2-4H9v-1h10zm0-4.005H9v-1h10z"
    />
  ),
  'wl-menu-upload': (
    <path stroke="currentColor" fill="none" d="M6.5 16v4.5a1 1 0 001 1h14a1 1 0 001-1V16M14.5 18V5.5m-4 4l4-4l4 4" />
  ),
  'wl-menu-open': (
    <path
      stroke="currentColor"
      fill="none"
      d="M5.5 11.5v8a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1v-8m-17 0v-4a1 1 0 0 1 1-1h4l2 2h9a1 1 0 0 1 1 1v2m-17 0h17"
    />
  ),
  'wl-download': (
    <path stroke="currentColor" fill="none" d="M6.5 16v4.5a1 1 0 001 1h14a1 1 0 001-1V16M14.5 5.5V18m-4-4l4 4l4-4" />
  ),
};

const WbIcon = ({
  name,
  size = 28,
  viewBox,
  className,
}: {
  name: string;
  size?: number;
  viewBox?: string;
  className?: string;
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={viewBox ?? `0 0 ${size} ${size}`}
    width={size}
    height={size}
    className={className}
    aria-hidden="true"
  >
    {WB_ICON_PATHS[name]}
  </svg>
);

const WbCaretIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 8" width="16" height="8" aria-hidden="true">
    <path fill="currentColor" d="M0 1.475l7.396 6.04.596.485.593-.49L16 1.39 14.807 0 7.393 6.122 8.58 6.12 1.186.08z" />
  </svg>
);

// TV's "palm" empty-state illustration for the alerts log (120x120).
const WbLogEmptyIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M57.06 19.1C53.76 14.12 48.49 12 45 12h-2v8.85a14.02 14.02 0 0 0-8.83-.22 16.5 16.5 0 0 0-7.7 5.09l-1.67 2 2.36 1.1 10.38 4.82a20.06 20.06 0 0 0-7.03 5.03 16.18 16.18 0 0 0-4.16 13.04 19.17 19.17 0 0 0 1.88 6.22l1.19 2.12 1.84-1.5 10.7-8.68C35.7 69.32 35.03 88.94 35 105H22v4h80v-4H89.79l-2.1-7H94v-4H64.24l-5.45-10.9-3.58 1.8 6 12 .55 1.1h3.55l-2.1 7H50l-.05-6.25c-.13-15.82-.26-31.57 4.03-46.48l4.12 12.36.7 2.1 2.02-.9c2.77-1.25 4.8-2.9 6.16-4.89A11.83 11.83 0 0 0 69 54.57c.1-2.8-.65-5.62-1.75-8.18l.34.07 12 2.5 2.41.5V47c0-2.48-.55-6.18-2.4-9.42a12.66 12.66 0 0 0-10.45-6.57c-3.97-.31-7 .66-9.25 1.9.66-5.87-.59-10.43-2.84-13.82ZM44.57 42.57c.63-1.58 1.3-3.15 2.02-4.73l-3.77-1.75c-2.8.68-6.44 2-9.33 5.23a12.19 12.19 0 0 0-3.16 9.9c.1.95.3 1.8.51 2.5l13.73-11.15Zm16.57 18.53L56.1 45.96l.07-.17.01.01.52-1.34.1-.25 5.48 1.14c1.66 2.9 2.83 6.17 2.73 9.08a7.83 7.83 0 0 1-1.32 4.25 9.02 9.02 0 0 1-2.54 2.43ZM45.6 32.98a21 21 0 0 1-2.46-7.73 10.22 10.22 0 0 0-7.82-.8 12.23 12.23 0 0 0-3.82 1.97l14.1 6.56ZM39 105c.06-19.41 1.02-43.35 11.38-65.81l2.83 3.23c-7.6 18.14-7.43 37.72-7.26 56.42L46 105h-7Zm29.4-62.46-10.2-2.13c.2-.6.38-1.2.54-1.77 1.95-1.68 4.9-4.05 10.1-3.65a8.67 8.67 0 0 1 7.29 4.57c.9 1.57 1.4 3.34 1.66 4.94l-9.38-1.96ZM54.75 38.1l-3.53-4.03A17 17 0 0 1 47 22.86v-6.55c2.15.61 4.84 2.16 6.73 5 2.2 3.3 3.47 8.63 1 16.78ZM85.6 105l-2.1-7H69.5l-2.1 7H85.6Z"
    />
  </svg>
);

// TV's "create alerts" empty-state illustration (120x120), recolored via currentColor.
const WbAlertsEmptyIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">
    <path
      fill="currentColor"
      d="M37.34 17 16 36.02 18.66 39 40 20 37.34 17ZM25 64a35 35 0 1 1 70 0h4a39 39 0 1 0-39 39v-4a35 35 0 0 1-35-35ZM104 36.02 82.66 17 80 19.99 101.34 39l2.66-2.98Z"
    />
    <path fill="currentColor" d="M62 43v25H43v-4h15V43h4ZM84 107V91H68v-4h16V71h4v16h16v4H88v16h-4Z" />
  </svg>
);

const WB_RAIL_PAGES: Array<{ id: WidgetbarPageId; icon: string; label: string }> = [
  { id: 'watchlist', icon: 'rail-watchlist', label: 'Watchlist, details, and news' },
  { id: 'alerts', icon: 'rail-alerts', label: 'Alerts' },
  { id: 'objectTree', icon: 'rail-object-tree', label: 'Object tree and data window' },
];

const WB_RAIL_EXTRAS: Array<{ icon: string; label: string; href?: string }> = [
  { icon: 'rail-screener', label: 'Screeners', href: '/scanner' },
  { icon: 'rail-pine', label: 'Pine' },
  { icon: 'rail-calendar', label: 'Calendars' },
  { icon: 'rail-community', label: 'Community' },
  { icon: 'rail-notifications', label: 'Notifications' },
  { icon: 'rail-products', label: 'Products' },
];

const focusMenuItem = (menuKey: MenuKey, index: number) => {
  window.requestAnimationFrame(() => {
    const items = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`[data-menu-key="${menuKey}"]`)
    );
    items[index]?.focus();
  });
};

interface ToolbarDropdownProps<T extends string> {
  menuKey: MenuKey;
  label: string;
  options: Array<MenuOption<T>>;
  value: T;
  openMenu: MenuKey | null;
  setOpenMenu: (menu: MenuKey | null) => void;
  onChange: (value: T) => void;
  renderIcon?: (value: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

function ToolbarDropdown<T extends string>({
  menuKey,
  label,
  options,
  value,
  openMenu,
  setOpenMenu,
  onChange,
  renderIcon,
  align = 'left',
  className = '',
}: ToolbarDropdownProps<T>) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const isOpen = openMenu === menuKey;
  const menuId = `${menuKey}-menu`;
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selectedOption = options[selectedIndex] || options[0];

  const closeMenu = () => {
    setOpenMenu(null);
    triggerRef.current?.focus();
  };

  const selectOption = (nextValue: T) => {
    onChange(nextValue);
    closeMenu();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpenMenu(menuKey);
      focusMenuItem(menuKey, selectedIndex);
    }
  };

  const handleOptionKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    option: MenuOption<T>,
    index: number
  ) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(menuKey, (index + 1) % options.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(menuKey, (index - 1 + options.length) % options.length);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem(menuKey, 0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem(menuKey, options.length - 1);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectOption(option.value);
    }
  };

  return (
    <div className={`toolbar-dropdown align-${align} ${className}`} data-open={isOpen}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={menuId}
        onClick={() => setOpenMenu(isOpen ? null : menuKey)}
        onKeyDown={handleTriggerKeyDown}
      >
        {renderIcon?.(selectedOption.value)}
        <span className="trigger-label">{selectedOption.shortLabel || selectedOption.label}</span>
        <span className="trigger-caret" aria-hidden="true" />
      </button>

      {isOpen && (
        <div className="toolbar-menu" id={menuId} role="menu" aria-label={label}>
          {options.map((option, index) => (
            <Fragment key={option.value}>
              {option.group && option.group !== options[index - 1]?.group && (
                <div className="toolbar-menu-divider" role="separator" />
              )}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={option.value === value}
                className="toolbar-menu-item"
                data-active={option.value === value}
                data-menu-key={menuKey}
                data-menu-value={option.value}
                onClick={() => selectOption(option.value)}
                onKeyDown={(event) => handleOptionKeyDown(event, option, index)}
              >
                <span className="menu-check" aria-hidden="true" />
                {renderIcon?.(option.value)}
                <span className="menu-item-copy">
                  <strong>{option.label}</strong>
                  {option.description && <small>{option.description}</small>}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

interface IndicatorsDropdownProps {
  count: number;
  openMenu: MenuKey | null;
  setOpenMenu: (menu: MenuKey | null) => void;
  activeIndicators: ActiveIndicator[];
  onAddIndicator: (definitionId: string) => void;
  favoriteIndicatorIds: string[];
  onToggleFavorite: (definitionId: string) => void;
}

type IndicatorPickerCategory = 'Favorites' | 'Technicals' | 'Fundamentals';

function IndicatorsDropdown({
  count,
  openMenu,
  setOpenMenu,
  activeIndicators,
  onAddIndicator,
  favoriteIndicatorIds,
  onToggleFavorite,
}: IndicatorsDropdownProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<IndicatorPickerCategory>('Technicals');
  const isOpen = openMenu === 'indicators';
  const favoriteIdSet = useMemo(() => new Set(favoriteIndicatorIds), [favoriteIndicatorIds]);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const options = INDICATOR_DEFINITIONS.filter((definition) => {
    const matchesCategory =
      category === 'Favorites'
        ? favoriteIdSet.has(definition.id)
        : category === 'Fundamentals'
          ? definition.category === 'Fundamental'
          : definition.category !== 'Fundamental';
    const matchesSearch =
      normalizedQuery.length === 0 ||
      definition.name.toLowerCase().includes(normalizedQuery) ||
      definition.shortName.toLowerCase().includes(normalizedQuery) ||
      definition.description.toLowerCase().includes(normalizedQuery);

    return matchesCategory && matchesSearch;
  });

  // Fundamentals stay grouped by statement; other categories are alphabetical like TradingView.
  if (category !== 'Fundamentals') {
    options.sort((a, b) => a.name.localeCompare(b.name));
  }

  const closeMenu = () => {
    setOpenMenu(null);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpenMenu('indicators');
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  };

  const handleItemKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    option: (typeof options)[number],
    index: number
  ) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem('indicators', (index + 1) % options.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem('indicators', (index - 1 + options.length) % options.length);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onAddIndicator(option.id);
    }
  };

  useEffect(() => {
    if (isOpen) {
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [isOpen]);

  return (
    <div className="toolbar-dropdown indicator-dropdown align-right" data-open={isOpen}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-trigger"
        aria-label={`Indicators, ${count} active`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls="indicators-menu"
        onClick={() => setOpenMenu(isOpen ? null : 'indicators')}
        onKeyDown={handleTriggerKeyDown}
      >
        <HeaderIcon name="indicators" />
        <span className="trigger-label">Indicators</span>
        <span className="indicator-count">{count}</span>
        <span className="trigger-caret" aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          className="toolbar-menu indicator-menu-panel"
          id="indicators-menu"
          role="dialog"
          aria-label="Indicators, metrics, and strategies"
        >
          <div className="indicator-picker-header">
            <strong>Indicators, metrics, and strategies</strong>
            <button type="button" className="picker-close" aria-label="Close indicators" onClick={closeMenu}>
              <span aria-hidden="true" />
            </button>
          </div>

          <label className="indicator-search">
            <span className="search-glyph" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') closeMenu();
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  focusMenuItem('indicators', 0);
                }
              }}
            />
          </label>

          <div className="indicator-picker-body">
            <div className="indicator-category-rail" aria-label="Indicator categories">
              <span>Personal</span>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Favorites'}
                onClick={() => setCategory('Favorites')}
              >
                <svg className="category-glyph" viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                </svg>
                Favorites
              </button>
              <button type="button" disabled>
                My scripts
              </button>
              <span>Built-in</span>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Technicals'}
                onClick={() => setCategory('Technicals')}
              >
                Technicals
              </button>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Fundamentals'}
                onClick={() => setCategory('Fundamentals')}
              >
                Fundamentals
              </button>
            </div>

            <div className="indicator-results" role="menu" aria-label={`${category} indicators`}>
              <div className="indicator-tabs" aria-hidden="true">
                <span data-active="true">Indicators</span>
                <span>Strategies</span>
                <span>Profiles</span>
                <span>Patterns</span>
              </div>
              <span className="indicator-results-label">Script name</span>
              {category === 'Favorites' && options.length === 0 && (
                <div className="indicator-favorites-empty">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                  </svg>
                  <strong>{normalizedQuery.length === 0 ? 'You have no favorites yet' : 'No favorites match your search'}</strong>
                  <small>Click the star next to any indicator to add it to your favorites.</small>
                </div>
              )}
              {options.map((option, index) => {
                const active = activeIndicators.some((indicator) => indicator.definitionId === option.id);
                const favorited = favoriteIdSet.has(option.id);
                const groupLabel =
                  category === 'Fundamentals' &&
                  (index === 0 || options[index - 1].description !== option.description)
                    ? option.description
                    : null;

                return (
                  <Fragment key={option.id}>
                    {groupLabel && <span className="indicator-results-label indicator-group-label">{groupLabel}</span>}
                    <div className="indicator-row" data-favorited={favorited}>
                      <button
                        type="button"
                        className="indicator-fav-toggle"
                        aria-label={
                          favorited
                            ? `Remove ${option.name} from favorites`
                            : `Add ${option.name} to favorites`
                        }
                        aria-pressed={favorited}
                        title={favorited ? 'Remove from favorites' : 'Add to favorites'}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleFavorite(option.id);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={active}
                        className="toolbar-menu-item indicator-menu-item"
                        data-active={active}
                        data-menu-key="indicators"
                        data-menu-value={option.id}
                        onClick={() => onAddIndicator(option.id)}
                        onKeyDown={(event) => handleItemKeyDown(event, option, index)}
                      >
                        <span className="menu-check" aria-hidden="true" />
                        <span className="menu-item-copy">
                          <strong>{option.name}</strong>
                          <small>{option.description}</small>
                        </span>
                        <span className="indicator-kind">{option.shortName}</span>
                      </button>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type HeaderIconName =
  | 'indicators'
  | 'templates'
  | 'alert'
  | 'replay'
  | 'undo'
  | 'redo'
  | 'layout'
  | 'caret'
  | 'search'
  | 'settings'
  | 'fullscreen'
  | 'snapshot';

const HEADER_ICON_PATHS: Record<HeaderIconName, ReactNode> = {
  indicators: (
    <>
      <path d="M3 13.4c1.8 0 2.2-7 4.4-7 2.5 0 2.3 7 4.9 7 2 0 2.5-5 4.7-5" />
      <circle cx="7.4" cy="6.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.3" cy="13.4" r="1" fill="currentColor" stroke="none" />
      <path d="M3.2 16.5h13.6" />
    </>
  ),
  templates: (
    <>
      <rect x="3.2" y="3.2" width="5.2" height="5.2" rx="1.25" />
      <rect x="11.6" y="3.2" width="5.2" height="5.2" rx="1.25" />
      <rect x="3.2" y="11.6" width="5.2" height="5.2" rx="1.25" />
      <rect x="11.6" y="11.6" width="5.2" height="5.2" rx="1.25" />
    </>
  ),
  alert: (
    <>
      <circle cx="10" cy="10.5" r="5.9" />
      <path d="M10 7.2v3.5l2.6 1.7" />
      <path d="M5.5 3.7 3.6 5.5" />
      <path d="M14.5 3.7l1.9 1.8" />
      <path d="M7.8 16.8h4.4" />
    </>
  ),
  replay: (
    <>
      <path d="M8.6 5.8 4.2 10l4.4 4.2" />
      <path d="M15 5.8 10.6 10l4.4 4.2" />
      <path d="M17 5.4v9.2" />
    </>
  ),
  undo: (
    <>
      <path d="M8.2 6.1H4.3v3.9" />
      <path d="M4.5 9.8c2.3-3.6 7.5-4.1 10.4-1.2 1.5 1.5 2 3.5 1.5 5.4" />
    </>
  ),
  redo: (
    <>
      <path d="M11.8 6.1h3.9v3.9" />
      <path d="M15.5 9.8C13.2 6.2 8 5.7 5.1 8.6 3.6 10.1 3.1 12.1 3.6 14" />
    </>
  ),
  layout: (
    <>
      <rect x="3.4" y="3.4" width="13.2" height="13.2" rx="2" />
      <path d="M8.3 3.6v12.8" />
      <path d="M3.6 8.8h12.8" />
    </>
  ),
  caret: <path d="M6.5 8.2 10 11.8l3.5-3.6" />,
  search: (
    <>
      <circle cx="8.8" cy="8.8" r="4.9" />
      <path d="m12.5 12.5 4 4" />
    </>
  ),
  settings: (
    <>
      <circle cx="10" cy="10" r="2.7" />
      <path d="M10 2.8v2" />
      <path d="M10 15.2v2" />
      <path d="M2.8 10h2" />
      <path d="M15.2 10h2" />
      <path d="m4.9 4.9 1.4 1.4" />
      <path d="m13.7 13.7 1.4 1.4" />
      <path d="m15.1 4.9-1.4 1.4" />
      <path d="m6.3 13.7-1.4 1.4" />
    </>
  ),
  fullscreen: (
    <>
      <path d="M7.4 3.4h-4v4" />
      <path d="M12.6 3.4h4v4" />
      <path d="M16.6 12.6v4h-4" />
      <path d="M3.4 12.6v4h4" />
    </>
  ),
  snapshot: (
    <>
      <path d="M6.5 6.3 7.8 4.4h4.4l1.3 1.9H16a2 2 0 0 1 2 2v6.1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.3a2 2 0 0 1 2-2h2.5z" />
      <circle cx="10" cy="11.2" r="3.1" />
    </>
  ),
};

function HeaderIcon({ name }: { name: HeaderIconName }) {
  return (
    <svg className="header-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {HEADER_ICON_PATHS[name]}
    </svg>
  );
}

type LayoutIconElement =
  | { tag: 'path'; d: string; fillRule?: 'evenodd'; opacity?: string }
  | { tag: 'rect'; x: string; y: string; width: string; height: string; rx: string };

interface LayoutIconSpec {
  viewBox: string;
  elements: LayoutIconElement[];
  flip?: 'x' | 'y';
}

const layoutIconPath = (d: string, fillRule?: 'evenodd', opacity?: string): LayoutIconElement => ({
  tag: 'path',
  d,
  fillRule,
  opacity,
});

// TradingView abstracts any "many equal columns/rows" icon into one shared glyph
// (a rounded frame with fading divider strokes) instead of drawing every division.
const LAYOUT_MANY_COLUMNS_ICON: LayoutIconElement[] = [
  { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
  layoutIconPath('M4 17V2h1v15H4Z'),
  layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
  layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
  layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
  layoutIconPath('M16 17V2h1v15h-1Z', undefined, '.05'),
];

const LAYOUT_MANY_ROWS_ICON: LayoutIconElement[] = [
  { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
  layoutIconPath('M1.5 4h18v1h-18V4Z'),
  layoutIconPath('M2 7h18v1H2V7Z', undefined, '.65'),
  layoutIconPath('M1.5 10h18v1h-18v-1Z', undefined, '.25'),
  layoutIconPath('M1.5 13h18v1h-18v-1Z', undefined, '.05'),
];

// Literal TradingView "Layout setup" glyph paths, captured from tradingview.com/chart so the
// picker icons render pixel-identical to TV. TV itself reuses a base path with a CSS mirror
// transform for a few symmetric pairs (e.g. "large top" / "large bottom"); we do the same via `flip`.
const LAYOUT_ICONS: Record<string, LayoutIconSpec> = {
  '1-single': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M2.5 1C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5h-14ZM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5v-12Z'
      ),
    ],
  },
  '2-vertical': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H10v15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '2-horizontal': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V9H1Zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-columns': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H6v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM7 16h5V1H7v15Zm6-15v15h3.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-rows': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V5H1V2.5ZM1 6v5h17V6H1Zm17 6H1v2.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V12ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7Zm8-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-right': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H10v15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-bottom': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V9H1Zm17-1V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-grid': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7Zm8-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-rows': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V4H1V2.5ZM1 5v3h17V5H1Zm17 4H1v3h17V9Zm0 4H1v1.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-columns': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H4v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM5 16h4V1H5v15Zm5-15v15h4V1h-4Zm5 0v15h1.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V12h-8v4Zm8-5V6h-8v5h8Zm0-6V2.5c0-.83-.67-1.5-1.5-1.5H10v4h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-right': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H11v4H2V3.5ZM2 7v5h9V7H2Zm0 6v2.5c0 .83.67 1.5 1.5 1.5H11v-4H2Zm10 4h5.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H12v15ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-bottom': {
    viewBox: '-1 -1 21 19',
    flip: 'y',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-cols-split-right': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M2.5 1C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5H5V1zM10 16H6V1h4v15m1 0h5.5c.83 0 1.5-.67 1.5-1.5V9h-7zm7-8V2.5c0-.83-.67-1.5-1.5-1.5H11v7zM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5z',
        'evenodd'
      ),
    ],
  },
  '4-cols-split-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1H14v15h2.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5M9 1h4v15H9V1M8 1H2.5C1.67 1 1 1.67 1 2.5V8h7zM1 9v5.5c0 .83.67 1.5 1.5 1.5H8V9zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '4-bottom-wide': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v3h17V9H1Zm17-1V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8Zm0 5H1v1.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-columns': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M19 3.5c0-.83-.67-1.5-1.5-1.5H17v15h.5c.83 0 1.5-.67 1.5-1.5v-12Zm-17 12c0 .83.67 1.5 1.5 1.5H4V2h-.5C2.67 2 2 2.67 2 3.5v12ZM1.01 3.24A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12l.01-.26ZM5 17h3V2H5v15Zm11 0h-3V2h3v15ZM12 2v15H9V2h3Z',
        'evenodd'
      ),
    ],
  },
  '5-rows': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M1 3.5A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12ZM3.5 2h14c.83 0 1.5.67 1.5 1.5V4H2v-.5C2 2.67 2.67 2 3.5 2ZM2 5v2h17V5H2Zm17 3H2v3h17V8Zm0 4H2v2h17v-2Zm0 3H2v.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V15Z',
        'evenodd'
      ),
    ],
  },
  '5-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-right': {
    viewBox: '-1 -1 21 19',
    flip: 'x',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-two-three': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7Zm5-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-three-two': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H7v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V10h-8v7h-1v-7H2Zm17-1V3.5c0-.83-.67-1.5-1.5-1.5H14v7h5Zm-6-7H8v7h5V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-bottom': {
    viewBox: '-1 -1 21 19',
    flip: 'y',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-cols-split-right': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M10 1H6v15h4V1m1 0v4h7V2.5c0-.83-.67-1.5-1.5-1.5zm7 5h-7v5h7zm0 6h-7v4h5.5c.83 0 1.5-.67 1.5-1.5zM2.5 1H5v15H2.5A1.5 1.5 0 0 1 1 14.5v-12C1 1.67 1.67 1 2.5 1m0-1A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '5-cols-split-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1H14v15h2.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5M9 1h4v15H9V1M8 1H2.5C1.67 1 1 1.67 1 2.5V5h7zM1 6v5h7V6zm0 6v2.5c0 .83.67 1.5 1.5 1.5H8v-4zM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '6-3x2': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H6v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7Zm5-8V2.5c0-.83-.67-1.5-1.5-1.5H13v7h5Zm-6-7H7v7h5V1ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-columns': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v15h-.5A1.5 1.5 0 0 1 2 15.5v-12ZM5 17h2V2H5v15ZM8 2v15h2V2H8Zm3 0v15h2V2h-2Zm3 0v15h2V2h-2Zm3 0v15h.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H17ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '6-2x3': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v4H1V2.5ZM1 6v5h8V6H1Zm0 6v2.5c0 .83.67 1.5 1.5 1.5H9v-4H1Zm9 4h6.5c.83 0 1.5-.67 1.5-1.5V12h-8v4Zm8-5V6h-8v5h8Zm0-6V2.5c0-.83-.67-1.5-1.5-1.5H10v4h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-two-four': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M1 3.5A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12ZM11 2h6.5c.83 0 1.5.67 1.5 1.5V9h-8V2Zm-1 0H3.5C2.67 2 2 2.67 2 3.5V9h8V2Zm-8 8v5.5c0 .83.67 1.5 1.5 1.5H5v-7H2Zm4 7h4v-7H6v7Zm5 0h4v-7h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V10h-3v7Z',
        'evenodd'
      ),
    ],
  },
  '6-four-two': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M15 1h1.5c.83 0 1.5.67 1.5 1.5v5h-3zm-1 0h-4v6.5h4zM9 1H5v6.5h4zM4 1H2.5C1.67 1 1 1.67 1 2.5v5h3zM1 8.5v6c0 .83.67 1.5 1.5 1.5H9V8.5H1m9 7.5h6.5c.83 0 1.5-.67 1.5-1.5v-6h-8zM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5z',
        'evenodd'
      ),
    ],
  },
  '7-four-three': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M14 1h-4v7h4zm1 8h-2v7h3.5c.83 0 1.5-.67 1.5-1.5V9zm-3 7V9H7v7zM5 9h1v7H2.5A1.5 1.5 0 0 1 1 14.5V9h4m13-1V2.5c0-.83-.67-1.5-1.5-1.5H15v7zM1 8h3V1H2.5C1.67 1 1 1.67 1 2.5zm4 0h4V1H5zM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '7-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '7-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1h-14C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5m-14-1A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
      layoutIconPath('M9 3h9v1H9z'),
      layoutIconPath('M9 17V1h1v16z'),
      layoutIconPath('M9 6h9v1H9z', undefined, '.65'),
      layoutIconPath('M9 9h9v1H9z', undefined, '.25'),
      layoutIconPath('M9 12h9v1H9z', undefined, '.05'),
    ],
  },
  '8-4x2': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H4v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7Zm3-8V2.5c0-.83-.67-1.5-1.5-1.5H15v7h3Zm-4-7h-4v7h4V1ZM9 1H5v7h4V1ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '8-2x4': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v3H1V2.5ZM1 5v3h8V5H1Zm0 4v3h8V9H1Zm0 4v1.5c0 .83.67 1.5 1.5 1.5H9v-3H1Zm9 3h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '8-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '8-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '9-3x3': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14ZM7 2H3.5C2.67 2 2 2.67 2 3.5V6h5V2Zm1 0v4h5V2H8Zm0 5h5v5H8V7Zm-1 5V7H2v5h5Zm-5 1h5v4H3.5A1.5 1.5 0 0 1 2 15.5V13Zm6 0h5v4H8v-4Zm6 0v4h3.5c.83 0 1.5-.67 1.5-1.5V13h-5Zm5-1V7h-5v5h5ZM14 2v4h5V3.5c0-.83-.67-1.5-1.5-1.5H14Z',
        'evenodd'
      ),
    ],
  },
  '9-five-four': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M7 1H4v7h3zm1 0v7h3V1zm4 0v7h3V1zm0 8h-2v7h4V9zm3 0h3v5.5c0 .83-.67 1.5-1.5 1.5H15zm1-8v7h2V2.5c0-.83-.67-1.5-1.5-1.5zM8 9H5v7h4V9zM2.5 1H3v7H1V2.5C1 1.67 1.67 1 2.5 1M1 9h3v7H2.5A1.5 1.5 0 0 1 1 14.5zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '9-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '9-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '10-5x2': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5H4v-7H2Zm3 7h3v-7H5v7Zm4 0h3v-7H9v7Zm4 0h3v-7h-3v7Zm4 0h.5c.83 0 1.5-.67 1.5-1.5V10h-2v7Zm2-8V3.5c0-.83-.67-1.5-1.5-1.5H17v7h2Zm-3-7h-3v7h3V2Zm-4 0H9v7h3V2ZM8 2H5v7h3V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '10-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '10-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '12-6x2': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5H4v-7H2Zm3 7h2v-7H5v7Zm3 0h2v-7H8v7Zm3 0h2v-7h-2v7Zm3 0h2v-7h-2v7Zm3 0h.5c.83 0 1.5-.67 1.5-1.5V10h-2v7Zm2-8V3.5c0-.83-.67-1.5-1.5-1.5H17v7h2Zm-3-7h-2v7h2V2Zm-3 0h-2v7h2V2Zm-3 0H8v7h2V2ZM7 2H5v7h2V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '12-3x4': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H7v3H2v1h5v3H2v1h5v3H2v1h5v3H3.5A1.5 1.5 0 0 1 2 15.5v-12ZM8 14v3h5v-3H8Zm6 0v3h3.5c.83 0 1.5-.67 1.5-1.5V14h-5Zm5-1h-5v-3h5v3Zm-6 0H8v-3h5v3ZM8 9h5V6H8v3Zm6 0h5V6h-5v3Zm-1-4H8V2h5v3Zm1 13H3.5A2.5 2.5 0 0 1 1 15.5v-12A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5H14Zm0-13V2h3.5c.83 0 1.5.67 1.5 1.5V5h-5Z',
        'evenodd'
      ),
    ],
  },
  '12-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '14-7x2': {
    viewBox: '0 0 21 19',
    elements: [
      { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
      layoutIconPath('M19 10H2V9h17v1Z'),
      layoutIconPath('M4 17V2h1v15H4Z'),
      layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
      layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
      layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
      layoutIconPath('M16 18V2h1v16h-1Z', undefined, '.05'),
    ],
  },
  '16-8x2': {
    viewBox: '0 0 21 19',
    elements: [
      { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
      layoutIconPath('M19 10H2V9h17v1Z'),
      layoutIconPath('M4 17V2h1v15H4Z'),
      layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
      layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
      layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
      layoutIconPath('M16 18V2h1v16h-1Z', undefined, '.05'),
    ],
  },
  '16-4x4': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M3.5 2C2.67 2 2 2.67 2 3.5v12c0 .83.67 1.5 1.5 1.5H5v-3H2v-1h3v-3H2V9h3V6H2V5h3V2H3.5ZM6 14v3h4v-3H6Zm4-1H6v-3h4v3Zm1 1v3h4v-3h-4Zm4-1h-4v-3h4v3Zm1 1v3h1.5c.83 0 1.5-.67 1.5-1.5V14h-3Zm3-1h-3v-3h3v3Zm-8-4h4V6h-4v3Zm5-3v3h3V6h-3ZM6 9h4V6H6v3Zm0-4h4V2H6v3Zm10 13H3.5A2.5 2.5 0 0 1 1 15.5v-12A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5H16Zm0-13V2h1.5c.83 0 1.5.67 1.5 1.5V5h-3Zm-1-3h-4v3h4V2Z',
        'evenodd'
      ),
    ],
  },
};

function LayoutOptionIcon({ option }: { option: ChartLayoutOption }) {
  const icon = LAYOUT_ICONS[option.id];
  if (!icon) return null;

  return (
    <svg
      className="layout-option-icon"
      viewBox={icon.viewBox}
      width={21}
      height={19}
      aria-hidden="true"
      style={icon.flip === 'x' ? { transform: 'scaleX(-1)' } : icon.flip === 'y' ? { transform: 'scaleY(-1)' } : undefined}
    >
      {icon.elements.map((el, index) =>
        el.tag === 'rect' ? (
          <rect key={index} x={el.x} y={el.y} width={el.width} height={el.height} rx={el.rx} stroke="currentColor" fill="none" />
        ) : (
          <path key={index} d={el.d} fill="currentColor" fillRule={el.fillRule} opacity={el.opacity} />
        )
      )}
    </svg>
  );
}

interface ChartPaneProps {
  cell: LayoutCellSpec;
  paneIndex: number;
  active: boolean;
  onActivate: () => void;
  canvasRef: Ref<HTMLCanvasElement>;
  canvasProps: CanvasHTMLAttributes<HTMLCanvasElement> & Record<`data-${string}`, string | number | boolean | undefined>;
  stackRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  indicatorPanes?: ReactNode;
  navigationControls?: ReactNode;
  className?: string;
  style?: CSSProperties;
  stackStyle?: CSSProperties;
}

function ChartPane({
  cell,
  paneIndex,
  active,
  onActivate,
  canvasRef,
  canvasProps,
  stackRef,
  children,
  indicatorPanes,
  navigationControls,
  className = '',
  style,
  stackStyle,
}: ChartPaneProps) {
  const canvasClassName = ['chart-canvas', canvasProps.className].filter(Boolean).join(' ');

  return (
    <div
      className={['chart-layout-cell', className].filter(Boolean).join(' ')}
      data-active={active}
      data-pane-index={paneIndex + 1}
      aria-current={active ? 'true' : undefined}
      onFocus={onActivate}
      onPointerDownCapture={onActivate}
      style={{
        ...style,
        gridColumn: cell.column,
        gridRow: cell.row,
      }}
    >
      <div className="chart-pane-stack" ref={stackRef} style={stackStyle}>
        <div className="chart-pane-row chart-price-pane-row">
          <canvas {...canvasProps} ref={canvasRef} className={canvasClassName} />
          {children}
        </div>
        {indicatorPanes}
        {navigationControls}
      </div>
    </div>
  );
}

export default function Home() {
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const indicatorCanvasRefs = useRef<Array<Record<string, HTMLCanvasElement | null>>>([]);
  const indicatorPaneStackRefs = useRef<Array<HTMLDivElement | null>>([]);
  // Per-oscillator-pane row nodes, so each oscillator legend can be portalled to
  // the top-left of its OWN pane (the indicator panes render in a separate stack
  // row below the price pane, outside the price pane's clipped legend layer).
  const indicatorPaneRowRefs = useRef<Array<Record<string, HTMLDivElement | null>>>([]);
  const animationRef = useRef<number | undefined>(undefined);
  const socketRef = useRef<WebSocket | null>(null);
  const bybitSocketRef = useRef<WebSocket | null>(null);
  const binanceFuturesSocketRef = useRef<WebSocket | null>(null);
  const binanceCoinMSocketRef = useRef<WebSocket | null>(null);
  const bybitFuturesSocketRef = useRef<WebSocket | null>(null);
  const bybitInverseSocketRef = useRef<WebSocket | null>(null);
  // Yahoo Finance has no supported public stock WebSocket for this app, so the
  // browser consumes the server-side polling relay instead (see app/api/stocks/stream).
  const stockEventSourceRef = useRef<EventSource | null>(null);
  const stockActiveSymbolsRef = useRef<Set<string>>(new Set());
  const controlRackRef = useRef<HTMLDivElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const settingsDialogRef = useRef<HTMLDivElement | null>(null);
  const settingsTabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const settingsDestinationDialogRef = useRef<HTMLDivElement | null>(null);
  const settingsDestinationPanelRef = useRef<'alert' | 'trade' | null>(null);
  const drawingToolsRef = useRef<HTMLDivElement>(null);
  const selectedDrawingToolbarRef = useRef<HTMLDivElement>(null);
  const symbolSearchInputRef = useRef<HTMLInputElement>(null);
  const indicatorLegendRef = useRef<HTMLDivElement>(null);
  const activeStreamsRef = useRef<Set<string>>(new Set());
  const bybitActiveStreamsRef = useRef<Set<string>>(new Set());
  const binanceFuturesActiveStreamsRef = useRef<Set<string>>(new Set());
  const binanceCoinMActiveStreamsRef = useRef<Set<string>>(new Set());
  const bybitFuturesActiveStreamsRef = useRef<Set<string>>(new Set());
  const bybitInverseActiveStreamsRef = useRef<Set<string>>(new Set());
  const paneStatesRef = useRef<ChartPaneState[]>([]);
  const historyBackfillRef = useRef<Map<string, { loading: boolean; exhausted: boolean }>>(new Map());
  const chartBoundsRefs = useRef<ChartInteractionBounds[]>([createDefaultChartBounds()]);
  const dragStateRef = useRef<ChartDragState>(createDragState());
  const touchGestureRef = useRef<ChartTouchGestureState>(createTouchGestureState());
  const drawingDragRef = useRef<DrawingDragState>(createDrawingDragState());
  const freehandDrawingRef = useRef<FreehandDrawingState | null>(null);
  const measureDrawingDragRef = useRef<MeasureDrawingDragState | null>(null);
  const drawingToolbarDragRef = useRef<DrawingToolbarDragState | null>(null);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  // Latest geometry of each separate indicator sub-pane, written every painted frame.
  // Keyed by [paneIndex][indicatorId]; drawings on indicator panes convert between
  // pointer pixels and indicator values through these bounds.
  const indicatorPaneBoundsRefs = useRef<
    Array<Record<string, { chartArea: ChartCanvasArea; minValue: number; maxValue: number }>>
  >([]);
  const selectedDrawingIdRef = useRef<string | null>(null);
  const pendingDrawingRef = useRef<PendingDrawing | null>(null);
  const drawingTextEditorRef = useRef<DrawingTextEditorState | null>(null);
  const drawingTextEditorInputRef = useRef<HTMLTextAreaElement | null>(null);
  const activePaneIndexRef = useRef(0);
  const indicatorSeriesCacheRef = useRef<PaneIndicatorSeriesCache[]>([]);
  const paneHoverStatesRef = useRef<PaneHoverState[]>([createPaneHoverState()]);
  const legendRenderFrameRef = useRef<number | undefined>(undefined);
  const authSessionRef = useRef<Session | null>(null);
  const isAuthenticatedRef = useRef(false);
  const wasAuthenticatedRef = useRef(false);
  const pendingAuthTrackingEventRef = useRef<UserTrackingEventType | null>(null);
  const trackedAuthEventsRef = useRef<Set<string>>(new Set());
  const drawingsStorageLoadedRef = useRef(false);

  const [chartPanes, setChartPanes] = useState<ChartPaneState[]>(() => [
    createChartPaneState(DEFAULT_ACCOUNT_LAYOUT_SYMBOL, DEFAULT_ACCOUNT_LAYOUT_TIMEFRAME),
  ]);
  const [legendRenderVersion, setLegendRenderVersion] = useState(0);
  const [activePaneIndex, setActivePaneIndex] = useState(0);
  const [chartStyle, setChartStyle] = useState<ChartStyle>('candles');
  const [theme, setTheme] = useState<ThemeName>(DEFAULT_ACCOUNT_LAYOUT_THEME);
  const [cursorTool, setCursorTool] = useState<CursorToolId>('cross');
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
  const [activeEmojiCategory, setActiveEmojiCategory] = useState<string>(EMOJI_CATEGORIES[0].id);
  const [activeIconCategory, setActiveIconCategory] = useState<string>(ICON_CATEGORIES[0].id);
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
  const [widgetbarPage, setWidgetbarPage] = useState<WidgetbarPageId | null>('watchlist');
  const [widgetbarAlertsTab, setWidgetbarAlertsTab] = useState<WidgetbarAlertsTab>('alerts');
  const [widgetbarObjectTreeTab, setWidgetbarObjectTreeTab] = useState<WidgetbarObjectTreeTab>('tree');
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, WatchlistQuote>>({});
  const [assetDetailsBySymbol, setAssetDetailsBySymbol] = useState<Record<string, AssetDetails>>({});
  // Multiple named/sectioned watchlists behind the "Watchlist ⌄" dropdown menu.
  const [watchlistLists, setWatchlistLists] = useState<WatchlistList[]>(() => [createDefaultWatchlistList()]);
  const [activeWatchlistId, setActiveWatchlistId] = useState<string>(DEFAULT_WATCHLIST_ID);
  const [watchlistMenuOpen, setWatchlistMenuOpen] = useState(false);
  const [watchlistNameDialog, setWatchlistNameDialog] = useState<{
    mode: 'rename' | 'create' | 'copy';
    value: string;
  } | null>(null);
  const [watchlistOpenPickerOpen, setWatchlistOpenPickerOpen] = useState(false);
  const [watchlistShareStatus, setWatchlistShareStatus] = useState('');
  const [watchlistSectionRenamingId, setWatchlistSectionRenamingId] = useState<string | null>(null);
  const watchlistUploadInputRef = useRef<HTMLInputElement | null>(null);
  // "Settings" (⋯) dropdown — table view, per-column visibility, symbol/name + logo.
  const [watchlistDisplaySettings, setWatchlistDisplaySettings] = useState<WatchlistDisplaySettings>(
    DEFAULT_WATCHLIST_DISPLAY_SETTINGS
  );
  const [watchlistSettingsMenuOpen, setWatchlistSettingsMenuOpen] = useState(false);
  // "Advanced view" — full-screen sortable table across every section of the active list.
  const [watchlistAdvancedViewOpen, setWatchlistAdvancedViewOpen] = useState(false);
  const [watchlistAdvancedSort, setWatchlistAdvancedSort] = useState<{
    column: WatchlistSortColumn;
    direction: 'asc' | 'desc';
  } | null>(null);
  // Fraction of the widget page height occupied by the watchlist (rest is details),
  // mirroring TV's draggable widget handle between the two stacked widgets.
  const [watchlistSplit, setWatchlistSplit] = useState(0.5);
  const [widgetbarWidth, setWidgetbarWidth] = useState(302);
  const widgetbarPagesRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;

    let cancelled = false;
    const loadWatchlistQuotes = async () => {
      try {
        const response = await fetch(`/api/binance/ticker24?symbols=${WATCHLIST_DEFAULT_SYMBOLS.join(',')}`);
        if (!response.ok) return;
        const data = await response.json();
        if (cancelled || !Array.isArray(data?.tickers)) return;
        setWatchlistQuotes((current) => {
          const next = { ...current };
          for (const ticker of data.tickers) {
            next[ticker.symbol] = {
              last: ticker.lastPrice,
              change: ticker.priceChange,
              changePercent: ticker.priceChangePercent,
              high: ticker.highPrice,
              low: ticker.lowPrice,
              volume: ticker.volume,
              quoteVolume: ticker.quoteVolume,
            };
          }
          return next;
        });
      } catch {
        // Keep the previous quotes on transient network errors.
      }
    };

    loadWatchlistQuotes();
    const intervalId = window.setInterval(loadWatchlistQuotes, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [widgetbarPage]);

  // Drag the panel's left gutter to resize its width (TV widget bar resizer).
  const handleWidgetbarResizeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pagesEl = widgetbarPagesRef.current;
    if (!pagesEl) return;
    event.preventDefault();
    const rightEdge = pagesEl.getBoundingClientRect().right;
    const onMove = (moveEvent: PointerEvent) => {
      setWidgetbarWidth(Math.min(520, Math.max(204, Math.round(rightEdge - moveEvent.clientX))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Drag the divider between the watchlist and details widgets (TV widget handle).
  const handleWatchlistSplitDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pagesEl = widgetbarPagesRef.current;
    if (!pagesEl) return;
    event.preventDefault();
    const bounds = pagesEl.getBoundingClientRect();
    const onMove = (moveEvent: PointerEvent) => {
      const fraction = (moveEvent.clientY - bounds.top) / Math.max(bounds.height, 1);
      setWatchlistSplit(Math.min(0.85, Math.max(0.15, fraction)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // ----- "Watchlist ⌄" dropdown menu: create/rename/copy/clear/share/open lists -----
  const activeWatchlistList = watchlistLists.find((list) => list.id === activeWatchlistId) ?? watchlistLists[0];

  // Stock rows: unlike the crypto poll above (which only ever refreshes a hardcoded
  // default symbol list), there's no fixed default list for stocks, so this recomputes
  // which stock symbols are actually present in the active watchlist on every change.
  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;

    const yahooSymbols = Array.from(
      new Set(
        activeWatchlistList.sections
          .flatMap((section) => section.symbols)
          .filter((symbol) => isYahooFinanceVenue(getSymbolVenue(symbol)))
      )
    );
    if (yahooSymbols.length === 0) return;

    let cancelled = false;
    const loadStockQuotes = async () => {
      try {
        const symbolByTicker = new Map(yahooSymbols.map((symbol) => [stripExchangePrefix(symbol), symbol]));
        const tickers = Array.from(symbolByTicker.keys()).join(',');
        const response = await fetch(`${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${tickers}`);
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
            };
          }
          return next;
        });
      } catch {
        // Keep the previous quotes on transient network errors.
      }
    };

    loadStockQuotes();
    const intervalId = window.setInterval(loadStockQuotes, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [widgetbarPage, activeWatchlistList]);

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

  const toggleWatchlistSectionCollapsed = (sectionId: string) => {
    setWatchlistLists((current) =>
      current.map((list) =>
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

  const handleAddAlertOnList = () => {
    if (!requireWatchlistAuth()) return;
    setWatchlistMenuOpen(false);
    setWidgetbarPage('alerts');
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
  const [railZoomMarquee, setRailZoomMarquee] = useState<{
    paneIndex: number;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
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
  const [activeIndicators, setActiveIndicators] = useState<ActiveIndicator[]>(createDefaultActiveIndicators);
  const [indicatorPaneSizesByPane, setIndicatorPaneSizesByPane] = useState<Record<number, ChartPaneStackSize[]>>({});
  const [settingsTarget, setSettingsTarget] = useState<IndicatorLegendTarget | null>(null);
  const [moreTarget, setMoreTarget] = useState<IndicatorLegendTarget | null>(null);
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const [scaleSettingsPaneIndex, setScaleSettingsPaneIndex] = useState<number | null>(null);
  const scaleSettingsTriggerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scaleSettingsMenuRefs = useRef<Array<HTMLDivElement | null>>([]);
  const closeScaleSettingsMenu = (paneIndex: number, restoreFocus = true) => {
    setScaleSettingsPaneIndex(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => scaleSettingsTriggerRefs.current[paneIndex]?.focus());
    }
  };
  const handleScaleSettingsMenuKeyDown = (
    paneIndex: number,
    event: ReactKeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeScaleSettingsMenu(paneIndex);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    const menuItems = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitemradio"], [role="menuitemcheckbox"]'
      )
    ).filter((item) => !item.disabled);
    if (menuItems.length === 0) return;

    event.preventDefault();
    event.stopPropagation();
    const currentIndex = menuItems.findIndex((item) => item === document.activeElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? menuItems.length - 1
          : event.key === 'ArrowUp'
            ? currentIndex <= 0
              ? menuItems.length - 1
              : currentIndex - 1
            : currentIndex < 0 || currentIndex === menuItems.length - 1
              ? 0
              : currentIndex + 1;

    menuItems[nextIndex]?.focus();
  };
  const [headerPanel, setHeaderPanel] = useState<HeaderPanelKey | null>(null);
  const [indicatorTemplates, setIndicatorTemplates] = useState<IndicatorTemplate[]>([]);
  const [templateName, setTemplateName] = useState('My indicator template');
  const [savedChartLayouts, setSavedChartLayouts] = useState<SavedChartLayout[]>(() => [
    createDefaultSavedChartLayout(),
  ]);
  const [layoutName, setLayoutName] = useState(DEFAULT_ACCOUNT_LAYOUT_NAME);
  const [activeSavedLayoutId, setActiveSavedLayoutId] = useState<string | null>(DEFAULT_ACCOUNT_LAYOUT_ID);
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
  ]);
  const [quickSearchQuery, setQuickSearchQuery] = useState('');
  const [symbolSearchQuery, setSymbolSearchQuery] = useState('BTCUSDT');
  const [symbolSearchCategory, setSymbolSearchCategory] = useState<SymbolSearchCategory>('all');
  const [symbolSearchPending, setSymbolSearchPending] = useState(false);
  const [activeSymbolSearchIndex, setActiveSymbolSearchIndex] = useState(0);
  const [snapshotStatus, setSnapshotStatus] = useState('');
  const [selectedBroker, setSelectedBroker] = useState('Paper Trading');
  const [chartSettings, setChartSettings] = useState<ChartSettingsState>(DEFAULT_CHART_SETTINGS);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [authForm, setAuthForm] = useState<AuthFormState>(DEFAULT_AUTH_FORM_STATE);
  const [authActionLabel, setAuthActionLabel] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  useEffect(() => {
    if (headerPanel !== 'settings') return;

    const focusFrame = window.requestAnimationFrame(() => {
      (settingsTabRefs.current[settingsTab] ?? settingsDialogRef.current)?.focus();
    });

    return () => window.cancelAnimationFrame(focusFrame);
  }, [headerPanel, settingsTab]);

  useEffect(() => {
    const destinationPanel = settingsDestinationPanelRef.current;
    if (!destinationPanel || headerPanel !== destinationPanel) return;

    const focusFrame = window.requestAnimationFrame(() => {
      const dialog = settingsDestinationDialogRef.current;
      (dialog?.querySelector<HTMLElement>('button:not([disabled])') ?? dialog)?.focus();
    });

    return () => window.cancelAnimationFrame(focusFrame);
  }, [headerPanel]);

  useEffect(() => {
    if (scaleSettingsPaneIndex === null) return;

    const focusFrame = window.requestAnimationFrame(() => {
      scaleSettingsMenuRefs.current[scaleSettingsPaneIndex]
        ?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')
        ?.focus();
    });
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-chart-scale-settings]')) {
        closeScaleSettingsMenu(scaleSettingsPaneIndex, false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeScaleSettingsMenu(scaleSettingsPaneIndex);
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [scaleSettingsPaneIndex]);
  const [authPasswordVisible, setAuthPasswordVisible] = useState(false);

  if (supabaseRef.current === null) {
    supabaseRef.current = createSupabaseBrowserClient();
  }

  const supabase = supabaseRef.current;
  const isAuthenticated = authUser !== null;
  const authUserLabel = authUser?.email ?? 'Account';
  isAuthenticatedRef.current = isAuthenticated;
  const trackAuthSessionEvent = (session: Session | null, eventType: UserTrackingEventType) => {
    if (!session?.access_token) return;

    const eventKey = `${eventType}:${session.access_token.slice(-32)}`;
    if (trackedAuthEventsRef.current.has(eventKey)) return;

    trackedAuthEventsRef.current.add(eventKey);
    void sendUserTrackingEvent(session, eventType);
  };
  const authPasswordSecurity = useMemo(
    () => getPasswordSecurityReport(authForm.password, authForm),
    [authForm]
  );
  const themePalette = PALETTES[theme];
  const backgroundTopColor = resolveChartSettingColor(chartSettings.backgroundTopColor, themePalette.canvasTop);
  const backgroundBottomColor =
    chartSettings.backgroundMode === 'gradient'
      ? resolveChartSettingColor(chartSettings.backgroundBottomColor, themePalette.canvasBottom)
      : backgroundTopColor;
  const horizontalGridColor = resolveChartSettingColor(chartSettings.horizontalGridColor, themePalette.grid);
  const verticalGridColor = resolveChartSettingColor(chartSettings.verticalGridColor, themePalette.grid);
  const palette: Palette = {
    ...themePalette,
    canvasTop: backgroundTopColor,
    canvasBottom: backgroundBottomColor,
    crosshair: resolveChartSettingColor(chartSettings.crosshairColor, themePalette.crosshair),
    grid: horizontalGridColor,
  };
  const candleUpColor = resolveChartSettingColor(chartSettings.candleUpColor, themePalette.green);
  const candleDownColor = resolveChartSettingColor(chartSettings.candleDownColor, themePalette.red);
  const candleUpBorderColor = resolveChartSettingColor(chartSettings.candleUpBorderColor, themePalette.green);
  const candleDownBorderColor = resolveChartSettingColor(chartSettings.candleDownBorderColor, themePalette.red);
  const candleUpWickColor = resolveChartSettingColor(chartSettings.candleUpWickColor, themePalette.green);
  const candleDownWickColor = resolveChartSettingColor(chartSettings.candleDownWickColor, themePalette.red);
  const watermarkColor = resolveChartSettingColor(
    chartSettings.watermarkColor,
    colorToInputValue(themePalette.text, theme === 'dark' ? '#bdb8c0' : '#746783')
  );
  const selectedLayout = getLayoutOptionById(selectedLayoutId);
  const selectedLayoutCells = selectedLayout.cells;
  const paneCount = selectedLayoutCells.length;
  const activeSavedLayout = savedChartLayouts.find((layout) => layout.id === activeSavedLayoutId) ?? null;
  const activePane = chartPanes[activePaneIndex] ?? chartPanes[0] ?? createChartPaneState();
  const activeSymbol = activePane.symbol;
  const activeTimeframe = activePane.timeframe;
  const activeFeedStatus = activePane.feedStatus;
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
  const getVisibleOscillatorIndicatorsForPane = (paneIndex: number) =>
    getVisibleIndicatorsForPane(paneIndex).filter(
      (indicator) => getIndicatorDefinition(indicator.definitionId).pane === 'oscillator'
    );
  const selectedSymbolOption = getSymbolSearchOption(activeSymbol, symbolSearchOptions);
  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;
    if (getSymbolVenue(activeSymbol) === 'expression' || getSymbolVenue(activeSymbol) === 'indices') return;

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
      }
    };

    void loadAssetDetails();
    const pollMs = getSymbolAssetType(activeSymbol) === 'futures' ? 15_000 : 60_000;
    const intervalId = window.setInterval(loadAssetDetails, pollMs);
    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [activeSymbol, selectedSymbolOption.base, widgetbarPage]);
  useEffect(() => {
    if (widgetbarPage !== 'watchlist') return;
    const venue = getSymbolVenue(activeSymbol);
    if (!isYahooFinanceVenue(venue) && venue !== 'binance-spot') return;

    let cancelled = false;
    const loadSelectedQuote = async () => {
      try {
        const ticker = stripExchangePrefix(activeSymbol);
        const endpoint = isYahooFinanceVenue(venue)
          ? `${STOCK_SNAPSHOTS_ENDPOINT}?symbols=${ticker}`
          : `/api/binance/ticker24?symbols=${ticker}`;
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
          },
        }));
      } catch {
        // Preserve the latest quote when the selected-symbol refresh fails.
      }
    };

    void loadSelectedQuote();
    const intervalId = window.setInterval(loadSelectedQuote, WIDGETBAR_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeSymbol, widgetbarPage]);
  const indicatorCount = getIndicatorsForPane(activePaneIndex).length;
  const getVisibleOscillatorIndicatorIdsForPane = (paneIndex: number) =>
    getVisibleOscillatorIndicatorsForPane(paneIndex).map((indicator) => indicator.id);
  // Legend overlays position themselves from the pane rows' offsetTop, which is only
  // fresh AFTER a reorder/removal has been committed to the DOM. Re-render legends one
  // frame after the visible oscillator stack changes so their tops track the panes.
  const oscillatorStackOrderKey = paneIndicatorsByPane
    .map((paneIndicators) =>
      paneIndicators
        .filter(
          (indicator) => indicator.visible && getIndicatorDefinition(indicator.definitionId).pane === 'oscillator'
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
    dividerIndex: number,
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    const stack = indicatorPaneStackRefs.current[paneIndex];
    if (!stack) return;

    const rect = stack.getBoundingClientRect();
    if (rect.height <= 0) return;

    const visibleOscillatorIndicatorIds = getVisibleOscillatorIndicatorIdsForPane(paneIndex);
    const startY = event.clientY;
    const startSizes = getPaneStackSizes(paneIndex);
    const beforeStart = startSizes[dividerIndex];
    const afterStart = startSizes[dividerIndex + 1];
    if (!beforeStart || !afterStart) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);

    const pairTotal = beforeStart.percent + afterStart.percent;
    const beforeMin = dividerIndex === 0 ? MIN_PRICE_PANE_PERCENT : MIN_INDICATOR_PANE_PERCENT;
    const afterMin = MIN_INDICATOR_PANE_PERCENT;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaPercent = ((moveEvent.clientY - startY) / rect.height) * 100;
      const beforePercent = clamp(beforeStart.percent + deltaPercent, beforeMin, pairTotal - afterMin);

      setIndicatorPaneSizesByPane((current) => {
        const currentSizes = normalizePaneStackSizes(current[paneIndex], visibleOscillatorIndicatorIds);
        const nextSizes = currentSizes.map((size) => ({ ...size }));
        if (!nextSizes[dividerIndex] || !nextSizes[dividerIndex + 1]) return current;

        nextSizes[dividerIndex].percent = beforePercent;
        nextSizes[dividerIndex + 1].percent = pairTotal - beforePercent;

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
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize, { once: true });
    window.addEventListener('pointercancel', stopResize, { once: true });
  };
  const paneIndicatorSeries = useMemo(() => {
    const nextCache = chartPanes.map((pane, paneIndex) => {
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
  }, [chartPanes, paneIndicatorsByPane]);
  paneStatesRef.current = chartPanes;
  drawingsRef.current = drawings;
  pendingDrawingRef.current = pendingDrawing;
  selectedDrawingIdRef.current = selectedDrawingId;
  drawingTextEditorRef.current = drawingTextEditor;
  activePaneIndexRef.current = activePaneIndex;
  const filteredSymbolOptions = useMemo(() => {
    const expression = parseSymbolExpression(symbolSearchQuery);
    const expressionOptions =
      expression && (symbolSearchCategory === 'all' || symbolSearchCategory === 'crypto')
        ? [createFallbackSymbolSearchOption(expression.symbol)]
        : [];

    return [
      ...expressionOptions,
      ...symbolSearchOptions
      .map((option, catalogIndex) => ({
        option,
        catalogIndex,
        score: getSymbolSearchScore(option, symbolSearchCategory, symbolSearchQuery),
      }))
      .filter((match): match is typeof match & { score: number } => match.score !== null)
      .sort((left, right) => left.score - right.score || left.catalogIndex - right.catalogIndex)
      .map((match) => match.option),
    ];
  }, [symbolSearchCategory, symbolSearchOptions, symbolSearchQuery]);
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
    isLastIndicatorPane: boolean
  ) => {
    const compactChart = width < 520;
    const rightAxisWidth = compactChart ? 82 : 102;
    const bottomAxisHeight = isLastIndicatorPane ? (compactChart ? 31 : 38) : 0;
    const configuredScaleTextSize = clamp(
      Number.isFinite(chartSettings.scaleTextSize) ? chartSettings.scaleTextSize : DEFAULT_CHART_SETTINGS.scaleTextSize,
      10,
      18
    );
    const axisFontSize = clamp(configuredScaleTextSize - (compactChart ? 1 : 0), 10, 18);
    const indicatorPaneFontSize = clamp(axisFontSize - 1, 10, 17);
    const leftPlotGutter = getChartLeftPlotGutter(compactChart);
    const rightPlotInset = getChartRightPlotInset(compactChart);
    const chartArea = {
      left: leftPlotGutter,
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

    const { compactChart, rightAxisWidth, bottomAxisHeight, axisFontSize, indicatorPaneFontSize, chartArea } =
      getIndicatorPaneVisualLayout(canvasWidth, canvasHeight, isLastIndicatorPane);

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
      ...computed.lines.flatMap((line) =>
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
      ctx.lineTo(chartArea.left + chartArea.width, chartArea.top + chartArea.height);
      ctx.stroke();
      return;
    }

    const rawMin = computed.min ?? Math.min(...visibleValues);
    const rawMax = computed.max ?? Math.max(...visibleValues);
    const range = rawMax - rawMin || Math.max(1, Math.abs(rawMax) * 0.1);
    const minValue = rawMin - range * 0.08;
    const maxValue = rawMax + range * 0.08;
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
    if (chartSettings.showGridLines && chartSettings.showHorizontalGridLines) {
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
    }

    if (chartSettings.showGridLines && chartSettings.showVerticalGridLines) {
      timeTicks.forEach((tick) => {
        const alignedX = Math.round(tick.x) + 0.5;
        ctx.strokeStyle = verticalGridColor;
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

    const paneEndIndex = lastDrawableIndex(computed, candles.length, viewRange.endIndex);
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
    ctx.lineTo(chartArea.left + chartArea.width, chartArea.top + chartArea.height);
    ctx.stroke();

    ctx.font = getCanvasFont(axisFontSize);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = palette.text;
    ctx.fillText(formatIndicatorNumber(rawMax), canvasWidth - 8, chartArea.top + indicatorPaneFontSize + 5);
    ctx.fillText(formatIndicatorNumber(rawMin), canvasWidth - 8, chartArea.top + chartArea.height - 7);

    // Axis badges for drawings on this pane (anchor values on the value scale),
    // painted exactly like the price pane's drawing labels.
    indicatorDrawingValueLabels.forEach((label) => {
      if (label.y < chartArea.top || label.y > chartArea.top + chartArea.height) return;

      const labelText = formatIndicatorNumber(label.price);
      const labelWidth = Math.min(rightAxisWidth - 8, Math.max(58, ctx.measureText(labelText).width + 14));
      const labelHeight = 22;
      const labelY = clamp(label.y - labelHeight / 2, chartArea.top, chartArea.top + chartArea.height - labelHeight);

      ctx.fillStyle = label.color;
      ctx.globalAlpha = label.selected ? 1 : 0.86;
      ctx.fillRect(chartArea.left + chartArea.width + 1, labelY, labelWidth, labelHeight);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.font = getCanvasFont(axisFontSize);
      ctx.textAlign = 'left';
      ctx.fillText(labelText, chartArea.left + chartArea.width + 7, labelY + 15);
    });

    if (definition.formula === 'rsi' || definition.formula === 'stochastic') {
      const midLabelY = valueToY(50);
      if (midLabelY > chartArea.top + indicatorPaneFontSize + 10 && midLabelY < chartArea.top + chartArea.height - 12) {
        ctx.fillText('50.00', canvasWidth - 8, midLabelY);
      }
    }

    const cursorToolShowsCrosshair =
      !isAuthenticated || activeDrawingTool !== null || !CURSOR_TOOLS_WITHOUT_CROSSHAIR.has(cursorTool);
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
        ctx.fillStyle = palette.axisBg;
        ctx.fillRect(chartArea.left + chartArea.width + 1, crosshairPosition.y - 11, rightAxisWidth - 6, 22);
        ctx.fillStyle = palette.textBright;
        ctx.font = getCanvasFont(axisFontSize);
        ctx.textAlign = 'left';
        ctx.fillText(valueLabel, chartArea.left + chartArea.width + 8, crosshairPosition.y + 5);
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
        ctx.font = getCanvasFont(axisFontSize, CHART_AXIS_FONT_FAMILY, emphasized ? '600' : '400');
        ctx.fillStyle = emphasized ? palette.textBright : palette.text;
        const labelWidth = ctx.measureText(tick.label).width;
        if (tick.x - labelWidth / 2 < chartArea.left || tick.x + labelWidth / 2 > chartArea.left + chartArea.width) return;
        ctx.fillText(tick.label, tick.x, timeScaleTop + 23);
      });

      indicatorDrawingTimeLabels.forEach((label) => {
        if (label.x < chartArea.left || label.x > chartArea.left + chartArea.width) return;

        const labelText = formatTime(label.time, true);
        const labelWidth = ctx.measureText(labelText).width + 18;
        const labelHeight = 22;
        const labelX = clamp(label.x - labelWidth / 2, chartArea.left, chartArea.left + chartArea.width - labelWidth);
        const labelY = timeScaleTop + 4;

        ctx.fillStyle = label.color;
        ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(labelText, labelX + labelWidth / 2, labelY + 15);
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
        ctx.fillStyle = palette.axisBg;
        ctx.fillRect(labelX, timeScaleTop + 4, timeLabelWidth, 22);
        ctx.fillStyle = palette.textBright;
        ctx.textAlign = 'center';
        ctx.fillText(timeLabel, labelX + timeLabelWidth / 2, timeScaleTop + 19);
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
          : [...STOCK_SEED_OPTIONS, ...INDEX_SEED_SYMBOL_OPTIONS];
        return [...(nextOptions.length > 0 ? nextOptions : SYMBOL_SEARCH_OPTIONS), ...catalog];
      });
    };

    void loadAllTickers();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const query = symbolSearchQuery.trim();
    if (headerPanel !== 'symbolSearch' || query.length === 0) {
      setSymbolSearchPending(false);
      return;
    }

    let cancelled = false;
    setSymbolSearchPending(true);
    const handle = window.setTimeout(async () => {
      try {
        const response = await fetch(`${STOCK_SEARCH_ENDPOINT}?q=${encodeURIComponent(query)}`);
        if (!response.ok || cancelled) return;

        const data = await response.json();
        const results: { symbol: string; name: string; exchange: string; kind?: 'stock' | 'index' }[] = Array.isArray(data?.results)
          ? data.results
          : [];
        if (cancelled || results.length === 0) return;

        const mapped: SymbolSearchOption[] = results.map((result) => {
          const isIndex = result.kind === 'index';
          return {
            symbol: `${isIndex ? INDEX_SYMBOL_PREFIX : STOCK_SYMBOL_PREFIX}${result.symbol}`,
            base: result.symbol,
            quote: '',
            name: result.name,
            exchange: result.exchange,
            tags: isIndex ? ['index', 'indices', 'yahoo-finance'] : ['stocks', 'equity'],
            categories: isIndex ? ['indices'] : ['stocks'],
            color: getGeneratedSymbolColor(result.symbol),
          };
        });

        // Additive merge only — never overwrite an entry that may already carry a
        // Finnhub-backfilled logo from a previous selection.
        setSymbolSearchOptions((current) => {
          const known = new Set(current.map((option) => option.symbol));
          const fresh = mapped.filter((option) => !known.has(option.symbol));
          return fresh.length > 0 ? [...current, ...fresh] : current;
        });
      } catch {
        // Live search enrichment is best-effort; the curated seed list still works.
      } finally {
        if (!cancelled) {
          setSymbolSearchPending(false);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [symbolSearchQuery, headerPanel]);

  useEffect(() => {
    setActiveSymbolSearchIndex(0);
  }, [symbolSearchCategory, symbolSearchQuery]);

  useEffect(() => {
    setActiveSymbolSearchIndex((current) =>
      Math.min(current, Math.max(filteredSymbolOptions.length - 1, 0))
    );
  }, [filteredSymbolOptions.length]);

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
      }
    };
  }, []);

  useEffect(() => {
    if (!supabase) return;

    let isActive = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (isActive) {
        authSessionRef.current = data.session;
        setAuthUser(data.session?.user ?? null);
        trackAuthSessionEvent(data.session, 'session_seen');
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      authSessionRef.current = session;
      setAuthUser(session?.user ?? null);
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
        setAuthMessage('');
        setAuthForm(DEFAULT_AUTH_FORM_STATE);
        setAuthPasswordVisible(false);
      } else if (event === 'SIGNED_OUT') {
        authSessionRef.current = null;
      }
    });

    return () => {
      isActive = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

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

  useEffect(() => {
    try {
      const rawTemplates = window.localStorage.getItem(INDICATOR_TEMPLATE_STORAGE_KEY);
      if (!rawTemplates) return;

      const parsedTemplates = JSON.parse(rawTemplates) as IndicatorTemplate[];
      if (!Array.isArray(parsedTemplates)) return;

      setIndicatorTemplates(
        parsedTemplates.filter(
          (template) =>
            typeof template.id === 'string' &&
            typeof template.name === 'string' &&
            Array.isArray(template.indicators)
        )
      );
    } catch {
      setIndicatorTemplates([]);
    }
  }, []);

  useEffect(() => {
    const seedDefaultSavedChartLayout = () => {
      const defaultLayout = createDefaultSavedChartLayout();
      const defaultLayouts = [defaultLayout];
      window.localStorage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(defaultLayouts));
      setSavedChartLayouts(defaultLayouts);
      setPersistedActiveSavedLayoutId(defaultLayout.id);
      setLayoutName(defaultLayout.name);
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

      const validLayouts = parsedLayouts
        .filter(
          (layout) =>
            typeof layout.id === 'string' &&
            typeof layout.name === 'string' &&
            typeof layout.selectedLayoutId === 'string' &&
            Array.isArray(layout.panes) &&
            Array.isArray(layout.indicators)
        )
        .slice(0, MAX_SAVED_CHART_LAYOUTS);

      if (validLayouts.length === 0) {
        seedDefaultSavedChartLayout();
        return;
      }

      const storedActiveLayoutId = window.localStorage.getItem(ACTIVE_CHART_LAYOUT_STORAGE_KEY);
      const layoutToRestore =
        validLayouts.find((layout) => layout.id === storedActiveLayoutId) ??
        validLayouts.find((layout) => layout.id === DEFAULT_ACCOUNT_LAYOUT_ID) ??
        validLayouts[0]!;

      setSavedChartLayouts(validLayouts);
      restoreSavedChartLayout(layoutToRestore, false);
      const requestedSymbol = getRequestedChartSymbol();
      if (requestedSymbol) {
        setChartPanes((current) => current.map((pane, index) =>
          index === 0
            ? {
                ...pane,
                symbol: requestedSymbol,
                loading: true,
                error: null,
                lockedPriceToBarRatio: null,
                manualPriceRange: null,
              }
            : pane
        ));
        setActivePaneIndex(0);
      }
    } catch {
      seedDefaultSavedChartLayout();
    }
  }, []);

  const getEstimatedChartWidth = (paneIndex = activePaneIndex) => {
    const canvasWidth = canvasRefs.current[paneIndex]?.getBoundingClientRect().width ?? 0;
    const measuredWidth = chartBoundsRefs.current[paneIndex]?.chartArea.width ?? 0;

    if (measuredWidth > 0) return measuredWidth;
    if (canvasWidth > 0) return Math.max(160, canvasWidth - (canvasWidth < 520 ? 74 : 100));
    return 980;
  };

  const createResetViewRange = (paneIndex: number, sourceCandles: Candle[]) => {
    const chartWidth = getEstimatedChartWidth(paneIndex);
    const futureBars = getRightOffsetBars(chartWidth);
    const candlesPerView = getDefaultCandlesPerView(sourceCandles.length, futureBars);
    const endIndex = sourceCandles.length + futureBars;

    return normalizeViewRange(endIndex - candlesPerView, candlesPerView, sourceCandles.length, futureBars);
  };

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

    if (current.mousePos || current.pointerArea !== 'outside') {
      requestLegendRender();
    }
  };

  const resetPaneHoverStates = (shouldReset: (pane: ChartPaneState, index: number) => boolean) => {
    chartPanes.forEach((pane, index) => {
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
    CURSOR_TOOL_CANVAS_CURSORS[isAuthenticated ? cursorTool : 'cross'];

  const getCanvasCursorForState = (
    dragMode: ChartDragMode,
    pointerArea: ChartPointerArea,
    drawingHoverTarget: DrawingHoverTarget = null
  ) => {
    const eraserActive = isAuthenticated && cursorTool === 'eraser';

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
      viewRange: createResetViewRange(paneIndex, pane.candles),
    }));
  };

  const zoomPaneView = (paneIndex: number, factor: number) => {
    setActivePaneIndex(paneIndex);
    updatePaneState(paneIndex, (pane) => {
      if (pane.candles.length === 0) return pane;

      const visibleBars = Math.max(1, pane.viewRange.endIndex - pane.viewRange.startIndex);
      const maxVisibleBars = Math.min(
        getMaxVisibleBarsForWidth(getEstimatedChartWidth(paneIndex)),
        pane.candles.length + MAX_FUTURE_BARS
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

  const addIndicator = (definitionId: string) => {
    const definition = getIndicatorDefinition(definitionId);

    if (definition.singleton) {
      const existing = activeIndicators.find(
        (indicator) =>
          indicator.definitionId === definition.id && isIndicatorAssignedToPane(indicator, activePaneIndex)
      );
      if (existing) {
        setAndPersistActiveIndicators(
          activeIndicators.map((indicator) =>
            indicator.id === existing.id ? { ...indicator, visible: true } : indicator
          )
        );
        return;
      }
    }

    setAndPersistActiveIndicators([
      ...activeIndicators,
      createActiveIndicator(definition.id, `${Date.now()}-${activeIndicators.length}`, activePaneIndex),
    ]);
  };

  const removeIndicator = (indicatorId: string) => {
    setAndPersistActiveIndicators(activeIndicators.filter((indicator) => indicator.id !== indicatorId));
    setSettingsTarget((current) => (current?.indicatorId === indicatorId ? null : current));
    setMoreTarget((current) => (current?.indicatorId === indicatorId ? null : current));
    // Removing an indicator removes its pane — and, like TradingView, every drawing
    // that lived on that pane goes with it.
    setDrawings((current) => {
      const next = current.filter((drawing) => drawing.indicatorId !== indicatorId);
      if (next.length === current.length) return current;
      persistDrawingsToStorage(next);
      return next;
    });
    setSelectedDrawingId((current) => {
      const selected = drawingsRef.current.find((drawing) => drawing.id === current);
      return selected?.indicatorId === indicatorId ? null : current;
    });
  };

  const toggleIndicatorVisibility = (indicatorId: string) => {
    setAndPersistActiveIndicators(
      activeIndicators.map((indicator) =>
        indicator.id === indicatorId ? { ...indicator, visible: !indicator.visible } : indicator
      )
    );
  };

  const updateIndicatorSettings = (indicatorId: string, settings: IndicatorSettings) => {
    setAndPersistActiveIndicators(
      activeIndicators.map((indicator) =>
        indicator.id === indicatorId
          ? { ...indicator, settings: { ...indicator.settings, ...settings } }
          : indicator
      )
    );
  };

  const duplicateIndicator = (indicatorId: string) => {
    const sourceIndicator = activeIndicators.find((indicator) => indicator.id === indicatorId);
    if (!sourceIndicator) return;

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
    const orderedGroupIds = (
      visualGroupIds && visualGroupIds.length > 0 ? visualGroupIds : activeIndicators.map((indicator) => indicator.id)
    ).filter((id) => activeIndicators.some((indicator) => indicator.id === id));
    const groupIndex = orderedGroupIds.indexOf(indicatorId);
    const targetId = orderedGroupIds[groupIndex + direction];
    if (groupIndex < 0 || !targetId) return;

    const index = activeIndicators.findIndex((indicator) => indicator.id === indicatorId);
    const targetIndex = activeIndicators.findIndex((indicator) => indicator.id === targetId);
    if (index < 0 || targetIndex < 0) return;

    const next = [...activeIndicators];
    [next[index], next[targetIndex]] = [next[targetIndex]!, next[index]!];
    setAndPersistActiveIndicators(next);
    setMoreTarget(null);
  };

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const targetElement = target instanceof Element ? target : null;

      if (!controlRackRef.current?.contains(target)) {
        setOpenMenu(null);
        setHeaderPanel(null);
      }

      if (!drawingToolsRef.current?.contains(target)) {
        setActiveDrawingMenu(null);
      }

      if (!indicatorLegendRef.current?.contains(target) && !targetElement?.closest('.indicator-legend-overlay')) {
        setSettingsTarget(null);
        setMoreTarget(null);
      }

      if (!selectedDrawingToolbarRef.current?.contains(target)) {
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const editableTarget = isEditableKeyboardTarget(event.target);

      if (event.key === 'Escape') {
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
        setAuthMessage('');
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
        drawingDragRef.current = createDrawingDragState(activePaneIndex);
        setWatchlistMenuOpen(false);
        setWatchlistNameDialog(null);
        setWatchlistOpenPickerOpen(false);
      }

      if (
        event.code === 'KeyW' &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        isAuthenticatedRef.current &&
        !editableTarget
      ) {
        event.preventDefault();
        setWatchlistMenuOpen(false);
        setWatchlistOpenPickerOpen(true);
        return;
      }

      if (
        event.code === 'KeyF' &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        isAuthenticatedRef.current &&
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
        isAuthenticatedRef.current &&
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
        isAuthenticatedRef.current &&
        selectedDrawingIdRef.current &&
        !editableTarget
      ) {
        const drawingId = selectedDrawingIdRef.current;
        const selectedDrawing = drawingsRef.current.find((drawing) => drawing.id === drawingId);
        if (selectedDrawing?.locked) {
          setDrawingToolbarStatus('Unlock drawing to delete it');
          event.preventDefault();
          return;
        }

        setDrawings((current) => current.filter((drawing) => drawing.id !== drawingId));
        setSelectedDrawingId(null);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setPendingDrawing(null);
        drawingDragRef.current = createDrawingDragState(activePaneIndex);
        event.preventDefault();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      requestLegendRender();
      return;
    }

    const observer = new ResizeObserver(() => requestLegendRender());

    canvasRefs.current.slice(0, paneCount).forEach((canvas) => {
      if (canvas) observer.observe(canvas);
    });
    requestLegendRender();

    return () => observer.disconnect();
  }, [paneCount, selectedLayoutId]);

  useEffect(() => {
    const paneRequests = paneStatesRef.current.map((pane, index) => ({
      index,
      symbol: pane.symbol,
      timeframe: pane.timeframe,
    }));
    const controllers: AbortController[] = [];

    paneRequests.forEach((request) => {
      const controller = new AbortController();
      controllers.push(controller);

      updatePaneState(request.index, (pane) =>
        pane.symbol === request.symbol && pane.timeframe === request.timeframe
          ? {
              ...pane,
              loading: true,
              error: null,
              feedStatus: pane.feedStatus === 'offline' ? 'connecting' : pane.feedStatus,
            }
          : pane
      );

      const fetchData = async () => {
        try {
          const formattedCandles = await fetchMarketCandles(request.symbol, request.timeframe, {
            limit: 1000,
            signal: controller.signal,
          });
          // Fresh initial load drops previously backfilled history, so the
          // exhausted/loading flags for this feed must start over as well.
          historyBackfillRef.current.delete(`${request.symbol}|${request.timeframe}`);
          setChartPanes((current) =>
            current.map((pane, index) =>
              index === request.index && pane.symbol === request.symbol && pane.timeframe === request.timeframe
                ? {
                    ...pane,
                    candles: formattedCandles,
              loading: false,
              error: null,
              feedStatus: getSymbolVenue(request.symbol) === 'expression' ? 'live' : pane.feedStatus,
              lockedPriceToBarRatio: null,
              manualPriceRange: null,
              viewRange: createResetViewRange(request.index, formattedCandles),
            }
                : pane
            )
          );
        } catch (fetchError) {
          if (fetchError instanceof DOMException && fetchError.name === 'AbortError') return;

          setChartPanes((current) =>
            current.map((pane, index) =>
              index === request.index && pane.symbol === request.symbol && pane.timeframe === request.timeframe
                ? {
                    ...pane,
                    candles: [],
                    loading: false,
                    error: fetchError instanceof Error ? fetchError.message : 'Failed to fetch market data.',
                  }
                : pane
            )
          );
        }
      };

      void fetchData();
    });

    return () => {
      controllers.forEach((controller) => controller.abort());
    };
  }, [paneMarketRequestKey]);

  // TradingView-style history backfill: when the visible range nears the oldest loaded
  // candle, fetch another page of older candles. Fit-all ranges expand with each page;
  // narrower manual ranges shift forward so the chart doesn't jump. Keyed per
  // symbol/timeframe so exhausted feeds stop retrying.
  useEffect(() => {
    chartPanes.forEach((pane, paneIndex) => {
      if (pane.loading || pane.error || pane.candles.length === 0) return;
      if (getSymbolVenue(pane.symbol) === 'expression') return;
      if (pane.viewRange.startIndex > HISTORY_BACKFILL_TRIGGER_BARS) return;

      const chartWidth = getEstimatedChartWidth(paneIndex);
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
          const marketDataEndpoint = VENUE_KLINES_ENDPOINT[getSymbolVenue(pane.symbol)];
          const separator = marketDataEndpoint.includes('?') ? '&' : '?';
          const requestLimit = Math.min(1000, remainingHistoryCapacity);
          const response = await fetch(
            `${marketDataEndpoint}${separator}symbol=${stripExchangePrefix(pane.symbol)}&interval=${pane.timeframe}&limit=${requestLimit}&endTime=${firstCandleTime - 1}`
          );
          const payload = await response.json();

          if (!response.ok) {
            throw new Error(payload?.error || `Market data request failed with ${response.status}.`);
          }

          const olderCandles = parseCandles(payload).filter((candle) => candle.time < firstCandleTime);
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

              const keepCompleteHistoryVisible =
                candidate.viewRange.startIndex <= 0 && candidate.viewRange.endIndex >= candidate.candles.length;
              const nextCandles = [...acceptedOlderCandles, ...candidate.candles];

              return {
                ...candidate,
                candles: nextCandles,
                viewRange: keepCompleteHistoryVisible
                  ? createResetViewRange(paneIndex, nextCandles)
                  : {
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
  }, [chartPanes]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://stream.binance.com:9443/ws');
    socketRef.current = ws;

    const sendStreamRequest = (method: 'SUBSCRIBE' | 'UNSUBSCRIBE', streams: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (streams.length === 0) return;

      ws.send(
        JSON.stringify({
          method,
          params: streams,
          id: Date.now(),
        })
      );
    };

    ws.onopen = () => {
      if (!isActive) return;

      const streams = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-spot')
            .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
        )
      );
      activeStreamsRef.current = new Set(streams);
      sendStreamRequest('SUBSCRIBE', streams);
      setChartPanes((current) =>
        current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-spot' ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-spot' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-spot' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      if (data.result !== undefined || !data.k) return;

      const eventSymbol = String(data.s);
      const eventTimeframe = String(data.k.i);

      const newCandle: Candle = {
        time: Number(data.k.t),
        open: Number(data.k.o),
        high: Number(data.k.h),
        low: Number(data.k.l),
        close: Number(data.k.c),
        volume: Number(data.k.v),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      // Field V = taker buy base asset volume (real aggressor buys).
      const wsTakerBuyVolume = Number(data.k.V);
      if (Number.isFinite(wsTakerBuyVolume) && wsTakerBuyVolume >= 0) {
        newCandle.takerBuyVolume = wsTakerBuyVolume;
      }

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    return () => {
      isActive = false;
      activeStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = socketRef.current;
    const nextStreams = new Set(
      paneStatesRef.current
        .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-spot')
        .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          getSymbolVenue(pane.symbol) !== 'binance-spot' || pane.feedStatus === 'offline'
            ? pane
            : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentStreams = activeStreamsRef.current;
    const streamsToUnsubscribe = Array.from(currentStreams).filter((stream) => !nextStreams.has(stream));
    const streamsToSubscribe = Array.from(nextStreams).filter((stream) => !currentStreams.has(stream));

    if (streamsToUnsubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'UNSUBSCRIBE',
          params: streamsToUnsubscribe,
          id: Date.now(),
        })
      );
    }

    if (streamsToSubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'SUBSCRIBE',
          params: streamsToSubscribe,
          id: Date.now(),
        })
      );
    }

    activeStreamsRef.current = nextStreams;
    setChartPanes((current) =>
      current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-spot' ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://stream.bybit.com/v5/public/spot');
    bybitSocketRef.current = ws;

    const sendTopicRequest = (op: 'subscribe' | 'unsubscribe', topics: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (topics.length === 0) return;

      ws.send(JSON.stringify({ op, args: topics, req_id: String(Date.now()) }));
    };

    ws.onopen = () => {
      if (!isActive) return;

      const topics = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => isBybitSymbol(pane.symbol))
            .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
        )
      );
      bybitActiveStreamsRef.current = new Set(topics);
      sendTopicRequest('subscribe', topics);
      setChartPanes((current) =>
        current.map((pane) => (isBybitSymbol(pane.symbol) ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (isBybitSymbol(pane.symbol) ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (isBybitSymbol(pane.symbol) ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      const topic = typeof data.topic === 'string' ? data.topic : '';
      if (!topic.startsWith('kline.') || !Array.isArray(data.data) || data.data.length === 0) return;

      const tick = data.data[0];
      const topicSymbol = topic.split('.')[2];
      const eventTimeframe = BYBIT_TO_OUR_INTERVAL[String(tick.interval)];
      if (!topicSymbol || !eventTimeframe) return;

      const eventSymbol = `${BYBIT_SYMBOL_PREFIX}${topicSymbol}`;

      const newCandle: Candle = {
        time: Number(tick.start),
        open: Number(tick.open),
        high: Number(tick.high),
        low: Number(tick.low),
        close: Number(tick.close),
        volume: Number(tick.volume),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ op: 'ping' }));
      }
    }, 20000);

    return () => {
      isActive = false;
      clearInterval(pingInterval);
      bybitActiveStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = bybitSocketRef.current;
    const nextTopics = new Set(
      paneStatesRef.current
        .filter((pane) => isBybitSymbol(pane.symbol))
        .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          !isBybitSymbol(pane.symbol) || pane.feedStatus === 'offline' ? pane : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentTopics = bybitActiveStreamsRef.current;
    const topicsToUnsubscribe = Array.from(currentTopics).filter((topic) => !nextTopics.has(topic));
    const topicsToSubscribe = Array.from(nextTopics).filter((topic) => !currentTopics.has(topic));

    if (topicsToUnsubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'unsubscribe', args: topicsToUnsubscribe, req_id: String(Date.now()) }));
    }

    if (topicsToSubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'subscribe', args: topicsToSubscribe, req_id: String(Date.now()) }));
    }

    bybitActiveStreamsRef.current = nextTopics;
    setChartPanes((current) =>
      current.map((pane) => (isBybitSymbol(pane.symbol) ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://fstream.binance.com/ws');
    binanceFuturesSocketRef.current = ws;

    const sendStreamRequest = (method: 'SUBSCRIBE' | 'UNSUBSCRIBE', streams: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (streams.length === 0) return;

      ws.send(
        JSON.stringify({
          method,
          params: streams,
          id: Date.now(),
        })
      );
    };

    ws.onopen = () => {
      if (!isActive) return;

      const streams = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-futures')
            .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
        )
      );
      binanceFuturesActiveStreamsRef.current = new Set(streams);
      sendStreamRequest('SUBSCRIBE', streams);
      setChartPanes((current) =>
        current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-futures' ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-futures' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-futures' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      if (data.result !== undefined || !data.k) return;

      const eventSymbol = `${BINANCE_FUTURES_SYMBOL_PREFIX}${String(data.s)}`;
      const eventTimeframe = String(data.k.i);

      const newCandle: Candle = {
        time: Number(data.k.t),
        open: Number(data.k.o),
        high: Number(data.k.h),
        low: Number(data.k.l),
        close: Number(data.k.c),
        volume: Number(data.k.v),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      // Field V = taker buy base asset volume (real aggressor buys).
      const wsTakerBuyVolume = Number(data.k.V);
      if (Number.isFinite(wsTakerBuyVolume) && wsTakerBuyVolume >= 0) {
        newCandle.takerBuyVolume = wsTakerBuyVolume;
      }

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    return () => {
      isActive = false;
      binanceFuturesActiveStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = binanceFuturesSocketRef.current;
    const nextStreams = new Set(
      paneStatesRef.current
        .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-futures')
        .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          getSymbolVenue(pane.symbol) !== 'binance-futures' || pane.feedStatus === 'offline'
            ? pane
            : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentStreams = binanceFuturesActiveStreamsRef.current;
    const streamsToUnsubscribe = Array.from(currentStreams).filter((stream) => !nextStreams.has(stream));
    const streamsToSubscribe = Array.from(nextStreams).filter((stream) => !currentStreams.has(stream));

    if (streamsToUnsubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'UNSUBSCRIBE',
          params: streamsToUnsubscribe,
          id: Date.now(),
        })
      );
    }

    if (streamsToSubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'SUBSCRIBE',
          params: streamsToSubscribe,
          id: Date.now(),
        })
      );
    }

    binanceFuturesActiveStreamsRef.current = nextStreams;
    setChartPanes((current) =>
      current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-futures' ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://dstream.binance.com/ws');
    binanceCoinMSocketRef.current = ws;

    const sendStreamRequest = (method: 'SUBSCRIBE' | 'UNSUBSCRIBE', streams: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (streams.length === 0) return;

      ws.send(
        JSON.stringify({
          method,
          params: streams,
          id: Date.now(),
        })
      );
    };

    ws.onopen = () => {
      if (!isActive) return;

      const streams = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-coinm')
            .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
        )
      );
      binanceCoinMActiveStreamsRef.current = new Set(streams);
      sendStreamRequest('SUBSCRIBE', streams);
      setChartPanes((current) =>
        current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-coinm' ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-coinm' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-coinm' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      if (data.result !== undefined || !data.k) return;

      const eventSymbol = `${BINANCE_COINM_SYMBOL_PREFIX}${String(data.s)}`;
      const eventTimeframe = String(data.k.i);

      const newCandle: Candle = {
        time: Number(data.k.t),
        open: Number(data.k.o),
        high: Number(data.k.h),
        low: Number(data.k.l),
        close: Number(data.k.c),
        volume: Number(data.k.v),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      // Field V = taker buy base asset volume (real aggressor buys).
      const wsTakerBuyVolume = Number(data.k.V);
      if (Number.isFinite(wsTakerBuyVolume) && wsTakerBuyVolume >= 0) {
        newCandle.takerBuyVolume = wsTakerBuyVolume;
      }

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    return () => {
      isActive = false;
      binanceCoinMActiveStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = binanceCoinMSocketRef.current;
    const nextStreams = new Set(
      paneStatesRef.current
        .filter((pane) => getSymbolVenue(pane.symbol) === 'binance-coinm')
        .map((pane) => getStreamKey(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          getSymbolVenue(pane.symbol) !== 'binance-coinm' || pane.feedStatus === 'offline'
            ? pane
            : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentStreams = binanceCoinMActiveStreamsRef.current;
    const streamsToUnsubscribe = Array.from(currentStreams).filter((stream) => !nextStreams.has(stream));
    const streamsToSubscribe = Array.from(nextStreams).filter((stream) => !currentStreams.has(stream));

    if (streamsToUnsubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'UNSUBSCRIBE',
          params: streamsToUnsubscribe,
          id: Date.now(),
        })
      );
    }

    if (streamsToSubscribe.length > 0) {
      ws.send(
        JSON.stringify({
          method: 'SUBSCRIBE',
          params: streamsToSubscribe,
          id: Date.now(),
        })
      );
    }

    binanceCoinMActiveStreamsRef.current = nextStreams;
    setChartPanes((current) =>
      current.map((pane) => (getSymbolVenue(pane.symbol) === 'binance-coinm' ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
    bybitFuturesSocketRef.current = ws;

    const sendTopicRequest = (op: 'subscribe' | 'unsubscribe', topics: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (topics.length === 0) return;

      ws.send(JSON.stringify({ op, args: topics, req_id: String(Date.now()) }));
    };

    ws.onopen = () => {
      if (!isActive) return;

      const topics = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => getSymbolVenue(pane.symbol) === 'bybit-futures')
            .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
        )
      );
      bybitFuturesActiveStreamsRef.current = new Set(topics);
      sendTopicRequest('subscribe', topics);
      setChartPanes((current) =>
        current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-futures' ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-futures' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-futures' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      const topic = typeof data.topic === 'string' ? data.topic : '';
      if (!topic.startsWith('kline.') || !Array.isArray(data.data) || data.data.length === 0) return;

      const tick = data.data[0];
      const topicSymbol = topic.split('.')[2];
      const eventTimeframe = BYBIT_TO_OUR_INTERVAL[String(tick.interval)];
      if (!topicSymbol || !eventTimeframe) return;

      const eventSymbol = `${BYBIT_FUTURES_SYMBOL_PREFIX}${topicSymbol}`;

      const newCandle: Candle = {
        time: Number(tick.start),
        open: Number(tick.open),
        high: Number(tick.high),
        low: Number(tick.low),
        close: Number(tick.close),
        volume: Number(tick.volume),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ op: 'ping' }));
      }
    }, 20000);

    return () => {
      isActive = false;
      clearInterval(pingInterval);
      bybitFuturesActiveStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = bybitFuturesSocketRef.current;
    const nextTopics = new Set(
      paneStatesRef.current
        .filter((pane) => getSymbolVenue(pane.symbol) === 'bybit-futures')
        .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          getSymbolVenue(pane.symbol) !== 'bybit-futures' || pane.feedStatus === 'offline'
            ? pane
            : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentTopics = bybitFuturesActiveStreamsRef.current;
    const topicsToUnsubscribe = Array.from(currentTopics).filter((topic) => !nextTopics.has(topic));
    const topicsToSubscribe = Array.from(nextTopics).filter((topic) => !currentTopics.has(topic));

    if (topicsToUnsubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'unsubscribe', args: topicsToUnsubscribe, req_id: String(Date.now()) }));
    }

    if (topicsToSubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'subscribe', args: topicsToSubscribe, req_id: String(Date.now()) }));
    }

    bybitFuturesActiveStreamsRef.current = nextTopics;
    setChartPanes((current) =>
      current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-futures' ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  useEffect(() => {
    let isActive = true;
    const ws = new WebSocket('wss://stream.bybit.com/v5/public/inverse');
    bybitInverseSocketRef.current = ws;

    const sendTopicRequest = (op: 'subscribe' | 'unsubscribe', topics: string[]) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (topics.length === 0) return;

      ws.send(JSON.stringify({ op, args: topics, req_id: String(Date.now()) }));
    };

    ws.onopen = () => {
      if (!isActive) return;

      const topics = Array.from(
        new Set(
          paneStatesRef.current
            .filter((pane) => getSymbolVenue(pane.symbol) === 'bybit-inverse')
            .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
        )
      );
      bybitInverseActiveStreamsRef.current = new Set(topics);
      sendTopicRequest('subscribe', topics);
      setChartPanes((current) =>
        current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-inverse' ? { ...pane, feedStatus: 'live' } : pane))
      );
    };
    ws.onerror = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-inverse' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };
    ws.onclose = () => {
      if (isActive) {
        setChartPanes((current) =>
          current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-inverse' ? { ...pane, feedStatus: 'offline' } : pane))
        );
      }
    };

    ws.onmessage = (event) => {
      if (!isActive) return;

      const data = JSON.parse(event.data);
      const topic = typeof data.topic === 'string' ? data.topic : '';
      if (!topic.startsWith('kline.') || !Array.isArray(data.data) || data.data.length === 0) return;

      const tick = data.data[0];
      const topicSymbol = topic.split('.')[2];
      const eventTimeframe = BYBIT_TO_OUR_INTERVAL[String(tick.interval)];
      if (!topicSymbol || !eventTimeframe) return;

      const eventSymbol = `${BYBIT_INVERSE_SYMBOL_PREFIX}${topicSymbol}`;

      const newCandle: Candle = {
        time: Number(tick.start),
        open: Number(tick.open),
        high: Number(tick.high),
        low: Number(tick.low),
        close: Number(tick.close),
        volume: Number(tick.volume),
      };

      if (Object.values(newCandle).some((value) => !Number.isFinite(value))) return;

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (pane.symbol !== eventSymbol || pane.timeframe !== eventTimeframe) return pane;

          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === newCandle.time) {
            updated[updated.length - 1] = newCandle;
          } else if (!lastCandle || newCandle.time > lastCandle.time) {
            updated.push(newCandle);

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          }

          return {
            ...pane,
            candles: updated,
            viewRange: nextViewRange,
          };
        })
      );
    };

    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ op: 'ping' }));
      }
    }, 20000);

    return () => {
      isActive = false;
      clearInterval(pingInterval);
      bybitInverseActiveStreamsRef.current = new Set();
      ws.close();
    };
  }, []);

  useEffect(() => {
    const ws = bybitInverseSocketRef.current;
    const nextTopics = new Set(
      paneStatesRef.current
        .filter((pane) => getSymbolVenue(pane.symbol) === 'bybit-inverse')
        .map((pane) => getBybitStreamTopic(pane.symbol, pane.timeframe))
    );

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setChartPanes((current) =>
        current.map((pane) =>
          getSymbolVenue(pane.symbol) !== 'bybit-inverse' || pane.feedStatus === 'offline'
            ? pane
            : { ...pane, feedStatus: 'connecting' }
        )
      );
      return;
    }

    const currentTopics = bybitInverseActiveStreamsRef.current;
    const topicsToUnsubscribe = Array.from(currentTopics).filter((topic) => !nextTopics.has(topic));
    const topicsToSubscribe = Array.from(nextTopics).filter((topic) => !currentTopics.has(topic));

    if (topicsToUnsubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'unsubscribe', args: topicsToUnsubscribe, req_id: String(Date.now()) }));
    }

    if (topicsToSubscribe.length > 0) {
      ws.send(JSON.stringify({ op: 'subscribe', args: topicsToSubscribe, req_id: String(Date.now()) }));
    }

    bybitInverseActiveStreamsRef.current = nextTopics;
    setChartPanes((current) =>
      current.map((pane) => (getSymbolVenue(pane.symbol) === 'bybit-inverse' ? { ...pane, feedStatus: 'live' } : pane))
    );
  }, [paneMarketRequestKey]);

  // Yahoo instruments use a server-side polling relay because Yahoo does not expose
  // a supported public WebSocket. The relay emits 1-minute bars, which this
  // effect rolls up into whatever timeframe each pane is on.
  useEffect(() => {
    const nextSymbols = Array.from(
      new Set(
        paneStatesRef.current
          .filter((pane) => isYahooFinanceVenue(getSymbolVenue(pane.symbol)))
          .map((pane) => stripExchangePrefix(pane.symbol))
      )
    ).sort();

    const currentSymbols = Array.from(stockActiveSymbolsRef.current).sort();
    if (nextSymbols.join(',') === currentSymbols.join(',')) {
      return;
    }

    stockEventSourceRef.current?.close();
    stockActiveSymbolsRef.current = new Set(nextSymbols);

    if (nextSymbols.length === 0) {
      return;
    }

    setChartPanes((current) =>
      current.map((pane) => (isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ? { ...pane, feedStatus: 'connecting' } : pane))
    );

    const es = new EventSource(`${STOCK_STREAM_ENDPOINT}?symbols=${nextSymbols.join(',')}`);
    stockEventSourceRef.current = es;

    es.onerror = () => {
      setChartPanes((current) =>
        current.map((pane) => (isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ? { ...pane, feedStatus: 'offline' } : pane))
      );
    };

    es.onmessage = (event) => {
      let payload: {
        type?: string;
        symbols?: string[];
        message?: string;
        symbol?: string;
        time?: number;
        open?: number;
        high?: number;
        low?: number;
        close?: number;
        volume?: number;
      };

      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      if (payload.type === 'subscribed') {
        setChartPanes((current) =>
          current.map((pane) => (isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ? { ...pane, feedStatus: 'live' } : pane))
        );
        return;
      }

      if (payload.type === 'error') {
        setChartPanes((current) =>
          current.map((pane) => (isYahooFinanceVenue(getSymbolVenue(pane.symbol)) ? { ...pane, feedStatus: 'offline' } : pane))
        );
        return;
      }

      if (
        payload.type !== 'bar' ||
        payload.symbol === undefined ||
        !Number.isFinite(payload.time) ||
        !Number.isFinite(payload.open) ||
        !Number.isFinite(payload.high) ||
        !Number.isFinite(payload.low) ||
        !Number.isFinite(payload.close) ||
        !Number.isFinite(payload.volume)
      ) {
        return;
      }

      const bar = payload as Required<typeof payload>;

      setChartPanes((previous) =>
        previous.map((pane) => {
          if (!isYahooFinanceVenue(getSymbolVenue(pane.symbol)) || stripExchangePrefix(pane.symbol) !== payload.symbol) return pane;

          const intervalMs = TIMEFRAME_INTERVAL_MS[pane.timeframe] ?? MINUTE_MS;
          const bucketStart = Math.floor(bar.time / intervalMs) * intervalMs;
          const updated = [...pane.candles];
          const lastCandle = updated[updated.length - 1];
          const currentRange = pane.viewRange;
          const wasPinnedToLatest = currentRange.endIndex >= pane.candles.length;
          const futureBars = Math.max(0, currentRange.endIndex - pane.candles.length);
          let nextViewRange = currentRange;

          if (lastCandle && lastCandle.time === bucketStart) {
            updated[updated.length - 1] = {
              time: bucketStart,
              open: lastCandle.open,
              high: Math.max(lastCandle.high, bar.high),
              low: Math.min(lastCandle.low, bar.low),
              close: bar.close,
              volume: lastCandle.volume + bar.volume,
            };
          } else if (!lastCandle || bucketStart > lastCandle.time) {
            updated.push({
              time: bucketStart,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              volume: bar.volume,
            });

            if (wasPinnedToLatest) {
              const nextStartIndex = clamp(
                updated.length + futureBars - currentRange.candlesPerView,
                0,
                getMaxStartIndex(updated.length, currentRange.candlesPerView)
              );

              nextViewRange = {
                ...currentRange,
                startIndex: nextStartIndex,
                endIndex: nextStartIndex + currentRange.candlesPerView,
              };
            }
          } else {
            return pane; // Stale/out-of-order 1-minute bar for an already-closed bucket.
          }

          return { ...pane, candles: updated, viewRange: nextViewRange };
        })
      );
    };
  }, [paneMarketRequestKey]);

  useEffect(() => {
    return () => {
      stockEventSourceRef.current?.close();
    };
  }, []);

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

    if (chartArea.width <= 0 || chartArea.height <= 0) return 'outside';

    if (x >= right && y >= chartArea.top && y <= bottom) return 'price-scale';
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
      setRailZoomMarquee(null);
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
        if (!pane?.candles.length || drawing.anchors.every((anchor) => Number.isFinite(anchor.time))) {
          return drawing;
        }

        changed = true;
        return {
          ...drawing,
          anchors: drawing.anchors.map((anchor) =>
            Number.isFinite(anchor.time) ? anchor : attachAnchorTime(drawing.paneIndex, anchor)
          ),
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
        ? indicatorLines.map((line) => line.values[index])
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

    const matchesSurface = (drawing: ChartDrawing) => (drawing.indicatorId ?? null) === indicatorId;
    const selectedDrawing = drawingsRef.current.find(
      (drawing) =>
        drawing.id === selectedDrawingIdRef.current && drawing.paneIndex === paneIndex && matchesSurface(drawing)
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

    const pane = paneStatesRef.current[paneIndex];
    const drawingsForPane = drawingsRef.current
      .filter(
        (drawing) =>
          drawing.paneIndex === paneIndex &&
          matchesSurface(drawing) &&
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
      isAuthenticated && !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none'
        ? getDrawingHitResult(paneIndex, x, y)
        : null;
    const drawingHoverTarget =
      isAuthenticated && area === 'plot'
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

    if (canvas) {
      canvas.dataset.pointerArea = area;
      canvas.dataset.drawingHoverTarget = drawingHoverTarget ?? 'none';
      canvas.style.cursor =
        isAuthenticated && activeDrawingTool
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
      isAuthenticated && !activeDrawingTool && area === 'plot' && activeDrawingDrag.mode === 'none'
        ? getDrawingHitResult(paneIndex, x, y, indicatorId)
        : null;
    const drawingHoverTarget =
      isAuthenticated && area === 'plot'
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

    if (canvas) {
      canvas.dataset.pointerArea = area;
      canvas.dataset.drawingHoverTarget = drawingHoverTarget ?? 'none';
      canvas.style.cursor =
        isAuthenticated && activeDrawingTool
          ? 'crosshair'
          : activeDrawingDrag.mode !== 'none' &&
              activeDrawingDrag.paneIndex === paneIndex &&
              activeDrawingDrag.indicatorId === indicatorId
            ? 'grabbing'
            : isAuthenticated && drawingHoverTarget
              ? getCanvasCursorForState('none', area, drawingHoverTarget)
              : getCursorToolCanvasCursor();
    }

    if (currentLegendIndex !== nextLegendIndex) {
      requestLegendRender();
    }
  };

  const getIndicatorPanePointerArea = (
    x: number,
    y: number,
    width: number,
    height: number,
    isLastIndicatorPane: boolean
  ): ChartPointerArea => {
    const { chartArea } = getIndicatorPaneVisualLayout(width, height, isLastIndicatorPane);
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
  const clearDrawingInteractionState = (paneIndex = activePaneIndex) => {
    setActiveDrawingTool(null);
    setActiveDrawingMenu(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setPendingDrawing(null);
    setSelectedDrawingId(null);
    setDrawingTextEditor(null);
    freehandDrawingRef.current = null;
    measureDrawingDragRef.current = null;
    drawingDragRef.current = createDrawingDragState(paneIndex);
  };
  const setStoredDrawingMagnetMode = (mode: DrawingMagnetMode) => {
    setDrawingMagnetMode(mode);
    try {
      window.localStorage.setItem(DRAWING_MAGNET_MODE_STORAGE_KEY, mode);
    } catch {
      // storage unavailable
    }
  };
  const selectDrawingMagnetMode = (mode: DrawingMagnetMode) => {
    if (!isAuthenticated) {
      clearDrawingInteractionState();
      return;
    }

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
    if (!isAuthenticated) {
      clearDrawingInteractionState();
      return;
    }

    setOpenMenu(null);
    setHeaderPanel(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setActiveDrawingMenu((current) => (current === menu ? null : menu));
  };
  const selectCursorTool = (tool: CursorToolId) => {
    if (!isAuthenticated) return;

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
    if (!isAuthenticated) {
      clearDrawingInteractionState();
      return;
    }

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

  useEffect(() => {
    if (isAuthenticated) {
      wasAuthenticatedRef.current = true;
      return;
    }

    if (!wasAuthenticatedRef.current) return;

    wasAuthenticatedRef.current = false;
    clearDrawingInteractionState(activePaneIndex);
    drawingToolbarDragRef.current = null;
    setDrawingToolbarPosition(null);
  }, [activePaneIndex, isAuthenticated]);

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
    setDrawings((current) => [...current, drawing]);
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
        setDrawings((current) => current.filter((item) => item.id !== editor.drawingId));
        setSelectedDrawingId((current) => (current === editor.drawingId ? null : current));
      }
    }
    setDrawingTextEditor(null);
  };
  const updateDrawingTextEditorValue = (value: string) => {
    const editor = drawingTextEditorRef.current;
    if (!editor) return;

    setDrawings((current) =>
      current.map((drawing) => {
        if (drawing.id !== editor.drawingId) return drawing;

        if (drawing.kind === 'table' && editor.cellRow !== undefined && editor.cellCol !== undefined) {
          const rows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
          const cols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
          const cells = resizeTableCells(drawing.tableCells, rows, cols);
          if (cells[editor.cellRow]) cells[editor.cellRow]![editor.cellCol] = value.slice(0, 200);
          return { ...drawing, tableCells: cells, updatedAt: Date.now() };
        }

        return { ...drawing, text: value.slice(0, 500), showText: true, updatedAt: Date.now() };
      })
    );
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
    if (!isAuthenticated || !selectedDrawingId) return;

    setDrawings((current) =>
      current.map((drawing) =>
        drawing.id === selectedDrawingId ? updater({ ...drawing, anchors: cloneDrawingAnchors(drawing.anchors) }) : drawing
      )
    );
  };
  const patchSelectedDrawing = (updates: Partial<ChartDrawing>) => {
    updateSelectedDrawing((drawing) => ({ ...drawing, ...updates, updatedAt: Date.now() }));
  };
  const updateSelectedDrawingAnchor = (anchorIndex: number, updates: Partial<ChartDrawingAnchor>) => {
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
    if (!isAuthenticated || !selectedDrawingId) return;

    setDrawings((current) =>
      current.map((drawing) =>
        drawing.id === selectedDrawingId
          ? { ...drawing, locked: !drawing.locked, updatedAt: Date.now() }
          : drawing
      )
    );
  };
  const removeSelectedDrawing = () => {
    if (!isAuthenticated || !selectedDrawingId) return;

    const selectedDrawing = drawingsRef.current.find((drawing) => drawing.id === selectedDrawingId);
    if (selectedDrawing?.locked) {
      setDrawingToolbarStatus('Unlock drawing to delete it');
      return;
    }

    setDrawings((current) => current.filter((drawing) => drawing.id !== selectedDrawingId));
    setSelectedDrawingId(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
    setPendingDrawing(null);
    drawingDragRef.current = createDrawingDragState(activePaneIndex);
  };
  const duplicateSelectedDrawing = () => {
    if (!isAuthenticated || !selectedDrawingId) return;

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

    setDrawings((current) => {
      const next = [...current];
      const insertIndex = current.findIndex((drawing) => drawing.id === selectedDrawingId);
      next.splice(insertIndex >= 0 ? insertIndex + 1 : current.length, 0, duplicate);
      return next;
    });
    setSelectedDrawingId(duplicate.id);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('Drawing cloned');
  };
  const copySelectedDrawing = async () => {
    if (!isAuthenticated || !selectedDrawingId) return;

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
    if (!isAuthenticated || !selectedDrawingId) return;

    setDrawings((current) => {
      const drawing = current.find((candidate) => candidate.id === selectedDrawingId);
      if (!drawing) return current;

      const remaining = current.filter((candidate) => candidate.id !== selectedDrawingId);
      return direction === 'front' ? [...remaining, drawing] : [drawing, ...remaining];
    });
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
      const maxVisible = Math.min(MAX_VISIBLE_BARS, candleCount + MAX_FUTURE_BARS);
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
    setRailZoomMarquee(null);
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
    setRailZoomMarquee(null);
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
    event: React.WheelEvent<HTMLCanvasElement>,
    surface: IndicatorSurfaceTarget | null = null
  ) => {
    const pane = paneStatesRef.current[paneIndex];
    setActivePaneIndex(paneIndex);
    if (!pane?.candles.length) return;
    event.preventDefault();

    const rect = event.currentTarget.getBoundingClientRect();
    const { chartArea } = chartBoundsRefs.current[paneIndex] ?? createDefaultChartBounds();
    const chartWidth = chartArea.width || getEstimatedChartWidth(paneIndex);
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const area = surface
      ? getIndicatorPanePointerArea(x, y, rect.width, rect.height, surface.isLast)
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
        Math.min(getMaxVisibleBarsForWidth(chartWidth), pane.candles.length + MAX_FUTURE_BARS)
      )
    );
    const mouseRatio = clamp((event.clientX - rect.left - chartArea.left) / chartWidth, 0, 1);
    const pointerIndex = pane.viewRange.startIndex + mouseRatio * pane.viewRange.candlesPerView;
    const newStartIndex = pointerIndex - newCandlesPerView * mouseRatio;

    updatePaneState(paneIndex, (currentPane) => {
      const viewRange = normalizeViewRange(newStartIndex, newCandlesPerView, currentPane.candles.length);

      return {
        ...currentPane,
        manualPriceRange: getLockedPriceRangeForView(currentPane, viewRange),
        viewRange,
      };
    });
  };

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
      ? getIndicatorPanePointerArea(x, y, rect.width, rect.height, surface.isLast)
      : getPointerArea(paneIndex, x, y);

    if (area === 'outside') return;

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
      setRailZoomMarquee({ paneIndex, left: x, top: y, width: 0, height: 0 });
      event.preventDefault();
      return;
    }

    if (area === 'plot' && isAuthenticated && activeDrawingTool) {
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

    if (area === 'plot' && isAuthenticated && cursorTool === 'eraser') {
      const drawingHit = getDrawingHitResult(paneIndex, x, y, surfaceId);
      if (drawingHit && !drawingHit.drawing.locked) {
        setDrawings((current) => current.filter((drawing) => drawing.id !== drawingHit.drawing.id));
        setSelectedDrawingId((current) => (current === drawingHit.drawing.id ? null : current));
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        event.preventDefault();
        return;
      }
    } else if (area === 'plot' && isAuthenticated) {
      const drawingHit = getDrawingHitResult(paneIndex, x, y, surfaceId);
      if (drawingHit) {
        setSelectedDrawingId(drawingHit.drawing.id);
        setActiveDrawingToolbarMenu(null);
        setDrawingToolbarStatus('');
        setActiveDrawingTool(null);
        setPendingDrawing(null);

        if (event.detail >= 2 && hasInlineTextEditor(drawingHit.drawing.kind) && !drawingHit.drawing.locked) {
          const cell = getTableCellAtPoint(drawingHit.drawing, paneIndex, x, y);
          if (drawingHit.drawing.kind !== 'table' || cell) {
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
      setRailZoomMarquee(null);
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
    const pane = paneStatesRef.current[paneIndex];
    if (!pane) return;

    const surfaceId = surface?.indicatorId ?? null;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const area = surface
      ? getIndicatorPanePointerArea(x, y, rect.width, rect.height, surface.isLast)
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
      setRailZoomMarquee({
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
      isAuthenticated &&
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
      isAuthenticated &&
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
      isAuthenticated &&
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
    if (!isAuthenticated && drawingDrag.mode !== 'none') {
      drawingDragRef.current = createDrawingDragState(paneIndex);
    }

    if (
      isAuthenticated &&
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

        setDrawings((current) =>
          current.map((drawing) => {
            if (drawing.id !== drawingDrag.drawingId || drawing.locked) return drawing;

            let nextAnchors = cloneDrawingAnchors(drawingDrag.startAnchors);
            if (drawingDrag.mode === 'body') {
              nextAnchors = nextAnchors.map((anchor) => ({
                logicalIndex:
                  isHorizontalDrawingTool(drawing.kind) ? anchor.logicalIndex : anchor.logicalIndex + logicalDelta,
                price: translatePriceByScaleDelta(anchor.price, scaleDelta, priceScaleMode, priceScaleBase),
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
          })
        );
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
        const maxStartIndex = getMaxStartIndex(pane.candles.length, startViewRange.candlesPerView);
        const newStartIndex = clamp(startViewRange.startIndex - candlesDelta, 0, maxStartIndex);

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

  const beginTouchPan = (paneIndex: number, point: ChartTouchPoint, pane: ChartPaneState) => {
    touchGestureRef.current = {
      mode: 'pan',
      paneIndex,
      startX: point.x,
      startViewRange: pane.viewRange,
      startDistance: 0,
      startMidX: point.x,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: 'chart-pan' }));
  };

  const beginTouchPinch = (
    paneIndex: number,
    firstPoint: ChartTouchPoint,
    secondPoint: ChartTouchPoint,
    pane: ChartPaneState
  ) => {
    const midpoint = getTouchMidpoint(firstPoint, secondPoint);

    touchGestureRef.current = {
      mode: 'pinch',
      paneIndex,
      startX: midpoint.x,
      startViewRange: pane.viewRange,
      startDistance: Math.max(1, getTouchDistance(firstPoint, secondPoint)),
      startMidX: midpoint.x,
    };
    updatePaneState(paneIndex, (currentPane) => ({ ...currentPane, dragMode: 'chart-pan' }));
  };

  const endTouchGesture = (paneIndex: number) => {
    touchGestureRef.current = createTouchGestureState(paneIndex);
    updatePaneState(paneIndex, (pane) => ({ ...pane, dragMode: 'none' }));
  };

  const handleTouchStart = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    const pane = paneStatesRef.current[paneIndex];
    setActivePaneIndex(paneIndex);
    if (!pane?.candles.length) return;

    const points = getCanvasTouchPoints(event);
    const firstPoint = points[0];
    if (!firstPoint) return;

    if (points.length >= 2 && points[1]) {
      const midpoint = getTouchMidpoint(firstPoint, points[1]);
      if (!isChartNavigationArea(getPointerArea(paneIndex, midpoint.x, midpoint.y))) return;

      beginTouchPinch(paneIndex, firstPoint, points[1], pane);
      updatePaneHoverAtPoint(paneIndex, midpoint.x, midpoint.y, 'plot', event.currentTarget);
      return;
    }

    const area = getPointerArea(paneIndex, firstPoint.x, firstPoint.y);
    if (!isChartNavigationArea(area)) return;

    beginTouchPan(paneIndex, firstPoint, pane);
    updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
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
      const midpoint = getTouchMidpoint(firstPoint, points[1]);
      const area = getPointerArea(paneIndex, midpoint.x, midpoint.y);
      if (!isChartNavigationArea(area) && gesture.mode !== 'pinch') return;

      if (gesture.mode !== 'pinch' || gesture.paneIndex !== paneIndex) {
        beginTouchPinch(paneIndex, firstPoint, points[1], pane);
        return;
      }

      const chartWidth = chartArea.width || getEstimatedChartWidth(paneIndex);
      const distance = Math.max(1, getTouchDistance(firstPoint, points[1]));
      const distanceScale = clamp(gesture.startDistance / distance, 0.18, 5);
      const newCandlesPerView = Math.round(
        clamp(
          gesture.startViewRange.candlesPerView * distanceScale,
          MIN_VISIBLE_BARS,
          Math.min(getMaxVisibleBarsForWidth(chartWidth), pane.candles.length + MAX_FUTURE_BARS)
        )
      );
      const startRatio = clamp((gesture.startMidX - chartArea.left) / Math.max(1, chartWidth), 0, 1);
      const currentRatio = clamp((midpoint.x - chartArea.left) / Math.max(1, chartWidth), 0, 1);
      const anchorIndex = gesture.startViewRange.startIndex + startRatio * gesture.startViewRange.candlesPerView;
      const newStartIndex = anchorIndex - newCandlesPerView * currentRatio;

      updatePaneState(paneIndex, (currentPane) => {
        const viewRange = normalizeViewRange(newStartIndex, newCandlesPerView, currentPane.candles.length);

        return {
          ...currentPane,
          manualPriceRange: getLockedPriceRangeForView(currentPane, viewRange),
          viewRange,
        };
      });
      updatePaneHoverAtPoint(paneIndex, midpoint.x, midpoint.y, area === 'outside' ? 'plot' : area, event.currentTarget);
      return;
    }

    if (gesture.mode === 'pinch' && gesture.paneIndex === paneIndex) {
      beginTouchPan(paneIndex, firstPoint, pane);
      return;
    }

    const area = getPointerArea(paneIndex, firstPoint.x, firstPoint.y);
    if (!isChartNavigationArea(area) && gesture.mode !== 'pan') return;

    if (gesture.mode !== 'pan' || gesture.paneIndex !== paneIndex) {
      beginTouchPan(paneIndex, firstPoint, pane);
      return;
    }

    const candleWidth = chartArea.width / Math.max(1, gesture.startViewRange.candlesPerView);
    const candlesDelta = (firstPoint.x - gesture.startX) / Math.max(1, candleWidth);
    const maxStartIndex = getMaxStartIndex(pane.candles.length, gesture.startViewRange.candlesPerView);
    const newStartIndex = clamp(gesture.startViewRange.startIndex - candlesDelta, 0, maxStartIndex);

    updatePaneState(paneIndex, (currentPane) => ({
      ...currentPane,
      viewRange: {
        ...gesture.startViewRange,
        startIndex: newStartIndex,
        endIndex: newStartIndex + gesture.startViewRange.candlesPerView,
      },
    }));
    updatePaneHoverAtPoint(paneIndex, firstPoint.x, firstPoint.y, area, event.currentTarget);
  };

  const handleTouchEnd = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    const pane = paneStatesRef.current[paneIndex];
    const points = getCanvasTouchPoints(event);
    const firstPoint = points[0];

    if (pane?.candles.length && firstPoint) {
      beginTouchPan(paneIndex, firstPoint, pane);
      return;
    }

    endTouchGesture(paneIndex);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
  };

  const handleTouchCancel = (paneIndex: number, event: React.TouchEvent<HTMLCanvasElement>) => {
    endTouchGesture(paneIndex);
    resetPaneHoverState(paneIndex);
    event.currentTarget.dataset.pointerArea = 'outside';
    event.currentTarget.dataset.drawingHoverTarget = 'none';
    event.currentTarget.style.cursor = getCanvasCursorForState('none', 'outside');
  };

  const drawLinePath = (
    ctx: CanvasRenderingContext2D,
    points: Array<{ x: number; y: number }>,
    strokeStyle: string,
    lineWidth = 2
  ) => {
    if (points.length < 2) return;

    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.stroke();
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
      ctx.font = `${drawing.textItalic ? 'italic ' : ''}${drawing.textBold ? '700' : '500'} ${drawing.textSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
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

      if (points.length < getRequiredDrawingAnchorCount(drawing.kind)) return;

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

      if (isChannelDrawingTool(drawing.kind)) {
        const fillSegments =
          drawing.kind === 'regression-trend' && renderedSegments[1] && renderedSegments[2]
            ? [renderedSegments[1], renderedSegments[2]]
            : renderedSegments[0] && renderedSegments[1]
              ? [renderedSegments[0], renderedSegments[1]]
              : null;
        if (fillSegments) {
          ctx.save();
          ctx.fillStyle = hexToRgba(drawing.color, drawing.opacity * 0.12);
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

    const visiblePaneDrawings = isAuthenticated
      ? drawings.filter(
          (drawing) =>
            drawing.paneIndex === paneIndex &&
            (drawing.indicatorId ?? null) === surfaceId &&
            shouldRenderDrawingForTimeframe(drawing, timeframe)
        )
      : [];

    visiblePaneDrawings
      .forEach((drawing) => drawDrawing(drawing, drawing.id === selectedDrawingId));

    if (
      isAuthenticated &&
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

    canvas.dataset.backgroundMode = chartSettings.backgroundMode;
    canvas.dataset.backgroundTopColor = palette.canvasTop;
    canvas.dataset.backgroundBottomColor = palette.canvasBottom;
    canvas.dataset.crosshairColor = palette.crosshair;
    canvas.dataset.horizontalGridColor = horizontalGridColor;
    canvas.dataset.horizontalGridVisible =
      chartSettings.showGridLines && chartSettings.showHorizontalGridLines ? 'true' : 'false';
    canvas.dataset.verticalGridColor = verticalGridColor;
    canvas.dataset.verticalGridVisible =
      chartSettings.showGridLines && chartSettings.showVerticalGridLines ? 'true' : 'false';
    canvas.dataset.candleUpColor = candleUpColor;
    canvas.dataset.candleDownColor = candleDownColor;
    canvas.dataset.candleUpBorderColor = candleUpBorderColor;
    canvas.dataset.candleDownBorderColor = candleDownBorderColor;
    canvas.dataset.candleUpWickColor = candleUpWickColor;
    canvas.dataset.candleDownWickColor = candleDownWickColor;
    canvas.dataset.candleColorSource = chartSettings.colorBarsBasedOnPreviousClose ? 'previous-close' : 'open-close';
    canvas.dataset.candleBodiesVisible = chartSettings.showCandleBodies ? 'true' : 'false';
    canvas.dataset.candleBordersVisible = chartSettings.showCandleBorders ? 'true' : 'false';
    canvas.dataset.candleWicksVisible = chartSettings.showCandleWicks ? 'true' : 'false';
    canvas.dataset.scaleTextSize = clamp(chartSettings.scaleTextSize, 10, 18).toString();
    canvas.dataset.watermarkColor = watermarkColor;
    canvas.dataset.watermarkVisible = chartSettings.showWatermark ? 'true' : 'false';

    if (candles.length === 0) return;

    const paneVisibleIndicators = getVisibleIndicatorsForPane(paneIndex);
    const paneVisibleVolumeIndicator = paneVisibleIndicators.find(
      (indicator) => getIndicatorDefinition(indicator.definitionId).pane === 'volume'
    );
    const paneVisibleOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
    const paneShowVolume = chartSettings.showVolumePane && paneVisibleVolumeIndicator !== undefined;
    const hasExternalIndicatorPanes = paneVisibleOscillatorIndicators.length > 0;
    const externalIndicatorBottomAxisHeight = hasExternalIndicatorPanes ? (canvasWidth < 520 ? 31 : 38) : 0;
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
    });
    const configuredScaleTextSize = clamp(
      Number.isFinite(chartSettings.scaleTextSize) ? chartSettings.scaleTextSize : DEFAULT_CHART_SETTINGS.scaleTextSize,
      10,
      18
    );
    const axisFontSize = clamp(configuredScaleTextSize - (compactChart ? 1 : 0), 10, 18);
    const indicatorPaneFontSize = clamp(axisFontSize - 1, 10, 17);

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
      (indicator) => getIndicatorDefinition(indicator.definitionId).pane === 'price'
    );
    const indicatorPrices = visiblePriceIndicators.flatMap((indicator) => {
      const computed = activeIndicatorSeries[indicator.id];
      if (!computed) return [];

      return computed.lines.flatMap((line) =>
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
    const minPrice = Math.min(...rangePrices);
    const maxPrice = Math.max(...rangePrices);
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
      chartBoundsRefs.current[paneIndex] = {
        minPrice: minPaddedPrice,
        maxPrice: maxPaddedPrice,
        priceScaleBase,
        chartArea,
        crosshairAreas,
        timeScaleArea,
      };
    }

    const scaleValueToY = (value: number) =>
      priceToChartY(value, activePriceRange, chartArea, invertPriceScale);
    const priceToY = (price: number) =>
      scaleValueToY(priceToScaleValue(price, priceScaleMode, priceScaleBase));

    canvas.dataset.priceScaleMin = minPaddedPrice.toString();
    canvas.dataset.priceScaleMax = maxPaddedPrice.toString();
    canvas.dataset.priceScaleMode = priceScaleMode;
    canvas.dataset.priceScaleBase = priceScaleBase.toString();
    canvas.dataset.priceScaleInverted = invertPriceScale ? 'true' : 'false';
    canvas.dataset.priceChartOnly = scalePriceChartOnly ? 'true' : 'false';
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
    const timeTicks = createTimelineTicks(viewRange, candles, timeframe, chartArea.width, narrowChart)
      .map((tick) => ({
        ...tick,
        x: xForIndex(tick.index),
      }))
      .filter((tick) => isVerticalPlotStrokeVisible(tick.x, chartArea, dpr));
    const drawingPriceLabels: Array<{ y: number; price: number; color: string; selected: boolean }> = [];
    const drawingTimeLabels: Array<{ x: number; time: number; color: string }> = [];

    ctx.save();
    clipToPlotArea(ctx, chartArea, dpr);

    ctx.font = getCanvasFont(axisFontSize);
    ctx.lineWidth = 1;

    if (chartSettings.showGridLines && chartSettings.showHorizontalGridLines) {
      for (const scaleValue of priceTickInfo.ticks) {
        const y = scaleValueToY(scaleValue);
        if (y < chartArea.top || y > chartArea.top + chartArea.height) continue;

        const alignedY = Math.round(y) + 0.5;
        ctx.strokeStyle = palette.grid;
        ctx.beginPath();
        ctx.moveTo(chartArea.left, alignedY);
        ctx.lineTo(chartArea.left + chartArea.width, alignedY);
        ctx.stroke();
      }
    }

    if (chartSettings.showGridLines && chartSettings.showVerticalGridLines) {
      for (const tick of timeTicks) {
        const alignedX = Math.round(tick.x) + 0.5;
        ctx.strokeStyle = verticalGridColor;
        ctx.beginPath();
        ctx.moveTo(alignedX, chartArea.top);
        ctx.lineTo(alignedX, chartArea.top + chartArea.height);
        ctx.stroke();
      }
    }

    if (chartSettings.showWatermark) {
      ctx.save();
      ctx.fillStyle = hexToRgba(watermarkColor, theme === 'dark' ? 0.1 : 0.075);
      ctx.font = getCanvasFont(clamp(chartArea.width * 0.075, 30, 76), CHART_AXIS_FONT_FAMILY, '700');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        formatSymbol(pane.symbol, symbolSearchOptions),
        chartArea.left + chartArea.width / 2,
        chartArea.top + chartArea.height / 2
      );
      ctx.restore();
    }

    const closePoints = visibleIndexedCandles.map(({ candle, index }) => ({
      x: xForIndex(index),
      y: priceToY(candle.close),
    }));

    const drawAreaFill = (points: Array<{ x: number; y: number }>, topColor: string, lineColor: string) => {
      if (points.length === 0) return;
      const areaFill = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.top + chartArea.height);
      areaFill.addColorStop(0, topColor);
      areaFill.addColorStop(1, hexToRgba(topColor, 0));

      ctx.fillStyle = areaFill;
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.lineTo(points[points.length - 1].x, chartArea.top + chartArea.height);
      ctx.lineTo(points[0].x, chartArea.top + chartArea.height);
      ctx.closePath();
      ctx.fill();
      drawLinePath(ctx, points, lineColor, 2.2);
    };

    const isUpCandle = (candle: Candle, index: number) =>
      chartSettings.colorBarsBasedOnPreviousClose
        ? candle.close >= (renderCandles[index - 1]?.close ?? candle.open)
        : candle.close >= candle.open;

    const drawCandleBodies = (
      items: Array<{ candle: Candle; index: number }>,
      bodyMode: 'filled' | 'hollow-by-trend'
    ) => {
      items.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        const highY = priceToY(candle.high);
        const lowY = priceToY(candle.low);
        const openY = priceToY(candle.open);
        const closeY = priceToY(candle.close);
        const isBullishBody = candle.close >= candle.open;
        const isUp = isUpCandle(candle, index);
        const bodyColor = isUp ? candleUpColor : candleDownColor;
        const borderColor = isUp ? candleUpBorderColor : candleDownBorderColor;
        const wickColor = isUp ? candleUpWickColor : candleDownWickColor;

        if (chartSettings.showCandleWicks) {
          ctx.strokeStyle = wickColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, highY);
          ctx.lineTo(x, lowY);
          ctx.stroke();
        }

        const bodyHeight = Math.max(1, Math.abs(closeY - openY));
        const bodyY = Math.min(openY, closeY);
        const hollow = bodyMode === 'hollow-by-trend' && isBullishBody;
        const bodyX = x - candleWidth / 2;

        if (chartSettings.showCandleBodies && !hollow) {
          ctx.fillStyle = bodyColor;
          ctx.fillRect(bodyX, bodyY, candleWidth, bodyHeight);
        } else if (chartSettings.showCandleBodies && hollow && !chartSettings.showCandleBorders) {
          ctx.fillStyle = hexToRgba(bodyColor, 0.16);
          ctx.fillRect(bodyX, bodyY, candleWidth, bodyHeight);
        }

        if (chartSettings.showCandleBorders) {
          ctx.strokeStyle = borderColor;
          ctx.lineWidth = 1.4;
          ctx.strokeRect(
            bodyX + 0.7,
            bodyY + 0.7,
            Math.max(0, candleWidth - 1.4),
            Math.max(0, bodyHeight - 1.4)
          );
        }
      });
    };

const drawVolumeScaledCandles = (items: Array<{ candle: Candle; index: number }>) => {
const maxVolume = Math.max(...items.map(({ candle }) => candle.volume), 1);
items.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        const highY = priceToY(candle.high);
        const lowY = priceToY(candle.low);
        const openY = priceToY(candle.open);
        const closeY = priceToY(candle.close);
        const isBullish = isUpCandle(candle, index);
        const width = clamp((candle.volume / maxVolume) * candleSpacing * 0.92, 1, candleSpacing * 0.92);

        if (chartSettings.showCandleWicks) {
          ctx.strokeStyle = isBullish ? candleUpWickColor : candleDownWickColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, highY);
          ctx.lineTo(x, lowY);
          ctx.stroke();
        }

        const bodyHeight = Math.max(1, Math.abs(closeY - openY));
        const bodyY = Math.min(openY, closeY);
        if (chartSettings.showCandleBodies) {
          ctx.fillStyle = isBullish ? candleUpColor : candleDownColor;
          ctx.fillRect(x - width / 2, bodyY, width, bodyHeight);
        }
        if (chartSettings.showCandleBorders) {
          ctx.strokeStyle = isBullish ? candleUpBorderColor : candleDownBorderColor;
          ctx.strokeRect(x - width / 2 + 0.5, bodyY + 0.5, Math.max(0, width - 1), Math.max(0, bodyHeight - 1));
        }
});
};

const drawVolumeFootprints = (items: Array<{ candle: Candle; index: number }>) => {
if (items.length === 0) return;

const targetRowPixels = compactChart ? 12 : 14;
const scaleRowSize = paddedPriceRange * (targetRowPixels / Math.max(1, chartArea.height));
const footprintWidth = Math.min(88, Math.max(1, candleSpacing * 0.9));
const halfWidth = footprintWidth / 2;
const showRowText = candleSpacing >= 44;
const showSummary = candleSpacing >= 56;
const footprintFontSize = clamp(candleSpacing * 0.14, 8, 11);

ctx.save();
ctx.font = getCanvasFont(footprintFontSize);
ctx.textBaseline = 'middle';

items.forEach(({ candle, index }) => {
const rowSize = getPriceDeltaForScaleStep(
candle.close,
scaleRowSize,
priceScaleMode,
priceScaleBase
);
const footprint = computeVolumeFootprint(candle, renderCandles[index - 1], rowSize, {
imbalancePercent: 300,
maxRows: 72,
valueAreaPercent: 70,
});
if (!footprint) return;

const x = xForIndex(index);
const left = x - halfWidth;
const right = x + halfWidth;
const highY = priceToY(candle.high);
const lowY = priceToY(candle.low);
const openY = priceToY(candle.open);
const closeY = priceToY(candle.close);
const trendColor = candle.close >= candle.open ? palette.green : palette.red;

ctx.strokeStyle = hexToRgba(trendColor, 0.7);
ctx.lineWidth = 1;
ctx.beginPath();
ctx.moveTo(x, highY);
ctx.lineTo(x, lowY);
ctx.stroke();

const bodyTop = Math.min(openY, closeY);
const bodyHeight = Math.max(1, Math.abs(closeY - openY));
ctx.strokeStyle = hexToRgba(trendColor, 0.68);
ctx.strokeRect(x - Math.max(1, footprintWidth * 0.08), bodyTop, Math.max(2, footprintWidth * 0.16), bodyHeight);

footprint.rows.forEach((row, rowIndex) => {
const rowTopRaw = priceToY(row.priceHigh);
const rowBottomRaw = priceToY(row.priceLow);
const top = Math.max(chartArea.top, Math.min(rowTopRaw, rowBottomRaw));
const bottom = Math.min(chartArea.top + chartArea.height, Math.max(rowTopRaw, rowBottomRaw));
const height = Math.max(1, bottom - top);
if (bottom < chartArea.top || top > chartArea.top + chartArea.height) return;

const buyIntensity = footprint.maxBuyVolume > 0 ? row.buyVolume / footprint.maxBuyVolume : 0;
const sellIntensity = footprint.maxSellVolume > 0 ? row.sellVolume / footprint.maxSellVolume : 0;
const buyWidth = Math.max(1, halfWidth * buyIntensity);
const sellWidth = Math.max(1, halfWidth * sellIntensity);
const rowCenterY = top + height / 2;
const inValueArea = rowIndex >= footprint.valueAreaLowIndex && rowIndex <= footprint.valueAreaHighIndex;

ctx.fillStyle = inValueArea ? hexToRgba(palette.textBright, theme === 'dark' ? 0.035 : 0.045) : hexToRgba(palette.textBright, 0.018);
ctx.fillRect(left, top, footprintWidth, height);

ctx.fillStyle = hexToRgba(palette.red, 0.1 + sellIntensity * 0.36);
ctx.fillRect(x - sellWidth, top + 0.5, sellWidth, Math.max(1, height - 1));
ctx.fillStyle = hexToRgba(palette.green, 0.1 + buyIntensity * 0.36);
ctx.fillRect(x, top + 0.5, buyWidth, Math.max(1, height - 1));

if (rowIndex === footprint.pocIndex) {
ctx.strokeStyle = hexToRgba(palette.ma, 0.9);
ctx.lineWidth = 1;
ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, footprintWidth - 1), Math.max(1, height - 1));
}

if (row.sellImbalance) {
ctx.strokeStyle = hexToRgba(palette.red, 0.95);
ctx.lineWidth = 2;
ctx.beginPath();
ctx.moveTo(left + 1, top + 1);
ctx.lineTo(left + 1, bottom - 1);
ctx.stroke();
}

if (row.buyImbalance) {
ctx.strokeStyle = hexToRgba(palette.green, 0.95);
ctx.lineWidth = 2;
ctx.beginPath();
ctx.moveTo(right - 1, top + 1);
ctx.lineTo(right - 1, bottom - 1);
ctx.stroke();
}

if (showRowText && height >= 8 && halfWidth >= 18) {
// TradingView highlights imbalanced sides by coloring the number itself.
const neutralText = theme === 'dark' ? 'rgba(255, 250, 255, 0.82)' : 'rgba(31, 22, 51, 0.78)';
ctx.textAlign = 'right';
ctx.fillStyle = row.sellImbalance ? hexToRgba(palette.red, 1) : neutralText;
ctx.fillText(formatCompact(row.sellVolume), x - 3, rowCenterY, halfWidth - 5);
ctx.textAlign = 'left';
ctx.fillStyle = row.buyImbalance ? hexToRgba(palette.green, 1) : neutralText;
ctx.fillText(formatCompact(row.buyVolume), x + 3, rowCenterY, halfWidth - 5);
}
});

const valueAreaHigh = footprint.rows[footprint.valueAreaHighIndex];
const valueAreaLow = footprint.rows[footprint.valueAreaLowIndex];
if (valueAreaHigh && valueAreaLow) {
const vahY = priceToY(valueAreaHigh.priceHigh);
const valY = priceToY(valueAreaLow.priceLow);
ctx.strokeStyle = hexToRgba(palette.textBright, 0.46);
ctx.lineWidth = 1;
ctx.beginPath();
ctx.moveTo(left, vahY);
ctx.lineTo(right, vahY);
ctx.moveTo(left, valY);
ctx.lineTo(right, valY);
ctx.stroke();
}

if (showSummary) {
const summaryY = clamp(priceToY(candle.low) + 12, chartArea.top + 8, chartArea.top + chartArea.height - 8);
const deltaPrefix = footprint.delta > 0 ? '+' : '';
const summaryText = candleSpacing >= 72
? `${formatCompact(footprint.totalVolume)} ${deltaPrefix}${formatCompact(footprint.delta)}`
: `Δ ${deltaPrefix}${formatCompact(footprint.delta)}`;
ctx.fillStyle = hexToRgba(footprint.delta >= 0 ? palette.green : palette.red, 0.9);
ctx.textAlign = 'center';
ctx.fillText(summaryText, x, summaryY, footprintWidth + 18);
}
});

    ctx.restore();
  };

  const drawTimePriceOpportunity = (items: Array<{ candle: Candle; index: number }>) => {
    if (items.length === 0) return;

    const targetRowPixels = compactChart ? 12 : 14;
    const scaleRowSize = paddedPriceRange * (targetRowPixels / Math.max(1, chartArea.height));
    const rangeMidpointPrice = scaleValueToPrice(
      (minPaddedPrice + maxPaddedPrice) / 2,
      priceScaleMode,
      priceScaleBase
    );
    const rowSize = getPriceDeltaForScaleStep(
      rangeMidpointPrice,
      scaleRowSize,
      priceScaleMode,
      priceScaleBase
    );
    const profiles = computeTimePriceOpportunityProfiles(
      items.map(({ candle, index }) => ({ ...candle, sourceIndex: index })),
      rowSize,
      {
        initialBalanceBlockCount: 2,
        maxRows: 84,
        period: getTimePriceOpportunityPeriod(timeframe),
        valueAreaPercent: 70,
      }
    );

    if (profiles.length === 0) return;

    const letterFontSize = clamp(candleSpacing * 0.24, 7, 11);
    const summaryFontSize = clamp(candleSpacing * 0.18, 8, 10);
    const showSummary = !compactChart && candleSpacing >= 5;

    drawLinePath(ctx, closePoints, hexToRgba(palette.line, 0.58), 1.4);

    ctx.save();
    ctx.textBaseline = 'middle';

    profiles.forEach((profile) => {
      const periodLeft = clamp(
        xForIndex(profile.sourceStartIndex) - candleSpacing / 2,
        chartArea.left,
        chartArea.left + chartArea.width
      );
      const periodRight = clamp(
        xForIndex(profile.sourceEndIndex) + candleSpacing / 2,
        chartArea.left,
        chartArea.left + chartArea.width
      );
      const profileWidth = Math.max(1, periodRight - periodLeft);
      const profileInset = clamp(candleSpacing * 0.28, 2, 9);
      const availableWidth = Math.max(1, profileWidth - profileInset * 2);
      const maxRowBlocks = Math.max(1, profile.maxTpoCount);
      const cellWidth = clamp(Math.min(candleSpacing * 0.78, availableWidth / maxRowBlocks), 2.2, 12);
      const profileBodyWidth = Math.min(availableWidth, maxRowBlocks * cellWidth);
      const showLetters = cellWidth >= 7 && letterFontSize >= 7.5 && !compactChart;
      const profileStartX = periodLeft + profileInset;

      ctx.strokeStyle = hexToRgba(palette.gridStrong, theme === 'dark' ? 0.72 : 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(periodLeft + 0.5, chartArea.top);
      ctx.lineTo(periodLeft + 0.5, chartArea.top + chartArea.height);
      ctx.stroke();

      profile.rows.forEach((row, rowIndex) => {
        if (row.tpoCount === 0) return;

        const rowTopRaw = priceToY(row.priceHigh);
        const rowBottomRaw = priceToY(row.priceLow);
        const top = Math.max(chartArea.top, Math.min(rowTopRaw, rowBottomRaw));
        const bottom = Math.min(chartArea.top + chartArea.height, Math.max(rowTopRaw, rowBottomRaw));
        const height = Math.max(1, bottom - top);
        const centerY = top + height / 2;
        const inValueArea = rowIndex >= profile.valueAreaLowIndex && rowIndex <= profile.valueAreaHighIndex;
        const rowWidth = Math.min(profileBodyWidth, row.tpoCount * cellWidth);

        ctx.fillStyle = inValueArea
          ? hexToRgba(palette.textBright, theme === 'dark' ? 0.055 : 0.07)
          : hexToRgba(palette.textBright, 0.022);
        ctx.fillRect(profileStartX, top, rowWidth, height);

        row.letters.forEach((letter, letterIndex) => {
          const blockX = profileStartX + letterIndex * cellWidth;
          if (blockX > periodRight - 1) return;

          const blockIndex = row.blockIndices[letterIndex] ?? letterIndex;
          const blockAlpha = 0.22 + ((blockIndex % 26) / 25) * 0.42;
          const blockColor = blockIndex % 52 < 26 ? palette.green : palette.ma;

          ctx.fillStyle = hexToRgba(blockColor, blockAlpha);
          ctx.fillRect(blockX + 0.5, top + 0.5, Math.max(1, cellWidth - 1), Math.max(1, height - 1));

          if (showLetters && height >= 8) {
            ctx.fillStyle = theme === 'dark' ? 'rgba(246, 248, 255, 0.84)' : 'rgba(18, 27, 38, 0.76)';
            ctx.font = getCanvasFont(letterFontSize);
            ctx.textAlign = 'center';
            ctx.fillText(letter, blockX + cellWidth / 2, centerY, Math.max(1, cellWidth - 1));
          }
        });

        if (rowIndex === profile.pocIndex) {
          ctx.strokeStyle = hexToRgba(palette.ma, 0.95);
          ctx.lineWidth = 1.2;
          ctx.strokeRect(profileStartX + 0.5, top + 0.5, rowWidth, Math.max(1, height - 1));
        }

        if (row.isSinglePrint) {
          ctx.fillStyle = hexToRgba(palette.red, 0.82);
          ctx.fillRect(profileStartX + rowWidth + 1, top + 1, 2, Math.max(1, height - 2));
        }
      });

      const pocRow = profile.rows[profile.pocIndex];
      const valueAreaHigh = profile.rows[profile.valueAreaHighIndex];
      const valueAreaLow = profile.rows[profile.valueAreaLowIndex];
      const labelX = clamp(profileStartX + profileBodyWidth + 4, periodLeft + 18, periodRight - 4);

      ctx.lineWidth = 1;
      if (valueAreaHigh && valueAreaLow) {
        const vahY = priceToY(valueAreaHigh.priceHigh);
        const valY = priceToY(valueAreaLow.priceLow);
        ctx.strokeStyle = hexToRgba(palette.textBright, 0.44);
        ctx.beginPath();
        ctx.moveTo(profileStartX, vahY);
        ctx.lineTo(periodRight, vahY);
        ctx.moveTo(profileStartX, valY);
        ctx.lineTo(periodRight, valY);
        ctx.stroke();
      }

      if (pocRow) {
        const pocY = priceToY((pocRow.priceHigh + pocRow.priceLow) / 2);
        ctx.strokeStyle = hexToRgba(palette.ma, 0.86);
        ctx.beginPath();
        ctx.moveTo(profileStartX, pocY);
        ctx.lineTo(periodRight, pocY);
        ctx.stroke();
      }

      const midpointY = priceToY(profile.midpointPrice);
      ctx.strokeStyle = hexToRgba(palette.textBright, 0.32);
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(profileStartX, midpointY);
      ctx.lineTo(periodRight, midpointY);
      ctx.stroke();
      ctx.setLineDash([]);

      const initialBalanceHighY = priceToY(profile.initialBalanceHigh);
      const initialBalanceLowY = priceToY(profile.initialBalanceLow);
      const initialBalanceX = periodLeft + 2;
      ctx.strokeStyle = hexToRgba(palette.line, 0.76);
      ctx.beginPath();
      ctx.moveTo(initialBalanceX, initialBalanceHighY);
      ctx.lineTo(initialBalanceX, initialBalanceLowY);
      ctx.moveTo(initialBalanceX, initialBalanceHighY);
      ctx.lineTo(initialBalanceX + 5, initialBalanceHighY);
      ctx.moveTo(initialBalanceX, initialBalanceLowY);
      ctx.lineTo(initialBalanceX + 5, initialBalanceLowY);
      ctx.stroke();

      if (showSummary && profileWidth >= 72) {
        const summaryY = clamp(priceToY(profile.high) + 12, chartArea.top + 10, chartArea.top + chartArea.height - 10);
        const pocPrice = pocRow ? (pocRow.priceHigh + pocRow.priceLow) / 2 : profile.close;
        ctx.font = getCanvasFont(summaryFontSize);
        ctx.fillStyle = hexToRgba(palette.textBright, 0.78);
        ctx.textAlign = 'left';
        ctx.fillText(`TPO ${profile.totalTpo}  POC ${formatPrice(pocPrice)}`, profileStartX, summaryY, Math.max(36, periodRight - profileStartX - 4));
      }

      if (profile.hasPoorHigh && profileWidth >= 40) {
        ctx.font = getCanvasFont(summaryFontSize);
        ctx.fillStyle = hexToRgba(palette.red, 0.9);
        ctx.textAlign = 'right';
        ctx.fillText('PH', labelX, priceToY(profile.high) + 6, 22);
      }

      if (profile.hasPoorLow && profileWidth >= 40) {
        ctx.font = getCanvasFont(summaryFontSize);
        ctx.fillStyle = hexToRgba(palette.red, 0.9);
        ctx.textAlign = 'right';
        ctx.fillText('PL', labelX, priceToY(profile.low) - 6, 22);
      }
    });

    ctx.restore();
  };

  const drawBars = (items: Array<{ candle: Candle; index: number }>) => {
const tick = Math.max(2, candleWidth * 0.42);
items.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        const isBullish = isUpCandle(candle, index);
        ctx.strokeStyle = isBullish ? candleUpColor : candleDownColor;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x, priceToY(candle.high));
        ctx.lineTo(x, priceToY(candle.low));
        ctx.moveTo(x - tick, priceToY(candle.open));
        ctx.lineTo(x, priceToY(candle.open));
        ctx.moveTo(x, priceToY(candle.close));
        ctx.lineTo(x + tick, priceToY(candle.close));
        ctx.stroke();
      });
    };

    const drawHighLow = (items: Array<{ candle: Candle; index: number }>) => {
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = Math.max(1.4, candleWidth * 0.3);
      items.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        ctx.beginPath();
        ctx.moveTo(x, priceToY(candle.high));
        ctx.lineTo(x, priceToY(candle.low));
        ctx.stroke();
      });
    };

    const drawColumns = (items: Array<{ candle: Candle; index: number }>) => {
      const bottomY = chartArea.top + chartArea.height;
      items.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        const isBullish = isUpCandle(candle, index);
        const closeY = priceToY(candle.close);
        ctx.fillStyle = hexToRgba(isBullish ? candleUpColor : candleDownColor, 0.6);
        ctx.fillRect(x - candleWidth / 2, Math.min(closeY, bottomY), candleWidth, Math.abs(bottomY - closeY));
      });
    };

    const drawSteppedOrMarkerLine = (points: Array<{ x: number; y: number }>, mode: 'step' | 'markers') => {
      if (points.length === 0) return;
      if (mode === 'step') {
        const stepped: Array<{ x: number; y: number }> = [];
        points.forEach((point, index) => {
          if (index > 0) stepped.push({ x: point.x, y: points[index - 1].y });
          stepped.push(point);
        });
        drawLinePath(ctx, stepped, palette.line, 2.2);
      } else {
        drawLinePath(ctx, points, palette.line, 2.2);
        ctx.fillStyle = palette.line;
        points.forEach((point) => {
          ctx.beginPath();
          ctx.arc(point.x, point.y, 2.6, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    };

    const drawHlcArea = () => {
      if (visibleIndexedCandles.length === 0) return;
      const highPoints = visibleIndexedCandles.map(({ candle, index }) => ({ x: xForIndex(index), y: priceToY(candle.high) }));
      const lowPoints = visibleIndexedCandles.map(({ candle, index }) => ({ x: xForIndex(index), y: priceToY(candle.low) }));

      ctx.fillStyle = hexToRgba(palette.line, 0.14);
      ctx.beginPath();
      highPoints.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
      for (let index = lowPoints.length - 1; index >= 0; index -= 1) ctx.lineTo(lowPoints[index].x, lowPoints[index].y);
      ctx.closePath();
      ctx.fill();

      drawLinePath(ctx, highPoints, palette.green, 1.3);
      drawLinePath(ctx, lowPoints, palette.red, 1.3);
      drawLinePath(ctx, closePoints, palette.line, 2);
    };

    const drawBaseline = () => {
      if (closePoints.length === 0) return;
      const visiblePrices = visibleIndexedCandles.map(({ candle }) => candle.close);
      const baselinePrice = (Math.max(...visiblePrices) + Math.min(...visiblePrices)) / 2;
      const baselineY = priceToY(baselinePrice);
      const topY = chartArea.top;
      const bottomY = chartArea.top + chartArea.height;

      const drawHalf = (farEdgeY: number, color: string) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(chartArea.left, Math.min(farEdgeY, baselineY), chartArea.width, Math.abs(farEdgeY - baselineY));
        ctx.clip();

        const gradient = ctx.createLinearGradient(0, farEdgeY, 0, baselineY);
        gradient.addColorStop(0, hexToRgba(color, 0.32));
        gradient.addColorStop(1, hexToRgba(color, 0.03));
        ctx.fillStyle = gradient;
        ctx.beginPath();
        closePoints.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
        ctx.lineTo(closePoints[closePoints.length - 1].x, baselineY);
        ctx.lineTo(closePoints[0].x, baselineY);
        ctx.closePath();
        ctx.fill();

        drawLinePath(ctx, closePoints, color, 2.2);
        ctx.restore();
      };

      drawHalf(topY, palette.green);
      drawHalf(bottomY, palette.red);

      ctx.save();
      ctx.strokeStyle = hexToRgba(palette.text, 0.4);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, baselineY);
      ctx.lineTo(chartArea.left + chartArea.width, baselineY);
      ctx.stroke();
      ctx.restore();
    };

    const drawBrickSeries = (bricks: Brick[]) => {
      if (bricks.length === 0) return;
      const spacing = chartArea.width / Math.max(1, bricks.length);
      const width = clamp(spacing * 0.7, 1, 26);

      bricks.forEach((brick, i) => {
        const x = chartArea.left + (i + 0.5) * spacing;
        const isBullish = brick.close >= brick.open;
        const color = isBullish ? palette.green : palette.red;
        const highY = priceToY(brick.high);
        const lowY = priceToY(brick.low);
        const openY = priceToY(brick.open);
        const closeY = priceToY(brick.close);

        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, highY);
        ctx.lineTo(x, lowY);
        ctx.stroke();

        const bodyHeight = Math.max(1, Math.abs(closeY - openY));
        const bodyY = Math.min(openY, closeY);
        ctx.fillStyle = color;
        ctx.fillRect(x - width / 2, bodyY, width, bodyHeight);
      });
    };

    const drawKagiLine = (points: KagiPoint[]) => {
      if (points.length < 2) return;
      const spacing = chartArea.width / Math.max(1, points.length - 1);
      const xAt = (i: number) => chartArea.left + i * spacing;

      for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1];
        const current = points[i];
        const prevY = priceToY(prev.price);
        const currentY = priceToY(current.price);

        ctx.strokeStyle = current.yang ? palette.green : palette.red;
        ctx.lineWidth = current.yang ? 2.4 : 1.4;
        ctx.beginPath();
        ctx.moveTo(xAt(i - 1), prevY);
        ctx.lineTo(xAt(i), prevY);
        ctx.lineTo(xAt(i), currentY);
        ctx.stroke();
      }
    };

    const drawPointFigureColumns = (columns: PFColumn[], boxSize: number) => {
      if (columns.length === 0 || boxSize <= 0) return;
      const spacing = chartArea.width / Math.max(1, columns.length);
      const colWidth = clamp(spacing * 0.8, 4, 30);

      columns.forEach((column, i) => {
        const x = chartArea.left + (i + 0.5) * spacing;
        const color = column.type === 'X' ? palette.green : palette.red;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.2, colWidth * 0.09);

        column.boxes.forEach((boxPrice) => {
          const y = priceToY(boxPrice);
          const nextBoxY = priceToY(boxPrice + boxSize);
          if (!Number.isFinite(y) || !Number.isFinite(nextBoxY)) return;
          const boxPixelHeight = Math.max(2, Math.abs(nextBoxY - y));
          const half = Math.min(colWidth, boxPixelHeight) * 0.36;
          ctx.beginPath();
          if (column.type === 'X') {
            ctx.moveTo(x - half, y - half);
            ctx.lineTo(x + half, y + half);
            ctx.moveTo(x + half, y - half);
            ctx.lineTo(x - half, y + half);
          } else {
            ctx.arc(x, y, half, 0, Math.PI * 2);
          }
          ctx.stroke();
        });
      });
    };

    switch (chartStyle) {
      case 'area':
        drawAreaFill(
          closePoints,
          theme === 'dark' ? 'rgba(85, 167, 255, 0.34)' : 'rgba(11, 114, 217, 0.28)',
          palette.line
        );
        break;
      case 'baseline':
        drawBaseline();
        break;
      case 'hlc-area':
        drawHlcArea();
        break;
      case 'line':
        drawLinePath(ctx, closePoints, palette.line, 2.2);
        break;
      case 'line-markers':
        drawSteppedOrMarkerLine(closePoints, 'markers');
        break;
      case 'step-line':
        drawSteppedOrMarkerLine(closePoints, 'step');
        break;
      case 'bars':
        drawBars(visibleIndexedCandles);
        break;
      case 'columns':
        drawColumns(visibleIndexedCandles);
        break;
      case 'high-low':
        drawHighLow(visibleIndexedCandles);
        break;
      case 'hollow-candles':
        drawCandleBodies(visibleIndexedCandles, 'hollow-by-trend');
        break;
case 'volume-candles':
drawVolumeScaledCandles(visibleIndexedCandles);
break;
case 'volume-footprint':
drawVolumeFootprints(visibleIndexedCandles);
break;
case 'time-price-opportunity':
drawTimePriceOpportunity(visibleIndexedCandles);
break;
case 'renko':
case 'range':
case 'line-break':
        drawBrickSeries(nonStandardBricks);
        break;
      case 'kagi':
        drawKagiLine(nonStandardKagiPoints);
        break;
      case 'point-figure':
        drawPointFigureColumns(nonStandardPfColumns, nonStandardBoxSize);
        break;
      case 'candles':
      case 'heikin-ashi':
      default:
        drawCandleBodies(visibleIndexedCandles, 'filled');
        break;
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
      priceScaleBase
    );
    const currentPriceY = priceToY(latestCandle!.close);
    canvas.dataset.currentPriceY = currentPriceY.toString();
    canvas.dataset.priceScaleCurrentValue = currentPriceScaleValue.toString();
    canvas.dataset.priceScaleCurrentLabel = currentPriceScaleLabel;
    const currentPriceColor = isUpCandle(latestCandle!, renderCandles.length - 1)
      ? candleUpColor
      : candleDownColor;
    const currentPriceTextColor = getReadableChartLabelColor(currentPriceColor);
    canvas.dataset.currentPriceColor = currentPriceColor;
    canvas.dataset.currentPriceTextColor = currentPriceTextColor;
    const currentPriceInside =
      currentPriceY >= chartArea.top && currentPriceY <= chartArea.top + chartArea.height;
    if (chartSettings.showCurrentPriceLine && currentPriceInside) {
      ctx.strokeStyle = currentPriceColor;
      ctx.setLineDash([1.5, 3]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, currentPriceY);
      ctx.lineTo(chartArea.left + chartArea.width, currentPriceY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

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
      formatValue: formatPrice,
      timeframe: pane.timeframe,
      drawingPriceLabels,
      drawingTimeLabels,
    });
    ctx.restore();

    drawingPriceLabels.forEach((label) => {
      if (label.y < chartArea.top || label.y > chartArea.top + chartArea.height) return;

      const labelText = formatPriceForScale(label.price, priceScaleMode, priceScaleBase);
      const labelWidth = Math.min(rightAxisWidth - 8, Math.max(58, ctx.measureText(labelText).width + 14));
      const labelHeight = 22;
      const labelY = clamp(label.y - labelHeight / 2, chartArea.top, chartArea.top + chartArea.height - labelHeight);

      ctx.fillStyle = label.color;
      ctx.globalAlpha = label.selected ? 1 : 0.86;
      ctx.fillRect(chartArea.left + chartArea.width + 1, labelY, labelWidth, labelHeight);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.font = getCanvasFont(axisFontSize);
      ctx.textAlign = 'left';
      ctx.fillText(labelText, chartArea.left + chartArea.width + 7, labelY + 15);
    });

    if (paneShowVolume && volumeArea.height > 0) {
      const maxVolume = Math.max(...visibleIndexedCandles.map(({ candle }) => candle.volume), 1);
      const volumeDefinition = paneVisibleVolumeIndicator
        ? getIndicatorDefinition(paneVisibleVolumeIndicator.definitionId)
        : getIndicatorDefinition('volume');
      const volumeUpColor =
        paneVisibleVolumeIndicator?.settings.color ?? volumeDefinition.defaults.color ?? palette.greenSoft;
      const volumeDownColor =
        paneVisibleVolumeIndicator?.settings.secondaryColor ?? volumeDefinition.defaults.secondaryColor ?? palette.redSoft;
      ctx.strokeStyle = palette.grid;
      ctx.beginPath();
      ctx.moveTo(volumeArea.left, volumeArea.top);
      ctx.lineTo(volumeArea.left + volumeArea.width, volumeArea.top);
      ctx.stroke();

      visibleIndexedCandles.forEach(({ candle, index }) => {
        const x = xForIndex(index);
        const barHeight = Math.max(1, (candle.volume / maxVolume) * volumeArea.height);
        ctx.globalAlpha = theme === 'dark' ? 0.42 : 0.34;
        ctx.fillStyle = candle.close >= candle.open ? volumeUpColor : volumeDownColor;
        ctx.fillRect(x - candleWidth / 2, volumeArea.top + volumeArea.height - barHeight, candleWidth, barHeight);
        ctx.globalAlpha = 1;
      });
    }

    oscillatorPaneAreas.forEach((pane) => {
      const computed = activeIndicatorSeries[pane.indicator.id];
      const definition = getIndicatorDefinition(pane.indicator.definitionId);
      if (!computed || pane.height <= 0) return;

      const visibleValues = [
        ...computed.lines.flatMap((line) =>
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
        ctx.save();
        clipToPlotArea(ctx, pane, dpr);
        ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
        ctx.fillRect(pane.left, pane.top, pane.width, pane.height);

        if (computed.noData) {
          ctx.fillStyle = palette.text;
          ctx.globalAlpha = 0.66;
          ctx.font = getCanvasFont(indicatorPaneFontSize);
          ctx.textAlign = 'center';
          ctx.fillText(
            'No data available for this symbol',
            pane.left + pane.width / 2,
            pane.top + pane.height / 2 + 4
          );
          ctx.globalAlpha = 1;
        }
        ctx.restore();

        ctx.strokeStyle = palette.axisBorder;
        ctx.beginPath();
        ctx.moveTo(pane.left, pane.top);
        ctx.lineTo(pane.left + pane.width, pane.top);
        ctx.lineTo(pane.left + pane.width, pane.top + pane.height);
        ctx.stroke();
        return;
      }

      const rawMin = computed.min ?? Math.min(...visibleValues);
      const rawMax = computed.max ?? Math.max(...visibleValues);
      const range = rawMax - rawMin || Math.max(1, Math.abs(rawMax) * 0.1);
      const minValue = rawMin - range * 0.08;
      const maxValue = rawMax + range * 0.08;
      const valueRange = maxValue - minValue || 1;
      const valueToY = (value: number) => pane.top + ((maxValue - value) / valueRange) * pane.height;

      ctx.save();
      clipToPlotArea(ctx, pane, dpr);

      ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
      ctx.fillRect(pane.left, pane.top, pane.width, pane.height);

      if (computed.guideBand) {
        const bandTop = valueToY(Math.max(computed.guideBand.from, computed.guideBand.to));
        const bandBottom = valueToY(Math.min(computed.guideBand.from, computed.guideBand.to));
        ctx.fillStyle = computed.guideBand.color;
        ctx.fillRect(pane.left, bandTop, pane.width, Math.max(1, bandBottom - bandTop));
      }

      const tickInfo = createPriceTicks(minValue, maxValue, pane.height);
      if (chartSettings.showGridLines && chartSettings.showHorizontalGridLines) {
        tickInfo.ticks.forEach((tick) => {
          const y = valueToY(tick);
          if (y < pane.top || y > pane.top + pane.height) return;

          const alignedY = Math.round(y) + 0.5;
          ctx.strokeStyle = palette.grid;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(pane.left, alignedY);
          ctx.lineTo(pane.left + pane.width, alignedY);
          ctx.stroke();
        });
      }

      computed.guideLines?.forEach((guide) => {
        const y = valueToY(guide.value);
        ctx.strokeStyle = palette.gridStrong;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pane.left, y);
        ctx.lineTo(pane.left + pane.width, y);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      const paneEndIndex = lastDrawableIndex(computed, candles.length, viewRange.endIndex);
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
            (value >= 0
              ? computed.histogramPositive ?? palette.greenSoft
              : computed.histogramNegative ?? palette.redSoft);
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

      ctx.restore();

      ctx.strokeStyle = palette.axisBorder;
      ctx.beginPath();
      ctx.moveTo(pane.left, pane.top);
      ctx.lineTo(pane.left + pane.width, pane.top);
      ctx.lineTo(pane.left + pane.width, pane.top + pane.height);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.fillStyle = palette.text;
      ctx.fillText(formatIndicatorNumber(rawMax), canvasWidth - 8, pane.top + indicatorPaneFontSize + 5);
      ctx.fillText(formatIndicatorNumber(rawMin), canvasWidth - 8, pane.top + pane.height - 7);

      if (definition.formula === 'rsi' || definition.formula === 'stochastic') {
        const midLabelY = valueToY(50) + 4;
        if (midLabelY > pane.top + indicatorPaneFontSize + 10 && midLabelY < pane.top + pane.height - 12) {
          ctx.fillText('50.00', canvasWidth - 8, midLabelY);
        }
      }
    });

    ctx.strokeStyle = palette.axisBorder;
    ctx.beginPath();
    ctx.moveTo(chartArea.left + chartArea.width, chartArea.top);
    ctx.lineTo(chartArea.left + chartArea.width, chartArea.top + chartArea.height);
    ctx.lineTo(chartArea.left, chartArea.top + chartArea.height);
    ctx.stroke();

    if (chartSettings.showCurrentPriceLine && currentPriceInside) {
      const countdown = formatCountdown(timeframe, latestCandle!.time);
      const markerHeight = countdown ? 38 : 30;
      const markerY = clamp(
        currentPriceY - markerHeight / 2,
        chartArea.top,
        chartArea.top + chartArea.height - markerHeight
      );

      ctx.fillStyle = currentPriceColor;
      ctx.fillRect(chartArea.left + chartArea.width + 1, markerY, rightAxisWidth - 6, markerHeight);
      ctx.fillStyle = currentPriceTextColor;
      ctx.font = getCanvasFont(axisFontSize);
      ctx.textAlign = 'left';
      ctx.fillText(currentPriceScaleLabel, chartArea.left + chartArea.width + 7, markerY + 18);

      if (countdown) {
        ctx.globalAlpha = 0.84;
        ctx.font = getCanvasFont(Math.max(12, axisFontSize - 1));
        ctx.fillText(countdown, chartArea.left + chartArea.width + 7, markerY + 33);
        ctx.globalAlpha = 1;
      }
    }

    ctx.font = getCanvasFont(axisFontSize);
    ctx.textAlign = 'right';
    ctx.fillStyle = palette.text;
    for (const scaleValue of priceTickInfo.ticks) {
      const y = scaleValueToY(scaleValue);
      if (y < chartArea.top + 8 || y > chartArea.top + chartArea.height - 8) continue;
      ctx.fillText(formatPriceScaleValue(scaleValue, priceScaleMode, priceScaleBase), canvasWidth - 8, y + 5);
    }

    if (!hasExternalIndicatorPanes) {
      ctx.textAlign = 'center';
      for (const tick of timeTicks) {
        const emphasized = tick.emphasis !== 'none';
        ctx.font = getCanvasFont(axisFontSize, CHART_AXIS_FONT_FAMILY, emphasized ? '600' : '400');
        ctx.fillStyle = emphasized ? palette.textBright : palette.text;
        const labelWidth = ctx.measureText(tick.label).width;
        const labelX = clamp(
          tick.x,
          chartArea.left + labelWidth / 2,
          chartArea.left + chartArea.width - labelWidth / 2
        );
        ctx.fillText(tick.label, labelX, canvasHeight - 10);
      }

      drawingTimeLabels.forEach((label) => {
        if (label.x < chartArea.left || label.x > chartArea.left + chartArea.width || timeScaleArea.height <= 0) return;

        const labelText = formatTime(label.time, true);
        const labelWidth = ctx.measureText(labelText).width + 18;
        const labelHeight = 22;
        const labelX = clamp(label.x - labelWidth / 2, chartArea.left, chartArea.left + chartArea.width - labelWidth);
        const labelY = timeScaleArea.top + 4;

        ctx.fillStyle = label.color;
        ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(labelText, labelX + labelWidth / 2, labelY + 15);
      });
    }

    const cursorToolShowsCrosshair =
      !isAuthenticated ||
      activeDrawingTool !== null ||
      !CURSOR_TOOLS_WITHOUT_CROSSHAIR.has(cursorTool);
    const activeHoverState = paneHoverStatesRef.current[paneIndex];
    const crosshairFromIndicatorPane =
      activeHoverState?.indicatorId !== null && activeHoverState?.indicatorId !== undefined;
    const crosshairXInside =
      chartSettings.showCrosshair &&
      cursorToolShowsCrosshair &&
      crosshairPosition &&
      isVerticalPlotStrokeVisible(crosshairPosition.x, chartArea, dpr);
    const crosshairYInsidePane =
      crosshairPosition &&
      (crosshairFromIndicatorPane ||
        crosshairAreas.some(
          (area) =>
            crosshairPosition.y >= area.top &&
            crosshairPosition.y <= area.top + area.height
        ));
    const crosshairInsidePricePane =
      !crosshairFromIndicatorPane &&
      crosshairPosition &&
      crosshairPosition.y >= chartArea.top &&
      crosshairPosition.y <= chartArea.top + chartArea.height;
    const crosshairInside = crosshairXInside && crosshairYInsidePane;

    if (crosshairInside && crosshairPosition) {
      const crosshairLogicalIndex = crosshairPosition.logicalIndex;

      if (isAuthenticated && cursorTool === 'demonstration' && !crosshairFromIndicatorPane) {
        const hoverState = paneHoverStatesRef.current[paneIndex];
        if (
          hoverState &&
          hoverState.pointerArea === 'plot' &&
          hoverState.pointerX !== null &&
          hoverState.pointerY !== null
        ) {
          ctx.fillStyle = 'rgba(242, 54, 69, 0.25)';
          ctx.beginPath();
          ctx.arc(hoverState.pointerX, hoverState.pointerY, 15, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.strokeStyle = palette.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      crosshairAreas.forEach((area) => {
        ctx.moveTo(crosshairPosition.x, area.top);
        ctx.lineTo(crosshairPosition.x, area.top + area.height);
      });
      ctx.stroke();

      if (crosshairInsidePricePane) {
        ctx.beginPath();
        ctx.moveTo(chartArea.left, crosshairPosition.y);
        ctx.lineTo(chartArea.left + chartArea.width, crosshairPosition.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      if (crosshairInsidePricePane) {
        const priceLabel = formatPriceForScale(crosshairPosition.dataY, priceScaleMode, priceScaleBase);
        ctx.fillStyle = palette.axisBg;
        ctx.fillRect(chartArea.left + chartArea.width + 1, crosshairPosition.y - 11, rightAxisWidth - 6, 22);
        ctx.fillStyle = palette.textBright;
        ctx.font = getCanvasFont(axisFontSize);
        ctx.textAlign = 'left';
        ctx.fillText(priceLabel, chartArea.left + chartArea.width + 7, crosshairPosition.y + 5);
      }

      if (!hasExternalIndicatorPanes) {
        const timeLabel = formatTime(timeForIndex(crosshairLogicalIndex), true);
        const timeLabelWidth = ctx.measureText(timeLabel).width + 18;
        const labelX = clamp(
          crosshairPosition.x - timeLabelWidth / 2,
          chartArea.left,
          chartArea.left + chartArea.width - timeLabelWidth
        );
        ctx.fillStyle = palette.axisBg;
        ctx.fillRect(labelX, timeScaleArea.top + 4, timeLabelWidth, 22);
        ctx.fillStyle = palette.textBright;
        ctx.textAlign = 'center';
        ctx.fillText(timeLabel, labelX + timeLabelWidth / 2, timeScaleArea.top + 19);
      }
    }

  };

  useEffect(() => {
    const animate = () => {
      canvasRefs.current.forEach((canvas, paneIndex) => {
        if (canvas) {
          drawChart(canvas, paneIndex, {
            updateInteractionBounds: true,
            crosshairPosition: getCurrentHoverMousePosition(paneIndex),
          });
        }
    });
    indicatorCanvasRefs.current.forEach((canvasByIndicatorId, paneIndex) => {
      const paneVisibleOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
      paneVisibleOscillatorIndicators.forEach((indicator, indicatorIndex) => {
        const canvas = canvasByIndicatorId?.[indicator.id];
        if (!canvas) return;

          drawIndicatorPaneCanvas(
          canvas,
          paneIndex,
          indicator,
          indicatorIndex === paneVisibleOscillatorIndicators.length - 1,
          getCurrentHoverMousePosition(paneIndex)
        );
      });
      });

      animationRef.current = requestAnimationFrame(animate);
    };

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
    theme,
    chartSettings,
    paneCount,
  ]);

  const getCanvasCursor = (paneIndex: number, pane: ChartPaneState) => {
    if (railZoomActive) return 'crosshair';
    if (isAuthenticated && activeDrawingTool) return 'crosshair';
    if (isAuthenticated && drawingDragRef.current.mode !== 'none' && drawingDragRef.current.paneIndex === paneIndex) {
      return 'grabbing';
    }

    const hoverState = getPaneHoverState(paneIndex);
    return getCanvasCursorForState(
      pane.dragMode,
      hoverState.pointerArea,
      isAuthenticated ? hoverState.drawingHoverTarget : null
    );
  };
  const getPaneLegendSnapshot = (paneIndex: number) => {
    const pane = chartPanes[paneIndex];
    if (!pane || pane.candles.length === 0) {
      return {
        pane,
        legendIndex: -1,
        legendCandle: null,
        legendChange: 0,
        legendChangePercent: 0,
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

    return {
      pane,
      legendIndex,
      legendCandle,
      legendChange,
      legendChangePercent,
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
    setAuthMessage('');
    setAuthForm(DEFAULT_AUTH_FORM_STATE);
    setAuthPasswordVisible(false);
    setSettingsTarget(null);
    setMoreTarget(null);
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
  };
  const restoreSettingsTriggerFocus = () => {
    window.requestAnimationFrame(() => settingsTriggerRef.current?.focus());
  };
  const closeSettingsDialog = () => {
    closeHeaderOverlays();
    restoreSettingsTriggerFocus();
  };
  const closeSettingsDestinationDialog = () => {
    const restoreSettingsFocus = settingsDestinationPanelRef.current === headerPanel;
    settingsDestinationPanelRef.current = null;
    closeHeaderOverlays();
    if (restoreSettingsFocus) restoreSettingsTriggerFocus();
  };
  const handleSettingsDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSettingsDialog();
      return;
    }
    if (event.key !== 'Tab') return;

    const dialog = settingsDialogRef.current;
    if (!dialog) return;
    const focusableElements = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(
      (element) =>
        element.tabIndex >= 0 && element.getAttribute('aria-hidden') !== 'true' && element.offsetParent !== null
    );
    if (focusableElements.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const firstElement = focusableElements[0]!;
    const lastElement = focusableElements[focusableElements.length - 1]!;
    const activeElement = document.activeElement;
    if (event.shiftKey && (activeElement === firstElement || !dialog.contains(activeElement))) {
      event.preventDefault();
      lastElement.focus();
    } else if (!event.shiftKey && (activeElement === lastElement || !dialog.contains(activeElement))) {
      event.preventDefault();
      firstElement.focus();
    }
  };
  const handleSettingsTabsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === settingsTab);
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? SETTINGS_TABS.length - 1
          : previous
            ? currentIndex <= 0
              ? SETTINGS_TABS.length - 1
              : currentIndex - 1
            : currentIndex < 0 || currentIndex === SETTINGS_TABS.length - 1
              ? 0
              : currentIndex + 1;
    const nextTab = SETTINGS_TABS[nextIndex];
    if (!nextTab) return;

    setSettingsTab(nextTab.id);
    window.requestAnimationFrame(() => settingsTabRefs.current[nextTab.id]?.focus());
  };
  const handleSettingsRadioGroupKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      return;
    }

    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')
    );
    if (radios.length === 0) return;

    event.preventDefault();
    event.stopPropagation();
    const currentIndex = radios.findIndex((radio) => radio === document.activeElement);
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? radios.length - 1
          : currentIndex < 0
            ? previous
              ? radios.length - 1
              : 0
            : previous
              ? currentIndex === 0
                ? radios.length - 1
                : currentIndex - 1
              : currentIndex === radios.length - 1
                ? 0
                : currentIndex + 1;
    const nextRadio = radios[nextIndex];
    if (!nextRadio) return;

    nextRadio.focus();
    nextRadio.click();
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
    setAuthForm(DEFAULT_AUTH_FORM_STATE);
    setAuthPasswordVisible(false);
    setAuthMode(mode);
    setAuthActionLabel(actionLabel);
    setAuthMessage(
      supabase ? '' : 'Accounts are not connected on this deployment yet.'
    );
  };
  const requireAuthenticatedAction = (actionId: HeaderPanelKey | QuickActionId) => {
    if (isAuthenticated) return true;

    openAuthPanel('signup', AUTH_ACTION_LABELS[actionId] ?? 'account tools');
    return false;
  };
  const switchAuthMode = (mode: AuthMode) => {
    setAuthMode(mode);
    setAuthForm((current) => ({
      ...DEFAULT_AUTH_FORM_STATE,
      email: current.email,
    }));
    setAuthPasswordVisible(false);
    setAuthMessage(supabase ? '' : 'Accounts are not connected on this deployment yet.');
  };
  const handleGenerateSignupPassword = () => {
    try {
      setAuthForm((current) => ({ ...current, password: generateSecurePassword() }));
      setAuthPasswordVisible(true);
      setAuthMessage('');
    } catch (error) {
      setAuthMessage(error instanceof Error ? error.message : 'Secure password generation failed.');
    }
  };
  const handleAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!authMode) return;

    const email = authForm.email.trim();
    const password = authForm.password;
    if (!email || !password) {
      setAuthMessage('Enter your email and password.');
      return;
    }

    const passwordSecurity = getPasswordSecurityReport(password, {
      displayName: authForm.displayName,
      email,
    });

    if (authMode === 'signup' && !passwordSecurity.isValid) {
      setAuthMessage(formatPasswordSecurityMessage(passwordSecurity));
      return;
    }

    if (!supabase) {
      setAuthMessage('Accounts are not connected on this deployment yet.');
      return;
    }

    setAuthLoading(true);
    setAuthMessage('');

    try {
      pendingAuthTrackingEventRef.current = authMode === 'signup' ? 'sign_up' : 'sign_in';
      const result =
        authMode === 'signup'
          ? await supabase.auth.signUp({
              email,
              password,
              options: {
                data: {
                  display_name: authForm.displayName.trim() || undefined,
                },
              },
            })
          : await supabase.auth.signInWithPassword({ email, password });

      if (result.error) {
        pendingAuthTrackingEventRef.current = null;
        setAuthMessage(result.error.message);
        return;
      }

      if (authMode === 'signup' && !result.data.session) {
        pendingAuthTrackingEventRef.current = null;
        setAuthMessage('Check your email to confirm your account.');
        return;
      }

      closeHeaderOverlays();
    } catch (error) {
      pendingAuthTrackingEventRef.current = null;
      setAuthMessage(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };
  const handleOAuthSignIn = async (provider: AuthOAuthProvider) => {
    if (!supabase) {
      setAuthMessage('Accounts are not connected on this deployment yet.');
      return;
    }

    setAuthLoading(true);
    setAuthMessage('');

    try {
      pendingAuthTrackingEventRef.current = 'sign_in';
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: window.location.origin,
        },
      });

      if (error) {
        pendingAuthTrackingEventRef.current = null;
        setAuthMessage(error.message);
      }
    } catch (error) {
      pendingAuthTrackingEventRef.current = null;
      setAuthMessage(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };
  const handleSignOut = async () => {
    closeHeaderOverlays();
    clearDrawingInteractionState(activePaneIndex);
    drawingToolbarDragRef.current = null;
    setDrawingToolbarPosition(null);

    if (!supabase) {
      setAuthUser(null);
      return;
    }

    setAuthLoading(true);
    try {
      const currentSession = authSessionRef.current ?? (await supabase.auth.getSession()).data.session;
      await sendUserTrackingEvent(currentSession, 'sign_out');
      await supabase.auth.signOut();
      authSessionRef.current = null;
      setAuthUser(null);
    } finally {
      setAuthLoading(false);
    }
  };
  const openSymbolSearch = () => {
    setOpenMenu(null);
    setSettingsTarget(null);
    setMoreTarget(null);
    setSnapshotStatus('');
    setSymbolSearchQuery(stripExchangePrefix(activeSymbol));
    setSymbolSearchCategory('all');
    setActiveSymbolSearchIndex(0);
    setHeaderPanel('symbolSearch');
  };
  const backfillStockProfile = async (symbol: string) => {
    const existing = symbolSearchOptions.find((option) => option.symbol === symbol);
    if (existing?.iconUrl) return;

    try {
      const response = await fetch(`${FINNHUB_PROFILE_ENDPOINT}?symbol=${stripExchangePrefix(symbol)}`);
      if (!response.ok) return;
      const data = await response.json();
      const profile = data?.profile;
      if (!profile) return;

      setSymbolSearchOptions((current) =>
        current.map((option) =>
          option.symbol === symbol
            ? { ...option, iconUrl: profile.logo || option.iconUrl, name: profile.name || option.name }
            : option
        )
      );
    } catch {
      // Logo enrichment is best-effort; leave the fallback badge in place on failure.
    }
  };
  const selectSymbolSearchOption = (nextSymbol: string) => {
    const expression = parseSymbolExpression(nextSymbol);
    const resolvedSymbol = expression?.symbol ?? nextSymbol;

    resetPaneHoverStates((_pane, index) => layoutSync.symbol || index === activePaneIndex);
    setChartPanes((current) =>
      current.map((pane, index) =>
        layoutSync.symbol || index === activePaneIndex
          ? {
              ...pane,
              symbol: resolvedSymbol,
              loading: true,
              error: null,
              mousePos: null,
              lockedPriceToBarRatio: null,
              manualPriceRange: null,
            }
        : pane
      )
    );
    setSymbolSearchQuery(resolvedSymbol);
    setOpenMenu(null);
    setHeaderPanel(null);
    setQuickSearchQuery('');
    setSnapshotStatus('');
    setSettingsTarget(null);
    setMoreTarget(null);

    if (getSymbolVenue(resolvedSymbol) === 'stocks') {
      void backfillStockProfile(resolvedSymbol);
    }
  };
  const updateActiveTimeframe = (nextTimeframe: string) => {
    resetPaneHoverStates((_pane, index) => layoutSync.interval || index === activePaneIndex);
    setChartPanes((current) =>
      current.map((pane, index) =>
        layoutSync.interval || index === activePaneIndex
          ? {
              ...pane,
              timeframe: nextTimeframe,
              loading: true,
              error: null,
              mousePos: null,
              lockedPriceToBarRatio: null,
              manualPriceRange: null,
            }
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
  const openSettingsDestinationDialog = (panel: 'alert' | 'trade') => {
    settingsDestinationPanelRef.current = panel;
    toggleHeaderPanel(panel);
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
  const copyIndicatorsForSnapshot = (indicators: ActiveIndicator[]) =>
    indicators.map((indicator) => ({
      ...indicator,
      settings: { ...indicator.settings },
    }));
  const buildSavedChartLayout = (
    name: string,
    existingLayout?: SavedChartLayout,
    indicatorsSnapshot = activeIndicators
  ): SavedChartLayout => {
    const now = Date.now();
    const visiblePaneSnapshots = chartPanes.slice(0, paneCount).map(createSavedPaneSnapshot);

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
      indicators: copyIndicatorsForSnapshot(indicatorsSnapshot),
      panes: visiblePaneSnapshots.length > 0 ? visiblePaneSnapshots : [createSavedPaneSnapshot(activePane)],
    };
  };
  const persistActiveSavedChartLayout = (indicatorsSnapshot = activeIndicators) => {
    if (!activeSavedLayoutId) return;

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
  const setAndPersistActiveIndicators = (nextIndicators: ActiveIndicator[]) => {
    setActiveIndicators(nextIndicators);
    persistActiveSavedChartLayout(nextIndicators);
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
const restoreSavedChartLayout = (layout: SavedChartLayout, closeOverlays = true) => {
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
    setChartStyle(layout.chartStyle);
    setTheme(layout.theme);
    setChartSettings({ ...DEFAULT_CHART_SETTINGS, ...layout.chartSettings });
    setActiveIndicators(
      copyIndicatorsForSnapshot(layout.indicators).map((indicator, index) => ({
        ...indicator,
        id: `${indicator.definitionId}-${Date.now()}-${index}`,
      }))
    );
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
    isAuthenticated,
    layoutAutosave,
    layoutSync,
    paneCount,
    selectedLayoutId,
    theme,
  ]);
  const persistIndicatorTemplates = (templates: IndicatorTemplate[]) => {
    setIndicatorTemplates(templates);
    window.localStorage.setItem(INDICATOR_TEMPLATE_STORAGE_KEY, JSON.stringify(templates));
  };
  const saveIndicatorTemplate = () => {
    if (!requireAuthenticatedAction('templates')) return;

    const trimmedName = templateName.trim();
    const name = trimmedName.length > 0 ? trimmedName : `Template ${indicatorTemplates.length + 1}`;
    const nextTemplate: IndicatorTemplate = {
      id: `template-${Date.now()}`,
      name,
      createdAt: Date.now(),
      indicators: activeIndicators.map((indicator) => ({
        ...indicator,
        settings: { ...indicator.settings },
      })),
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

  setAndPersistActiveIndicators(
    template.indicators.map((indicator, index) => ({
      ...indicator,
      id: `${indicator.definitionId}-${Date.now()}-${index}`,
      settings: { ...indicator.settings },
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
  const updateChartSetting = <Key extends keyof ChartSettingsState>(
    key: Key,
    value: ChartSettingsState[Key]
  ) => {
    setChartSettings((current) => ({ ...current, [key]: value }));
  };
  const openToolbarMenu = (menuKey: MenuKey) => {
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

    if (actionId === 'save') {
      openSaveLayoutDialog();
      return;
    }

    if (
      actionId === 'templates' ||
      actionId === 'layout' ||
      actionId === 'settings' ||
      actionId === 'snapshot' ||
      actionId === 'alert' ||
      actionId === 'replay' ||
      actionId === 'trade' ||
      actionId === 'publish'
    ) {
      setOpenMenu(null);
      setHeaderPanel(actionId);
      return;
    }

    if (actionId === 'fullscreen') {
      toggleFullscreen();
      return;
    }

    resetView();
    closeHeaderOverlays();
  };
  const renderInstrumentLegend = (paneIndex: number) => {
    const { pane, legendCandle, legendChange, legendChangePercent, legendTone } = getPaneLegendSnapshot(paneIndex);
    const timeframeLabel = pane ? formatTimeframeLabel(pane.timeframe) : '';
    const hasVisibleStatusContent =
      chartSettings.showInstrumentTitle || chartSettings.showOhlcValues || chartSettings.showBarChangeValues;

    return chartSettings.showStatusLine && hasVisibleStatusContent && pane && legendCandle ? (
        <div
          className="instrument-legend-overlay"
          aria-label={`${formatSymbol(pane.symbol, symbolSearchOptions)} ${timeframeLabel} OHLC legend pane ${paneIndex + 1}`}
          data-background={chartSettings.showStatusBackground}
        >
          {chartSettings.showInstrumentTitle && (
            <span className="instrument-legend-symbol">
              {formatSymbol(pane.symbol, symbolSearchOptions)} {timeframeLabel}
            </span>
          )}
          {chartSettings.showOhlcValues && (
            <>
              <span className="instrument-legend-field">
                <span>O</span>
                {formatPrice(legendCandle.open)}
              </span>
              <span className="instrument-legend-field">
                <span>H</span>
                {formatPrice(legendCandle.high)}
              </span>
              <span className="instrument-legend-field">
                <span>L</span>
                {formatPrice(legendCandle.low)}
              </span>
              <span className="instrument-legend-field">
                <span>C</span>
                {formatPrice(legendCandle.close)}
              </span>
            </>
          )}
          {chartSettings.showBarChangeValues && (
            <span className={`instrument-legend-change ${legendTone}`}>
              {legendChange >= 0 ? '+' : ''}
              {formatPrice(legendChange)} ({legendChangePercent >= 0 ? '+' : ''}
              {legendChangePercent.toFixed(2)}%)
            </span>
          )}
        </div>
      ) : null;
  };
  const renderIndicatorLegend = (paneIndex: number, attachRef: boolean) => {
    const { pane, legendIndex, legendCandle } = getPaneLegendSnapshot(paneIndex);
    const activeIndicatorSeries = paneIndicatorSeries[paneIndex] ?? {};
    const paneIndicators = getIndicatorsForPane(paneIndex);

    if (!chartSettings.showIndicatorLegend || paneIndicators.length === 0 || !pane || !legendCandle) {
      return null;
    }

    // Each visible oscillator renders in its OWN pane row below the price pane.
    // Its legend is portalled into that pane's stack (see return) so it sits at
    // the pane's top-left like TradingView — not floating in the price pane.
    const visiblePaneOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
    const oscillatorGroupIds = visiblePaneOscillatorIndicators.map((indicator) => indicator.id);
    const oscillatorIdSet = new Set(oscillatorGroupIds);
    const indicatorPaneStack = indicatorPaneStackRefs.current[paneIndex] ?? null;
    const oscillatorRowNodes = indicatorPaneRowRefs.current[paneIndex] ?? {};
    const priceIndicators = paneIndicators.filter((indicator) => {
      const definition = getIndicatorDefinition(indicator.definitionId);

      if (definition.pane === 'price') return true;
      if (!indicator.visible) return true;
      // Volume is overlaid on the price pane, so its legend belongs in the
      // top-left price stack (under the OHLC legend) like TradingView — not as a
      // floating label down where the volume bars are drawn.
      if (definition.pane === 'volume') return true;
      // Visible oscillators get a legend in their own pane (portalled below).
      if (definition.pane === 'oscillator') return !oscillatorIdSet.has(indicator.id);
      return false;
    });
    const priceIndicatorIds = priceIndicators.map((indicator) => indicator.id);

    const renderLegendRow = (
      indicator: ActiveIndicator,
      settingsPlacement: 'above' | 'below',
      visualGroupIds: string[]
    ) => {
      const definition = getIndicatorDefinition(indicator.definitionId);
      const computed = activeIndicatorSeries[indicator.id];
      const indicatorLegendTitle = chartSettings.showIndicatorArguments
        ? getIndicatorLegendName(indicator, pane.symbol)
        : definition.shortName;
      const indicatorValues = getIndicatorLegendValues({
        indicator,
        definition,
        computed,
        legendIndex,
        legendCandle,
        defaultColor: palette.text,
        positiveColor: palette.green,
        negativeColor: palette.red,
      });
      const settings = indicator.settings;
      const defaults = definition.defaults;
      const isFundamental = definition.formula === 'fundamental';
      const canEditPeriod = !isFundamental && (defaults.period !== undefined || settings.period !== undefined);
      const canEditPeriod2 = defaults.period2 !== undefined;
      const canEditPeriod3 = defaults.period3 !== undefined;
      const canEditPeriod4 = defaults.period4 !== undefined;
      const canEditFast = defaults.fastPeriod !== undefined;
      const canEditSlow = defaults.slowPeriod !== undefined;
      const canEditSource = defaults.source !== undefined || settings.source !== undefined;
      const canEditDeviation = defaults.stdDev !== undefined;
      const canEditMultiplier = defaults.multiplier !== undefined;
      const canEditPercent = defaults.percent !== undefined;
      const canEditOffset = defaults.offset !== undefined;
      const canEditSigma = defaults.sigma !== undefined;
      const canEditPsar = defaults.startValue !== undefined;
      const canEditSmoothingType = defaults.smoothingType !== undefined;
      const canEditMacd = definition.formula === 'macd';
      const canEditMaType = defaults.oscillatorMaType !== undefined;
      const canEditSignal = defaults.signalPeriod !== undefined;
      const signalPeriodMax = canEditMacd ? 50 : 200;
      const settingLabel = (field: string) => getIndicatorSettingLabel(definition.formula, field);
      const primaryColorLabel = getIndicatorColorLabel(definition.formula, 'color') ?? 'Color';
      const secondaryColorLabel =
        defaults.secondaryColor !== undefined
          ? getIndicatorColorLabel(definition.formula, 'secondaryColor') ?? 'Color 2'
          : null;
      const tertiaryColorLabel =
        defaults.tertiaryColor !== undefined
          ? getIndicatorColorLabel(definition.formula, 'tertiaryColor') ?? 'Color 3'
          : null;
      const quaternaryColorLabel =
        defaults.quaternaryColor !== undefined
          ? getIndicatorColorLabel(definition.formula, 'quaternaryColor') ?? 'Color 4'
          : null;
      const quinaryColorLabel =
        defaults.quinaryColor !== undefined
          ? getIndicatorColorLabel(definition.formula, 'quinaryColor') ?? 'Color 5'
          : null;
      const canEditFillColor = defaults.fillColor !== undefined;
      const canEditHistogramColors = defaults.histogramPositiveColor !== undefined;
      const canEditPrimaryColor = !isFundamental && defaults.color !== undefined;
      const visualGroupIndex = visualGroupIds.indexOf(indicator.id);
      const canMoveUp = visualGroupIndex > 0;
      const canMoveDown = visualGroupIndex >= 0 && visualGroupIndex < visualGroupIds.length - 1;

      return (
        <div
          key={`${paneIndex}-${indicator.id}`}
          className="indicator-legend-row"
          data-visible={indicator.visible}
          data-settings-open={settingsTarget?.indicatorId === indicator.id && settingsTarget.paneIndex === paneIndex}
          data-more-open={moreTarget?.indicatorId === indicator.id && moreTarget.paneIndex === paneIndex}
          data-settings-placement={settingsPlacement}
          data-background={chartSettings.showIndicatorBackground}
        >
          <div className="indicator-legend-main">
            {chartSettings.showIndicatorTitles && (
              <span className="indicator-legend-title">{indicatorLegendTitle}</span>
            )}
            {chartSettings.showIndicatorValues &&
              indicatorValues.map((item) => (
                <span
                  key={`${paneIndex}-${indicator.id}-${item.label}`}
                  className="indicator-legend-value"
                  style={{ color: item.color }}
                >
                  {formatIndicatorNumber(item.value)}
                </span>
              ))}
            <span className="indicator-legend-actions">
              <button
                type="button"
                className="legend-action-button"
                aria-label={`${indicator.visible ? 'Hide' : 'Show'} ${definition.name}`}
                title={indicator.visible ? 'Hide' : 'Show'}
                onClick={() => toggleIndicatorVisibility(indicator.id)}
              >
                {indicator.visible ? (
                  <Eye aria-hidden="true" />
                ) : (
                  <EyeOff aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="legend-action-button"
                aria-label={`Settings for ${definition.name}`}
                title="Settings"
                onClick={() => {
                  setSettingsTarget((current) =>
                    current?.indicatorId === indicator.id && current.paneIndex === paneIndex
                      ? null
                      : { indicatorId: indicator.id, paneIndex }
                  );
                  setMoreTarget(null);
                }}
              >
                <Settings aria-hidden="true" />
              </button>
              <button
                type="button"
                className="legend-action-button"
                aria-label={`Remove ${definition.name}`}
                title="Remove"
                onClick={() => removeIndicator(indicator.id)}
              >
                <Trash2 aria-hidden="true" />
              </button>
              <button
                type="button"
                className="legend-action-button"
                aria-label={`More actions for ${definition.name}`}
                title="More"
                onClick={() => {
                  setMoreTarget((current) =>
                    current?.indicatorId === indicator.id && current.paneIndex === paneIndex
                      ? null
                      : { indicatorId: indicator.id, paneIndex }
                  );
                  setSettingsTarget(null);
                }}
              >
                <MoreHorizontal aria-hidden="true" />
              </button>
            </span>
          </div>

          {settingsTarget?.indicatorId === indicator.id && settingsTarget.paneIndex === paneIndex && (
            <div className="indicator-settings-panel" role="group" aria-label={`${definition.name} settings`}>
              {canEditPrimaryColor && (
                <label>
                  <span>{primaryColorLabel}</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.color ?? defaults.color)}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { color: event.target.value })}
                  />
                </label>
              )}
              {secondaryColorLabel && (
                <label>
                  <span>{secondaryColorLabel}</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.secondaryColor ?? defaults.secondaryColor, '#ff6d00')}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { secondaryColor: event.target.value })}
                  />
                </label>
              )}
              {tertiaryColorLabel && (
                <label>
                  <span>{tertiaryColorLabel}</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.tertiaryColor ?? defaults.tertiaryColor, '#7c8da6')}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { tertiaryColor: event.target.value })}
                  />
                </label>
              )}
              {quaternaryColorLabel && (
                <label>
                  <span>{quaternaryColorLabel}</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.quaternaryColor ?? defaults.quaternaryColor, '#43a047')}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { quaternaryColor: event.target.value })
                    }
                  />
                </label>
              )}
              {quinaryColorLabel && (
                <label>
                  <span>{quinaryColorLabel}</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.quinaryColor ?? defaults.quinaryColor, '#f23645')}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { quinaryColor: event.target.value })}
                  />
                </label>
              )}
              {canEditFillColor && (
                <label>
                  <span>Fill color</span>
                  <input
                    type="color"
                    value={colorToInputValue(settings.fillColor ?? defaults.fillColor, '#2962ff')}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { fillColor: hexToRgba(event.target.value, 0.08) })
                    }
                  />
                </label>
              )}
              {canEditHistogramColors && (
                <>
                  <label>
                    <span>Histogram positive</span>
                    <input
                      type="color"
                      value={colorToInputValue(
                        settings.histogramPositiveColor ?? defaults.histogramPositiveColor,
                        '#26a69a'
                      )}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { histogramPositiveColor: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>Histogram negative</span>
                    <input
                      type="color"
                      value={colorToInputValue(
                        settings.histogramNegativeColor ?? defaults.histogramNegativeColor,
                        '#ef5350'
                      )}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { histogramNegativeColor: event.target.value })
                      }
                    />
                  </label>
                </>
              )}
              {canEditPeriod && (
                <label>
                  <span>{settingLabel('period')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.period, defaults.period ?? 20)}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { period: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditPeriod2 && (
                <label>
                  <span>{settingLabel('period2')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.period2, defaults.period2 ?? 20)}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { period2: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditPeriod3 && (
                <label>
                  <span>{settingLabel('period3')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.period3, defaults.period3 ?? 20)}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { period3: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditPeriod4 && (
                <label>
                  <span>{settingLabel('period4')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.period4, defaults.period4 ?? 20)}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { period4: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditFast && !canEditMacd && (
                <label>
                  <span>{settingLabel('fastPeriod')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12)}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { fastPeriod: Number(event.target.value) })
                    }
                  />
                </label>
              )}
              {canEditSlow && !canEditMacd && (
                <label>
                  <span>{settingLabel('slowPeriod')}</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26)}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { slowPeriod: Number(event.target.value) })
                    }
                  />
                </label>
              )}
              {canEditSource && (
                <label>
                  <span>Source</span>
                  <select
                    value={settings.source ?? defaults.source ?? 'close'}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { source: event.target.value as IndicatorSource })
                    }
                  >
                    {INDICATOR_SOURCE_OPTIONS.map((sourceOption) => (
                      <option key={sourceOption} value={sourceOption}>
                        {sourceOption}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {canEditDeviation && (
                <label>
                  <span>{settingLabel('stdDev')}</span>
                  <input
                    type="number"
                    min="0.1"
                    max="10"
                    step="0.1"
                    value={settings.stdDev ?? defaults.stdDev ?? 2}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { stdDev: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditMultiplier && (
                <label>
                  <span>{settingLabel('multiplier')}</span>
                  <input
                    type="number"
                    min="0.1"
                    max="100000"
                    step="0.1"
                    value={settings.multiplier ?? defaults.multiplier ?? 2}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { multiplier: Number(event.target.value) })
                    }
                  />
                </label>
              )}
              {canEditPercent && (
                <label>
                  <span>{settingLabel('percent')}</span>
                  <input
                    type="number"
                    min="0.01"
                    max="100"
                    step="0.1"
                    value={settings.percent ?? defaults.percent ?? 10}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { percent: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditOffset && (
                <label>
                  <span>{settingLabel('offset')}</span>
                  <input
                    type="number"
                    min="-100"
                    max="100"
                    step="0.05"
                    value={settings.offset ?? defaults.offset ?? 0}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { offset: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditSigma && (
                <label>
                  <span>{settingLabel('sigma')}</span>
                  <input
                    type="number"
                    min="0.1"
                    max="100"
                    step="0.5"
                    value={settings.sigma ?? defaults.sigma ?? 6}
                    onChange={(event) => updateIndicatorSettings(indicator.id, { sigma: Number(event.target.value) })}
                  />
                </label>
              )}
              {canEditPsar && (
                <>
                  <label>
                    <span>{settingLabel('startValue')}</span>
                    <input
                      type="number"
                      min="0.001"
                      max="1"
                      step="0.01"
                      value={settings.startValue ?? defaults.startValue ?? 0.02}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { startValue: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label>
                    <span>{settingLabel('increment')}</span>
                    <input
                      type="number"
                      min="0.001"
                      max="1"
                      step="0.01"
                      value={settings.increment ?? defaults.increment ?? 0.02}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { increment: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label>
                    <span>{settingLabel('maxValue')}</span>
                    <input
                      type="number"
                      min="0.01"
                      max="1"
                      step="0.01"
                      value={settings.maxValue ?? defaults.maxValue ?? 0.2}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { maxValue: Number(event.target.value) })
                      }
                    />
                  </label>
                </>
              )}
              {canEditSmoothingType && (
                <label>
                  <span>Smoothing</span>
                  <select
                    value={settings.smoothingType ?? defaults.smoothingType ?? 'RMA'}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, {
                        smoothingType: event.target.value as IndicatorSmoothingType,
                      })
                    }
                  >
                    {INDICATOR_SMOOTHING_OPTIONS.map((smoothingOption) => (
                      <option key={smoothingOption} value={smoothingOption}>
                        {smoothingOption}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {canEditMacd && (
                <>
                  <label>
                    <span>Fast length</span>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      value={sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12)}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { fastPeriod: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label>
                    <span>Slow length</span>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      value={sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26)}
                      onChange={(event) =>
                        updateIndicatorSettings(indicator.id, { slowPeriod: Number(event.target.value) })
                      }
                    />
                  </label>
                </>
              )}
              {canEditMaType && (
                <label>
                  <span>{canEditMacd ? 'Oscillator MA type' : 'MA type'}</span>
                  <select
                    value={settings.oscillatorMaType ?? defaults.oscillatorMaType ?? 'EMA'}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, {
                        oscillatorMaType: event.target.value as IndicatorMaType,
                      })
                    }
                  >
                    {INDICATOR_MA_TYPE_OPTIONS.map((maType) => (
                      <option key={maType} value={maType}>
                        {maType}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {canEditSignal && (
                <label>
                  <span>{canEditMacd ? 'Signal smoothing' : settingLabel('signalPeriod')}</span>
                  <input
                    type="number"
                    min="1"
                    max={signalPeriodMax}
                    value={sanitizePeriod(settings.signalPeriod, defaults.signalPeriod ?? 9, 1, signalPeriodMax)}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { signalPeriod: Number(event.target.value) })
                    }
                  />
                </label>
              )}
              {canEditMacd && (
                <label>
                  <span>Signal line MA type</span>
                  <select
                    value={settings.signalMaType ?? defaults.signalMaType ?? 'EMA'}
                    onChange={(event) =>
                      updateIndicatorSettings(indicator.id, { signalMaType: event.target.value as IndicatorMaType })
                    }
                  >
                    {INDICATOR_MA_TYPE_OPTIONS.map((maType) => (
                      <option key={maType} value={maType}>
                        {maType}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {isFundamental && (
                <p className="indicator-settings-note">
                  Fundamental data is not available for crypto symbols.
                </p>
              )}
            </div>
          )}

          {moreTarget?.indicatorId === indicator.id && moreTarget.paneIndex === paneIndex && (
            <div className="indicator-more-panel" role="menu" aria-label={`${definition.name} actions`}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  toggleIndicatorFavorite(indicator.definitionId);
                  setMoreTarget(null);
                }}
              >
                {favoriteIndicatorIds.includes(indicator.definitionId) ? 'Remove from favorites' : 'Add to favorites'}
              </button>
              <button type="button" role="menuitem" onClick={() => duplicateIndicator(indicator.id)}>
                Duplicate
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveUp}
                onClick={() => moveIndicator(indicator.id, -1, visualGroupIds)}
              >
                Move up
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveDown}
                onClick={() => moveIndicator(indicator.id, 1, visualGroupIds)}
              >
                Move down
              </button>
            </div>
          )}
      </div>
    );
  };

  // One portal for the whole oscillator legend stack: separate per-row portals keep
  // their original DOM order inside the shared container even after the panes are
  // reordered (Move up/down), leaving legends out of sync with the panes.
  const oscillatorLegendPortals = indicatorPaneStack
    ? createPortal(
        <>
          {visiblePaneOscillatorIndicators.map((indicator) => {
            const rowNode = oscillatorRowNodes[indicator.id];
            if (!rowNode) return null;

            const settingsPlacement =
              rowNode.offsetTop + 260 > indicatorPaneStack.clientHeight ? 'above' : 'below';

            return (
              <div
                key={`${paneIndex}-${indicator.id}-pane-legend`}
                className="indicator-legend-overlay indicator-legend-overlay-oscillator"
                data-visual-pane="oscillator"
                style={{ top: rowNode.offsetTop + 4 }}
                aria-label={`${getIndicatorDefinition(indicator.definitionId).name} pane ${paneIndex + 1}`}
              >
                {renderLegendRow(indicator, settingsPlacement, oscillatorGroupIds)}
              </div>
            );
          })}
        </>,
        indicatorPaneStack,
        `${paneIndex}-pane-legends`
      )
    : null;

  return (
    <div
      ref={attachRef ? indicatorLegendRef : undefined}
      className="indicator-legend-layer"
      aria-label={`Active indicators pane ${paneIndex + 1}`}
      >
        {priceIndicators.length > 0 && (
          <div
            className="indicator-legend-overlay indicator-legend-overlay-price"
            data-visual-pane="price"
            aria-label={`Price indicators pane ${paneIndex + 1}`}
        >
          {priceIndicators.map((indicator) => renderLegendRow(indicator, 'below', priceIndicatorIds))}
        </div>
      )}
      {oscillatorLegendPortals}
    </div>
  );
};
  const retryPane = (paneIndex: number) => {
    updatePaneState(paneIndex, (pane) => ({ ...pane, refreshNonce: pane.refreshNonce + 1 }));
  };
  const getPaneDrawingCount = (paneIndex: number) =>
    isAuthenticated ? drawings.filter((drawing) => drawing.paneIndex === paneIndex).length : 0;
  const getIndicatorPaneDrawingCount = (paneIndex: number, indicatorId: string) =>
    isAuthenticated
      ? drawings.filter((drawing) => drawing.paneIndex === paneIndex && drawing.indicatorId === indicatorId).length
      : 0;
  const getSelectedDrawingForPane = (paneIndex: number) =>
    isAuthenticated
      ? drawings.find((drawing) => drawing.id === selectedDrawingId && drawing.paneIndex === paneIndex) ?? null
      : null;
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
    if (!isAuthenticated) return;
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
    if (activeIconToolTab === 'emojis') setActiveEmojiCategory(EMOJI_CATEGORIES[0].id);
    else if (activeIconToolTab === 'icons') setActiveIconCategory(ICON_CATEGORIES[0].id);
  }, [activeDrawingMenu, activeIconToolTab]);
  const renderEmojiGlyphCell = (char: string, name: string, size: number) => {
    const active = activeDrawingTool === 'emoji' && selectedIconDrawingValue === char;
    return (
      <button
        key={char}
        type="button"
        role="menuitemradio"
        aria-checked={active}
        aria-label={name}
        title={name}
        className="icon-tool-item"
        data-active={active}
        onClick={() => selectIconDrawingItem(char, size)}
      >
        <img
          className="icon-tool-img"
          src={twemojiSvgUrl(char)}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      </button>
    );
  };
  const renderIconToolMenu = () => {
    // Icons paint with the theme foreground; emoji/stickers are full-colour Twemoji.
    const iconPickerColor = theme === 'dark' ? '#d1d4dc' : '#131722';
    let categoryBar: ReactNode = null;
    let scrollBody: ReactNode = null;

    if (activeIconToolTab === 'emojis') {
      // Top bar = scroll-to anchors; the body is one continuous, section-headed scroll (TradingView).
      categoryBar = (
        <div className="icon-tool-categories" role="tablist" aria-label="Emoji categories">
          {EMOJI_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={activeEmojiCategory === c.id}
              aria-label={c.label}
              title={c.label}
              className="icon-tool-category"
              data-active={activeEmojiCategory === c.id}
              onClick={() => selectIconCategory(c.id)}
            >
              <img className="icon-tool-category-img" src={twemojiSvgUrl(c.icon)} alt="" aria-hidden="true" draggable={false} />
            </button>
          ))}
        </div>
      );
      scrollBody = EMOJI_CATEGORIES.map((c) => (
        <section key={c.id} className="icon-tool-section" data-cat={c.id}>
          <div className="icon-tool-section-label">{c.label}</div>
          <div className="icon-tool-grid" role="group" aria-label={c.label}>
            {c.emojis.map((emoji) => renderEmojiGlyphCell(emoji.c, emoji.n, 28))}
          </div>
        </section>
      ));
    } else if (activeIconToolTab === 'stickers') {
      scrollBody = (
        <section className="icon-tool-section" data-cat="stickers">
          <div className="icon-tool-section-label">Stickers</div>
          <div className="icon-tool-grid icon-tool-grid-stickers" role="group" aria-label="Stickers">
            {STICKER_EMOJIS.map((emoji) => renderEmojiGlyphCell(emoji.c, emoji.n, 44))}
          </div>
        </section>
      );
    } else {
      categoryBar = (
        <div className="icon-tool-categories" role="tablist" aria-label="Icon categories">
          {ICON_CATEGORIES.map((c) => {
            const rep = c.glyphs.find((g) => g.id === c.icon) ?? c.glyphs[0];
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={activeIconCategory === c.id}
                aria-label={c.label}
                title={c.label}
                className="icon-tool-category"
                data-active={activeIconCategory === c.id}
                onClick={() => selectIconCategory(c.id)}
              >
                <img className="icon-tool-category-svg" src={iconSvgDataUrl(rep.svg, iconPickerColor)} alt="" aria-hidden="true" draggable={false} />
              </button>
            );
          })}
        </div>
      );
      scrollBody = ICON_CATEGORIES.map((c) => (
        <section key={c.id} className="icon-tool-section" data-cat={c.id}>
          <div className="icon-tool-section-label">{c.label}</div>
          <div className="icon-tool-grid" role="group" aria-label={c.label}>
            {c.glyphs.map((glyph) => {
              const token = `${ICON_TOKEN_PREFIX}${glyph.id}`;
              const active = activeDrawingTool === 'emoji' && selectedIconDrawingValue === token;
              return (
                <button
                  key={glyph.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  aria-label={glyph.name}
                  title={glyph.name}
                  className="icon-tool-item icon-tool-item-vector"
                  data-active={active}
                  onClick={() => selectIconDrawingItem(token, 28)}
                >
                  <img className="icon-tool-svg" src={iconSvgDataUrl(glyph.svg, iconPickerColor)} alt="" aria-hidden="true" draggable={false} />
                </button>
              );
            })}
          </div>
        </section>
      ));
    }

    return (
      <div className="drawing-tool-menu icon-tools-menu" role="menu" aria-label="Icons">
        {categoryBar}
        <div className="icon-tool-scroll" ref={iconToolScrollRef} onScroll={handleIconToolScroll}>
          {scrollBody}
        </div>
        <div className="icon-tool-tabs" role="tablist" aria-label="Icon types">
          {ICON_TOOL_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={activeIconToolTab === tab.value}
              className="icon-tool-tab"
              data-active={activeIconToolTab === tab.value}
              onClick={() => setActiveIconToolTab(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>
    );
  };
  const renderDrawingMenuEntry = (entry: DrawingMenuEntry) => {
    if (entry.type === 'section') {
      return (
        <span key={entry.label} className="drawing-tool-menu-section" role="presentation">
          {entry.label}
        </span>
      );
    }

    const active = entry.tool !== undefined && activeDrawingTool === entry.tool;
    const handleEntryClick = () => {
      if (entry.disabled) return;
      if (entry.tool) {
        selectDrawingTool(entry.tool);
      }
    };

    return (
      <button
        key={entry.id}
        type="button"
        role="menuitemradio"
        aria-checked={active}
        aria-disabled={entry.disabled ? 'true' : undefined}
        className="drawing-tool-menu-item"
        data-active={active}
        data-disabled={entry.disabled === true}
        onClick={handleEntryClick}
      >
        <span className={`drawing-tool-icon ${entry.icon}`} aria-hidden="true">
          {FIB_TOOL_ICONS[entry.icon] ??
            PATTERN_TOOL_ICONS[entry.icon] ??
            FORECAST_TOOL_ICONS[entry.icon] ??
            SHAPE_TOOL_ICONS[entry.icon] ??
            TEXT_TOOL_ICONS[entry.icon] ??
            null}
        </span>
        <span>{entry.label}</span>
        {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
      </button>
    );
  };
  const renderCursorMenuEntry = (entry: CursorMenuEntry, index: number) => {
    if (entry.type === 'divider') {
      return (
        <div key={`divider-${index}`} className="cursor-menu-divider" role="separator">
          <div className="cursor-menu-divider-line" />
        </div>
      );
    }

    const selected = cursorTool === entry.id;
    const favorite = favoriteCursorTools[entry.id] === true;
    const favoriteLabel = favorite ? 'Remove from favorites' : 'Add to favorites';

    return (
      <div
        key={entry.id}
        role="menuitemradio"
        aria-checked={selected}
        aria-label={CURSOR_TOOL_LABELS[entry.id]}
        tabIndex={0}
        className="cursor-menu-item"
        data-selected={selected}
        onClick={() => selectCursorTool(entry.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            selectCursorTool(entry.id);
          }
        }}
      >
        <span className="cursor-menu-item-icon" aria-hidden="true">
          {CURSOR_TOOL_ICONS[entry.id]}
        </span>
        <span className="cursor-menu-item-label">{CURSOR_TOOL_LABELS[entry.id]}</span>
        <button
          type="button"
          className="cursor-menu-item-favorite"
          data-favorite={favorite}
          aria-label={favoriteLabel}
          title={favoriteLabel}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            toggleCursorToolFavorite(entry.id);
          }}
        >
          {favorite ? CURSOR_FAVORITE_FILLED_ICON : CURSOR_FAVORITE_OUTLINE_ICON}
        </button>
      </div>
    );
  };
  const handleCursorMainButtonClick = () => {
    if (!isAuthenticated) {
      clearDrawingInteractionState();
      return;
    }

    if (activeDrawingTool !== null) {
      selectCursorTool(cursorTool);
      return;
    }

    toggleDrawingMenu('cursor');
  };
  const renderDrawingToolRail = () => {
    if (!isAuthenticated) return null;

    const visibleLineTool =
      activeDrawingTool !== null && isClassicLineDrawingTool(activeDrawingTool)
        ? activeDrawingTool
        : lastDrawingTool;
    const visibleFibTool =
      activeDrawingTool !== null && isFibDrawingTool(activeDrawingTool) ? activeDrawingTool : lastFibTool;
    const visiblePatternTool =
      activeDrawingTool !== null && isPatternDrawingTool(activeDrawingTool) ? activeDrawingTool : lastPatternTool;
    const visibleForecastTool =
      activeDrawingTool !== null && isForecastDrawingTool(activeDrawingTool) ? activeDrawingTool : lastForecastTool;
    const visibleShapeTool =
      activeDrawingTool !== null && isShapeDrawingTool(activeDrawingTool) ? activeDrawingTool : lastShapeTool;
    const visibleTextTool =
      activeDrawingTool !== null && isTextMenuDrawingTool(activeDrawingTool) ? activeDrawingTool : lastTextTool;
    const visibleIconTool =
      activeDrawingTool !== null && isIconDrawingTool(activeDrawingTool) ? activeDrawingTool : lastIconTool;
    const magnetModeLabel = DRAWING_MAGNET_MODE_LABELS[drawingMagnetMode];

    return (
      <div className="drawing-tool-rail" role="toolbar" aria-label="Drawing tools" ref={drawingToolsRef}>
        <div className="drawing-tool-group">
          <div className="drawing-cursor-control">
            <button
              type="button"
              className="drawing-cursor-main"
              aria-label={`Cursor tool, ${CURSOR_TOOL_LABELS[cursorTool]}`}
              title={CURSOR_TOOL_LABELS[cursorTool]}
              aria-haspopup="menu"
              aria-expanded={activeDrawingMenu === 'cursor'}
              data-active={activeDrawingTool === null}
              onClick={handleCursorMainButtonClick}
            >
              <span className="drawing-cursor-icon" aria-hidden="true">
                {CURSOR_TOOL_ICONS[cursorTool]}
              </span>
            </button>
          </div>
          {activeDrawingMenu === 'cursor' && (
            <div className="drawing-tool-menu cursor-menu" role="menu" aria-label="Cursors">
              {CURSOR_MENU_ENTRIES.map(renderCursorMenuEntry)}
              <div className="cursor-menu-divider" role="separator">
                <div className="cursor-menu-divider-line" />
              </div>
              <div
                role="menuitemcheckbox"
                aria-checked={valuesTooltipOnLongPress}
                tabIndex={0}
                className="cursor-menu-toggle"
                onClick={toggleValuesTooltipOnLongPress}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleValuesTooltipOnLongPress();
                  }
                }}
              >
                <span className="cursor-menu-toggle-label">Values tooltip on long press</span>
                <span className="cursor-menu-switch" data-checked={valuesTooltipOnLongPress} aria-hidden="true">
                  <span className="cursor-menu-switch-thumb" />
                </span>
              </div>
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visibleLineTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'line-tools'}
            title={DRAWING_TOOL_LABELS[visibleLineTool]}
            data-active={
              activeDrawingMenu === 'line-tools' ||
              (activeDrawingTool !== null && isClassicLineDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('line-tools')}
          >
            <span className={`drawing-tool-icon ${visibleLineTool}`} aria-hidden="true" />
          </button>
          {activeDrawingMenu === 'line-tools' && (
            <div className="drawing-tool-menu line-tools-menu" role="menu" aria-label="Trend line tools">
              {LINE_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visibleFibTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'fib-tools'}
            title={DRAWING_TOOL_LABELS[visibleFibTool]}
            data-active={
              activeDrawingMenu === 'fib-tools' || (activeDrawingTool !== null && isFibDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('fib-tools')}
          >
            <span className={`drawing-tool-icon ${visibleFibTool}`} aria-hidden="true">
              {FIB_TOOL_ICONS[visibleFibTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'fib-tools' && (
            <div className="drawing-tool-menu line-tools-menu fib-tools-menu" role="menu" aria-label="Fibonacci tools">
              {FIB_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visiblePatternTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'pattern-tools'}
            title={DRAWING_TOOL_LABELS[visiblePatternTool]}
            data-active={
              activeDrawingMenu === 'pattern-tools' ||
              (activeDrawingTool !== null && isPatternDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('pattern-tools')}
          >
            <span className={`drawing-tool-icon ${visiblePatternTool}`} aria-hidden="true">
              {PATTERN_TOOL_ICONS[visiblePatternTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'pattern-tools' && (
            <div
              className="drawing-tool-menu line-tools-menu pattern-tools-menu"
              role="menu"
              aria-label="Chart pattern tools"
            >
              {PATTERN_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visibleForecastTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'forecast-tools'}
            title={DRAWING_TOOL_LABELS[visibleForecastTool]}
            data-active={
              activeDrawingMenu === 'forecast-tools' ||
              (activeDrawingTool !== null && isForecastDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('forecast-tools')}
          >
            <span className={`drawing-tool-icon ${visibleForecastTool}`} aria-hidden="true">
              {FORECAST_TOOL_ICONS[visibleForecastTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'forecast-tools' && (
            <div
              className="drawing-tool-menu line-tools-menu forecast-tools-menu"
              role="menu"
              aria-label="Forecasting tools"
            >
              {FORECAST_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visibleShapeTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'shape-tools'}
            title={DRAWING_TOOL_LABELS[visibleShapeTool]}
            data-active={
              activeDrawingMenu === 'shape-tools' ||
              (activeDrawingTool !== null && isShapeDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('shape-tools')}
          >
            <span className={`drawing-tool-icon ${visibleShapeTool}`} aria-hidden="true">
              {SHAPE_TOOL_ICONS[visibleShapeTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'shape-tools' && (
            <div
              className="drawing-tool-menu line-tools-menu shape-tools-menu"
              role="menu"
              aria-label="Brushes, arrows, and shapes"
            >
              {SHAPE_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${DRAWING_TOOL_LABELS[visibleTextTool]} drawing tool group`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'text-tools'}
            title={DRAWING_TOOL_LABELS[visibleTextTool]}
            data-active={
              activeDrawingMenu === 'text-tools' ||
              (activeDrawingTool !== null && isTextMenuDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('text-tools')}
          >
            <span className={`drawing-tool-icon ${visibleTextTool}`} aria-hidden="true">
              {TEXT_TOOL_ICONS[visibleTextTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'text-tools' && (
            <div
              className="drawing-tool-menu line-tools-menu text-tools-menu"
              role="menu"
              aria-label="Text and notes"
            >
              {TEXT_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
            </div>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label="Icons drawing tool group"
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'icon-tools'}
            title="Icons"
            data-active={
              activeDrawingMenu === 'icon-tools' ||
              (activeDrawingTool !== null && isIconDrawingTool(activeDrawingTool))
            }
            onClick={() => toggleDrawingMenu('icon-tools')}
          >
            <span className={`drawing-tool-icon ${visibleIconTool}`} aria-hidden="true">
              {ICON_TOOL_ICONS[visibleIconTool] ?? null}
            </span>
          </button>
          {activeDrawingMenu === 'icon-tools' && renderIconToolMenu()}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label="Measure"
            title={DRAWING_TOOL_LABELS.measure}
            data-active={activeDrawingTool === 'measure'}
            onClick={() => selectDrawingTool('measure')}
          >
            <span className="drawing-tool-icon measure" aria-hidden="true">
              <Ruler size={21} strokeWidth={1.8} />
            </span>
          </button>
        </div>
        <div className="drawing-tool-group drawing-tool-group--stack">
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            data-name="zoom"
            data-active={railZoomActive ? 'true' : 'false'}
            disabled={!activePane?.candles.length}
            onClick={handleRailZoomToggle}
          >
            <span className="drawing-tool-icon rail-zoom" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width={28} height={28} fill="currentColor">
                <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
                <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
                <path d="M9 13h7v-1H9z" />
                <path d="M13 16V9h-1v7z" />
            </svg>
          </span>
        </button>
          {railZoomHistory.length > 0 && (
            <button type="button" aria-label="Zoom out" title="Zoom out" data-name="zoom-out" onClick={handleRailZoomOut}>
              <span className="drawing-tool-icon rail-zoom" aria-hidden="true">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width={28} height={28} fill="currentColor">
                  <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
                  <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
                  <path d="M9 13h7v-1H9z" />
                </svg>
              </span>
            </button>
          )}
        </div>
        <div className="drawing-tool-group">
          <button
            type="button"
            aria-label={`${magnetModeLabel}. Snaps drawings to candle OHLC values.`}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'magnet'}
            title={`${magnetModeLabel}. Select magnet type. Ctrl/Cmd temporarily toggles while drawing.`}
            data-name="magnet"
            data-active={drawingMagnetMode !== 'off'}
            data-magnet-mode={drawingMagnetMode}
            onClick={() => toggleDrawingMenu('magnet')}
          >
            <span className="drawing-tool-icon magnet" aria-hidden="true">
              <Magnet size={21} strokeWidth={1.85} />
            </span>
          </button>
          {activeDrawingMenu === 'magnet' && (
            <div className="drawing-tool-menu magnet-menu" role="menu" aria-label="Magnet mode">
              {DRAWING_MAGNET_MENU_ENTRIES.map((entry) => (
                <button
                  key={entry.mode}
                  type="button"
                  className="drawing-tool-menu-item magnet-menu-item"
                  role="menuitemradio"
                  aria-checked={drawingMagnetMode === entry.mode}
                  data-active={drawingMagnetMode === entry.mode}
                  onClick={() => selectDrawingMagnetMode(entry.mode)}
                >
                  <span className="drawing-tool-icon magnet-menu-check" aria-hidden="true">
                    {drawingMagnetMode === entry.mode ? <Check size={15} strokeWidth={2.2} /> : null}
                  </span>
                  <span>{entry.label}</span>
                  <span className="magnet-menu-description">{entry.description}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };
  const renderSelectedDrawingToolbar = (paneIndex: number) => {
    const drawing = getSelectedDrawingForPane(paneIndex);
    const style = getSelectedDrawingToolbarStyle(paneIndex);
    if (!isAuthenticated || !drawing || !style) return null;
    const isTextToolDrawing = isTextDrawingTool(drawing.kind);
    // The plain Text tool has no shape fill — its toolbar color button edits the text color instead.
    const toolbarColorTargetsText = drawing.kind === 'text';
    const toolbarColorValue = toolbarColorTargetsText ? drawing.textColor : drawing.color;
    const patchToolbarColor = (value: string) =>
      patchSelectedDrawing(toolbarColorTargetsText ? { textColor: value } : { color: value });
    const drawingCoordinatePoints = drawing.anchors.map((anchor) => ({
      ...anchor,
      logicalIndex: getCurrentAnchorLogicalIndex(paneIndex, anchor),
    }));
    const pointOne = drawingCoordinatePoints[0];
    const pointTwo = drawingCoordinatePoints[1];
    const usesTabbedSettingsDialog = true;
    const closeDrawingSettingsDialog = () => {
      setActiveDrawingToolbarMenu(null);
      setDrawingToolbarStatus('');
    };
    const handleDrawingSettingsTemplateAction = (event: React.ChangeEvent<HTMLSelectElement>) => {
      const action = event.target.value;
      event.target.value = '';

      if (action === 'save') {
        saveDrawingStylePreset(drawing);
      } else if (action === 'apply') {
        applyDrawingStylePreset();
      } else if (action === 'reset') {
        resetSelectedDrawingStyle();
      }
    };
    const isVisibilityGroupChecked = (group: (typeof DRAWING_VISIBILITY_GROUPS)[number]) =>
      group.timeframes.length === 0 ||
      group.timeframes.every((timeframe) => drawing.timeframeVisibility[timeframe] !== false);
    const updateVisibilityGroup = (
      group: (typeof DRAWING_VISIBILITY_GROUPS)[number],
      checked: boolean
    ) => {
      if (group.timeframes.length === 0) return;

      patchSelectedDrawing({
        timeframeVisibility: {
          ...drawing.timeframeVisibility,
          ...group.timeframes.reduce<Record<string, boolean>>((nextVisibility, timeframe) => {
            nextVisibility[timeframe] = checked;
            return nextVisibility;
          }, {}),
        },
      });
    };
    const renderDialogFooter = () => (
      <div className="drawing-settings-dialog-footer">
        <select
          aria-label="Drawing template action"
          className="drawing-settings-template-select"
          defaultValue=""
          onChange={handleDrawingSettingsTemplateAction}
        >
          <option value="">Template</option>
          <option value="save">Save current style</option>
          <option value="apply">Apply saved style</option>
          <option value="reset">Reset style</option>
        </select>
        <div className="drawing-settings-dialog-actions">
          <button type="button" onClick={closeDrawingSettingsDialog}>
            Cancel
          </button>
          <button type="button" className="drawing-settings-ok-button" onClick={closeDrawingSettingsDialog}>
            Ok
          </button>
        </div>
      </div>
    );
    const renderDrawingSettingsTabPanel = () => {
      if (activeDrawingSettingsTab === 'style' && isTextToolDrawing) {
        const tableRows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
        const tableCols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
        const updateTableSize = (rows: number, cols: number) => {
          const nextRows = clamp(Math.round(rows), 1, TEXT_TABLE_MAX_ROWS);
          const nextCols = clamp(Math.round(cols), 1, TEXT_TABLE_MAX_COLS);
          patchSelectedDrawing({
            tableRows: nextRows,
            tableCols: nextCols,
            tableCells: resizeTableCells(drawing.tableCells, nextRows, nextCols),
          });
        };

        return (
          <div className="drawing-settings-tab-panel">
            {drawing.kind === 'image' && (
              <label className="drawing-settings-row">
                <span>Opacity</span>
                <input
                  type="range"
                  min="10"
                  max="100"
                  value={Math.round(drawing.opacity * 100)}
                  onChange={(event) =>
                    patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })
                  }
                />
              </label>
            )}
            {drawing.kind === 'post' && (
              <label className="drawing-settings-row">
                <span>Post link</span>
                <input
                  type="text"
                  value={drawing.contentUrl ?? ''}
                  onChange={(event) => {
                    const nextUrl = event.target.value.slice(0, 300);
                    const handleMatch = nextUrl.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]+)/i);
                    patchSelectedDrawing({
                      contentUrl: nextUrl,
                      contentMeta: handleMatch ? `@${handleMatch[1]!.replace(/^@/, '')}` : 'Post',
                    });
                  }}
                />
              </label>
            )}
            {drawing.kind !== 'text' && !isContentDrawingTool(drawing.kind) && (
              <div className="drawing-settings-row">
                <span>
                  {drawing.kind === 'signpost'
                    ? 'Stem color'
                    : drawing.kind === 'note'
                      ? 'Accent color'
                      : drawing.kind === 'flag-mark'
                        ? 'Flag color'
                        : 'Background color'}
                </span>
                <div className="drawing-settings-inline-controls">
                  <label className="drawing-settings-color-picker" aria-label="Drawing color">
                    <input
                      type="color"
                      value={colorToInputValue(drawing.color, DRAWING_DEFAULT_COLOR)}
                      onChange={(event) => patchSelectedDrawing({ color: event.target.value })}
                    />
                    <span style={{ backgroundColor: drawing.color }} aria-hidden="true" />
                  </label>
                  {drawing.kind === 'callout' && (
                    <input
                      type="range"
                      aria-label="Background opacity"
                      min="10"
                      max="100"
                      value={Math.round(drawing.opacity * 100)}
                      onChange={(event) =>
                        patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })
                      }
                    />
                  )}
                </div>
              </div>
            )}
            {drawing.kind === 'table' && (
              <>
                <label className="drawing-settings-row">
                  <span>Rows</span>
                  <input
                    type="number"
                    min={1}
                    max={TEXT_TABLE_MAX_ROWS}
                    value={tableRows}
                    onChange={(event) => updateTableSize(Number(event.target.value), tableCols)}
                  />
                </label>
                <label className="drawing-settings-row">
                  <span>Columns</span>
                  <input
                    type="number"
                    min={1}
                    max={TEXT_TABLE_MAX_COLS}
                    value={tableCols}
                    onChange={(event) => updateTableSize(tableRows, Number(event.target.value))}
                  />
                </label>
              </>
            )}
            {hasInlineTextEditor(drawing.kind) && drawing.kind !== 'table' && (
              <span className="drawing-settings-section-label">
                Double-click the drawing on the chart to edit its text inline.
              </span>
            )}
            {drawing.kind === 'table' && (
              <span className="drawing-settings-section-label">
                Double-click a cell on the chart to edit its content.
              </span>
            )}
          </div>
        );
      }

      if (activeDrawingSettingsTab === 'style') {
        return (
          <div className="drawing-settings-tab-panel">
            <div className="drawing-settings-row">
              <span>Line</span>
              <div className="drawing-settings-inline-controls">
                <label className="drawing-settings-color-picker" aria-label="Line color">
                  <input
                    type="color"
                    value={colorToInputValue(drawing.color, DRAWING_DEFAULT_COLOR)}
                    onChange={(event) => patchSelectedDrawing({ color: event.target.value })}
                  />
                  <span style={{ backgroundColor: drawing.color }} aria-hidden="true" />
                </label>
                <select
                  aria-label="Line style"
                  className="drawing-settings-line-select"
                  value={drawing.lineStyle}
                  onChange={(event) => patchSelectedDrawing({ lineStyle: event.target.value as DrawingLineStyle })}
                >
                  {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {(isClassicLineDrawingTool(drawing.kind) || drawing.kind === 'arrow') && (
                  <>
                    <button
                      type="button"
                      className="drawing-settings-end-button"
                      aria-label="Toggle left arrow end"
                      data-active={drawing.leftEnd === 'arrow'}
                      onClick={() => patchSelectedDrawing({ leftEnd: drawing.leftEnd === 'arrow' ? 'none' : 'arrow' })}
                    >
                      <span className="drawing-settings-line-end-sample" data-end="left" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="drawing-settings-end-button"
                      aria-label="Toggle right arrow end"
                      data-active={drawing.rightEnd === 'arrow'}
                      onClick={() => patchSelectedDrawing({ rightEnd: drawing.rightEnd === 'arrow' ? 'none' : 'arrow' })}
                    >
                      <span className="drawing-settings-line-end-sample" data-end="right" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>
            {(drawing.kind === 'trend-line' || isFibExtendableDrawingTool(drawing.kind)) && (
              <label className="drawing-settings-row">
                <span>Extend</span>
                <select
                  value={drawing.extend}
                  onChange={(event) => patchSelectedDrawing({ extend: event.target.value as DrawingExtendMode })}
                >
                  {DRAWING_EXTEND_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isFibDrawingTool(drawing.kind) && (
              <>
                {(isFibExtendableDrawingTool(drawing.kind) || drawing.kind === 'fib-spiral') && (
                  <label className="drawing-settings-checkbox-row">
                    <input
                      type="checkbox"
                      checked={drawing.fibReverse}
                      onChange={(event) => patchSelectedDrawing({ fibReverse: event.target.checked })}
                    />
                    <span>{drawing.kind === 'fib-spiral' ? 'Counterclockwise' : 'Reverse'}</span>
                  </label>
                )}
                {drawing.fibLevels.length > 0 && (
                  <>
                    <label className="drawing-settings-checkbox-row">
                      <input
                        type="checkbox"
                        checked={drawing.fibShowLevelLabels}
                        onChange={(event) => patchSelectedDrawing({ fibShowLevelLabels: event.target.checked })}
                      />
                      <span>Level labels</span>
                    </label>
                    {(drawing.kind === 'fib-retracement' || drawing.kind === 'fib-extension') && (
                      <label className="drawing-settings-checkbox-row">
                        <input
                          type="checkbox"
                          checked={drawing.fibShowPriceLabels}
                          onChange={(event) => patchSelectedDrawing({ fibShowPriceLabels: event.target.checked })}
                        />
                        <span>Prices in labels</span>
                      </label>
                    )}
                    {drawing.kind !== 'fib-time-zone' && drawing.kind !== 'fib-trend-time' && (
                      <label className="drawing-settings-checkbox-row">
                        <input
                          type="checkbox"
                          checked={drawing.fibBackground}
                          onChange={(event) => patchSelectedDrawing({ fibBackground: event.target.checked })}
                        />
                        <span>Background</span>
                      </label>
                    )}
                    <span className="drawing-settings-section-label">Levels</span>
                    <div className="drawing-settings-fib-levels">
                      {drawing.fibLevels.map((level, index) => (
                        <div key={index} className="drawing-settings-fib-level-row">
                          <input
                            type="checkbox"
                            aria-label={`Toggle level ${formatFibLevelValue(level.value)}`}
                            checked={level.enabled}
                            onChange={(event) =>
                              patchSelectedDrawing({
                                fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                  currentIndex === index ? { ...current, enabled: event.target.checked } : current
                                ),
                              })
                            }
                          />
                          <input
                            type="number"
                            step="0.001"
                            aria-label={`Level ${index + 1} value`}
                            value={Number(formatFibLevelValue(level.value))}
                            onChange={(event) => {
                              const nextValue = Number(event.target.value);
                              if (!Number.isFinite(nextValue)) return;

                              patchSelectedDrawing({
                                fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                  currentIndex === index ? { ...current, value: nextValue } : current
                                ),
                              });
                            }}
                          />
                          <label className="drawing-settings-color-picker" aria-label={`Level ${index + 1} color`}>
                            <input
                              type="color"
                              value={colorToInputValue(level.color, DRAWING_DEFAULT_COLOR)}
                              onChange={(event) =>
                                patchSelectedDrawing({
                                  fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                    currentIndex === index ? { ...current, color: event.target.value } : current
                                  ),
                                })
                              }
                            />
                            <span style={{ backgroundColor: level.color }} aria-hidden="true" />
                          </label>
                          <button
                            type="button"
                            className="drawing-settings-fib-level-remove"
                            aria-label={`Remove level ${formatFibLevelValue(level.value)}`}
                            onClick={() =>
                              patchSelectedDrawing({
                                fibLevels: drawing.fibLevels.filter((_, currentIndex) => currentIndex !== index),
                              })
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="drawing-settings-fib-level-add"
                        disabled={drawing.fibLevels.length >= 24}
                        onClick={() => {
                          const lastLevel = drawing.fibLevels[drawing.fibLevels.length - 1];
                          const nextValue = lastLevel ? Number((lastLevel.value + 0.5).toFixed(3)) : 0;
                          patchSelectedDrawing({
                            fibLevels: [
                              ...drawing.fibLevels,
                              { value: nextValue, enabled: true, color: getFibLevelColor(nextValue) },
                            ],
                          });
                        }}
                      >
                        + Add level
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
            {isClassicLineDrawingTool(drawing.kind) && (
              <label className="drawing-settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={drawing.showMiddlePoint}
                  onChange={(event) => patchSelectedDrawing({ showMiddlePoint: event.target.checked })}
                />
                <span>Middle point</span>
              </label>
            )}
            <label className="drawing-settings-checkbox-row">
              <input
                type="checkbox"
                checked={drawing.showPriceLabels}
                onChange={(event) => patchSelectedDrawing({ showPriceLabels: event.target.checked })}
              />
              <span>Price labels</span>
            </label>
            <span className="drawing-settings-section-label">Info</span>
            <label className="drawing-settings-row">
              <span>Stats</span>
              <select
                value={getDrawingStatsSelectValue(drawing.stats)}
                onChange={(event) =>
                  patchSelectedDrawing({
                    stats: createDrawingStatsFromSelectValue(
                      drawing.stats,
                      event.target.value as DrawingStatsSelectValue
                    ),
                  })
                }
              >
                {DRAWING_STATS_SELECT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="drawing-settings-row">
              <span>Stats position</span>
              <select
                value={drawing.stats.position}
                onChange={(event) =>
                  patchSelectedDrawing({
                    stats: { ...drawing.stats, position: event.target.value as DrawingStatsPosition },
                  })
                }
              >
                {DRAWING_STATS_POSITION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="drawing-settings-checkbox-row">
              <input
                type="checkbox"
                checked={drawing.stats.alwaysShow}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, alwaysShow: event.target.checked } })
                }
              />
              <span>Always show stats</span>
            </label>
          </div>
        );
      }

      if (activeDrawingSettingsTab === 'text') {
        return (
          <div className="drawing-settings-tab-panel">
            <div className="drawing-settings-text-toolbar">
              <label className="drawing-settings-color-picker" aria-label="Text color">
                <input
                  type="color"
                  value={colorToInputValue(drawing.textColor, DRAWING_DEFAULT_TEXT_COLOR)}
                  onChange={(event) => patchSelectedDrawing({ textColor: event.target.value })}
                />
                <span style={{ backgroundColor: drawing.textColor }} aria-hidden="true" />
              </label>
              <select
                aria-label="Text size"
                value={drawing.textSize}
                onChange={(event) => patchSelectedDrawing({ textSize: Number(event.target.value) })}
              >
                {DRAWING_TEXT_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Bold text"
                data-active={drawing.textBold}
                onClick={() => patchSelectedDrawing({ textBold: !drawing.textBold })}
              >
                B
              </button>
              <button
                type="button"
                aria-label="Italic text"
                data-active={drawing.textItalic}
                onClick={() => patchSelectedDrawing({ textItalic: !drawing.textItalic })}
              >
                I
              </button>
            </div>
            <textarea
              aria-label="Drawing text"
              maxLength={120}
              placeholder="Add text"
              value={drawing.text}
              onChange={(event) =>
                patchSelectedDrawing({
                  text: event.target.value,
                  showText: event.target.value.trim().length > 0,
                })
              }
            />
            <label className="drawing-settings-row">
              <span>Text alignment</span>
              <div className="drawing-settings-inline-controls">
                <select
                  aria-label="Text vertical alignment"
                  value={drawing.textVerticalAlignment}
                  onChange={(event) =>
                    patchSelectedDrawing({
                      textVerticalAlignment: event.target.value as DrawingTextVerticalAlignment,
                    })
                  }
                >
                  {DRAWING_TEXT_VERTICAL_ALIGNMENT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Text horizontal alignment"
                  value={drawing.textAlignment}
                  onChange={(event) =>
                    patchSelectedDrawing({ textAlignment: event.target.value as DrawingTextAlignment })
                  }
                >
                  {DRAWING_TEXT_ALIGNMENT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </label>
          </div>
        );
      }

      if (activeDrawingSettingsTab === 'coordinates') {
        return (
          <div className="drawing-settings-tab-panel">
            {drawingCoordinatePoints.map((point, index) => (
              <div key={index} className="drawing-settings-coordinate-row">
                <span>#{index + 1} (price, bar)</span>
                <input
                  type="number"
                  aria-label={`Point ${index + 1} price`}
                  value={Number(point.price.toFixed(2))}
                  step="0.01"
                  onChange={(event) => updateSelectedDrawingAnchor(index, { price: Number(event.target.value) })}
                />
                <input
                  type="number"
                  aria-label={`Point ${index + 1} bar`}
                  value={Number(point.logicalIndex.toFixed(2))}
                  step="0.25"
                  onChange={(event) =>
                    updateSelectedDrawingAnchor(index, { logicalIndex: Number(event.target.value) })
                  }
                />
              </div>
            ))}
          </div>
        );
      }

      return (
        <div className="drawing-settings-tab-panel visibility">
          {DRAWING_VISIBILITY_GROUPS.map((group) => (
            <div key={group.id} className="drawing-settings-visibility-row">
              <label>
                <input
                  type="checkbox"
                  checked={isVisibilityGroupChecked(group)}
                  onChange={(event) => updateVisibilityGroup(group, event.target.checked)}
                />
                <span>{group.label}</span>
              </label>
              {group.min !== undefined && group.max !== undefined && (
                <>
                  <input
                    type="number"
                    aria-label={`${group.label} minimum`}
                    min={group.min}
                    max={group.max}
                    defaultValue={group.min}
                  />
                  <span className="drawing-settings-range-track" aria-hidden="true">
                    <span />
                    <span />
                  </span>
                  <input
                    type="number"
                    aria-label={`${group.label} maximum`}
                    min={group.min}
                    max={group.max}
                    defaultValue={group.max}
                  />
                </>
              )}
            </div>
          ))}
        </div>
      );
    };
    const renderDrawingSettingsDialog = () => {
      if (activeDrawingToolbarMenu !== 'settings' || !usesTabbedSettingsDialog) return null;

      return (
        <div
          className="drawing-settings-dialog"
          role="dialog"
          aria-label={`${DRAWING_TOOL_LABELS[drawing.kind]} settings`}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="drawing-settings-dialog-header">
            <div className="drawing-settings-dialog-title">
              <strong>{DRAWING_TOOL_LABELS[drawing.kind]}</strong>
              <button type="button" aria-label="Rename drawing">
                <Pencil size={17} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
            <button type="button" aria-label="Close drawing settings" onClick={closeDrawingSettingsDialog}>
              <X size={24} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
          <div className="drawing-settings-tabs" role="tablist" aria-label="Drawing settings tabs">
            {DRAWING_SETTINGS_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={activeDrawingSettingsTab === tab.value}
                data-active={activeDrawingSettingsTab === tab.value}
                onClick={() => setActiveDrawingSettingsTab(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="drawing-settings-dialog-body">{renderDrawingSettingsTabPanel()}</div>
          {renderDialogFooter()}
        </div>
      );
    };
    const renderToolbarPanel = () => {
      if (!activeDrawingToolbarMenu) return null;
      if (activeDrawingToolbarMenu === 'settings' && usesTabbedSettingsDialog) return null;

      return (
        <div
          className={`drawing-toolbar-popover${
            activeDrawingToolbarMenu === 'more' ? ' drawing-toolbar-more-popover' : ''
          }`}
          role={activeDrawingToolbarMenu === 'more' || activeDrawingToolbarMenu === 'templates' ? 'menu' : 'group'}
          aria-label={`Drawing ${activeDrawingToolbarMenu} menu`}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {activeDrawingToolbarMenu === 'templates' && (
            <>
              <strong>Drawing template</strong>
              <button type="button" role="menuitem" onClick={() => saveDrawingStylePreset(drawing)}>
                Save current style
              </button>
              <button type="button" role="menuitem" onClick={applyDrawingStylePreset}>
                Apply saved style
              </button>
              <button type="button" role="menuitem" onClick={resetSelectedDrawingStyle}>
                Reset style
              </button>
            </>
          )}
          {activeDrawingToolbarMenu === 'color' && (
            <>
              <strong>{toolbarColorTargetsText ? 'Text color' : isTextToolDrawing ? 'Color' : 'Line color'}</strong>
              <div className="drawing-toolbar-swatch-grid" aria-label="Preset colors">
                {DRAWING_COLOR_SWATCHES.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className="drawing-toolbar-color-option"
                    aria-label={`Set drawing color ${color}`}
                    data-active={toolbarColorValue.toLowerCase() === color.toLowerCase()}
                    onClick={() => patchToolbarColor(color)}
                  >
                    <span style={{ backgroundColor: color }} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <label>
                <span>Custom</span>
                <input
                  type="color"
                  value={colorToInputValue(toolbarColorValue, DRAWING_DEFAULT_COLOR)}
                  onChange={(event) => patchToolbarColor(event.target.value)}
                />
              </label>
              {!toolbarColorTargetsText && (
                <label>
                  <span>Opacity</span>
                  <input
                    type="range"
                    min="10"
                    max="100"
                    value={Math.round(drawing.opacity * 100)}
                    onChange={(event) => patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })}
                  />
                </label>
              )}
            </>
          )}
          {activeDrawingToolbarMenu === 'text' && (
            <>
              <strong>Text</strong>
              <label>
                <span>Show text</span>
                <input
                  type="checkbox"
                  checked={drawing.showText}
                  onChange={(event) => patchSelectedDrawing({ showText: event.target.checked })}
                />
              </label>
              <label className="drawing-toolbar-stacked-label">
                <span>Text</span>
                <input
                  type="text"
                  maxLength={120}
                  value={drawing.text}
                  placeholder="Drawing note"
                  onChange={(event) =>
                    patchSelectedDrawing({
                      text: event.target.value,
                      showText: event.target.value.trim().length > 0 ? true : drawing.showText,
                    })
                  }
                />
              </label>
              <label>
                <span>Color</span>
                <input
                  type="color"
                  value={colorToInputValue(drawing.textColor, DRAWING_DEFAULT_TEXT_COLOR)}
                  onChange={(event) => patchSelectedDrawing({ textColor: event.target.value })}
                />
              </label>
              <label>
                <span>Size</span>
                <select
                  value={drawing.textSize}
                  onChange={(event) => patchSelectedDrawing({ textSize: Number(event.target.value) })}
                >
                  {DRAWING_TEXT_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}px
                    </option>
                  ))}
                </select>
              </label>
              <div className="drawing-toolbar-choice-grid" role="group" aria-label="Text emphasis">
                <button
                  type="button"
                  data-active={drawing.textBold}
                  onClick={() => patchSelectedDrawing({ textBold: !drawing.textBold })}
                >
                  B
                </button>
                <button
                  type="button"
                  data-active={drawing.textItalic}
                  onClick={() => patchSelectedDrawing({ textItalic: !drawing.textItalic })}
                >
                  I
                </button>
              </div>
              <div className="drawing-toolbar-menu-list" role="radiogroup" aria-label="Text alignment">
                {DRAWING_TEXT_ALIGNMENT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={drawing.textAlignment === option.value}
                    data-active={drawing.textAlignment === option.value}
                    onClick={() => patchSelectedDrawing({ textAlignment: option.value })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </>
          )}
          {activeDrawingToolbarMenu === 'width' && (
            <>
              <strong>Line width</strong>
              <div className="drawing-toolbar-choice-grid" role="radiogroup" aria-label="Line width">
                {DRAWING_LINE_WIDTH_OPTIONS.map((lineWidth) => (
                  <button
                    key={lineWidth}
                    type="button"
                    role="radio"
                    aria-checked={drawing.lineWidth === lineWidth}
                    data-active={drawing.lineWidth === lineWidth}
                    onClick={() => patchSelectedDrawing({ lineWidth })}
                  >
                    {lineWidth}px
                  </button>
                ))}
              </div>
            </>
          )}
          {activeDrawingToolbarMenu === 'style' && (
            <>
              <strong>Line style</strong>
              <div className="drawing-toolbar-menu-list" role="radiogroup" aria-label="Line style">
                {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={drawing.lineStyle === option.value}
                    data-active={drawing.lineStyle === option.value}
                    onClick={() => patchSelectedDrawing({ lineStyle: option.value })}
                  >
                    <span className="drawing-line-sample" data-style={option.value} aria-hidden="true" />
                    {option.label}
                  </button>
                ))}
              </div>
              <label>
                <span>Opacity</span>
                <input
                  type="range"
                  min="10"
                  max="100"
                  value={Math.round(drawing.opacity * 100)}
                  onChange={(event) => patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })}
                />
              </label>
              {(isClassicLineDrawingTool(drawing.kind) || drawing.kind === 'arrow') && (
                <>
                  <label>
                    <span>Left end</span>
                    <select
                      value={drawing.leftEnd}
                      onChange={(event) => patchSelectedDrawing({ leftEnd: event.target.value as DrawingArrowEnd })}
                    >
                      {DRAWING_ARROW_END_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Right end</span>
                    <select
                      value={drawing.rightEnd}
                      onChange={(event) => patchSelectedDrawing({ rightEnd: event.target.value as DrawingArrowEnd })}
                    >
                      {DRAWING_ARROW_END_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </>
          )}
          {activeDrawingToolbarMenu === 'settings' && (
            <>
              <strong>{DRAWING_TOOL_LABELS[drawing.kind]} settings</strong>
              <label>
                <span>Line</span>
                <select
                  value={drawing.lineStyle}
                  onChange={(event) => patchSelectedDrawing({ lineStyle: event.target.value as DrawingLineStyle })}
                >
                  {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Width</span>
                <input
                  type="number"
                  min="1"
                  max="6"
                  value={drawing.lineWidth}
                  onChange={(event) => patchSelectedDrawing({ lineWidth: clamp(Number(event.target.value), 1, 6) })}
                />
              </label>
              {isClassicLineDrawingTool(drawing.kind) && (
                <label>
                  <span>Middle point</span>
                  <input
                    type="checkbox"
                    checked={drawing.showMiddlePoint}
                    onChange={(event) => patchSelectedDrawing({ showMiddlePoint: event.target.checked })}
                  />
                </label>
              )}
              <label>
                <span>Price labels</span>
                <input
                  type="checkbox"
                  checked={drawing.showPriceLabels}
                  onChange={(event) => patchSelectedDrawing({ showPriceLabels: event.target.checked })}
                />
              </label>
              <span className="drawing-toolbar-section-label">Stats</span>
              <label>
                <span>Price range</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.priceRange}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, priceRange: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Percent change</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.percentChange}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, percentChange: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Change</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.change}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, change: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Bars range</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.barsRange}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, barsRange: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Date/time range</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.dateTimeRange}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, dateTimeRange: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Distance</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.distance}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, distance: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Angle</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.angle}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, angle: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Always show stats</span>
                <input
                  type="checkbox"
                  checked={drawing.stats.alwaysShow}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, alwaysShow: event.target.checked } })
                  }
                />
              </label>
              <label>
                <span>Stats position</span>
                <select
                  value={drawing.stats.position}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, position: event.target.value as DrawingStatsPosition } })
                  }
                >
                  {DRAWING_STATS_POSITION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {pointOne && (
                <div className="drawing-toolbar-coordinate-grid">
                  <span>Point 1</span>
                  <input
                    type="number"
                    aria-label="Point 1 bar"
                    value={Number(pointOne.logicalIndex.toFixed(2))}
                    step="0.25"
                    onChange={(event) =>
                      updateSelectedDrawingAnchor(0, { logicalIndex: Number(event.target.value) })
                    }
                  />
                  <input
                    type="number"
                    aria-label="Point 1 price"
                    value={Number(pointOne.price.toFixed(2))}
                    step="0.01"
                    onChange={(event) => updateSelectedDrawingAnchor(0, { price: Number(event.target.value) })}
                  />
                </div>
              )}
              {isTwoAnchorDrawingTool(drawing.kind) && pointTwo && (
                <div className="drawing-toolbar-coordinate-grid">
                  <span>Point 2</span>
                  <input
                    type="number"
                    aria-label="Point 2 bar"
                    value={Number(pointTwo.logicalIndex.toFixed(2))}
                    step="0.25"
                    onChange={(event) =>
                      updateSelectedDrawingAnchor(1, { logicalIndex: Number(event.target.value) })
                    }
                  />
                  <input
                    type="number"
                    aria-label="Point 2 price"
                    value={Number(pointTwo.price.toFixed(2))}
                    step="0.01"
                    onChange={(event) => updateSelectedDrawingAnchor(1, { price: Number(event.target.value) })}
                  />
                </div>
              )}
            </>
          )}
          {activeDrawingToolbarMenu === 'alert' && (
            <>
              <strong>{DRAWING_TOOL_LABELS[drawing.kind]} alert</strong>
              <label>
                <span>Condition</span>
                <select
                  value={drawing.alertCondition}
                  onChange={(event) =>
                    patchSelectedDrawing({ alertCondition: event.target.value as DrawingAlertCondition })
                  }
                >
                  {DRAWING_ALERT_CONDITION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Frequency</span>
                <select
                  value={drawing.alertFrequency}
                  onChange={(event) =>
                    patchSelectedDrawing({ alertFrequency: event.target.value as DrawingAlertFrequency })
                  }
                >
                  {DRAWING_ALERT_FREQUENCY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="drawing-toolbar-stacked-label">
                <span>Message</span>
                <input
                  type="text"
                  maxLength={160}
                  value={drawing.alertMessage}
                  placeholder="Drawing crossed"
                  onChange={(event) => patchSelectedDrawing({ alertMessage: event.target.value })}
                />
              </label>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  patchSelectedDrawing({ alertEnabled: !drawing.alertEnabled });
                  setDrawingToolbarStatus(drawing.alertEnabled ? 'Alert removed' : 'Alert created');
                }}
              >
                {drawing.alertEnabled ? 'Remove alert' : 'Create alert'}
              </button>
            </>
          )}
          {activeDrawingToolbarMenu === 'more' && (
            <div className="drawing-more-menu-shell">
              <div className="drawing-more-menu-branch">
                <button type="button" className="drawing-more-menu-row" role="menuitem" aria-haspopup="menu">
                  <Layers className="drawing-more-menu-icon" size={19} strokeWidth={1.8} aria-hidden="true" />
                  <span>Visual order</span>
                  <ChevronRight className="drawing-more-menu-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <div className="drawing-more-submenu" role="menu" aria-label="Visual order">
                  <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => moveSelectedDrawingVisualOrder('front')}>
                    <span className="drawing-more-menu-icon" aria-hidden="true" />
                    <span>Bring to front</span>
                  </button>
                  <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => moveSelectedDrawingVisualOrder('back')}>
                    <span className="drawing-more-menu-icon" aria-hidden="true" />
                    <span>Send to back</span>
                  </button>
                </div>
              </div>
              <div className="drawing-more-menu-branch">
                <button type="button" className="drawing-more-menu-row" role="menuitem" aria-haspopup="menu">
                  <span className="drawing-more-menu-icon" aria-hidden="true" />
                  <span>Visibility on intervals</span>
                  <ChevronRight className="drawing-more-menu-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <div className="drawing-more-submenu visibility" role="menu" aria-label="Visibility on intervals">
                  {DRAWING_VISIBILITY_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="drawing-more-menu-row"
                      role="menuitemradio"
                      aria-checked={drawing.visibility === option.value}
                      data-active={drawing.visibility === option.value}
                      onClick={() => patchSelectedDrawing({ visibility: option.value })}
                    >
                      <span className="drawing-more-menu-icon" aria-hidden="true">
                        {drawing.visibility === option.value && <Check size={16} strokeWidth={1.8} />}
                      </span>
                      <span>{option.label}</span>
                    </button>
                  ))}
                  <span className="drawing-more-menu-separator" role="presentation" />
                  <div className="drawing-more-timeframes" role="group" aria-label="Timeframe visibility">
                    {TIMEFRAME_OPTIONS.map((option) => (
                      <label key={option.value}>
                        <span>{option.label}</span>
                        <input
                          type="checkbox"
                          checked={drawing.timeframeVisibility[option.value] !== false}
                          onChange={(event) =>
                            patchSelectedDrawing({
                              timeframeVisibility: {
                                ...drawing.timeframeVisibility,
                                [option.value]: event.target.checked,
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <span className="drawing-more-menu-separator" role="presentation" />
              <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={duplicateSelectedDrawing}>
                <Copy className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
                <span>Clone</span>
                <kbd>⌘ + Drag</kbd>
              </button>
              <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => void copySelectedDrawing()}>
                <span className="drawing-more-menu-icon" aria-hidden="true" />
                <span>Copy</span>
                <kbd>⌘ + C</kbd>
              </button>
              <span className="drawing-more-menu-separator" role="presentation" />
              <button
                type="button"
                className="drawing-more-menu-row"
                role="menuitemcheckbox"
                aria-checked={!drawing.visible}
                onClick={() => patchSelectedDrawing({ visible: !drawing.visible })}
              >
                {drawing.visible ? (
                  <EyeOff className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <Eye className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>{drawing.visible ? 'Hide' : 'Show'}</span>
              </button>
            </div>
          )}
          {drawingToolbarStatus && activeDrawingToolbarMenu !== 'more' && (
            <span className="drawing-toolbar-status">{drawingToolbarStatus}</span>
          )}
        </div>
      );
    };
    const lineSampleStyle = {
      color: hexToRgba(drawing.color, drawing.opacity),
      backgroundColor: drawing.lineStyle === 'solid' ? hexToRgba(drawing.color, drawing.opacity) : undefined,
    };

    return (
      <div
        className="drawing-floating-toolbar"
        ref={selectedDrawingToolbarRef}
        role="toolbar"
        aria-label="Selected drawing actions"
        data-locked={drawing.locked}
        data-user-positioned={drawingToolbarPosition?.paneIndex === paneIndex}
        style={style}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="drawing-toolbar-drag-handle"
          aria-label="Move drawing toolbar"
          title="Move toolbar"
          onPointerDown={(event) => handleDrawingToolbarDragStart(paneIndex, event)}
          onPointerMove={handleDrawingToolbarDragMove}
          onPointerUp={handleDrawingToolbarDragEnd}
          onPointerCancel={handleDrawingToolbarDragEnd}
        >
          <GripVertical className="drawing-toolbar-icon" size={17} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Drawing templates"
          title="Templates"
          aria-expanded={activeDrawingToolbarMenu === 'templates'}
          data-active={activeDrawingToolbarMenu === 'templates'}
          onClick={() => toggleDrawingToolbarMenu('templates')}
        >
          <Bookmark className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
        <span className="drawing-toolbar-divider" aria-hidden="true" />
        <button
          type="button"
          aria-label={toolbarColorTargetsText ? 'Drawing text color' : 'Drawing line color'}
          title={toolbarColorTargetsText ? 'Text color' : isTextToolDrawing ? 'Color' : 'Line color'}
          aria-expanded={activeDrawingToolbarMenu === 'color'}
          data-active={activeDrawingToolbarMenu === 'color'}
          onClick={() => toggleDrawingToolbarMenu('color')}
        >
          <span className="drawing-color-swatch" style={{ backgroundColor: toolbarColorValue }} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Drawing text settings"
          title="Text"
          aria-expanded={activeDrawingToolbarMenu === 'text'}
          data-active={activeDrawingToolbarMenu === 'text'}
          onClick={() => toggleDrawingToolbarMenu('text')}
        >
          <Type className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
        {!isTextToolDrawing && (
          <button
            type="button"
            className="drawing-toolbar-wide-button"
            aria-label="Drawing line width"
            title="Line width"
            aria-expanded={activeDrawingToolbarMenu === 'width'}
            data-active={activeDrawingToolbarMenu === 'width'}
            onClick={() => toggleDrawingToolbarMenu('width')}
          >
            <span className="drawing-line-sample" data-style={drawing.lineStyle} style={lineSampleStyle} aria-hidden="true" />
            <span className="drawing-toolbar-value">{drawing.lineWidth}px</span>
          </button>
        )}
        {!isTextToolDrawing && (
          <button
            type="button"
            aria-label="Drawing line style"
            title="Line style"
            aria-expanded={activeDrawingToolbarMenu === 'style'}
            data-active={activeDrawingToolbarMenu === 'style'}
            onClick={() => toggleDrawingToolbarMenu('style')}
          >
            <span className="drawing-line-sample" data-style={drawing.lineStyle} style={lineSampleStyle} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          aria-label="Drawing settings"
          title="Settings"
          aria-expanded={activeDrawingToolbarMenu === 'settings'}
          data-active={activeDrawingToolbarMenu === 'settings'}
          onClick={() => toggleDrawingToolbarMenu('settings')}
        >
          <Settings className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
        {!isTextToolDrawing && (
          <button
            type="button"
            aria-label="Add alert to drawing"
            title="Add alert"
            aria-expanded={activeDrawingToolbarMenu === 'alert'}
            data-active={activeDrawingToolbarMenu === 'alert' || drawing.alertEnabled}
            onClick={() => toggleDrawingToolbarMenu('alert')}
          >
            <Bell className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          aria-label={drawing.locked ? 'Unlock drawing' : 'Lock drawing'}
          title={drawing.locked ? 'Unlock' : 'Lock'}
          onClick={toggleSelectedDrawingLock}
        >
          {drawing.locked ? (
            <Lock className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Unlock className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-label="Delete drawing"
          title={drawing.locked ? 'Unlock to delete' : 'Delete'}
          disabled={drawing.locked}
          onClick={removeSelectedDrawing}
        >
          <Trash2 className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="More drawing actions"
          title="More"
          aria-expanded={activeDrawingToolbarMenu === 'more'}
          data-active={activeDrawingToolbarMenu === 'more'}
          onClick={() => toggleDrawingToolbarMenu('more')}
        >
          <MoreHorizontal className="drawing-toolbar-icon" size={17} strokeWidth={2} aria-hidden="true" />
        </button>
        {renderToolbarPanel()}
        {renderDrawingSettingsDialog()}
      </div>
    );
  };
  const renderDrawingTextEditor = (paneIndex: number, surfaceId: string | null = null) => {
    if (!isAuthenticated || !drawingTextEditor || drawingTextEditor.paneIndex !== paneIndex) return null;
    if ((drawingTextEditor.indicatorId ?? null) !== surfaceId) return null;

    const drawing = drawings.find((current) => current.id === drawingTextEditor.drawingId);
    if (!drawing) return null;

    const points = drawing.anchors
      .map((anchor) => getDrawingPointForAnchor(paneIndex, anchor, surfaceId))
      .filter((point): point is { x: number; y: number } => point !== null);
    if (points.length === 0) return null;

    const editingCell =
      drawingTextEditor.cellRow !== undefined && drawingTextEditor.cellCol !== undefined
        ? { row: drawingTextEditor.cellRow, col: drawingTextEditor.cellCol }
        : null;
    const model = getTextDrawingRenderModel(drawing, points, {
      mutedTextColor: theme === 'dark' ? '#787b86' : '#9598a1',
      popupVisible: true,
      editingCell,
    });
    if (!model.editorRect) return null;

    const value = editingCell
      ? drawing.tableCells?.[editingCell.row]?.[editingCell.col] ?? ''
      : drawing.text;
    const lineHeight = Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
    const editorColor = drawing.kind === 'table' ? TEXT_DRAWING_CARD_TEXT : drawing.textColor;
    const align = drawing.kind === 'callout' || drawing.kind === 'signpost' ? 'center' : 'left';
    const width = editingCell ? model.editorRect.w : Math.max(model.editorRect.w + 30, 140);
    const height = editingCell ? model.editorRect.h : model.editorRect.h + lineHeight;
    const left = align === 'center' && !editingCell ? model.editorRect.x - (width - model.editorRect.w) / 2 : model.editorRect.x;

    return (
      <textarea
        ref={drawingTextEditorInputRef}
        className="drawing-text-editor"
        aria-label={`${DRAWING_TOOL_LABELS[drawing.kind]} text`}
        autoFocus
        spellCheck={false}
        placeholder={TEXT_DRAWING_PLACEHOLDER}
        value={value}
        style={{
          left,
          top: model.editorRect.y - 1,
          width,
          height,
          color: editorColor,
          caretColor: editorColor,
          fontStyle: drawing.textItalic ? 'italic' : 'normal',
          fontWeight: drawing.textBold ? 700 : 400,
          fontSize: drawing.textSize,
          lineHeight: `${lineHeight}px`,
          textAlign: align,
        }}
        onChange={(event) => updateDrawingTextEditorValue(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            closeDrawingTextEditor();
          }
        }}
        onBlur={() => closeDrawingTextEditor()}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      />
    );
  };
  // ===== TradingView right widget bar =====
  const renderWatchlistPage = () => {
    const selectedQuote = watchlistQuotes[activeSymbol] ?? null;
    const selectedAssetDetails = assetDetailsBySymbol[activeSymbol] ?? null;
    const isSelectedIndex = getSymbolVenue(activeSymbol) === 'indices';
    const selectedAssetType = getSymbolAssetType(activeSymbol);
    const selectedAssetStandard = ASSET_DETAIL_STANDARDS[selectedAssetType];
    const watchlistCatalog = symbolSearchOptions.length > 0 ? symbolSearchOptions : SYMBOL_SEARCH_OPTIONS;
    const resolveWatchlistOption = (symbol: string) =>
      watchlistCatalog.find((candidate) => candidate.symbol === symbol) ??
      SYMBOL_SEARCH_OPTIONS.find((candidate) => candidate.symbol === symbol);
    const { columns: watchlistColumns } = watchlistDisplaySettings;
    const watchlistColumnWidths = [
      watchlistColumns.last && '73px',
      watchlistColumns.change && '68px',
      watchlistColumns.changePercent && '60px',
      watchlistColumns.volume && '58px',
    ].filter((width): width is string => Boolean(width));
    const watchlistGridTemplate = `12px minmax(36px, 1fr) ${watchlistColumnWidths.join(' ')}`.trim();

    return (
      <div className="wb-page wb-page-watchlist">
        <div className="wb-widget wb-watchlist" style={{ flexBasis: `${watchlistSplit * 100}%` }}>
          <div className="wb-widget-header">
            <div className="wb-watchlists-menu-anchor">
              <button
                type="button"
                className="wb-title-button"
                aria-label="Watchlist"
                aria-expanded={watchlistMenuOpen}
                data-name="wb-watchlists-button"
                onClick={toggleWatchlistMenu}
              >
                <span className="wb-title-text">{activeWatchlistList.name}</span>
                <WbCaretIcon />
              </button>
              {watchlistMenuOpen && (
                <>
                  <div className="wb-menu-scrim" onClick={closeWatchlistMenu} />
                  <div className="wb-wlmenu" role="menu" aria-label="Watchlist actions">
                    <div
                      className="wb-wlmenu-row wb-wlmenu-switch-row"
                      role="menuitemcheckbox"
                      aria-checked={activeWatchlistList.shared}
                    >
                      <span className="wb-wlmenu-title">{watchlistShareStatus || 'Share list'}</span>
                      <label className="wb-wlmenu-switch-wrap">
                        <input
                          type="checkbox"
                          className="layout-sync-input"
                          checked={activeWatchlistList.shared}
                          onChange={toggleWatchlistShare}
                        />
                        <span className="layout-sync-switch" aria-hidden="true" />
                      </label>
                    </div>
                    <div className="wb-wlmenu-divider" role="separator" />
                    <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleAddAlertOnList}>
                      <WbIcon name="wl-menu-alert" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Add alert on the list…</span>
                    </button>
                    <button
                      type="button"
                      className="wb-wlmenu-row"
                      role="menuitem"
                      onClick={() => openWatchlistNameDialog('copy')}
                    >
                      <WbIcon name="ot-clone" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Make a copy…</span>
                    </button>
                    <button
                      type="button"
                      className="wb-wlmenu-row"
                      role="menuitem"
                      onClick={() => openWatchlistNameDialog('rename')}
                    >
                      <WbIcon name="wl-menu-rename" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Rename</span>
                    </button>
                    <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleAddWatchlistSection}>
                      <WbIcon name="wl-menu-section" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Add section</span>
                    </button>
                    <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleClearActiveWatchlist}>
                      <WbIcon name="wl-menu-clear" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Clear list</span>
                    </button>
                    <div className="wb-wlmenu-divider" role="separator" />
                    <button
                      type="button"
                      className="wb-wlmenu-row"
                      role="menuitem"
                      onClick={() => openWatchlistNameDialog('create')}
                    >
                      <WbIcon name="wl-menu-create" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Create new list…</span>
                    </button>
                    <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={triggerWatchlistUpload}>
                      <WbIcon name="wl-menu-upload" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Upload list…</span>
                    </button>
                    <div className="wb-wlmenu-divider" role="separator" />
                    <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={openWatchlistPicker}>
                      <WbIcon name="wl-menu-open" className="wb-wlmenu-icon" />
                      <span className="wb-wlmenu-title">Open list…</span>
                      <span className="wb-wlmenu-hotkey">⇧ W</span>
                    </button>
                  </div>
                </>
              )}
              <input
                ref={watchlistUploadInputRef}
                type="file"
                accept=".txt,.csv"
                className="sr-only"
                onChange={handleWatchlistUploadFile}
              />
            </div>
            <span className="wb-header-spacer" />
            <button type="button" className="wb-icon-button" aria-label="Add symbol" onClick={openSymbolSearch}>
              <WbIcon name="wl-add" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Advanced view" onClick={openWatchlistAdvancedView}>
              <WbIcon name="wl-advanced" />
            </button>
            <div className="wb-watchlist-settings-anchor">
              <button
                type="button"
                className="wb-icon-button"
                aria-label="Settings"
                aria-expanded={watchlistSettingsMenuOpen}
                onClick={toggleWatchlistSettingsMenu}
              >
                <WbIcon name="wl-dots" />
              </button>
              {watchlistSettingsMenuOpen && (
                <>
                  <div className="wb-menu-scrim" onClick={closeWatchlistSettingsMenu} />
                  <div className="wb-wlmenu wb-wlmenu--settings" role="menu" aria-label="Watchlist settings">
                    <div
                      className="wb-wlmenu-row wb-wlmenu-switch-row"
                      role="menuitemcheckbox"
                      aria-checked={watchlistDisplaySettings.tableView}
                    >
                      <span className="wb-wlmenu-title">Table view</span>
                      <label className="wb-wlmenu-switch-wrap">
                        <input
                          type="checkbox"
                          className="layout-sync-input"
                          checked={watchlistDisplaySettings.tableView}
                          onChange={toggleWatchlistTableView}
                        />
                        <span className="layout-sync-switch" aria-hidden="true" />
                      </label>
                    </div>
                    <div className="wb-wlmenu-divider" role="separator" />
                    <span className="wb-wlmenu-section-label">Customize columns</span>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="checkbox"
                        checked={watchlistDisplaySettings.columns.last}
                        onChange={() => toggleWatchlistColumn('last')}
                      />
                      <span className="wb-wlmenu-title">Last</span>
                    </label>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="checkbox"
                        checked={watchlistDisplaySettings.columns.change}
                        onChange={() => toggleWatchlistColumn('change')}
                      />
                      <span className="wb-wlmenu-title">Change</span>
                    </label>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="checkbox"
                        checked={watchlistDisplaySettings.columns.changePercent}
                        onChange={() => toggleWatchlistColumn('changePercent')}
                      />
                      <span className="wb-wlmenu-title">Change %</span>
                    </label>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="checkbox"
                        checked={watchlistDisplaySettings.columns.volume}
                        onChange={() => toggleWatchlistColumn('volume')}
                      />
                      <span className="wb-wlmenu-title">Volume</span>
                    </label>
                    <div className="wb-wlmenu-divider" role="separator" />
                    <span className="wb-wlmenu-section-label">Symbol display</span>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input type="checkbox" checked={watchlistDisplaySettings.showLogo} onChange={toggleWatchlistShowLogo} />
                      <span className="wb-wlmenu-title">Logo</span>
                    </label>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="radio"
                        name="wb-watchlist-symbol-display"
                        checked={watchlistDisplaySettings.symbolDisplay === 'symbol'}
                        onChange={() => setWatchlistSymbolDisplay('symbol')}
                      />
                      <span className="wb-wlmenu-title">Symbol</span>
                    </label>
                    <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                      <input
                        type="radio"
                        name="wb-watchlist-symbol-display"
                        checked={watchlistDisplaySettings.symbolDisplay === 'name'}
                        onChange={() => setWatchlistSymbolDisplay('name')}
                      />
                      <span className="wb-wlmenu-title">Name</span>
                    </label>
                  </div>
                </>
              )}
            </div>
          </div>
          {watchlistDisplaySettings.tableView && (
          <div className="wb-table-header" style={{ gridTemplateColumns: watchlistGridTemplate }}>
            <span className="wb-col-flag" aria-hidden="true" />
            <span className="wb-col-symbol">Symbol</span>
            {watchlistColumns.last && <span className="wb-col-num wb-col-last">Last</span>}
            {watchlistColumns.change && <span className="wb-col-num wb-col-chg">Chg</span>}
            {watchlistColumns.changePercent && <span className="wb-col-num wb-col-chgpct">Chg%</span>}
            {watchlistColumns.volume && <span className="wb-col-num wb-col-vol">Vol</span>}
          </div>
          )}
          <div className="wb-watchlist-body">
            {activeWatchlistList.sections.map((section) => {
              const isRenamingSection = watchlistSectionRenamingId === section.id;
              return (
                <div className="wb-section-group" key={section.id}>
                  <button
                    type="button"
                    className="wb-section-row"
                    aria-expanded={!section.collapsed}
                    onClick={() => toggleWatchlistSectionCollapsed(section.id)}
                  >
                    <svg
                      viewBox="0 0 8 8"
                      width="8"
                      height="8"
                      aria-hidden="true"
                      className="wb-section-caret"
                      data-collapsed={section.collapsed ? 'true' : 'false'}
                    >
                      <path fill="currentColor" d="m0 2.17 4 3.21 4-3.2L7.06 1 4 3.46.94 1z" />
                    </svg>
                    {isRenamingSection ? (
                      <input
                        autoFocus
                        type="text"
                        className="wb-section-rename-input"
                        defaultValue={section.name}
                        onClick={(event) => event.stopPropagation()}
                        onBlur={(event) => commitWatchlistSectionRename(section.id, event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') {
                            event.stopPropagation();
                            setWatchlistSectionRenamingId(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="wb-section-label">{section.name}</span>
                    )}
                  </button>
                  {!section.collapsed &&
                    section.symbols.map((symbol) => {
                      const option = resolveWatchlistOption(symbol);
                      if (!option) return null;
                      const quote = watchlistQuotes[symbol] ?? null;
                      const positive = (quote?.changePercent ?? 0) >= 0;
                      const toneClass = positive ? 'wb-up' : 'wb-down';
                      if (!watchlistDisplaySettings.tableView) {
                        return (
                          <button
                            type="button"
                            key={symbol}
                            className="wb-row wb-row-compact"
                            data-selected={symbol === activeSymbol ? 'true' : 'false'}
                            onClick={() => selectSymbolSearchOption(symbol)}
                          >
                            <span className="wb-row-compact-symbol">
                              {watchlistDisplaySettings.showLogo && (
                                <SymbolLogo option={option} className="wb-row-logo" />
                              )}
                              <span className="wb-row-compact-textstack">
                                <span className="wb-row-compact-ticker">{option.base}</span>
                                <span className="wb-row-compact-name">{option.name}</span>
                              </span>
                            </span>
                            <span className="wb-row-compact-pricestack">
                              <span className="wb-row-compact-last">{quote ? formatWbPrice(quote.last) : '—'}</span>
                              <span className={`wb-row-compact-chgline ${toneClass}`}>
                                {quote
                                  ? `${formatWbChange(quote.change, quote.last)} ${formatWbPercent(quote.changePercent)}`
                                  : '—'}
                              </span>
                            </span>
                          </button>
                        );
                      }
                      return (
                        <button
                          type="button"
                          key={symbol}
                          className="wb-row"
                          data-selected={symbol === activeSymbol ? 'true' : 'false'}
                          style={{ gridTemplateColumns: watchlistGridTemplate }}
                          onClick={() => selectSymbolSearchOption(symbol)}
                        >
                          <span className="wb-col-flag" aria-hidden="true" />
                          <span className="wb-col-symbol wb-row-symbol">
                            {watchlistDisplaySettings.showLogo && <SymbolLogo option={option} className="wb-row-logo" />}
                            <span className="wb-row-name">
                              {watchlistDisplaySettings.symbolDisplay === 'name' ? option.name : option.base}
                            </span>
                          </span>
                          {watchlistColumns.last && (
                            <span className="wb-col-num wb-col-last">{quote ? formatWbPrice(quote.last) : '—'}</span>
                          )}
                          {watchlistColumns.change && (
                            <span className={`wb-col-num wb-col-chg ${toneClass}`}>
                              {quote ? formatWbChange(quote.change, quote.last) : '—'}
                            </span>
                          )}
                          {watchlistColumns.changePercent && (
                            <span className={`wb-col-num wb-col-chgpct ${toneClass}`}>
                              {quote ? formatWbPercent(quote.changePercent) : '—'}
                            </span>
                          )}
                          {watchlistColumns.volume && (
                            <span className="wb-col-num wb-col-vol">{quote ? formatWbCompact(quote.volume) : '—'}</span>
                          )}
                        </button>
                      );
                    })}
                </div>
              );
            })}
          </div>
        </div>
        <div
          className="wb-widgethandle"
          role="separator"
          aria-orientation="horizontal"
          onPointerDown={handleWatchlistSplitDrag}
        />
        <div className="wb-widget wb-details">
          <div className="wb-widget-header">
            <span className="wb-details-symbol">
              <SymbolLogo option={selectedSymbolOption} className="wb-details-logo" />
              <span className="wb-details-symbol-name">{selectedSymbolOption.base}</span>
            </span>
            <span className="wb-header-spacer" />
            <button type="button" className="wb-icon-button" aria-label="Advanced view">
              <WbIcon name="dt-grid" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Customize">
              <WbIcon name="dt-edit" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="More">
              <WbIcon name="wl-dots" />
            </button>
          </div>
          <div className="wb-details-body">
            <div className="wb-details-name">
              {selectedSymbolOption.name}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 18 18"
                width="18"
                height="18"
                aria-hidden="true"
                className="wb-details-link-icon"
              >
                <path
                  fill="currentColor"
                  d="M4.5 3C3.67 3 3 3.67 3 4.5v9c0 .83.67 1.5 1.5 1.5h9c.83 0 1.5-.67 1.5-1.5V10h-1v3.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9c0-.28.22-.5.5-.5H8V3H4.5ZM11 4h2.3L9.14 8.15l.7.7L14 4.71V7h1V3h-4v1Z"
                />
              </svg>
              {' · '}
              {selectedSymbolOption.exchange}
            </div>
            <div className="wb-details-sector">{getSymbolMarketDescription(activeSymbol)}</div>
            <div className="wb-details-price-row">
              <span className="wb-details-price">{selectedQuote ? formatWbPrice(selectedQuote.last) : '—'}</span>
              {(selectedSymbolOption.quote || selectedAssetDetails?.currency) && (
                <span className="wb-details-currency">
                  {selectedSymbolOption.quote || selectedAssetDetails?.currency}
                </span>
              )}
              <span className={`wb-details-change ${(selectedQuote?.changePercent ?? 0) >= 0 ? 'wb-up' : 'wb-down'}`}>
                {selectedQuote ? formatWbChange(selectedQuote.change, selectedQuote.last, true) : ''}{' '}
                {selectedQuote ? formatWbPercent(selectedQuote.changePercent, true) : ''}
              </span>
            </div>
            <div className="wb-details-status">
              <span className="wb-details-status-dot" aria-hidden="true" />
              {isSelectedIndex ? 'Market index' : getAssetStatusLabel(selectedAssetType)}
            </div>
            <div className="wb-details-stats-title">Market data</div>
            <div className="wb-details-stat-row">
              <span>{selectedAssetType === 'stock' || isSelectedIndex ? 'Day high' : '24h high'}</span>
              <span>{selectedQuote ? formatWbPrice(selectedQuote.high) : '—'}</span>
            </div>
            <div className="wb-details-stat-row">
              <span>{selectedAssetType === 'stock' || isSelectedIndex ? 'Day low' : '24h low'}</span>
              <span>{selectedQuote ? formatWbPrice(selectedQuote.low) : '—'}</span>
            </div>
            {(selectedAssetType === 'stock' || isSelectedIndex) && (
              <div className="wb-details-stat-row">
                <span>{getBaseVolumeLabel(activeSymbol, selectedSymbolOption)}</span>
                <span>{formatWbCompact(selectedQuote?.volume)}</span>
              </div>
            )}
            {!isSelectedIndex && <div className="wb-details-stats-title">{selectedAssetStandard.label}</div>}
            {!isSelectedIndex && selectedAssetStandard.fields.map((field) => {
              const providerValue = selectedAssetDetails?.fields[field.key];
              const fallbackValue = field.key === 'volume24h' ? selectedQuote?.quoteVolume : null;
              return (
                <div className="wb-details-stat-row" key={field.key}>
                  <span>{field.label}</span>
                  <span>{formatAssetDetailValue(field, providerValue ?? fallbackValue, selectedAssetDetails)}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const renderAlertsPage = () => (
    <div className="wb-page wb-page-alerts">
      <div className="wb-segmented" role="tablist" aria-label="Alerts sections">
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarAlertsTab === 'alerts'}
          className="wb-segment"
          data-checked={widgetbarAlertsTab === 'alerts' ? 'true' : 'false'}
          onClick={() => setWidgetbarAlertsTab('alerts')}
        >
          Alerts
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarAlertsTab === 'log'}
          className="wb-segment"
          data-checked={widgetbarAlertsTab === 'log' ? 'true' : 'false'}
          onClick={() => setWidgetbarAlertsTab('log')}
        >
          Log
        </button>
      </div>
      {widgetbarAlertsTab === 'alerts' ? (
        <div className="wb-toolbar">
          <button type="button" className="wb-icon-button" aria-label="Create alert">
            <WbIcon name="al-plus" />
          </button>
          <span className="wb-header-spacer" />
          <button type="button" className="wb-icon-button" aria-label="Search">
            <WbIcon name="al-search" />
          </button>
          <button type="button" className="wb-icon-button" aria-label="Sort by">
            <WbIcon name="al-sort" />
          </button>
          <button type="button" className="wb-icon-button" aria-label="Settings">
            <WbIcon name="wl-dots" />
          </button>
        </div>
      ) : (
        <div className="wb-toolbar">
          <button type="button" className="wb-icon-button" aria-label="Clear log" disabled>
            <WbIcon name="al-clear" />
          </button>
          <span className="wb-header-spacer" />
          <button type="button" className="wb-icon-button" aria-label="Settings">
            <WbIcon name="wl-dots" />
          </button>
        </div>
      )}
      <div className="wb-scroll">
        <div className="wb-empty-state">
          <span className="wb-empty-icon">
            {widgetbarAlertsTab === 'alerts' ? <WbAlertsEmptyIcon /> : <WbLogEmptyIcon />}
          </span>
          <p className="wb-empty-text">
            {widgetbarAlertsTab === 'alerts'
              ? 'Alerts notify you instantly when your conditions are met. Create one to get started.'
              : 'No alerts triggered yet! You will see a list here when they do.'}
          </p>
          {widgetbarAlertsTab === 'alerts' && (
            <button type="button" className="wb-primary-button">
              Create alert
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const renderObjectTreeRows = () => {
    const paneDrawings = drawings.filter(
      (drawing) => drawing.paneIndex === activePaneIndex && !drawing.indicatorId
    );
    const paneIndicators = getIndicatorsForPane(activePaneIndex);

    return (
      <div className="wb-tree">
        {paneDrawings.map((drawing) => (
          <div
            key={drawing.id}
            className="wb-tree-row wb-tree-drawing"
            data-selected={selectedDrawingId === drawing.id ? 'true' : 'false'}
            data-hidden={drawing.visible ? 'false' : 'true'}
            role="button"
            tabIndex={0}
            onClick={() => setSelectedDrawingId(drawing.id)}
          >
            <span className="wb-tree-icon" aria-hidden="true">
              <WbIcon name="ot-wave" />
            </span>
            <span className="wb-tree-label">{DRAWING_TOOL_LABELS[drawing.kind] ?? drawing.kind}</span>
            <span className="wb-tree-actions">
              <button
                type="button"
                className="wb-tree-action"
                aria-label={drawing.visible ? 'Hide' : 'Show'}
                onClick={(event) => {
                  event.stopPropagation();
                  setDrawings((current) =>
                    current.map((item) => (item.id === drawing.id ? { ...item, visible: !item.visible } : item))
                  );
                }}
              >
                <WbIcon name="ot-eye" size={18} />
              </button>
              <button
                type="button"
                className="wb-tree-action"
                aria-label="Remove"
                onClick={(event) => {
                  event.stopPropagation();
                  setDrawings((current) => current.filter((item) => item.id !== drawing.id));
                  setSelectedDrawingId((current) => (current === drawing.id ? null : current));
                }}
              >
                <WbIcon name="ot-trash" size={18} />
              </button>
            </span>
          </div>
        ))}
        <div className="wb-tree-row wb-tree-main" role="button" tabIndex={0}>
          <span className="wb-tree-icon" aria-hidden="true">
            <WbIcon name="ot-series" />
          </span>
          <span className="wb-tree-label wb-tree-label-main">
            {formatSymbol(activeSymbol, symbolSearchOptions)} · {selectedSymbolOption.exchange},{' '}
            {formatTimeframeLabel(activeTimeframe)}
          </span>
        </div>
        {paneIndicators.map((indicator) => (
          <div
            key={indicator.id}
            className="wb-tree-row wb-tree-indicator"
            data-hidden={indicator.visible ? 'false' : 'true'}
            role="button"
            tabIndex={0}
          >
            <span className="wb-tree-icon" aria-hidden="true">
              <WbIcon name="ot-wave" />
            </span>
            <span className="wb-tree-label">{getIndicatorLegendName(indicator, activeSymbol)}</span>
            <span className="wb-tree-actions">
              <button
                type="button"
                className="wb-tree-action"
                aria-label={indicator.visible ? 'Hide' : 'Show'}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleIndicatorVisibility(indicator.id);
                }}
              >
                <WbIcon name="ot-eye" size={18} />
              </button>
              <button
                type="button"
                className="wb-tree-action"
                aria-label="Remove"
                onClick={(event) => {
                  event.stopPropagation();
                  removeIndicator(indicator.id);
                }}
              >
                <WbIcon name="ot-trash" size={18} />
              </button>
            </span>
          </div>
        ))}
      </div>
    );
  };

  const renderDataWindow = () => {
    const { pane, legendIndex, legendCandle } = getPaneLegendSnapshot(activePaneIndex);
    if (!pane || !legendCandle) {
      return <div className="wb-datawindow" />;
    }
    const previousCandle = legendIndex > 0 ? pane.candles[legendIndex - 1] ?? null : null;
    const barUp = legendCandle.close >= legendCandle.open;
    const barToneClass = barUp ? 'wb-up' : 'wb-down';
    const change = previousCandle ? legendCandle.close - previousCandle.close : 0;
    const changePercent = previousCandle && previousCandle.close !== 0 ? (change / previousCandle.close) * 100 : 0;
    const latestCandle = pane.candles[pane.candles.length - 1] ?? null;
    const latestPrevious = pane.candles.length > 1 ? pane.candles[pane.candles.length - 2] : null;
    const lastChange = latestCandle && latestPrevious ? latestCandle.close - latestPrevious.close : 0;
    const lastChangePercent =
      latestPrevious && latestPrevious.close !== 0 ? (lastChange / latestPrevious.close) * 100 : 0;
    const isIntraday = WB_INTRADAY_TIMEFRAMES.has(activeTimeframe);
    const activeIndicatorSeries = paneIndicatorSeries[activePaneIndex] ?? {};
    const paneIndicators = getIndicatorsForPane(activePaneIndex);

    return (
      <div className="wb-datawindow">
        <div className="wb-dw-row">
          <span className="wb-dw-label">Date</span>
          <span className="wb-dw-value">{formatWbDate(legendCandle.time)}</span>
        </div>
        {isIntraday && (
          <div className="wb-dw-row">
            <span className="wb-dw-label">Time</span>
            <span className="wb-dw-value">{formatWbTime(legendCandle.time)}</span>
          </div>
        )}
        <div className="wb-dw-divider" />
        <div className="wb-dw-section-head">
          <span className="wb-tree-icon" aria-hidden="true">
            <WbIcon name="ot-series" />
          </span>
          <span className="wb-dw-section-label">
            {formatSymbol(activeSymbol, symbolSearchOptions)} · {formatTimeframeLabel(activeTimeframe)} ·{' '}
            {selectedSymbolOption.exchange}
          </span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Open</span>
          <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.open)}</span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">High</span>
          <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.high)}</span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Low</span>
          <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.low)}</span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Close</span>
          <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.close)}</span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Change</span>
          <span className={`wb-dw-value ${barToneClass}`}>
            {formatWbChange(change, legendCandle.close)} ({formatWbPercent(changePercent)})
          </span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Vol</span>
          <span className={`wb-dw-value ${barToneClass}`}>{formatWbCompact(legendCandle.volume)}</span>
        </div>
        <div className="wb-dw-row">
          <span className="wb-dw-label">Last day change</span>
          <span className={`wb-dw-value ${lastChange >= 0 ? 'wb-up' : 'wb-down'}`}>
            {formatWbChange(lastChange, latestCandle?.close ?? 0, true)} ({formatWbPercent(lastChangePercent, true)})
          </span>
        </div>
        {paneIndicators.map((indicator) => {
          const definition = getIndicatorDefinition(indicator.definitionId);
          const computed = activeIndicatorSeries[indicator.id];
          const values = getIndicatorLegendValues({
            indicator,
            definition,
            computed,
            legendIndex,
            legendCandle,
            defaultColor: palette.text,
            positiveColor: palette.green,
            negativeColor: palette.red,
          });
          return (
            <Fragment key={indicator.id}>
              <div className="wb-dw-section-head">
                <span className="wb-tree-icon" aria-hidden="true">
                  <WbIcon name="ot-wave" />
                </span>
                <span className="wb-dw-section-label">{getIndicatorLegendName(indicator, activeSymbol)}</span>
              </div>
              {values.map((entry, valueIndex) => (
                <div className="wb-dw-row" key={`${indicator.id}-${valueIndex}`}>
                  <span className="wb-dw-label">{entry.label}</span>
                  <span className="wb-dw-value" style={{ color: entry.color }}>
                    {typeof entry.value === 'number' ? formatIndicatorNumber(entry.value) : entry.value ?? '—'}
                  </span>
                </div>
              ))}
            </Fragment>
          );
        })}
      </div>
    );
  };

  const renderObjectTreePage = () => (
    <div className="wb-page wb-page-objecttree">
      <div className="wb-segmented" role="tablist" aria-label="Object tree sections">
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarObjectTreeTab === 'tree'}
          className="wb-segment"
          data-checked={widgetbarObjectTreeTab === 'tree' ? 'true' : 'false'}
          onClick={() => setWidgetbarObjectTreeTab('tree')}
        >
          Object tree
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarObjectTreeTab === 'data'}
          className="wb-segment"
          data-checked={widgetbarObjectTreeTab === 'data' ? 'true' : 'false'}
          onClick={() => setWidgetbarObjectTreeTab('data')}
        >
          Data window
        </button>
      </div>
      {widgetbarObjectTreeTab === 'tree' ? (
        <>
          <div className="wb-toolbar">
            <button type="button" className="wb-icon-button" aria-label="Create a group of drawings" disabled>
              <WbIcon name="ot-group" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Clone, Copy" disabled>
              <WbIcon name="ot-clone" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Move to" disabled>
              <WbIcon name="ot-move" />
            </button>
            <span className="wb-header-spacer" />
            <button type="button" className="wb-icon-button" aria-label="Manage layout drawings">
              <WbIcon name="ot-manage" />
            </button>
          </div>
          <div className="wb-scroll">{renderObjectTreeRows()}</div>
        </>
      ) : (
        <div className="wb-scroll">{renderDataWindow()}</div>
      )}
    </div>
  );

  const renderWidgetbar = () => (
    <aside
      className="wb-container"
      data-wb-open={widgetbarPage ? 'true' : 'false'}
      style={{ width: `${4 + (widgetbarPage ? widgetbarWidth : 0) + 45}px` }}
    >
      <div className="wb-abs">
      <div
        className="wb-resizer"
        onPointerDown={widgetbarPage ? handleWidgetbarResizeDrag : undefined}
        data-wb-open={widgetbarPage ? 'true' : 'false'}
      >
        <button
          type="button"
          className="wb-collapse-toggle"
          aria-label={widgetbarPage ? 'Hide widget bar' : 'Show widget bar'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setWidgetbarPage((current) => (current ? null : 'watchlist'))}
        >
          <svg
            viewBox="0 0 8 8"
            width="8"
            height="8"
            aria-hidden="true"
            data-open={widgetbarPage ? 'true' : 'false'}
            className="wb-collapse-glyph"
          >
            <path fill="currentColor" d="m3.17 0 3.21 4-3.2 4L2 7.06 4.46 4 2 .94z" />
          </svg>
        </button>
      </div>
      {widgetbarPage !== null && (
        <div className="wb-pages" ref={widgetbarPagesRef} style={{ width: `${widgetbarWidth}px` }}>
          {widgetbarPage === 'watchlist' && renderWatchlistPage()}
          {widgetbarPage === 'alerts' && renderAlertsPage()}
          {widgetbarPage === 'objectTree' && renderObjectTreePage()}
        </div>
      )}
      <div className="wb-rail" role="toolbar" aria-label="Widget bar" aria-orientation="vertical">
        <div className="wb-rail-group">
          {WB_RAIL_PAGES.map((entry) => (
            <button
              type="button"
              key={entry.id}
              className="wb-rail-button"
              data-active={widgetbarPage === entry.id ? 'true' : 'false'}
              aria-label={entry.label}
              title={entry.label}
              onClick={() => setWidgetbarPage((current) => (current === entry.id ? null : entry.id))}
            >
              <WbIcon name={entry.icon} size={44} />
            </button>
          ))}
        </div>
        <div className="wb-rail-filler" />
        <div className="wb-rail-group">
          {WB_RAIL_EXTRAS.map((entry) => (
            <button
              type="button"
              key={entry.icon}
              className="wb-rail-button"
              aria-label={entry.label}
              title={entry.label}
              onClick={entry.href ? () => window.location.assign(entry.href!) : undefined}
            >
              <WbIcon name={entry.icon} size={44} />
            </button>
          ))}
          <span className="wb-rail-separator" aria-hidden="true" />
          <button type="button" className="wb-rail-button" aria-label="Help" title="Help">
            <WbIcon name="rail-help" size={44} />
          </button>
        </div>
      </div>
      </div>
    </aside>
  );

  const renderContentToolDialog = () => {
    if (!isAuthenticated || !contentToolDialog) return null;

    const kind = contentToolDialog.kind;
    return (
      <div className="content-tool-overlay" role="presentation" onMouseDown={closeContentToolDialog}>
        <div
          className="content-tool-dialog"
          role="dialog"
          aria-label={`Add ${DRAWING_TOOL_LABELS[kind].toLowerCase()}`}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <strong>{kind === 'image' ? 'Add image' : kind === 'post' ? 'Add post' : 'Add idea'}</strong>
          {kind === 'image' ? (
            <label className="content-tool-file">
              <input
                type="file"
                accept="image/*"
                onChange={(event) => handleContentImageFile(event.target.files?.[0] ?? null)}
              />
              <span>Choose an image — PNG, JPG or GIF up to ~2 MB. It will be pinned to the spot you clicked.</span>
            </label>
          ) : (
            <label className="content-tool-field">
              <span>{kind === 'post' ? 'Link to an X post' : 'Idea title'}</span>
              <input
                type="text"
                autoFocus
                value={contentToolDialogValue}
                placeholder={kind === 'post' ? 'https://x.com/user/status/…' : 'My trade idea'}
                onChange={(event) => {
                  setContentToolDialogValue(event.target.value);
                  setContentToolDialogError('');
                }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') submitContentToolDialog();
                  if (event.key === 'Escape') closeContentToolDialog();
                }}
              />
            </label>
          )}
          {contentToolDialogError && <span className="content-tool-error">{contentToolDialogError}</span>}
          <div className="content-tool-actions">
            <button type="button" onClick={closeContentToolDialog}>
              Cancel
            </button>
            {kind !== 'image' && (
              <button type="button" className="content-tool-add" onClick={submitContentToolDialog}>
                Add
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };
  const renderPaneOverlays = (paneIndex: number, attachLegendRef: boolean) => {
    const pane = chartPanes[paneIndex];
    if (!pane) return null;

    return (
      <>
        {renderInstrumentLegend(paneIndex)}
        {renderIndicatorLegend(paneIndex, attachLegendRef)}
        {renderSelectedDrawingToolbar(paneIndex)}
        {renderDrawingTextEditor(paneIndex)}

        {railZoomMarquee &&
          railZoomMarquee.paneIndex === paneIndex &&
          railZoomMarquee.width > 0 &&
          railZoomMarquee.height > 0 && (
            <div
              className="chart-zoom-marquee"
              style={{
                left: railZoomMarquee.left,
                top: railZoomMarquee.top,
                width: railZoomMarquee.width,
                height: railZoomMarquee.height,
              }}
            />
          )}

        {pane.loading && (
          <div className="chart-overlay">
            <div className="loading-panel">
              <span className="loading-line" />
              <span className="loading-line short" />
              <span className="state-copy">Loading market data</span>
            </div>
          </div>
        )}

        {!pane.loading && pane.error && (
          <div className="chart-overlay">
            <div className="state-panel">
              <strong>Market data unavailable</strong>
              <span>{pane.error}</span>
              <button type="button" onClick={() => retryPane(paneIndex)}>
                Retry
              </button>
            </div>
          </div>
        )}

        {!pane.loading && !pane.error && pane.candles.length === 0 && (
          <div className="chart-overlay">
            <div className="state-panel">
              <strong>No candles returned</strong>
              <span>Try another symbol or timeframe.</span>
            </div>
          </div>
        )}
      </>
    );
  };
  const featureDialog =
    headerPanel === 'alert' || headerPanel === 'replay'
      ? FEATURE_DIALOGS[headerPanel]
      : null;

  return (
    <main className="chart-terminal" data-theme={theme}>
      <header className="chart-topbar" aria-label="Chart command bar">
        <div ref={controlRackRef} className="top-command-bar" aria-label="Chart controls">
          <div className="toolbar-dropdown symbol-dropdown">
            <button
              type="button"
              className="toolbar-trigger symbol-search-trigger"
              aria-label="Symbol search"
              aria-haspopup="dialog"
              aria-expanded={headerPanel === 'symbolSearch'}
              onClick={openSymbolSearch}
            >
              <SymbolLogo option={selectedSymbolOption} className="symbol-badge" />
              <span className="symbol-trigger-copy">
                <span className="trigger-label">{stripExchangePrefix(activeSymbol)}</span>
                <small>{selectedSymbolOption.exchange}</small>
              </span>
              <span className="symbol-data-switch" aria-hidden="true">
                <HeaderIcon name="caret" />
              </span>
            </button>
          </div>
          <span className={`feed-dot ${activeFeedStatus}`} aria-label={`Feed ${activeFeedStatus}`} role="status" />

          <span className="command-divider" aria-hidden="true" />

          <ToolbarDropdown
            menuKey="timeframe"
            label="Timeframe"
            className="timeframe-dropdown"
            options={TIMEFRAME_OPTIONS}
            value={activeTimeframe}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            onChange={updateActiveTimeframe}
          />

          <ToolbarDropdown
            menuKey="chartStyle"
            label="Chart type"
            align="right"
            className="chart-style-dropdown"
            options={CHART_STYLE_OPTIONS}
            value={chartStyle}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            onChange={setChartStyle}
            renderIcon={(optionValue) => <span className={`chart-type-glyph ${optionValue}`} aria-hidden="true" />}
          />

          <IndicatorsDropdown
            count={indicatorCount}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            activeIndicators={activeIndicators}
            onAddIndicator={addIndicator}
            favoriteIndicatorIds={favoriteIndicatorIds}
            onToggleFavorite={toggleIndicatorFavorite}
          />

          {isAuthenticated && (
            <>
              <div className="header-tool-wrapper desktop-header-command">
                <button
                  type="button"
                  className="tool-toggle icon-tool"
                  aria-label="Indicator templates"
                  title="Indicator templates"
                  data-active={headerPanel === 'templates' || headerPanel === 'templateSave' || headerPanel === 'templateOpen'}
                  onClick={() => toggleHeaderPanel('templates')}
                >
                  <HeaderIcon name="templates" />
                </button>
                {headerPanel === 'templates' && (
                  <div className="header-panel templates-panel" role="menu" aria-label="Indicator templates">
                    <strong>Indicator templates</strong>
                    <button type="button" className="header-menu-row" role="menuitem" onClick={() => setHeaderPanel('templateSave')}>
                      Save indicator template...
                    </button>
                    <button type="button" className="header-menu-row" role="menuitem" onClick={() => setHeaderPanel('templateOpen')}>
                      Open template...
                    </button>
                  </div>
                )}
                {headerPanel === 'templateOpen' && (
                  <div className="header-panel templates-panel" role="menu" aria-label="Open indicator template">
                    <strong>Open template...</strong>
                    {indicatorTemplates.length === 0 ? (
                      <span className="header-panel-empty">No saved templates</span>
                    ) : (
                      indicatorTemplates.map((template) => (
                        <div key={template.id} className="template-menu-row">
                          <button type="button" role="menuitem" onClick={() => applyIndicatorTemplate(template)}>
                            <strong>{template.name}</strong>
                            <small>{new Date(template.createdAt).toLocaleDateString()}</small>
                          </button>
                          <button
                            type="button"
                            className="template-remove"
                            aria-label={`Remove ${template.name}`}
                            onClick={() => removeIndicatorTemplate(template.id)}
                          >
                            ×
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="tool-toggle tv-command-with-text desktop-header-command"
                aria-label="Create alert"
                title="Create alert"
                data-active={headerPanel === 'alert'}
                onClick={() => toggleHeaderPanel('alert')}
              >
                <HeaderIcon name="alert" />
                <span>Alert</span>
              </button>
              <button
                type="button"
                className="tool-toggle tv-command-with-text desktop-header-command"
                aria-label="Bar replay"
                title="Bar replay"
                data-active={headerPanel === 'replay'}
                onClick={() => toggleHeaderPanel('replay')}
              >
                <HeaderIcon name="replay" />
                <span>Replay</span>
              </button>
              <button
                type="button"
                className="tool-toggle icon-tool desktop-header-command"
                aria-label="Undo"
                title="Undo"
                disabled
              >
                <HeaderIcon name="undo" />
              </button>
              <button
                type="button"
                className="tool-toggle icon-tool desktop-header-command"
                aria-label="Redo"
                title="Redo"
                disabled
              >
                <HeaderIcon name="redo" />
              </button>
            </>
          )}

          <span className="header-spacer" aria-hidden="true" />

          {isAuthenticated ? (
            <div className="header-right-cluster" aria-label="TradingView desktop header controls">
            <div className="header-tool-wrapper">
              <button
                type="button"
                className="tool-toggle icon-tool"
                aria-label="Layout setup"
                title="Layout setup"
                data-active={headerPanel === 'layout'}
                onClick={() => toggleHeaderPanel('layout')}
              >
                <HeaderIcon name="layout" />
              </button>
              {headerPanel === 'layout' && (
                <div className="header-panel layout-panel" role="menu" aria-label="Layout setup">
                  <div className="layout-matrix" aria-label="Layout variants">
                    {LAYOUT_GROUPS.map((group) => (
                      <div key={group.count} className="layout-option-row">
                        <span className="layout-option-count">{group.count}</span>
                        <div className="layout-option-list">
                          {group.options.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              className="layout-option-button"
                              role="menuitemradio"
                              aria-label={option.label}
                              aria-checked={selectedLayoutId === option.id}
                              data-active={selectedLayoutId === option.id}
                              onClick={() => {
                                setSelectedLayoutId(option.id);
                                setHeaderPanel(null);
                              }}
                            >
                              <LayoutOptionIcon option={option} />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <span className="header-panel-label layout-sync-heading">Sync in layout</span>
                  {Object.entries(LAYOUT_SYNC_LABELS).map(([key, label]) => (
                    <label key={key} className="layout-sync-row" title={LAYOUT_SYNC_HINTS[key as LayoutSyncKey]}>
                      <span className="layout-sync-name">
                        {label}
                        <svg className="layout-sync-info" viewBox="0 0 18 18" width={15} height={15} aria-hidden="true">
                          <path
                            fill="currentColor"
                            d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm1-12a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM8.5 9.5H7V8h3v6H8.5V9.5Z"
                          />
                        </svg>
                      </span>
                      <input
                        className="layout-sync-input"
                        type="checkbox"
                        checked={layoutSync[key as LayoutSyncKey]}
                        onChange={(event) => updateLayoutSync(key as LayoutSyncKey, event.target.checked)}
                      />
                      <span className="layout-sync-switch" aria-hidden="true" />
                    </label>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              className="tool-toggle tv-save-button"
              aria-label="Save all charts for all symbols and intervals on your layout"
              title="Save all charts for all symbols and intervals on your layout"
              data-active={headerPanel === 'save'}
              onClick={() => openSaveLayoutDialog()}
            >
              <span>Save</span>
            </button>
            <div className="header-tool-wrapper">
              <button
                type="button"
                className="tool-toggle tv-save-menu-button"
                aria-label="Manage layouts"
                title="Manage layouts"
                data-active={headerPanel === 'manageLayouts'}
                onClick={() => toggleHeaderPanel('manageLayouts')}
              >
                <HeaderIcon name="caret" />
              </button>
              {headerPanel === 'manageLayouts' && (
                <div className="header-panel manage-layouts-panel" role="menu" aria-label="Manage layouts">
                  <strong>Manage layouts</strong>
                  <button type="button" className="header-menu-row stacked" role="menuitem" onClick={() => openSaveLayoutDialog()}>
                    <span>Save all charts...</span>
                    <small>{activeSavedLayout ? activeSavedLayout.name : 'Create a saved layout snapshot'}</small>
                  </button>
                  <button
                    type="button"
                    className="header-menu-row stacked"
                    role="menuitem"
                    onClick={() => openSaveLayoutDialog(`Chart layout ${savedChartLayouts.length + 1}`, null)}
                  >
                    <span>Create new layout...</span>
                    <small>Save current panes as a separate layout</small>
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={copyCurrentChartLayout}>
                    <span>Make a copy...</span>
                    <small>Duplicate current setup</small>
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={() => openSaveLayoutDialog()}>
                    Rename...
                  </button>
                  <button
                    type="button"
                    className="header-menu-row"
                    role="menuitemcheckbox"
                    aria-checked={layoutAutosave}
                    onClick={() => setLayoutAutosave((current) => !current)}
                  >
                    <span>Auto-save</span>
                    <small>{layoutAutosave ? 'On' : 'Off'}</small>
                  </button>
                  {layoutSaveStatus && <span className="header-panel-status">{layoutSaveStatus}</span>}
                  <span className="header-panel-label saved-layouts-heading">RECENTLY USED</span>
                  {savedChartLayouts.length === 0 ? (
                    <span className="header-panel-empty">No saved layouts</span>
                  ) : (
                    savedChartLayouts.map((layout) => (
                      <div key={layout.id} className="template-menu-row saved-layout-row" data-active={layout.id === activeSavedLayoutId}>
                        <button type="button" role="menuitem" onClick={() => applySavedChartLayout(layout)}>
                          <strong>{layout.name}</strong>
                          <small>{formatSavedLayoutMetadata(layout)}</small>
                        </button>
                        <button
                          type="button"
                          className="template-remove"
                          aria-label={`Remove ${layout.name}`}
                          onClick={() => removeSavedChartLayout(layout.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              className="tool-toggle icon-tool"
              aria-label="Quick search"
              title="Quick search"
              data-active={headerPanel === 'quickSearch'}
              onClick={openQuickSearch}
            >
              <HeaderIcon name="search" />
            </button>
            <button
              ref={settingsTriggerRef}
              type="button"
              className="tool-toggle icon-tool"
              aria-label="Settings"
              aria-controls="chart-settings-dialog"
              aria-expanded={headerPanel === 'settings'}
              aria-haspopup="dialog"
              title="Settings"
              data-active={headerPanel === 'settings'}
              onClick={() => toggleHeaderPanel('settings')}
            >
              <HeaderIcon name="settings" />
            </button>
            <button
              type="button"
              className="tool-toggle icon-tool"
              aria-label="Fullscreen mode"
              title="Fullscreen mode"
              onClick={toggleFullscreen}
            >
              <HeaderIcon name="fullscreen" />
            </button>
            <div className="header-tool-wrapper">
              <button
                type="button"
                className="tool-toggle icon-tool"
                aria-label="Take a snapshot"
                title="Take a snapshot"
                data-active={headerPanel === 'snapshot'}
                onClick={() => toggleHeaderPanel('snapshot')}
              >
                <HeaderIcon name="snapshot" />
              </button>
              {headerPanel === 'snapshot' && (
                <div className="header-panel snapshot-panel" role="menu" aria-label="Chart snapshot">
                  <strong>Chart snapshot</strong>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={downloadChartSnapshot}>
                    <span>Download image</span>
                    <small>⌥ ⌘ S</small>
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={copySnapshotImage}>
                    <span>Copy image</span>
                    <small>⇧ ⌘ S</small>
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={() => void copySnapshotLink()}>
                    <span>Copy link</span>
                    <small>⌥ S</small>
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={openSnapshotInNewTab}>
                    Open in new tab
                  </button>
                  <button type="button" className="header-menu-row" role="menuitem" onClick={() => void copySnapshotLink()}>
                    Tweet image
                  </button>
                  {snapshotStatus && <span className="header-panel-status">{snapshotStatus}</span>}
                </div>
              )}
            </div>
            <button
              type="button"
              className="tool-toggle tv-trade-button"
              aria-label="Trade"
              title="Trade"
              data-active={headerPanel === 'trade'}
              onClick={() => toggleHeaderPanel('trade')}
            >
              <span>Trade</span>
            </button>
            <div className="header-tool-wrapper">
              <button
                type="button"
                className="tool-toggle tv-publish-button"
                aria-label="Share your idea with the trade community"
                title="Share your idea with the trade community"
                data-active={headerPanel === 'publish'}
                onClick={() => toggleHeaderPanel('publish')}
              >
                <span>Publish</span>
              </button>
              {headerPanel === 'publish' && (
                <div className="header-panel publish-panel" role="menu" aria-label="Share your idea with the trade community">
                  {PUBLISH_OPTIONS.map((option) => (
                    <button key={option.label} type="button" className="header-menu-row stacked" role="menuitem" onClick={closeHeaderOverlays}>
                      <span>{option.label}</span>
                      <small>{option.description}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              className="tool-toggle tv-account-button"
              aria-label={`Signed in as ${authUserLabel}. Sign out`}
              title="Sign out"
              onClick={() => void handleSignOut()}
            >
              <span>{authUserLabel}</span>
            </button>
          </div>
          ) : (
            <div className="header-right-cluster signed-out-auth-cluster" aria-label="Account actions">
              <button
                type="button"
                className="tool-toggle auth-entry-button"
                aria-label="Log in"
                onClick={() => openAuthPanel('login')}
              >
                <span>Log in</span>
              </button>
              <button
                type="button"
                className="tool-toggle auth-entry-button primary"
                aria-label="Sign up"
                onClick={() => openAuthPanel('signup')}
              >
                <span>Sign up</span>
              </button>
            </div>
          )}
          {headerPanel === 'templateSave' && (
            <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
              <div
                className="header-modal template-save-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Save indicator template"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Save indicator template</strong>
                  <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
                    ×
                  </button>
                </div>
                <div className="template-save-body">
                  <label className="header-panel-field">
                    <span>Template name</span>
                    <input autoFocus value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
                  </label>
                </div>
                <div className="settings-footer">
                  <button type="button" onClick={() => setHeaderPanel('templates')}>
                    Cancel
                  </button>
                  <button type="button" className="settings-ok" onClick={confirmIndicatorTemplateSave}>
                    Save
                  </button>
                </div>
              </div>
            </div>
          )}
          {headerPanel === 'save' && (
            <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
              <div
                className="header-modal template-save-dialog layout-save-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Save chart layout"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Save chart layout</strong>
                  <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
                    ×
                  </button>
                </div>
                <div className="template-save-body layout-save-body">
                  <label className="header-panel-field">
                    <span>Layout name</span>
                    <input autoFocus value={layoutName} onChange={(event) => setLayoutName(event.target.value)} />
                  </label>
                  <div className="layout-save-summary" aria-label="Saved layout contents">
                    <span>
                      <strong>{selectedLayout.label}</strong>
                      <small>{paneCount} chart panes</small>
                    </span>
                    <span>
                      <strong>{activeIndicators.length}</strong>
                      <small>Indicators</small>
                    </span>
                    <span>
                      <strong>{activeSymbol}</strong>
                      <small>{formatTimeframeLabel(activeTimeframe)} active pane</small>
                    </span>
                  </div>
                  <span className="header-panel-status">
                    Saves symbols, intervals, layout grid, indicators, settings, and current view ranges.
                  </span>
                </div>
                <div className="settings-footer">
                  <button type="button" onClick={closeHeaderOverlays}>
                    Cancel
                  </button>
                  <button type="button" className="settings-ok" onClick={confirmChartLayoutSave}>
                    Save
                  </button>
                </div>
              </div>
            </div>
          )}
          {authMode && (
            <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
              <form
                className="header-modal auth-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={authMode === 'signup' ? 'Sign up' : 'Log in'}
                onMouseDown={(event) => event.stopPropagation()}
                onSubmit={handleAuthSubmit}
              >
                <div className="header-modal-title auth-dialog-title">
                  <div className="auth-dialog-title-copy">
                    <span>{authMode === 'signup' ? 'Start trading workspace' : 'Return to workspace'}</span>
                    <strong>{authMode === 'signup' ? 'Create your account' : 'Log in'}</strong>
                    <small>
                      {authMode === 'signup'
                        ? 'Save layouts, templates, alerts, and publishing tools.'
                        : 'Open your saved layouts and account-only chart tools.'}
                    </small>
                  </div>
                  <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
                    ×
                  </button>
                </div>
                <div className="auth-dialog-body">
                  {authActionLabel && (
                    <span className="auth-dialog-copy">
                      {authMode === 'signup' ? 'Sign up' : 'Log in'} to use {authActionLabel}.
                    </span>
                  )}
                  <div className="auth-provider-list" aria-label="Social sign in options">
                    {AUTH_OAUTH_PROVIDERS.map((option) => (
                      <button
                        key={option.provider}
                        type="button"
                        className={`auth-provider-button ${option.provider}`}
                        disabled={authLoading}
                        onClick={() => void handleOAuthSignIn(option.provider)}
                      >
                        <span className="auth-provider-mark" aria-hidden="true">
                          <img className="auth-provider-icon" src={option.iconSrc} alt="" />
                        </span>
                        <span>{option.label}</span>
                      </button>
                    ))}
                  </div>
                  <span className="auth-dialog-divider" aria-hidden="true">
                    <span />
                    <small>Email</small>
                    <span />
                  </span>
                  {authMode === 'signup' && (
                    <label className="header-panel-field">
                      <span>Name</span>
                      <input
                        autoComplete="name"
                        placeholder="Jordan Lee"
                        value={authForm.displayName}
                        onChange={(event) => setAuthForm((current) => ({ ...current, displayName: event.target.value }))}
                      />
                    </label>
                  )}
                  <label className="header-panel-field">
                    <span>Email</span>
                    <input
                      autoComplete="email"
                      inputMode="email"
                      placeholder="you@example.com"
                      required
                      type="email"
                      value={authForm.email}
                      onChange={(event) => setAuthForm((current) => ({ ...current, email: event.target.value }))}
                    />
                  </label>
                  <div className="header-panel-field auth-password-field">
                    <label htmlFor="auth-password-input">Password</label>
                    <div className="auth-password-control">
                      <input
                        id="auth-password-input"
                        aria-describedby={authMode === 'signup' ? 'auth-password-guidance auth-password-requirements' : undefined}
                        aria-invalid={
                          authMode === 'signup' && authForm.password.length > 0 && !authPasswordSecurity.isValid
                            ? true
                            : undefined
                        }
                        autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                        maxLength={authMode === 'signup' ? PASSWORD_MAX_LENGTH : undefined}
                        minLength={authMode === 'signup' ? PASSWORD_MIN_LENGTH : undefined}
                        placeholder={authMode === 'signup' ? '15+ unique characters' : 'Your password'}
                        required
                        type={authPasswordVisible ? 'text' : 'password'}
                        value={authForm.password}
                        onChange={(event) => setAuthForm((current) => ({ ...current, password: event.target.value }))}
                      />
                      <button
                        type="button"
                        className="auth-password-visibility"
                        aria-label={authPasswordVisible ? 'Hide password' : 'Show password'}
                        title={authPasswordVisible ? 'Hide password' : 'Show password'}
                        onClick={() => setAuthPasswordVisible((current) => !current)}
                      >
                        {authPasswordVisible ? (
                          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                            <path d="M3 3l18 18" />
                            <path d="M10.6 10.6A2 2 0 0 0 12 14a2 2 0 0 0 1.4-.6" />
                            <path d="M9.9 5.2A10.4 10.4 0 0 1 12 5c5.5 0 9 5.3 9 7a6.8 6.8 0 0 1-1.8 2.8" />
                            <path d="M6.6 6.6C4.4 8 3 10.5 3 12c0 1.7 3.5 7 9 7 1.3 0 2.5-.3 3.5-.8" />
                          </svg>
                        ) : (
                          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                            <path d="M2.8 12s3.4-7 9.2-7 9.2 7 9.2 7-3.4 7-9.2 7-9.2-7-9.2-7Z" />
                            <circle cx="12" cy="12" r="2.7" />
                          </svg>
                        )}
                      </button>
                    </div>
                  </div>
                  {authMode === 'signup' && (
                    <div className="auth-password-guidance" id="auth-password-guidance">
                      <div className="auth-password-guidance-header">
                        <strong>Secure password standard</strong>
                        <button
                          type="button"
                          className="auth-generate-password-button"
                          disabled={authLoading}
                          onClick={handleGenerateSignupPassword}
                        >
                          Generate secure password
                        </button>
                      </div>
                      <p>
                        Use a unique password from a password manager or generate one here. ProCharting public tables
                        never store your password.
                      </p>
                      <ul className="auth-password-requirements" id="auth-password-requirements" aria-live="polite">
                        {authPasswordSecurity.requirements.map((requirement) => (
                          <li key={requirement.id} className={requirement.isMet ? 'met' : 'missing'}>
                            <span className="auth-password-requirement-dot" aria-hidden="true" />
                            <span>{requirement.label}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {authMessage && <span className="auth-dialog-status">{authMessage}</span>}
                </div>
                <div className="settings-footer auth-dialog-footer">
                  <button type="button" onClick={() => switchAuthMode(authMode === 'signup' ? 'login' : 'signup')}>
                    {authMode === 'signup' ? 'Log in instead' : 'Create account'}
                  </button>
                  <button type="submit" className="settings-ok" disabled={authLoading}>
                    {authLoading ? 'Working...' : authMode === 'signup' ? 'Sign up' : 'Log in'}
                  </button>
                </div>
              </form>
            </div>
          )}
          {watchlistNameDialog && (
            <div className="header-modal-backdrop" onMouseDown={() => setWatchlistNameDialog(null)}>
              <div
                className="header-modal template-save-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={
                  watchlistNameDialog.mode === 'rename'
                    ? 'Rename list'
                    : watchlistNameDialog.mode === 'copy'
                      ? 'Make a copy'
                      : 'Create new list'
                }
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>
                    {watchlistNameDialog.mode === 'rename'
                      ? 'Rename list'
                      : watchlistNameDialog.mode === 'copy'
                        ? 'Make a copy'
                        : 'Create new list'}
                  </strong>
                  <button type="button" aria-label="Close menu" onClick={() => setWatchlistNameDialog(null)}>
                    ×
                  </button>
                </div>
                <div className="template-save-body">
                  <label className="header-panel-field">
                    <span>List name</span>
                    <input
                      autoFocus
                      value={watchlistNameDialog.value}
                      onChange={(event) =>
                        setWatchlistNameDialog((current) =>
                          current ? { ...current, value: event.target.value } : current
                        )
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          confirmWatchlistNameDialog();
                        }
                      }}
                    />
                  </label>
                </div>
                <div className="settings-footer">
                  <button type="button" onClick={() => setWatchlistNameDialog(null)}>
                    Cancel
                  </button>
                  <button type="button" className="settings-ok" onClick={confirmWatchlistNameDialog}>
                    {watchlistNameDialog.mode === 'rename'
                      ? 'Rename'
                      : watchlistNameDialog.mode === 'copy'
                        ? 'Copy'
                        : 'Create'}
                  </button>
                </div>
              </div>
            </div>
          )}
          {watchlistOpenPickerOpen && (
            <div className="header-modal-backdrop" onMouseDown={() => setWatchlistOpenPickerOpen(false)}>
              <div
                className="header-modal watchlist-open-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Open list"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Open list</strong>
                  <button type="button" aria-label="Close menu" onClick={() => setWatchlistOpenPickerOpen(false)}>
                    ×
                  </button>
                </div>
                <div className="watchlist-open-list">
                  {watchlistLists.map((list) => {
                    const symbolCount = list.sections.reduce((sum, section) => sum + section.symbols.length, 0);
                    return (
                      <button
                        key={list.id}
                        type="button"
                        className="watchlist-open-row"
                        data-active={list.id === activeWatchlistId ? 'true' : 'false'}
                        onClick={() => switchActiveWatchlist(list.id)}
                      >
                        <span className="watchlist-open-row-name">{list.name}</span>
                        <span className="watchlist-open-row-count">{symbolCount} symbols</span>
                        {watchlistLists.length > 1 && (
                          <span
                            role="button"
                            tabIndex={0}
                            className="watchlist-open-row-delete"
                            aria-label={`Delete ${list.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              deleteWatchlistList(list.id);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                event.stopPropagation();
                                deleteWatchlistList(list.id);
                              }
                            }}
                          >
                            <WbIcon name="ot-trash" size={18} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {watchlistAdvancedViewOpen && (
            <div className="header-modal-backdrop" onMouseDown={closeWatchlistAdvancedView}>
              <div
                className="header-modal watchlist-advanced-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Advanced view"
                onMouseDown={(event) => event.stopPropagation()}
              >
                {(() => {
                  const catalog = symbolSearchOptions.length > 0 ? symbolSearchOptions : SYMBOL_SEARCH_OPTIONS;
                  const resolveOption = (symbol: string) =>
                    catalog.find((candidate) => candidate.symbol === symbol) ??
                    SYMBOL_SEARCH_OPTIONS.find((candidate) => candidate.symbol === symbol);

                  type AdvancedRow = {
                    section: string;
                    symbol: string;
                    option: SymbolSearchOption;
                    quote: WatchlistQuote | null;
                  };
                  const rows: AdvancedRow[] = [];
                  for (const section of activeWatchlistList.sections) {
                    for (const symbol of section.symbols) {
                      const option = resolveOption(symbol);
                      if (!option) continue;
                      rows.push({ section: section.name, symbol, option, quote: watchlistQuotes[symbol] ?? null });
                    }
                  }

                  if (watchlistAdvancedSort) {
                    const { column, direction } = watchlistAdvancedSort;
                    const sign = direction === 'asc' ? 1 : -1;
                    rows.sort((a, b) => {
                      if (column === 'symbol') return sign * a.option.base.localeCompare(b.option.base);
                      const pick = (row: AdvancedRow) =>
                        column === 'last'
                          ? row.quote?.last
                          : column === 'change'
                            ? row.quote?.change
                            : column === 'changePercent'
                              ? row.quote?.changePercent
                              : row.quote?.volume;
                      const aValue = pick(a) ?? -Infinity;
                      const bValue = pick(b) ?? -Infinity;
                      return sign * (aValue - bValue);
                    });
                  }

                  const exportWatchlistCsv = () => {
                    const header = ['Section', 'Symbol', 'Name', 'Last', 'Change', 'Change %', 'Volume'];
                    const lines = [header.join(',')];
                    for (const row of rows) {
                      const cells = [
                        row.section,
                        row.option.base,
                        row.option.name,
                        row.quote ? row.quote.last : '',
                        row.quote ? row.quote.change : '',
                        row.quote ? row.quote.changePercent : '',
                        row.quote ? row.quote.volume : '',
                      ];
                      lines.push(cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
                    }
                    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = `${activeWatchlistList.name.trim().replace(/\s+/g, '-').toLowerCase() || 'watchlist'}.csv`;
                    document.body.appendChild(link);
                    link.click();
                    link.remove();
                    URL.revokeObjectURL(url);
                  };

                  const sortIndicator = (column: WatchlistSortColumn) =>
                    watchlistAdvancedSort?.column === column ? (watchlistAdvancedSort.direction === 'asc' ? '▲' : '▼') : '';

                  return (
                    <>
                      <div className="header-modal-title watchlist-advanced-title">
                        <strong>{activeWatchlistList.name}</strong>
                        <div className="watchlist-advanced-title-actions">
                          <label className="wb-wlmenu-switch-wrap" aria-label="Share list">
                            <input
                              type="checkbox"
                              className="layout-sync-input"
                              checked={activeWatchlistList.shared}
                              onChange={toggleWatchlistShare}
                            />
                            <span className="layout-sync-switch" aria-hidden="true" />
                          </label>
                          <span className="watchlist-advanced-share-label">Share list</span>
                          <button type="button" className="wb-icon-button" aria-label="Download CSV" onClick={exportWatchlistCsv}>
                            <WbIcon name="wl-download" />
                          </button>
                          <button type="button" aria-label="Close menu" onClick={closeWatchlistAdvancedView}>
                            ×
                          </button>
                        </div>
                      </div>
                      <div className="watchlist-advanced-body">
                        <div className="watchlist-advanced-heading">Symbols</div>
                        <div className="watchlist-advanced-table">
                          <div className="watchlist-advanced-row watchlist-advanced-header">
                            <button type="button" onClick={() => toggleWatchlistAdvancedSort('symbol')}>
                              Symbol {sortIndicator('symbol')}
                            </button>
                            <button type="button" onClick={() => toggleWatchlistAdvancedSort('last')}>
                              Last {sortIndicator('last')}
                            </button>
                            <button type="button" onClick={() => toggleWatchlistAdvancedSort('change')}>
                              Chg {sortIndicator('change')}
                            </button>
                            <button type="button" onClick={() => toggleWatchlistAdvancedSort('changePercent')}>
                              Chg% {sortIndicator('changePercent')}
                            </button>
                            <button type="button" onClick={() => toggleWatchlistAdvancedSort('volume')}>
                              Volume {sortIndicator('volume')}
                            </button>
                          </div>
                          {rows.map((row) => {
                            const positive = (row.quote?.changePercent ?? 0) >= 0;
                            const toneClass = positive ? 'wb-up' : 'wb-down';
                            return (
                              <button
                                type="button"
                                key={row.symbol}
                                className="watchlist-advanced-row"
                                onClick={() => {
                                  selectSymbolSearchOption(row.symbol);
                                  closeWatchlistAdvancedView();
                                }}
                              >
                                <span className="watchlist-advanced-symbol-cell">
                                  <SymbolLogo option={row.option} className="wb-row-logo" />
                                  <span className="wb-row-name">{row.option.base}</span>
                                  <span className="watchlist-advanced-name">{row.option.name}</span>
                                </span>
                                <span className="wb-col-num">{row.quote ? formatWbPrice(row.quote.last) : '—'}</span>
                                <span className={`wb-col-num ${toneClass}`}>
                                  {row.quote ? formatWbChange(row.quote.change, row.quote.last) : '—'}
                                </span>
                                <span className={`wb-col-num ${toneClass}`}>
                                  {row.quote ? formatWbPercent(row.quote.changePercent) : '—'}
                                </span>
                                <span className="wb-col-num">{row.quote ? formatWbCompact(row.quote.volume) : '—'}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          )}
          {featureDialog && (
            <div className="header-modal-backdrop" onMouseDown={closeSettingsDestinationDialog}>
              <div
                ref={settingsDestinationDialogRef}
                className="header-modal feature-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={featureDialog.eyebrow}
                tabIndex={-1}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>{featureDialog.eyebrow}</strong>
                  <button type="button" aria-label="Close menu" onClick={closeSettingsDestinationDialog}>
                    ×
                  </button>
                </div>
                <div className="feature-dialog-body">
                  <strong>{featureDialog.title}</strong>
                  <span>{featureDialog.body}</span>
                  <div className="feature-dialog-actions">
                    <button type="button" className="settings-ok" onClick={closeSettingsDestinationDialog}>
                      Join for free
                    </button>
                    <button type="button" onClick={closeSettingsDestinationDialog}>
                      Learn more
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
          {headerPanel === 'trade' && (
            <div className="header-modal-backdrop" onMouseDown={closeSettingsDestinationDialog}>
              <div
                ref={settingsDestinationDialogRef}
                className="header-modal broker-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Trade with your broker"
                tabIndex={-1}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Trade with your broker</strong>
                  <button type="button" aria-label="Close menu" onClick={closeSettingsDestinationDialog}>
                    ×
                  </button>
                </div>
                <div className="broker-dialog-body">
                  <div className="broker-tabs" role="tablist" aria-label="Broker categories">
                    <button type="button" role="tab" aria-selected="true" data-active="true">
                      Featured
                    </button>
                    <button type="button" role="tab" aria-selected="false">
                      Crypto
                    </button>
                    <button type="button" role="tab" aria-selected="false">
                      Futures
                    </button>
                  </div>
                  <div className="broker-grid" role="list" aria-label="Featured brokers">
                    {BROKER_OPTIONS.map((broker) => (
                      <button
                        key={broker}
                        type="button"
                        role="listitem"
                        data-active={selectedBroker === broker}
                        onClick={() => setSelectedBroker(broker)}
                      >
                        <strong>{broker}</strong>
                        <small>{broker === 'Paper Trading' ? 'Simulated account' : 'Broker connection'}</small>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="settings-footer">
                  <span className="selected-broker-status">{selectedBroker}</span>
                  <button type="button" className="settings-ok" onClick={closeSettingsDestinationDialog}>
                    Connect
                  </button>
                </div>
              </div>
            </div>
          )}
          {headerPanel === 'symbolSearch' && (
            <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
              <div
                className="header-modal symbol-search-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Symbol search"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Symbol search</strong>
                  <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
                    ×
                  </button>
                </div>
                <label className="symbol-search-input">
                  <HeaderIcon name="search" />
                  <input
                    ref={symbolSearchInputRef}
                    autoFocus
                    type="text"
                    aria-label="Search symbols"
                    aria-controls="symbol-search-results"
                    aria-activedescendant={
                      filteredSymbolOptions[activeSymbolSearchIndex]
                        ? `symbol-search-option-${activeSymbolSearchIndex}`
                        : undefined
                    }
                    placeholder="Symbol or company name"
                    value={symbolSearchQuery}
                    onChange={(event) => setSymbolSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        closeHeaderOverlays();
                        return;
                      }

                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        setActiveSymbolSearchIndex((current) =>
                          Math.min(current + 1, Math.max(filteredSymbolOptions.length - 1, 0))
                        );
                        return;
                      }

                      if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        setActiveSymbolSearchIndex((current) => Math.max(current - 1, 0));
                        return;
                      }

                    if (event.key === 'Enter') {
                      const expression = parseSymbolExpression(symbolSearchQuery);
                      const selectedOption = filteredSymbolOptions[activeSymbolSearchIndex];
                      if (expression || selectedOption) {
                        event.preventDefault();
                        selectSymbolSearchOption(expression?.symbol ?? selectedOption!.symbol);
                      }
                    }
                    }}
                  />
                  {symbolSearchQuery.length > 0 && (
                    <button
                      type="button"
                      className="symbol-search-clear"
                      aria-label="Clear symbol search"
                      onClick={() => setSymbolSearchQuery('')}
                    >
                      ×
                    </button>
                  )}
                </label>
                <div className="symbol-search-tabs" role="tablist" aria-label="Symbol categories">
                  {SYMBOL_SEARCH_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={symbolSearchCategory === tab.id}
                      data-active={symbolSearchCategory === tab.id}
                      onClick={() => setSymbolSearchCategory(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="symbol-search-status" role="status" data-pending={symbolSearchPending}>
                  {symbolSearchPending
                    ? 'Searching company listings…'
                    : symbolSearchQuery.trim().length > 0
                      ? `${filteredSymbolOptions.length} matching symbols`
                      : 'Search by ticker or company name'}
                </div>
                <div
                  id="symbol-search-results"
                  className="symbol-search-results"
                  role="listbox"
                  aria-label="Symbol search results"
                >
                  {filteredSymbolOptions.map((option, index) => {
                    const active = index === activeSymbolSearchIndex;

                    return (
                      <button
                        key={option.symbol}
                        id={`symbol-search-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className="symbol-search-result"
                        data-active={active}
                        data-current={option.symbol === activeSymbol}
                        onMouseEnter={() => setActiveSymbolSearchIndex(index)}
                        onClick={() => selectSymbolSearchOption(option.symbol)}
                      >
                        <SymbolLogo option={option} className="symbol-result-badge" />
                        <span className="symbol-result-main">
                          <strong>{stripExchangePrefix(option.symbol)}</strong>
                          <span>{option.name}</span>
                        </span>
                        <span className="symbol-result-tags" aria-label={option.tags.join(' ')}>
                          {option.tags.slice(0, 3).map((tag) => (
                            <small key={tag}>{tag}</small>
                          ))}
                        </span>
                        <span className="symbol-result-exchange">
                          {option.exchange}
                          <span className="exchange-mark" aria-hidden="true">
                            <span className="exchange-mark-fallback">{option.exchange.slice(0, 1)}</span>
                            {option.exchange.startsWith('Binance') && (
                              <img
                                src={BINANCE_EXCHANGE_LOGO_URL}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                draggable={false}
                                onError={(event) => {
                                  event.currentTarget.style.display = 'none';
                                }}
                              />
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  {filteredSymbolOptions.length === 0 && (
                    <span className="header-panel-empty symbol-search-empty">No symbols found</span>
                  )}
                </div>
              </div>
            </div>
          )}
          {headerPanel === 'quickSearch' && (
            <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
              <div
                className="header-modal quick-search-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Search tool or function"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong>Search tool or function</strong>
                  <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
                    ×
                  </button>
                </div>
                <label className="quick-search-input">
                  <HeaderIcon name="search" />
                  <input
                    autoFocus
                    type="search"
                    placeholder="Type to search for drawings, functions and settings"
                    value={quickSearchQuery}
                    onChange={(event) => setQuickSearchQuery(event.target.value)}
                  />
                </label>
                <div className="quick-action-list" role="menu" aria-label="Search results">
                  {filteredQuickActions.map((action) => (
                    <button key={action.id} type="button" role="menuitem" onClick={() => executeQuickAction(action.id)}>
                      <strong>{action.label}</strong>
                      <small>{action.description}</small>
                    </button>
                  ))}
                  {filteredQuickActions.length === 0 && <span className="header-panel-empty">No matching tools</span>}
                </div>
              </div>
            </div>
          )}
          {headerPanel === 'settings' && (
            <div className="header-modal-backdrop settings-modal-backdrop" onMouseDown={closeSettingsDialog}>
              <div
                ref={settingsDialogRef}
                id="chart-settings-dialog"
                className="header-modal settings-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="chart-settings-title"
                tabIndex={-1}
                onKeyDown={handleSettingsDialogKeyDown}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="header-modal-title">
                  <strong id="chart-settings-title">Settings</strong>
                  <button type="button" aria-label="Close settings" onClick={closeSettingsDialog}>
                    ×
                  </button>
                </div>
                <div className="settings-body">
                  <div
                    className="settings-tabs"
                    role="tablist"
                    aria-label="Settings sections"
                    onKeyDown={handleSettingsTabsKeyDown}
                  >
                    {SETTINGS_TABS.map((tab) => (
                      <button
                        ref={(node) => {
                          settingsTabRefs.current[tab.id] = node;
                        }}
                        key={tab.id}
                        id={`chart-settings-tab-${tab.id}`}
                        type="button"
                        role="tab"
                        aria-controls={`chart-settings-panel-${tab.id}`}
                        aria-selected={settingsTab === tab.id}
                        data-active={settingsTab === tab.id}
                        tabIndex={settingsTab === tab.id ? 0 : -1}
                        onClick={() => setSettingsTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <div className="settings-content">
                    {settingsTab === 'symbol' && (
                      <div
                        id="chart-settings-panel-symbol"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-symbol"
                      >
                        <div className="settings-section">
                          <span className="settings-section-title">Symbol</span>
                          <span className="settings-current-symbol">{formatSymbol(activeSymbol, symbolSearchOptions)}</span>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Chart type</span>
                          <div
                            className="settings-segmented settings-segmented--wrap"
                            role="radiogroup"
                            aria-label="Chart type"
                            onKeyDown={handleSettingsRadioGroupKeyDown}
                          >
                            {CHART_STYLE_OPTIONS.map((option) => (
                              <button
                                key={option.value}
                                type="button"
                                role="radio"
                                aria-checked={chartStyle === option.value}
                                data-active={chartStyle === option.value}
                                tabIndex={chartStyle === option.value ? 0 : -1}
                                onClick={() => setChartStyle(option.value)}
                              >
                                {option.shortLabel || option.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Bars and candles</span>
                          <label className="setting-row">
                            <input
                              type="checkbox"
                              checked={chartSettings.colorBarsBasedOnPreviousClose}
                              onChange={(event) =>
                                updateChartSetting('colorBarsBasedOnPreviousClose', event.target.checked)
                              }
                            />
                            <span>Color bars based on previous close</span>
                          </label>
                          {[
                            ['Body', 'showCandleBodies', candleUpColor, candleDownColor, 'candleUpColor', 'candleDownColor'],
                            ['Borders', 'showCandleBorders', candleUpBorderColor, candleDownBorderColor, 'candleUpBorderColor', 'candleDownBorderColor'],
                            ['Wick', 'showCandleWicks', candleUpWickColor, candleDownWickColor, 'candleUpWickColor', 'candleDownWickColor'],
                          ].map(([label, visibilityKey, upColor, downColor, upKey, downKey]) => (
                            <div key={label} className="settings-visual-row">
                              <label className="setting-row">
                                <input
                                  type="checkbox"
                                  checked={Boolean(chartSettings[visibilityKey as keyof ChartSettingsState])}
                                  onChange={(event) =>
                                    updateChartSetting(visibilityKey as keyof ChartSettingsState, event.target.checked)
                                  }
                                />
                                <span>{label}</span>
                              </label>
                              <div className="settings-color-pair" role="group" aria-label={`${label} colors`}>
                                <label>
                                  <span>Up</span>
                                  <input
                                    type="color"
                                    aria-label={`Up candle ${label.toLowerCase()} color`}
                                    value={colorToInputValue(upColor as string)}
                                    onChange={(event) =>
                                      updateChartSetting(upKey as keyof ChartSettingsState, event.target.value)
                                    }
                                  />
                                </label>
                                <label>
                                  <span>Down</span>
                                  <input
                                    type="color"
                                    aria-label={`Down candle ${label.toLowerCase()} color`}
                                    value={colorToInputValue(downColor as string)}
                                    onChange={(event) =>
                                      updateChartSetting(downKey as keyof ChartSettingsState, event.target.value)
                                    }
                                  />
                                </label>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {settingsTab === 'status' && (
                      <div
                        id="chart-settings-panel-status"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-status"
                      >
                        <div className="settings-section">
                          <span className="settings-section-title">Instrument</span>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showStatusLine} onChange={(event) => updateChartSetting('showStatusLine', event.target.checked)} />
                            <span>Status line</span>
                          </label>
                          {[
                            ['Title', 'showInstrumentTitle'],
                            ['Chart values', 'showOhlcValues'],
                            ['Bar change values', 'showBarChangeValues'],
                            ['Background', 'showStatusBackground'],
                          ].map(([label, key]) => (
                            <label key={key} className="setting-row settings-subrow">
                              <input
                                type="checkbox"
                                checked={Boolean(chartSettings[key as keyof ChartSettingsState])}
                                disabled={!chartSettings.showStatusLine}
                                onChange={(event) => updateChartSetting(key as keyof ChartSettingsState, event.target.checked)}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Indicators</span>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showIndicatorLegend} onChange={(event) => updateChartSetting('showIndicatorLegend', event.target.checked)} />
                            <span>Indicator legend</span>
                          </label>
                          {[
                            ['Titles', 'showIndicatorTitles'],
                            ['Inputs', 'showIndicatorArguments'],
                            ['Values', 'showIndicatorValues'],
                            ['Background', 'showIndicatorBackground'],
                          ].map(([label, key]) => (
                            <label key={key} className="setting-row settings-subrow">
                              <input
                                type="checkbox"
                                checked={Boolean(chartSettings[key as keyof ChartSettingsState])}
                                disabled={!chartSettings.showIndicatorLegend || (key === 'showIndicatorArguments' && !chartSettings.showIndicatorTitles)}
                                onChange={(event) => updateChartSetting(key as keyof ChartSettingsState, event.target.checked)}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Pane</span>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showVolumePane} onChange={(event) => updateChartSetting('showVolumePane', event.target.checked)} />
                            <span>Volume on chart</span>
                          </label>
                        </div>
                      </div>
                    )}
                    {settingsTab === 'scales' && (
                      <div
                        id="chart-settings-panel-scales"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-scales"
                      >
                        <div className="settings-section">
                          <span className="settings-section-title">Price scale · active pane</span>
                          <div
                            className="settings-segmented settings-segmented--wrap"
                            role="radiogroup"
                            aria-label="Price scale mode"
                            onKeyDown={handleSettingsRadioGroupKeyDown}
                          >
                            {PRICE_SCALE_MODE_OPTIONS.map((option) => (
                              <button key={option.value} type="button" role="radio" aria-checked={activePane.priceScaleMode === option.value} data-active={activePane.priceScaleMode === option.value} tabIndex={activePane.priceScaleMode === option.value ? 0 : -1} onClick={() => selectPriceScaleMode(activePaneIndex, option.value)}>
                                {option.label}
                              </button>
                            ))}
                          </div>
                          <label className="setting-row">
                            <input type="checkbox" checked={activePane.manualPriceRange === null && activePane.lockedPriceToBarRatio === null} disabled={activePane.candles.length === 0 || activePane.lockedPriceToBarRatio !== null} onChange={() => toggleAutoPriceScale(activePaneIndex)} />
                            <span>Auto (fits data to screen)</span>
                          </label>
                          <label className="setting-row">
                            <input type="checkbox" checked={activePane.lockedPriceToBarRatio !== null} disabled={activePane.candles.length === 0 || !getCurrentPriceRange(activePaneIndex)} onChange={() => togglePriceToBarRatioLock(activePaneIndex)} />
                            <span>Lock price to bar ratio</span>
                          </label>
                          <label className="setting-row">
                            <input type="checkbox" checked={activePane.scalePriceChartOnly} disabled={activePane.candles.length === 0} onChange={() => toggleScalePriceChartOnly(activePaneIndex)} />
                            <span>Scale price chart only</span>
                          </label>
                          <label className="setting-row">
                            <input type="checkbox" checked={activePane.invertPriceScale} disabled={activePane.candles.length === 0} onChange={() => toggleInvertPriceScale(activePaneIndex)} />
                            <span>Invert scale</span>
                          </label>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Price labels and lines</span>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showCurrentPriceLine} onChange={(event) => updateChartSetting('showCurrentPriceLine', event.target.checked)} />
                            <span>Current price line</span>
                          </label>
                        </div>
                      </div>
                    )}
                    {settingsTab === 'canvas' && (
                      <div
                        id="chart-settings-panel-canvas"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-canvas"
                      >
                        <div className="settings-section">
                          <span className="settings-section-title">Theme</span>
                          <div className="settings-segmented" role="radiogroup" aria-label="Theme" onKeyDown={handleSettingsRadioGroupKeyDown}>
                            {(['dark', 'light'] as ThemeName[]).map((themeName) => (
                              <button key={themeName} type="button" role="radio" aria-checked={theme === themeName} data-active={theme === themeName} tabIndex={theme === themeName ? 0 : -1} onClick={() => setTheme(themeName)}>
                                {themeName === 'dark' ? 'Dark' : 'Light'}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Background</span>
                          <div className="settings-segmented" role="radiogroup" aria-label="Background type" onKeyDown={handleSettingsRadioGroupKeyDown}>
                            {(['solid', 'gradient'] as const).map((mode) => (
                              <button key={mode} type="button" role="radio" aria-checked={chartSettings.backgroundMode === mode} data-active={chartSettings.backgroundMode === mode} tabIndex={chartSettings.backgroundMode === mode ? 0 : -1} onClick={() => updateChartSetting('backgroundMode', mode)}>
                                {mode === 'solid' ? 'Solid' : 'Gradient'}
                              </button>
                            ))}
                          </div>
                          <div className="settings-color-pair settings-color-pair--wide" role="group" aria-label="Background colors">
                            <label>
                              <span>{chartSettings.backgroundMode === 'gradient' ? 'Top' : 'Color'}</span>
                              <input type="color" aria-label="Background top color" value={colorToInputValue(backgroundTopColor)} onChange={(event) => updateChartSetting('backgroundTopColor', event.target.value)} />
                            </label>
                            <label>
                              <span>Bottom</span>
                              <input type="color" aria-label="Background bottom color" value={colorToInputValue(backgroundBottomColor)} disabled={chartSettings.backgroundMode !== 'gradient'} onChange={(event) => updateChartSetting('backgroundBottomColor', event.target.value)} />
                            </label>
                          </div>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Grid</span>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showGridLines} onChange={(event) => updateChartSetting('showGridLines', event.target.checked)} />
                            <span>Grid lines</span>
                          </label>
                          {[
                            ['Vertical grid', 'showVerticalGridLines', 'verticalGridColor', verticalGridColor],
                            ['Horizontal grid', 'showHorizontalGridLines', 'horizontalGridColor', horizontalGridColor],
                          ].map(([label, visibilityKey, colorKey, color]) => (
                            <div key={label} className="settings-visual-row settings-subrow">
                              <label className="setting-row">
                                <input type="checkbox" checked={Boolean(chartSettings[visibilityKey as keyof ChartSettingsState])} disabled={!chartSettings.showGridLines} onChange={(event) => updateChartSetting(visibilityKey as keyof ChartSettingsState, event.target.checked)} />
                                <span>{label}</span>
                              </label>
                              <input type="color" aria-label={`${label} color`} value={colorToInputValue(color as string)} disabled={!chartSettings.showGridLines || !chartSettings[visibilityKey as keyof ChartSettingsState]} onChange={(event) => updateChartSetting(colorKey as keyof ChartSettingsState, event.target.value)} />
                            </div>
                          ))}
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Crosshair and watermark</span>
                          <div className="settings-visual-row">
                            <label className="setting-row">
                              <input type="checkbox" checked={chartSettings.showCrosshair} onChange={(event) => updateChartSetting('showCrosshair', event.target.checked)} />
                              <span>Crosshair</span>
                            </label>
                            <input type="color" aria-label="Crosshair color" value={colorToInputValue(palette.crosshair)} disabled={!chartSettings.showCrosshair} onChange={(event) => updateChartSetting('crosshairColor', event.target.value)} />
                          </div>
                          <div className="settings-visual-row">
                            <label className="setting-row">
                              <input type="checkbox" checked={chartSettings.showWatermark} onChange={(event) => updateChartSetting('showWatermark', event.target.checked)} />
                              <span>Symbol watermark</span>
                            </label>
                            <input type="color" aria-label="Watermark color" value={colorToInputValue(watermarkColor)} disabled={!chartSettings.showWatermark} onChange={(event) => updateChartSetting('watermarkColor', event.target.value)} />
                          </div>
                        </div>
                        <div className="settings-section">
                          <span className="settings-section-title">Scales and controls</span>
                          <label className="settings-select-row">
                            <span>Scale text size</span>
                            <select aria-label="Scale text size" value={clamp(chartSettings.scaleTextSize, 10, 18)} onChange={(event) => updateChartSetting('scaleTextSize', Number(event.target.value))}>
                              {[10, 12, 14, 16, 18].map((fontSize) => <option key={fontSize} value={fontSize}>{fontSize}px</option>)}
                            </select>
                          </label>
                          <label className="setting-row">
                            <input type="checkbox" checked={chartSettings.showNavigationButtons} onChange={(event) => updateChartSetting('showNavigationButtons', event.target.checked)} />
                            <span>Navigation buttons</span>
                          </label>
                        </div>
                      </div>
                    )}
                    {settingsTab === 'trading' && (
                      <div
                        id="chart-settings-panel-trading"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-trading"
                      >
                        <div className="settings-section settings-feature-boundary">
                          <span className="settings-section-title">Trading</span>
                          <strong>{selectedBroker}</strong>
                          <p>Order, position, and execution display settings belong to the connected broker session.</p>
                          <button type="button" className="settings-link-action" onClick={() => openSettingsDestinationDialog('trade')}>Open Trade</button>
                        </div>
                      </div>
                    )}
                    {settingsTab === 'alerts' && (
                      <div
                        id="chart-settings-panel-alerts"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-alerts"
                      >
                        <div className="settings-section settings-feature-boundary">
                          <span className="settings-section-title">Alerts</span>
                          <strong>Feed {activeFeedStatus}</strong>
                          <p>Alert delivery, sound, and toast preferences are configured with the alert itself.</p>
                          <button type="button" className="settings-link-action" onClick={() => openSettingsDestinationDialog('alert')}>Open Alerts</button>
                        </div>
                      </div>
                    )}
                    {settingsTab === 'events' && (
                      <div
                        id="chart-settings-panel-events"
                        className="settings-panel"
                        role="tabpanel"
                        aria-labelledby="chart-settings-tab-events"
                      >
                        <div className="settings-section settings-feature-boundary">
                          <span className="settings-section-title">Events</span>
                          <strong>No event feed connected</strong>
                          <p>Economic events, session breaks, ideas, and news markers require a dedicated event-data provider.</p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <div className="settings-footer">
                  <button type="button" className="settings-restore" onClick={() => setChartSettings({ ...DEFAULT_CHART_SETTINGS })}>
                    Restore appearance defaults
                  </button>
                  <button type="button" onClick={closeSettingsDialog}>
                    Cancel
                  </button>
                  <button type="button" className="settings-ok" onClick={closeSettingsDialog}>
                    Ok
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      <section
        className="chart-stage"
        data-has-drawing-rail={isAuthenticated ? 'true' : 'false'}
        data-layout-count={selectedLayout.count}
        data-layout-id={selectedLayout.id}
        data-legend-version={legendRenderVersion}
      >
        {renderDrawingToolRail()}
        <div
          className="chart-layout-grid"
          style={{
            gridTemplateColumns: selectedLayout.templateColumns,
            gridTemplateRows: selectedLayout.templateRows,
          }}
        >
            {selectedLayoutCells.map((cellSpec, paneIndex) => {
              const pane = chartPanes[paneIndex] ?? activePane;
              const hoverState = getPaneHoverState(paneIndex);
              const paneStackSizes = getPaneStackSizes(paneIndex);
              const visiblePaneOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
              const indicatorPanes = visiblePaneOscillatorIndicators.map((indicator, indicatorIndex) => (
              <Fragment key={`${paneIndex}-${indicator.id}`}>
                <button
                  type="button"
                  className="chart-pane-resize-handle"
                  aria-label={`Resize ${getIndicatorLegendName(indicator, pane.symbol)} pane`}
                  onPointerDown={(event) => handleIndicatorPaneResizeStart(paneIndex, indicatorIndex, event)}
                />
                <div
                  className="chart-pane-row chart-indicator-pane-row"
                  data-indicator-id={indicator.id}
                  ref={(node) => {
                    const store = (indicatorPaneRowRefs.current[paneIndex] ??= {});
                    store[indicator.id] = node;
                    if (node) requestLegendRender();
                  }}
                >
                  <canvas
                    ref={(node) => setIndicatorCanvasRef(paneIndex, indicator.id, node)}
                    className="chart-canvas chart-indicator-canvas"
                    aria-label={`${getIndicatorLegendName(indicator, pane.symbol)} indicator pane`}
                    data-cursor-tool={isAuthenticated ? cursorTool : 'cross'}
                    data-active-drawing-tool={isAuthenticated ? activeDrawingTool ?? '' : ''}
                    data-pointer-area={hoverState.indicatorId === indicator.id ? hoverState.pointerArea : 'outside'}
                    data-drawings-count={getIndicatorPaneDrawingCount(paneIndex, indicator.id)}
                    style={{ cursor: getCursorToolCanvasCursor() }}
                    onMouseDown={(event) =>
                        handleMouseDown(paneIndex, event, {
                          indicatorId: indicator.id,
                          isLast: indicatorIndex === visiblePaneOscillatorIndicators.length - 1,
                        })
                    }
                    onMouseUp={handleMouseUp}
                    onMouseMove={(event) =>
                        handleIndicatorPaneMouseMove(
                          paneIndex,
                          indicator.id,
                          indicatorIndex === visiblePaneOscillatorIndicators.length - 1,
                          event
                        )
                    }
                    onMouseLeave={(event) => handleIndicatorPaneMouseLeave(paneIndex, event)}
                    onWheel={(event) =>
                        handleWheel(paneIndex, event, {
                          indicatorId: indicator.id,
                          isLast: indicatorIndex === visiblePaneOscillatorIndicators.length - 1,
                        })
                    }
                  />
                  {renderDrawingTextEditor(paneIndex, indicator.id)}
                </div>
              </Fragment>
            ));
            const currentPriceRange = getCurrentPriceRange(paneIndex);
            const currentPriceToBarRatio = pane.lockedPriceToBarRatio ??
              (currentPriceRange ? getPriceToBarRatio(currentPriceRange, pane.viewRange) : null);
            const autoPriceScale = pane.manualPriceRange === null && pane.lockedPriceToBarRatio === null;
            const scaleSettingsOpen = scaleSettingsPaneIndex === paneIndex;

            return (
              <ChartPane
                key={`${selectedLayout.id}-${paneIndex + 1}`}
                cell={cellSpec}
                paneIndex={paneIndex}
                active={activePaneIndex === paneIndex}
                onActivate={() => setActivePaneIndex(paneIndex)}
                stackRef={(node) => {
                  indicatorPaneStackRefs.current[paneIndex] = node;
                }}
                canvasRef={(node) => {
                  canvasRefs.current[paneIndex] = node;
                }}
                stackStyle={{ gridTemplateRows: getPaneStackGridTemplateRows(paneStackSizes) }}
                indicatorPanes={indicatorPanes}
                navigationControls={
                  <>
                    {chartSettings.showNavigationButtons && (
                      <>
                        <div className="chart-navigation-controls-trigger" aria-hidden="true" />
                        <div className="chart-navigation-controls" role="toolbar" aria-label={`Chart navigation for pane ${paneIndex + 1}`}>
                      <div className="chart-navigation-controls-group">
                        <button
                          type="button"
                          aria-label="Zoom out"
                          title="Zoom out"
                          disabled={pane.candles.length === 0}
                          onClick={() => zoomPaneView(paneIndex, 1 / CHART_NAVIGATION_ZOOM_FACTOR)}
                        >
                          <Minus aria-hidden="true" size={15} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          aria-label="Zoom in"
                          title="Zoom in"
                          disabled={pane.candles.length === 0}
                          onClick={() => zoomPaneView(paneIndex, CHART_NAVIGATION_ZOOM_FACTOR)}
                        >
                          <Plus aria-hidden="true" size={15} strokeWidth={2} />
                        </button>
                      </div>
                      <span className="chart-navigation-controls-divider" aria-hidden="true" />
                      <div className="chart-navigation-controls-group">
                        <button
                          type="button"
                          aria-label="Scroll to the left"
                          title="Scroll to the left"
                          disabled={pane.candles.length === 0}
                          onClick={() => scrollPaneView(paneIndex, -1)}
                        >
                          <ChevronLeft aria-hidden="true" size={16} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          aria-label="Scroll to the right"
                          title="Scroll to the right"
                          disabled={pane.candles.length === 0}
                          onClick={() => scrollPaneView(paneIndex, 1)}
                        >
                          <ChevronRight aria-hidden="true" size={16} strokeWidth={2} />
                        </button>
                      </div>
                      <span className="chart-navigation-controls-divider" aria-hidden="true" />
                      <button
                        type="button"
                        aria-label="Reset chart view"
                        title="Reset chart view"
                        disabled={pane.candles.length === 0}
                        onClick={() => {
                          setActivePaneIndex(paneIndex);
                          resetView(paneIndex);
                        }}
                      >
                        <RotateCcw aria-hidden="true" size={15} strokeWidth={2} />
                      </button>
                        </div>
                      </>
                    )}
                    <div className="chart-scale-settings" data-chart-scale-settings="true">
                      <button
                        ref={(node) => {
                          scaleSettingsTriggerRefs.current[paneIndex] = node;
                        }}
                        type="button"
                        className="chart-scale-settings-trigger"
                        aria-controls={`chart-scale-settings-menu-${paneIndex}`}
                        aria-expanded={scaleSettingsOpen}
                        aria-haspopup="menu"
                        aria-label="Price scale settings"
                        title="Price scale settings"
                        onClick={() => {
                          setActivePaneIndex(paneIndex);
                          setScaleSettingsPaneIndex((current) => (current === paneIndex ? null : paneIndex));
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowDown') return;
                          event.preventDefault();
                          setActivePaneIndex(paneIndex);
                          setScaleSettingsPaneIndex(paneIndex);
                        }}
                      >
                        <Settings aria-hidden="true" size={16} strokeWidth={1.8} />
                      </button>
                      {scaleSettingsOpen && (
                        <div
                          ref={(node) => {
                            scaleSettingsMenuRefs.current[paneIndex] = node;
                          }}
                          id={`chart-scale-settings-menu-${paneIndex}`}
                          className="chart-scale-settings-menu"
                          role="menu"
                          aria-label={`Price scale settings for pane ${paneIndex + 1}`}
                          onKeyDown={(event) => handleScaleSettingsMenuKeyDown(paneIndex, event)}
                        >
                          {PRICE_SCALE_MODE_OPTIONS.map((option) => (
                            <button
                              key={option.value}
                              type="button"
                              className="chart-scale-settings-item"
                              role="menuitemradio"
                              aria-checked={pane.priceScaleMode === option.value}
                              tabIndex={pane.priceScaleMode === option.value ? 0 : -1}
                              onClick={() => selectPriceScaleMode(paneIndex, option.value)}
                            >
                              <span className="chart-scale-settings-check" aria-hidden="true">
                                {pane.priceScaleMode === option.value && <Check size={17} strokeWidth={1.8} />}
                              </span>
                              <span className="chart-scale-settings-label">{option.label}</span>
                            </button>
                          ))}
                          <div className="chart-scale-settings-separator" role="separator" />
                          <button
                            type="button"
                            className="chart-scale-settings-item"
                            role="menuitemcheckbox"
                            aria-checked={autoPriceScale}
                            tabIndex={-1}
                            disabled={pane.candles.length === 0 || pane.lockedPriceToBarRatio !== null}
                            onClick={() => toggleAutoPriceScale(paneIndex)}
                          >
                            <span className="chart-scale-settings-check" aria-hidden="true">
                              {autoPriceScale && <Check size={17} strokeWidth={1.8} />}
                            </span>
                            <span className="chart-scale-settings-label">Auto (fits data to screen)</span>
                          </button>
                          <button
                            type="button"
                            className="chart-scale-settings-item"
                            role="menuitemcheckbox"
                            aria-checked={pane.lockedPriceToBarRatio !== null}
                            tabIndex={-1}
                            disabled={pane.candles.length === 0 || !currentPriceRange}
                            onClick={() => togglePriceToBarRatioLock(paneIndex)}
                          >
                            <span className="chart-scale-settings-check" aria-hidden="true">
                              {pane.lockedPriceToBarRatio !== null && <Check size={17} strokeWidth={1.8} />}
                            </span>
                            <span className="chart-scale-settings-label">Lock price to bar ratio</span>
                            <span className="chart-scale-settings-ratio" aria-hidden="true">
                              {formatPriceToBarRatio(currentPriceToBarRatio)}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="chart-scale-settings-item"
                            role="menuitemcheckbox"
                            aria-checked={pane.scalePriceChartOnly}
                            tabIndex={-1}
                            disabled={pane.candles.length === 0}
                            onClick={() => toggleScalePriceChartOnly(paneIndex)}
                          >
                            <span className="chart-scale-settings-check" aria-hidden="true">
                              {pane.scalePriceChartOnly && <Check size={17} strokeWidth={1.8} />}
                            </span>
                            <span className="chart-scale-settings-label">Scale price chart only</span>
                          </button>
                          <button
                            type="button"
                            className="chart-scale-settings-item"
                            role="menuitemcheckbox"
                            aria-checked={pane.invertPriceScale}
                            tabIndex={-1}
                            disabled={pane.candles.length === 0}
                            onClick={() => toggleInvertPriceScale(paneIndex)}
                          >
                            <span className="chart-scale-settings-check" aria-hidden="true">
                              {pane.invertPriceScale && <Check size={17} strokeWidth={1.8} />}
                            </span>
                            <span className="chart-scale-settings-label">Invert scale</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                }
                canvasProps={{
                  'aria-label': `${formatSymbol(pane.symbol, symbolSearchOptions)} ${pane.timeframe} chart pane ${paneIndex + 1}`,
                  'data-active-pane': activePaneIndex === paneIndex ? 'true' : 'false',
                  'data-active-drawing-tool': isAuthenticated ? activeDrawingTool ?? '' : '',
                  'data-cursor-tool': isAuthenticated ? cursorTool : 'cross',
                  'data-drag-mode': pane.dragMode,
                  'data-drawing-drag-mode':
                    drawingDragRef.current.paneIndex === paneIndex ? drawingDragRef.current.mode : 'none',
                  'data-drawing-hover-target': isAuthenticated ? hoverState.drawingHoverTarget ?? 'none' : 'none',
                  'data-drawings-count': getPaneDrawingCount(paneIndex),
                  'data-price-scale-mode': pane.priceScaleMode,
                  'data-price-scale-auto': autoPriceScale ? 'true' : 'false',
                  'data-price-to-bar-ratio': currentPriceToBarRatio?.toString() ?? '',
                  'data-price-to-bar-ratio-locked': pane.lockedPriceToBarRatio ? 'true' : 'false',
                  'data-manual-price-scale': pane.manualPriceRange ? 'true' : 'false',
                  'data-pointer-area': hoverState.pointerArea,
                  'data-price-max': pane.manualPriceRange ? pane.manualPriceRange.maxPrice.toFixed(2) : '',
                  'data-price-min': pane.manualPriceRange ? pane.manualPriceRange.minPrice.toFixed(2) : '',
                  'data-selected-drawing': getSelectedDrawingStateLabel(paneIndex),
                  'data-view-end': pane.viewRange.endIndex.toFixed(2),
                  'data-view-start': pane.viewRange.startIndex.toFixed(2),
                  style: { cursor: getCanvasCursor(paneIndex, pane) },
                  onMouseMove: (event) => handleMouseMove(paneIndex, event),
                  onMouseDown: (event) => handleMouseDown(paneIndex, event),
                  onMouseUp: handleMouseUp,
                  onMouseLeave: (event) => handleMouseLeave(paneIndex, event),
                  onTouchStart: (event) => handleTouchStart(paneIndex, event),
                  onTouchMove: (event) => handleTouchMove(paneIndex, event),
                  onTouchEnd: (event) => handleTouchEnd(paneIndex, event),
                  onTouchCancel: (event) => handleTouchCancel(paneIndex, event),
                  onWheel: (event) => handleWheel(paneIndex, event),
                }}
              >
                {renderPaneOverlays(paneIndex, activePaneIndex === paneIndex)}
              </ChartPane>
            );
          })}
        </div>
        {renderWidgetbar()}
        {renderContentToolDialog()}
      </section>
    </main>
  );
}
