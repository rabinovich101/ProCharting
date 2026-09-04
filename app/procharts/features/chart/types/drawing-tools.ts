/**
 * The drawing-tool identifiers and menu-entry shapes shared by `ChartWorkspace` and the
 * tool catalog in `features/chart/data/drawing-tool-catalog`.
 *
 * These lived at module scope inside `chart-workspace.tsx`; the catalog cannot name them
 * from there without an import cycle back into the component.
 */
import type { CursorToolId } from '@/features/chart/state/chart-workspace-store';

export type DrawingToolId =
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
export type IconDrawingToolId = 'emoji';
export type IconToolTab = 'emojis' | 'stickers' | 'icons';
/** Which drawing-rail flyout is open, if any. */
export type DrawingMenuId =
  | 'cursor'
  | 'line-tools'
  | 'fib-tools'
  | 'pattern-tools'
  | 'forecast-tools'
  | 'shape-tools'
  | 'text-tools'
  | 'icon-tools'
  | 'magnet';
export interface DrawingMenuToolEntry {
  type: 'tool';
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  tool?: DrawingToolId;
  disabled?: boolean;
}

export interface DrawingMenuSectionEntry {
  type: 'section';
  label: string;
}

export type DrawingMenuEntry = DrawingMenuToolEntry | DrawingMenuSectionEntry;
export type CursorMenuEntry = { type: 'cursor'; id: CursorToolId } | { type: 'divider' };
