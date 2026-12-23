import { DRAWING_TOOL_LABELS } from '@/features/chart/data/drawing-tool-catalog';
import { DRAWING_TIMEFRAME_VALUES } from '@/features/chart/data/timeframe-options';
import { colorToInputValue } from '@/features/chart/lib/color';
import { clamp } from '@/features/chart/lib/math';
import { isDailyPlusTimeframe } from '@/features/chart/lib/timeframes';
import type { DrawingToolId, IconDrawingToolId } from '@/features/chart/types/drawing-tools';
import type {
  ChartDrawing,
  DrawingAlertCondition,
  DrawingAlertFrequency,
  DrawingArrowEnd,
  DrawingExtendMode,
  DrawingFibLevel,
  DrawingLineStyle,
  DrawingMagnetMode,
  DrawingStatsPosition,
  DrawingStatsState,
  DrawingTextAlignment,
  DrawingTextVerticalAlignment,
  DrawingVisibilityMode,
} from '@/features/chart/types/drawings';
import type { DrawingDragMode, DrawingHitTarget } from '@/features/chart/types/rendering';

/**
 * What each drawing tool *is*: its default style, how many anchors it takes, which
 * family it belongs to, and when it renders. Every one of these is a pure function of
 * a `DrawingToolId` or a `ChartDrawing`, so they live outside the workspace component
 * that used to hold them — the painter, the hit tests and the settings panels all read
 * the same answers from here.
 */
