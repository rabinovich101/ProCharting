/**
 * The static drawing-tool catalog: cursor tools, the six drawing-tool menus, the icon-tool
 * tabs and the shortcut table derived from them.
 *
 * Pure data plus inline SVG glyphs — no component state is read here. It was module scope
 * inside `chart-workspace.tsx`; it moved out so the tool-menu components can render an entry
 * without reaching back into the component module.
 */
import type { ReactNode } from 'react';
import type { CursorToolId } from '@/features/chart/state/chart-workspace-store';
import type {
  CursorMenuEntry,
  DrawingMenuEntry,
  DrawingToolId,
  IconDrawingToolId,
  IconToolTab,
} from '@/features/chart/types/drawing-tools';

export const DEFAULT_EMOJI_DRAWING_VALUE = '😀';
export const CURSOR_TOOL_LABELS: Record<CursorToolId, string> = {
  cross: 'Cross',
  dot: 'Dot',
  arrow: 'Arrow',
  demonstration: 'Demonstration',
  magic: 'Magic',
  eraser: 'Eraser',
};
export const DRAWING_TOOL_LABELS: Record<DrawingToolId, string> = {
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
export const CURSOR_MENU_ENTRIES: CursorMenuEntry[] = [
  { type: 'cursor', id: 'cross' },
  { type: 'cursor', id: 'dot' },
  { type: 'cursor', id: 'arrow' },
  { type: 'cursor', id: 'demonstration' },
  { type: 'cursor', id: 'magic' },
  { type: 'divider' },
  { type: 'cursor', id: 'eraser' },
];
export const CURSOR_TOOL_ICONS: Record<CursorToolId, ReactNode> = {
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
export const CURSOR_FAVORITE_OUTLINE_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" fill="none">
    <path
      stroke="currentColor"
      d="M9 2.13l1.903 3.855.116.236.26.038 4.255.618-3.079 3.001-.188.184.044.259.727 4.237-3.805-2L9 12.434l-.233.122-3.805 2.001.727-4.237.044-.26-.188-.183-3.079-3.001 4.255-.618.26-.038.116-.236L9 2.13z"
    />
  </svg>
);
export const CURSOR_FAVORITE_FILLED_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" fill="none">
    <path fill="currentColor" d="M9 1l2.35 4.76 5.26.77-3.8 3.7.9 5.24L9 13l-4.7 2.47.9-5.23-3.8-3.71 5.25-.77L9 1z" />
  </svg>
);
export const LINE_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const FIB_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const FIB_TOOL_ICONS: Record<string, ReactNode> = {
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
export const PATTERN_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const PATTERN_TOOL_ICONS: Record<string, ReactNode> = {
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
export const FORECAST_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const FORECAST_TOOL_ICONS: Record<string, ReactNode> = {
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
export const SHAPE_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const SHAPE_TOOL_ICONS: Record<string, ReactNode> = {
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
export const TEXT_TOOL_MENU_ENTRIES: DrawingMenuEntry[] = [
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
export const TEXT_TOOL_ICONS: Record<string, ReactNode> = {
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
export const ICON_TOOL_TABS: Array<{ value: IconToolTab; label: string }> = [
  { value: 'emojis', label: 'Emojis' },
  { value: 'stickers', label: 'Stickers' },
  { value: 'icons', label: 'Icons' },
];
export const ICON_TOOL_ICONS: Record<IconDrawingToolId, ReactNode> = {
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
export const DRAWING_TOOL_SHORTCUTS = ALL_DRAWING_MENU_ENTRIES.reduce<Record<string, DrawingToolId>>((shortcuts, entry) => {
  if (entry.type === 'tool' && !entry.disabled && entry.shortcut && entry.tool) {
    shortcuts[entry.shortcut.toLowerCase()] = entry.tool;
  }

  return shortcuts;
}, {});
