import type { WatchlistColumnSettings, WatchlistColumnWidths } from '@/features/chart/types/watchlist';

/**
 * Watchlist column geometry — the shared half of the header's drag-to-resize
 * (DESIGN.md § Column resizer). `ChartWorkspace` persists the widths, the resize
 * controller mutates them, and `WatchlistPage` turns them into a grid template, so
 * the ordering and the clamp have to live in one place or the three disagree.
 */

// Order matters: it is the left-to-right order of the header, which is what decides
// which column a divider belongs to and which one is the elastic last.
export const WATCHLIST_COLUMN_ORDER = ['last', 'change', 'changePercent', 'volume'] as const;

export type WatchlistColumnKey = (typeof WATCHLIST_COLUMN_ORDER)[number];

export const DEFAULT_WATCHLIST_COLUMN_WIDTHS: WatchlistColumnWidths = {
  last: 73,
  change: 68,
  changePercent: 60,
  // Volume is the opt-in 4th column, kept narrower so enabling it doesn't crowd the rest.
  volume: 58,
};

export const MIN_WATCHLIST_COLUMN_WIDTH = 34;
export const MAX_WATCHLIST_COLUMN_WIDTH = 200;

export const clampWatchlistColumnWidth = (width: number) =>
  Math.round(Math.min(MAX_WATCHLIST_COLUMN_WIDTH, Math.max(MIN_WATCHLIST_COLUMN_WIDTH, width)));

/**
 * Apply a divider drag. TV's model, measured off the reference recording: the divider
 * sets the width of the column to its *left*, and the last visible column absorbs the
 * delta — so the columns in between never move relative to each other and the table's
 * right edge never shifts. `'symbol'` is the elastic Symbol track: it has no stored
 * width, so its divider only pays the elastic column and the grid hands Symbol whatever
 * that frees up.
 */
export const resizeWatchlistColumns = (
  widths: WatchlistColumnWidths,
  column: WatchlistColumnKey | 'symbol',
  elasticColumn: WatchlistColumnKey,
  delta: number
): WatchlistColumnWidths => {
  if (column === elasticColumn) return widths;
  const elastic = clampWatchlistColumnWidth(widths[elasticColumn] - delta);
  // Re-derive the delta from the clamped elastic width so the grabbed column stops
  // moving the moment the elastic one hits its floor — otherwise the pointer runs away
  // from the divider and the table's right edge drifts.
  const applied = widths[elasticColumn] - elastic;
  if (column === 'symbol') return { ...widths, [elasticColumn]: elastic };
  const grabbed = clampWatchlistColumnWidth(widths[column] + applied);
  return { ...widths, [column]: grabbed, [elasticColumn]: widths[elasticColumn] - (grabbed - widths[column]) };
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