export interface DrawingStylePreset {
  color: string;
  opacity: number;
  lineWidth: number;
  lineStyle: DrawingLineStyle;
  extend: DrawingExtendMode;
  leftEnd: DrawingArrowEnd;
  rightEnd: DrawingArrowEnd;
}
export const DRAWING_DEFAULT_COLOR = '#2962ff';
// TradingView's Measure tool tints the measured body by direction: blue up, red down.
export const MEASURE_UP_COLOR = '#2962ff';
export const MEASURE_DOWN_COLOR = '#f7525f';
export const DRAWING_DEFAULT_LINE_STYLE: DrawingLineStyle = 'solid';
export const DRAWING_DEFAULT_TEXT_COLOR = '#ffffff';
// TradingView's `linetoolparallelchannel.transparency` default. Its fill is also a tint of
// the line colour rather than the raw colour, so the channel painter mixes toward white by
// DRAWING_CHANNEL_FILL_TINT before applying this.
export const DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY = 50;
export const DRAWING_CHANNEL_FILL_TINT = 0.55;
// TradingView's dashed line style as measured in its recordings: an 11px period, dash and gap
// close to even. The parallel channel's midline and the regression trend's base line use it.
export const DRAWING_TV_DASH_PATTERN = [6, 5];
// TradingView's regression trend: bands at +-2 standard deviations of the residuals, and a
// `transparency` of 70 on both band fills (30% opacity).
export const REGRESSION_TREND_DEVIATION = 2;
export const REGRESSION_TREND_BACKGROUND_TRANSPARENCY = 70;
const DRAWING_DEFAULT_OPACITY = 1;
export const DRAWING_HANDLE_RADIUS = 5;
export const DRAWING_HIT_TOLERANCE = 8;
export const DRAWING_FLOATING_TOOLBAR_HEIGHT = 38;
export const DRAWING_FLOATING_TOOLBAR_MARGIN = 8;
export const FREEHAND_DRAWING_MAX_ANCHORS = 180;
const VARIABLE_SHAPE_DRAWING_MAX_ANCHORS = 12;
export const FREEHAND_DRAWING_MIN_SAMPLE_DISTANCE = 4;
export const DEFAULT_DRAWING_STYLE_PRESET: DrawingStylePreset = {
  color: DRAWING_DEFAULT_COLOR,
  opacity: DRAWING_DEFAULT_OPACITY,
  lineWidth: 2,
  lineStyle: DRAWING_DEFAULT_LINE_STYLE,
  extend: 'none',
  leftEnd: 'none',
  rightEnd: 'none',
};
export const FIB_DEFAULT_TREND_COLOR = '#787b86';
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
export const formatFibLevelValue = (value: number) => {
  const text = value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return text === '' || text === '-' ? '0' : text;
};
export const getFibLevelColor = (value: number) => FIB_LEVEL_VALUE_COLORS[formatFibLevelValue(value)] ?? '#787b86';
const createFibLevels = (
  values: number[],
  isEnabled: (value: number) => boolean = () => true
): DrawingFibLevel[] => values.map((value) => ({ value, enabled: isEnabled(value), color: getFibLevelColor(value) }));
const FIB_RATIO_LEVEL_VALUES = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236];
export const createDefaultFibLevels = (kind: DrawingToolId): DrawingFibLevel[] => {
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
export const isDrawingToolId = (value: unknown): value is DrawingToolId =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(DRAWING_TOOL_LABELS, value);
export const isDrawingMagnetMode = (value: unknown): value is DrawingMagnetMode =>
  value === 'off' || value === 'weak' || value === 'strong';
export const isFibDrawingTool = (kind: DrawingToolId) =>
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
export const isPatternDrawingTool = (kind: DrawingToolId) => PATTERN_DRAWING_ANCHOR_COUNTS[kind] !== undefined;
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
export const isForecastDrawingTool = (kind: DrawingToolId) => FORECAST_DRAWING_ANCHOR_COUNTS[kind] !== undefined;
export const isPositionDrawingTool = (kind: DrawingToolId) => kind === 'long-position' || kind === 'short-position';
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
export const isShapeDrawingTool = (kind: DrawingToolId) => SHAPE_DRAWING_TOOL_IDS.has(kind);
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
export const isIconDrawingTool = (kind: DrawingToolId): kind is IconDrawingToolId => ICON_DRAWING_TOOL_IDS.has(kind);
export const isTextMenuDrawingTool = (kind: DrawingToolId) => TEXT_DRAWING_TOOL_IDS.has(kind);
export const isTextDrawingTool = (kind: DrawingToolId) => isTextMenuDrawingTool(kind) || isIconDrawingTool(kind);
// Content tools collect their payload (file, link, title) in a dialog before the drawing is created.
export const isContentDrawingTool = (kind: DrawingToolId): kind is 'image' | 'post' | 'idea' =>
  kind === 'image' || kind === 'post' || kind === 'idea';
// Tools whose double-click opens the inline text editor.
export const hasInlineTextEditor = (kind: DrawingToolId) =>
  kind === 'text' ||
  kind === 'note' ||
  kind === 'pin' ||
  kind === 'table' ||
  kind === 'callout' ||
  kind === 'comment' ||
  kind === 'signpost' ||
  kind === 'idea';
export const CONTENT_IMAGE_MAX_DIMENSION = 1024;
export const CONTENT_IMAGE_MAX_PLACED_WIDTH = 240;
export const CONTENT_IMAGE_MAX_DATA_URL_LENGTH = 2_400_000;

// All panes share a frame. Drop a bitmap only after every surface has painted.
export function createDrawingImageCache(dirty: { current: boolean }) {
  const images = new Map<string, HTMLImageElement>();
  const painted = new Set<string>();

  function get(src: string): HTMLImageElement | null {
    painted.add(src);
    let image = images.get(src);
    if (!image) {
      image = document.createElement('img');
      image.onload = () => {
        dirty.current = true;
      };
      image.src = src;
      images.set(src, image);
    }
    return image.complete && image.naturalWidth > 0 ? image : null;
  }

  function finishFrame() {
    for (const [src, image] of images) {
      if (painted.has(src)) continue;
      image.onload = null;
      images.delete(src);
    }
    painted.clear();
  }

  return { get, finishFrame };
}

// These tools drop straight into inline text editing once placed (TradingView behavior).
export const isInlineEditTextDrawingTool = (kind: DrawingToolId) =>
  kind === 'text' || kind === 'callout' || kind === 'comment' || kind === 'signpost' || kind === 'pin';
// Single-click tools that store a second, independently draggable label anchor.
export const isAutoLabelTextDrawingTool = (kind: DrawingToolId) => kind === 'note' || kind === 'price-label';
export const createDefaultTableCells = (rows: number, cols: number): string[][] =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
export const resizeTableCells = (cells: string[][] | undefined, rows: number, cols: number): string[][] =>
  Array.from({ length: rows }, (_, rowIndex) =>
    Array.from({ length: cols }, (_, colIndex) => cells?.[rowIndex]?.[colIndex] ?? '')
  );
export const isFreehandDrawingTool = (kind: DrawingToolId) => kind === 'brush' || kind === 'highlighter';
export const isVariableAnchorShapeDrawingTool = (kind: DrawingToolId) => kind === 'path' || kind === 'polyline';
// Curve tools complete after two clicks; their bend handles are appended automatically and dragged afterwards.
export const isAutoControlCurveDrawingTool = (kind: DrawingToolId) => kind === 'curve' || kind === 'double-curve';
export const isMeasureDrawingTool = (kind: DrawingToolId) => kind === 'measure';
// Tools that read candle OHLCV data and therefore only make sense on the price
// pane — TradingView likewise restricts them to the main series pane.
export const PRICE_PANE_ONLY_DRAWING_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'bars-pattern',
  'ghost-feed',
  'anchored-vwap',
  'fixed-volume-profile',
  'anchored-volume-profile',
  'regression-trend',
] as DrawingToolId[]);
export const isClassicLineDrawingTool = (kind: DrawingToolId) =>
  !isFibDrawingTool(kind) &&
  !isPatternDrawingTool(kind) &&
  !isForecastDrawingTool(kind) &&
  !isMeasureDrawingTool(kind) &&
  !isShapeDrawingTool(kind) &&
  !isTextDrawingTool(kind);
