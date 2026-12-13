import { type ActiveIndicator } from '@/lib/indicators';

export type ThemeName = 'dark' | 'light';

/** Screen-space rectangle of the left-rail zoom marquee, in canvas pixels. */
export interface RailZoomMarquee {
  paneIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MousePosition {
  x: number;
  y: number;
  dataY: number;
  logicalIndex: number;
}

export interface ViewRange {
  startIndex: number;
  endIndex: number;
  candlesPerView: number;
}

export interface PriceRange {
  minPrice: number;
  maxPrice: number;
}

export type PriceScaleMode = 'regular' | 'percent' | 'indexed-to-100' | 'logarithmic';

export type PriceScalePosition = 'left' | 'right';

export interface PriceScaleAppearance {
  position: PriceScalePosition;
  showSymbolNameLabel: boolean;
  showLastPriceLabel: boolean;
  showPreviousCloseLabel: boolean;
  showHighLowLabels: boolean;
  showCountdown: boolean;
  avoidLabelOverlap: boolean;
  showLastPriceLine: boolean;
  showPreviousCloseLine: boolean;
  showHighLowLines: boolean;
  /** The last-price line's stroke. `null` follows the last bar's direction (bull/bear). */
  lastPriceLineColor: string | null;
  /** 1–4, matching TradingView's thickness ladder. */
  lastPriceLineWidth: number;
}

/**
 * Every boolean `PriceScaleAppearance` flag the settings dialog can toggle. `position`
 * and the last-price line's colour/width are excluded because they are not booleans —
 * the toggle helpers flip these keys blind, so a non-boolean key here would type-check
 * its way into writing `!'#089981'`.
 */
export type PriceScaleAppearanceToggle = Exclude<
  keyof PriceScaleAppearance,
  'position' | 'lastPriceLineColor' | 'lastPriceLineWidth'
>;

export interface Palette {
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
  /** Extended-hours shading: TradingView's pre-market orange and post-market blue at 8%. */
  sessionPreMarket: string;
  sessionPostMarket: string;
}

/** One row of an indicator legend / data-window section: a label and its value for the hovered bar. */
/** Which indicator row, on which pane, has its settings or "More actions" panel open. */
export interface IndicatorLegendTarget {
  indicatorId: string;
  paneIndex: number;
}

export interface IndicatorLegendValue {
  label: string;
  color: string;
  value: number | null | undefined;
  /** Printed after a numeric value, such as `%`. */
  suffix?: string;
}

export interface ChartCanvasArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CanvasDrawSize {
  width: number;
  height: number;
  dpr: number;
}

export interface ChartInteractionBounds {
  minPrice: number;
  maxPrice: number;
  priceScaleBase: number;
  chartArea: ChartCanvasArea;
  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
}

export interface OscillatorPaneArea extends ChartCanvasArea {
  indicator: ActiveIndicator;
}

export type ChartPointerArea = 'plot' | 'price-scale' | 'time-scale' | 'outside';

// The `channel-*` targets are parallel-channel handles that are not stored anchors: the right
// end of the offset rail and the two rail midpoints (TradingView's anchors 3, 4 and 5).
export type DrawingDragMode =
  | 'none'
  | 'body'
  | 'start'
  | 'end'
  | 'third'
  | 'fourth'
  | 'fifth'
  | 'sixth'
  | 'seventh'
  | 'channel-upper-end'
  | 'channel-upper-mid'
  | 'channel-base-mid';
export type DrawingHitTarget = Exclude<DrawingDragMode, 'none'>;
export type DrawingHoverTarget = DrawingHitTarget | null;

export interface PaneHoverState {
  mousePos: MousePosition | null;
  pointerArea: ChartPointerArea;
  pointerX: number | null;
  pointerY: number | null;
  drawingHoverTarget: DrawingHoverTarget;
  /** The unlocked drawing under the pointer, which shows its handles; null during a drag. */
  hoveredDrawingId: string | null;
  indicatorId: string | null;
}

export interface ChartSettingsState {
  showStatusLine: boolean;
  showIndicatorLegend: boolean;
  showGridLines: boolean;
  showCurrentPriceLine: boolean;
  showVolumePane: boolean;
  showCrosshair: boolean;
  showSymbolTitle: boolean;
  showBarChangeValues: boolean;
  showVolumeValue: boolean;
  showLastDayChange: boolean;
  showChartLogo: boolean;
  showIndicatorLegendTitles: boolean;
  showIndicatorLegendInputs: boolean;
  /** TradingView's earnings markers on a stock's price pane (Settings, Events). */
  showEarnings: boolean;
}

/** Which header dropdown/panel is open, if any. */
export type HeaderPanelKey =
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

/** The "Search tool or function" palette's entries. */
export type QuickActionId =
  | 'symbol'
  | 'timeframe'
  | 'chartStyle'
  | 'indicators'
  | 'templates'
  | 'layout'
  | 'manageLayouts'
  | 'settings'
  | 'snapshot'
  | 'alert'
  | 'replay'
  | 'undo'
  | 'redo'
  | 'save'
  | 'trade'
  | 'publish'
  | 'fullscreen'
  | 'watchlist'
  | 'alerts'
  | 'objectTree'
  | 'scanner'
  | 'strategy'
  | 'calendars'
  | 'community'
  | 'notifications'
  | 'products'
  | 'help'
  | 'signOut'
  | 'reset';

export interface QuickAction {
  id: QuickActionId;
  label: string;
  description: string;
}

/** Which tab the chart settings dialog is showing. */
export type SettingsTab = 'symbol' | 'status' | 'scales' | 'canvas' | 'trading' | 'alerts' | 'events';

/** Which of the replay toolbar's three dropdowns is open, if any. */
export type ReplayMenuKey = 'start' | 'speed' | 'interval';

/** The replay date picker's in-flight edit: `YYYY-MM-DD`, `HH:MM`, and the month on screen. */
export interface ReplayDateDraft {
  date: string;
  time: string;
  month: number;
}

export interface ChartVisualLayout {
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
