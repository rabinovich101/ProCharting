import type { WatchlistColumnSettings, WatchlistColumnWidths } from '@/features/chart/types/watchlist';

/**
 * Watchlist column geometry — the shared half of the header's drag-to-resize
 * (DESIGN.md § Column resizer). `ChartWorkspace` persists the widths, the resize
 * controller mutates them, and `WatchlistPage` turns them into a grid template, so
 * the ordering and the clamp have to live in one place or the three disagree.
 */

// Order matters: it is the left-to-right order of the header, which is what decides
// which column a divider belongs to and which one is the elastic last.
export const WATCHLIST_COLUMN_ORDER = [
  'last',
  'change',
  'changePercent',
  // The extended-hours pair sits beside the regular pair it mirrors, so a reader
  // compares down a column rather than across the row (DESIGN.md § Market session →
  // `watchlist-extended-columns`). Volume stays last.
  'extended',
  'extendedChangePercent',
  'volume',
] as const;

export type WatchlistColumnKey = (typeof WATCHLIST_COLUMN_ORDER)[number];

export const DEFAULT_WATCHLIST_COLUMN_WIDTHS: WatchlistColumnWidths = {
  last: 73,
  change: 68,
  changePercent: 60,
  // The extended pair carries the same value shapes as the columns it mirrors, so it
  // takes the same widths.
  extended: 73,
  extendedChangePercent: 60,
  // Volume is the opt-in trailing column, kept narrower so enabling it doesn't crowd the rest.
  volume: 58,
};

export const MIN_WATCHLIST_COLUMN_WIDTH = 34;
export const MAX_WATCHLIST_COLUMN_WIDTH = 200;

export const clampWatchlistColumnWidth = (width: number) =>
  Math.round(Math.min(MAX_WATCHLIST_COLUMN_WIDTH, Math.max(MIN_WATCHLIST_COLUMN_WIDTH, width)));

/**
 * Apply a divider drag. Numeric dividers set the width of their left column and
 * the last visible column absorbs the delta, keeping every intervening column and
 * the table's right edge fixed. The Symbol divider instead uses the first visible
 * numeric column as its counterweight, so it can close the gap before that value
 * without moving later columns.
 */
export const resizeWatchlistColumns = (
  widths: WatchlistColumnWidths,
  column: WatchlistColumnKey | 'symbol',
  counterweightColumn: WatchlistColumnKey,
  delta: number,
  counterweightMinWidth = MIN_WATCHLIST_COLUMN_WIDTH
): WatchlistColumnWidths => {
  if (column === counterweightColumn) return widths;
  // A live content floor may be wider than the persisted width (for example after
  // a quote gains a digit). Never jump the column wider at pointer-down; just stop
  // this drag from shrinking it further.
  const counterweightFloor = Math.min(
    widths[counterweightColumn],
    clampWatchlistColumnWidth(counterweightMinWidth)
  );
  const counterweight = Math.round(
    Math.min(
      MAX_WATCHLIST_COLUMN_WIDTH,
      Math.max(counterweightFloor, widths[counterweightColumn] - delta)
    )
  );

  // Re-derive the delta from the clamped counterweight so the grabbed column stops
  // moving the moment it hits its floor — otherwise the pointer runs away from
  // the divider and the table's right edge drifts.
  const applied = widths[counterweightColumn] - counterweight;
  if (column === 'symbol') return { ...widths, [counterweightColumn]: counterweight };

  const grabbed = clampWatchlistColumnWidth(widths[column] + applied);
  return {
    ...widths,
    [column]: grabbed,
    [counterweightColumn]: widths[counterweightColumn] - (grabbed - widths[column]),
  };
};

/** The enabled columns, left to right — the header, the rows and the resizer all walk this. */
export const visibleWatchlistColumns = (columns: WatchlistColumnSettings): WatchlistColumnKey[] =>
  WATCHLIST_COLUMN_ORDER.filter((key) => columns[key]);

/**
 * `12px` session-glyph gutter, the elastic Symbol track, then one px track per enabled
 * numeric column. Symbol stays `1fr` so widening the panel keeps feeding the name.
 */
export const watchlistGridTemplate = (columns: WatchlistColumnSettings, widths: WatchlistColumnWidths) =>
  ['12px', 'minmax(36px, 1fr)', ...visibleWatchlistColumns(columns).map((key) => `${widths[key]}px`)].join(' ');
