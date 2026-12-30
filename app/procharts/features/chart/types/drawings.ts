/**
 * The drawing vocabulary: what a `ChartDrawing` is, the anchors it is pinned by, and the
 * small unions its style/alert/stats fields are keyed on.
 *
 * Lifted out of `chart-workspace.tsx` so the text-drawing model and the drawing components
 * can name a drawing without importing from the component module.
 */
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';

export type DrawingLineStyle = 'solid' | 'dashed' | 'dotted';
export type DrawingExtendMode = 'none' | 'left' | 'right' | 'both';
export type DrawingVisibilityMode = 'all' | 'intraday' | 'daily-plus';
export type DrawingMagnetMode = 'off' | 'weak' | 'strong';
export type DrawingToolbarMenuId = 'templates' | 'color' | 'text' | 'width' | 'style' | 'settings' | 'alert' | 'more';
export type DrawingSettingsTab = 'style' | 'text' | 'coordinates' | 'visibility';
export type DrawingArrowEnd = 'none' | 'arrow';
export type DrawingTextAlignment = 'left' | 'center' | 'right';
export type DrawingTextVerticalAlignment = 'top' | 'middle' | 'bottom';
// `center` is TradingView's Center: the stats card hangs off the segment midpoint on the side
// the line does not cover. It is the info line's default.
export type DrawingStatsPosition = 'above' | 'below' | 'right' | 'center';
export type DrawingStatsSelectValue =
  | 'hidden'
  | 'priceRange'
  | 'percentChange'
  | 'change'
  | 'barsRange'
  | 'dateTimeRange'
  | 'distance'
  | 'angle'
  | 'all';
export type DrawingAlertCondition = 'crossing' | 'crossing-up' | 'crossing-down' | 'greater-than' | 'less-than';
export type DrawingAlertFrequency = 'only-once' | 'once-per-bar' | 'once-per-bar-close';

export interface ChartDrawingAnchor {
  logicalIndex: number;
  price: number;
  time?: number;
}

/**
 * A drawing mid-placement: the anchors already clicked plus the one tracking the
 * pointer. It is not a `ChartDrawing` yet — the painter synthesises one to preview it.
 */
export interface PendingDrawing {
  tool: DrawingToolId;
  paneIndex: number;
  indicatorId?: string;
  anchors: ChartDrawingAnchor[];
  preview: ChartDrawingAnchor;
}

export interface DrawingPatternBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface DrawingFibLevel {
  value: number;
  enabled: boolean;
  color: string;
}

export interface ChartDrawing {
  id: string;
  kind: DrawingToolId;
  paneIndex: number;
  // Instrument the drawing belongs to, exactly as stored in `ChartPaneState.symbol`.
  // Drawings are per-symbol like TradingView's: switching a pane to another symbol hides
  // them rather than re-anchoring them onto unrelated candles. `syncGlobally` opts a single
  // drawing back into showing on every symbol. Empty string = pre-scoping record awaiting
  // the `procharting.migrations.drawingSymbolScope` migration.
  symbol: string;
  // Sub-pane the drawing lives on: undefined = price pane, otherwise the id of an
  // oscillator indicator whose separate pane hosts the drawing. Anchor `price` is
  // then expressed in that indicator's value scale (e.g. 0-100 for RSI), which is
  // timeframe-independent — exactly how TradingView anchors pane drawings.
  indicatorId?: string;
  // Set with `indicatorId`: the layouts whose indicator it names (`lib/indicator-drawing-scope.ts`).
  indicatorScope?: string;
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
  // Channel tools only, mirroring TradingView's `linetoolparallelchannel` properties:
  // showMidline defaults true on a new parallel channel (TradingView's level at 0.5, dashed),
  // fillBackground defaults true, and backgroundTransparency is TV's 0-100 scale.
  showMidline: boolean;
  fillBackground: boolean;
  backgroundTransparency: number;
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

export interface DrawingTextEditorState {
  drawingId: string;
  paneIndex: number;
  indicatorId?: string;
  cellRow?: number;
  cellCol?: number;
}

/** The pending image/post/idea drawing an open content-tool dialog is collecting a payload for. */
export interface ContentToolDialogState {
  kind: 'image' | 'post' | 'idea';
  paneIndex: number;
  indicatorId?: string;
  anchor: ChartDrawingAnchor;
  x: number;
  y: number;
}

export interface DrawingStatsState {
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