export const getMaxDrawingAnchorCount = (kind: DrawingToolId) =>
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
export const PATTERN_POINT_LABELS: Partial<Record<DrawingToolId, Array<string | null>>> = {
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
export const isOneAnchorDrawingTool = (kind: DrawingToolId) =>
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
export const isTwoAnchorDrawingTool = (kind: DrawingToolId) =>
  kind === 'trend-line' ||
  kind === 'ray' ||
  kind === 'info-line' ||
  kind === 'extended-line' ||
  kind === 'trend-angle' ||
  kind === 'measure';
export const isChannelDrawingTool = (kind: DrawingToolId) =>
  kind === 'parallel-channel' ||
  kind === 'regression-trend' ||
  kind === 'flat-top-bottom' ||
  kind === 'disjoint-channel';
export const isMultiAnchorDrawingTool = (kind: DrawingToolId) => !isOneAnchorDrawingTool(kind);
export const isHorizontalDrawingTool = (kind: DrawingToolId) => kind === 'horizontal-line' || kind === 'horizontal-ray';
export const isVerticalDrawingTool = (kind: DrawingToolId) => kind === 'vertical-line';
export const getRequiredDrawingAnchorCount = (kind: DrawingToolId) =>
  SHAPE_DRAWING_ANCHOR_COUNTS[kind] ??
  TEXT_DRAWING_ANCHOR_COUNTS[kind] ??
  (isFreehandDrawingTool(kind) || isVariableAnchorShapeDrawingTool(kind)
    ? 2
    : PATTERN_DRAWING_ANCHOR_COUNTS[kind] ??
      FORECAST_DRAWING_ANCHOR_COUNTS[kind] ??
      (kind === 'disjoint-channel'
        ? 4
        : kind === 'regression-trend'
          ? 2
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
export const getDefaultDrawingColor = (kind: DrawingToolId) =>
  isMeasureDrawingTool(kind)
    ? '#2962ff'
    : isFibDrawingTool(kind)
    ? kind === 'fib-spiral'
      ? DRAWING_DEFAULT_COLOR
      : FIB_DEFAULT_TREND_COLOR
    : SHAPE_TOOL_DEFAULT_COLORS[kind] ?? TEXT_TOOL_DEFAULT_COLORS[kind] ?? DRAWING_DEFAULT_COLOR;
export const getDefaultDrawingOpacity = (kind: DrawingToolId) =>
  kind === 'highlighter' ? 0.3 : kind === 'callout' ? 0.75 : DRAWING_DEFAULT_OPACITY;
export const getDefaultDrawingLineWidth = (kind: DrawingToolId) =>
  kind === 'highlighter' ? 20 : kind === 'brush' ? 3 : 2;
/**
 * Which drawings own an editable thickness, and what range it spans.
 *
 * Freehand strokes go up to 24px (the highlighter alone defaults to 20px); every other
 * tool tops out at 6px like TradingView's line-width picker. Text, icon and content
 * drawings paint their chrome at fixed weights, and bars-pattern, ghost feed and the two
 * volume profiles paint candles or histogram rows rather than a stroked path — none of
 * their painters read `lineWidth`, so a thickness control on them would be dead.
 */
const FIXED_LINE_WIDTH_DRAWING_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'bars-pattern',
  'ghost-feed',
  'fixed-volume-profile',
  'anchored-volume-profile',
]);
export const supportsDrawingLineWidth = (kind: DrawingToolId) =>
  !isTextDrawingTool(kind) && !FIXED_LINE_WIDTH_DRAWING_TOOLS.has(kind);
export const getMaxDrawingLineWidth = (kind: DrawingToolId) => (isFreehandDrawingTool(kind) ? 24 : 6);
const CLASSIC_DRAWING_LINE_WIDTH_OPTIONS = [1, 2, 3, 4, 5, 6];
const FREEHAND_DRAWING_LINE_WIDTH_OPTIONS = [2, 4, 8, 12, 16, 24];
/**
 * The presets a width picker offers. The drawing's own width is folded in by the caller so
 * a restored off-preset value (a 3px brush, a 20px highlighter) still selects something.
 */
export const getDrawingLineWidthOptions = (kind: DrawingToolId): readonly number[] =>
  isFreehandDrawingTool(kind) ? FREEHAND_DRAWING_LINE_WIDTH_OPTIONS : CLASSIC_DRAWING_LINE_WIDTH_OPTIONS;
export const getDefaultDrawingLeftEnd = (_kind: DrawingToolId): DrawingArrowEnd => 'none';
export const getDefaultDrawingRightEnd = (kind: DrawingToolId): DrawingArrowEnd =>
  kind === 'arrow' || kind === 'path' ? 'arrow' : 'none';
// Before this date every path was painted with an arrow at its last point whatever its stored
// `rightEnd`, which was always 'none'. Set to 00:00 UTC of the day after the change merged.
export const PATH_LINE_ENDS_SINCE = Date.UTC(2026, 11, 10);
/**
 * The right end a saved drawing loads with. A path last saved before its ends became settings
 * keeps the arrow it was always painted with; a 'none' saved after that date was chosen.
 */
export const migratePathRightEnd = (
  kind: DrawingToolId,
  rightEnd: DrawingArrowEnd,
  updatedAt: number | undefined
): DrawingArrowEnd =>
  kind === 'path' && rightEnd === 'none' && !(Number.isFinite(updatedAt) && updatedAt! >= PATH_LINE_ENDS_SINCE)
    ? 'arrow'
    : rightEnd;
const DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX = ['start', 'end', 'third', 'fourth', 'fifth', 'sixth', 'seventh'] as const;
export const getDrawingHitTargetForAnchorIndex = (index: number): DrawingHitTarget | null =>
  DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX[index] ?? null;
export const getDrawingAnchorIndexForHitTarget = (target: DrawingDragMode) => {
  const index = DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX.indexOf(
    target as (typeof DRAWING_HIT_TARGETS_BY_ANCHOR_INDEX)[number]
  );
  return index >= 0 ? index : null;
};
export const isDrawingLineStyle = (value: unknown): value is DrawingLineStyle =>
  value === 'solid' || value === 'dashed' || value === 'dotted';
export const isDrawingExtendMode = (value: unknown): value is DrawingExtendMode =>
  value === 'none' || value === 'left' || value === 'right' || value === 'both';
export const isDrawingVisibilityMode = (value: unknown): value is DrawingVisibilityMode =>
  value === 'all' || value === 'intraday' || value === 'daily-plus';
export const isDrawingArrowEnd = (value: unknown): value is DrawingArrowEnd => value === 'none' || value === 'arrow';
export const isDrawingTextAlignment = (value: unknown): value is DrawingTextAlignment =>
  value === 'left' || value === 'center' || value === 'right';
export const isDrawingTextVerticalAlignment = (value: unknown): value is DrawingTextVerticalAlignment =>
  value === 'top' || value === 'middle' || value === 'bottom';
export const isDrawingStatsPosition = (value: unknown): value is DrawingStatsPosition =>
  value === 'above' || value === 'below' || value === 'right' || value === 'center';
export const isDrawingAlertCondition = (value: unknown): value is DrawingAlertCondition =>
  value === 'crossing' ||
  value === 'crossing-up' ||
  value === 'crossing-down' ||
  value === 'greater-than' ||
  value === 'less-than';
export const isDrawingAlertFrequency = (value: unknown): value is DrawingAlertFrequency =>
  value === 'only-once' || value === 'once-per-bar' || value === 'once-per-bar-close';
// Pre-scoping records carry an empty symbol until the one-shot migration stamps them; keep
// them visible in the meantime so nothing silently disappears before it runs.
export const shouldRenderDrawingForSymbol = (drawing: ChartDrawing, symbol: string) =>
  drawing.syncGlobally || drawing.symbol === '' || drawing.symbol === symbol;
export const shouldRenderDrawingForTimeframe = (drawing: ChartDrawing, timeframe: string) => {
  if (!drawing.visible) return false;
  if (drawing.timeframeVisibility[timeframe] === false) return false;
  if (drawing.visibility === 'all') return true;

  const dailyPlus = isDailyPlusTimeframe(timeframe);
  return drawing.visibility === 'daily-plus' ? dailyPlus : !dailyPlus;
};
export const POSITION_RISK_AMOUNT = 250;
export const POSITION_PRICE_TICK = 0.01;
export const formatPositionQty = (qty: number) => {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  return qty >= 10 ? Math.round(qty).toLocaleString() : Number(qty.toPrecision(4)).toString();
};
export const createDefaultDrawingStats = (): DrawingStatsState => ({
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
/**
 * A new drawing's stats. TradingView's info line ships with every stat on, always shown and
 * centred on the segment; its trend angle shows the angle alone. Shared by drawing creation and
 * the placement preview so the label a user sees while placing is the one the drawing keeps.
 */
export const createDefaultDrawingStatsForKind = (kind: DrawingToolId): DrawingStatsState =>
  kind === 'info-line'
    ? {
        priceRange: true,
        percentChange: true,
        change: true,
        barsRange: true,
        dateTimeRange: true,
        distance: true,
        angle: true,
        alwaysShow: true,
        position: 'center',
      }
    : kind === 'trend-angle'
      ? { ...createDefaultDrawingStats(), angle: true, alwaysShow: true }
      : createDefaultDrawingStats();
// TradingView's parallel channel draws its 0.5 level (a dashed midline) by default.
export const getDefaultDrawingShowMidline = (kind: DrawingToolId) => kind === 'parallel-channel';
export const getDefaultDrawingBackgroundTransparency = (kind: DrawingToolId) =>
  kind === 'regression-trend' ? REGRESSION_TREND_BACKGROUND_TRANSPARENCY : DRAWING_DEFAULT_BACKGROUND_TRANSPARENCY;
export const createDefaultDrawingTimeframeVisibility = () =>
  DRAWING_TIMEFRAME_VALUES.reduce<Record<string, boolean>>((visibilityByTimeframe, timeframe) => {
    visibilityByTimeframe[timeframe] = true;
    return visibilityByTimeframe;
  }, {});
// TradingView fills a channel with a lightened tint of the line colour, not the raw colour
// (its default line rgb(119,52,153) pairs with fill rgb(180,167,214)), then applies
// `transparency`. Deriving the tint keeps that weight for any line colour the user picks.
export const getChannelFillColor = (drawing: ChartDrawing) => {
  const input = colorToInputValue(drawing.color);
  const tint = (channel: number) => Math.round(channel + (255 - channel) * DRAWING_CHANNEL_FILL_TINT);
  const red = tint(parseInt(input.slice(1, 3), 16));
  const green = tint(parseInt(input.slice(3, 5), 16));
  const blue = tint(parseInt(input.slice(5, 7), 16));
  const alpha = clamp(1 - drawing.backgroundTransparency / 100, 0, 1) * drawing.opacity;

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};
