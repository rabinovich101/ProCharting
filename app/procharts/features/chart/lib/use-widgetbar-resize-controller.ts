'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import {
  resizeWatchlistColumns,
  type WatchlistColumnKey,
} from '@/features/chart/lib/watchlist-columns';
import {
  DEFAULT_WATCHLIST_SPLIT,
  DEFAULT_WIDGETBAR_WIDTH,
  clampWatchlistSplit,
  clampWidgetbarWidth,
  persistWorkspaceUiState,
  readWorkspaceUiState,
} from '@/features/chart/lib/workspace-ui-state';
import type { WatchlistColumnWidths } from '@/features/chart/types/watchlist';

export type WatchlistResizableColumn = 'symbol' | WatchlistColumnKey;

interface WatchlistColumnResizeOptions {
  /** The column left of the grabbed divider — the one whose width the drag sets. */
  column: WatchlistResizableColumn;
  /** Numeric column that absorbs the delta while every following right edge stays fixed. */
  counterweightColumn: WatchlistColumnKey;
  /** Optional live-content floor; Symbol uses it to avoid crossing the first value. */
  counterweightMinWidth?: number;
  widths: WatchlistColumnWidths;
  onResize: (widths: WatchlistColumnWidths, phase: 'move' | 'end') => void;
}

export const useWidgetbarResizeController = () => {
  // Fraction of the widget page height occupied by the watchlist (rest is details),
  // mirroring TV's draggable widget handle between the two stacked widgets.
  const [watchlistSplit, setWatchlistSplit] = useState(DEFAULT_WATCHLIST_SPLIT);
  const [widgetbarWidth, setWidgetbarWidth] = useState(DEFAULT_WIDGETBAR_WIDTH);
  // Which watchlist divider is mid-drag, so its guide stays lit once the pointer
  // leaves the header row (pointer capture keeps the events coming, not the hover).
  const [watchlistResizingColumn, setWatchlistResizingColumn] = useState<WatchlistResizableColumn | null>(null);
  const widgetbarPagesRef = useRef<HTMLDivElement | null>(null);

  // Both sizes are browser-local workspace chrome, stored alongside the open page in
  // `procharting:workspace-ui:v1`. Hydrating after mount (rather than from a lazy
  // useState initializer) keeps the server and first client render identical.
  useEffect(() => {
    const stored = readWorkspaceUiState();
    if (stored === null) return;

    setWatchlistSplit(stored.watchlistSplit);
    setWidgetbarWidth(stored.widgetbarWidth);
  }, []);

  // Drag the panel's left gutter to resize its width (TV widget bar resizer).
  const handleWidgetbarResizeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pagesEl = widgetbarPagesRef.current;
    if (!pagesEl) return;
    event.preventDefault();
    const rightEdge = pagesEl.getBoundingClientRect().right;
    const nextWidth = (moveEvent: PointerEvent) => clampWidgetbarWidth(rightEdge - moveEvent.clientX);
    const onMove = (moveEvent: PointerEvent) => {
      setWidgetbarWidth(nextWidth(moveEvent));
    };
    // Committed on release only, like the column-width drag: a write per pointermove
    // would hit localStorage dozens of times a second for one gesture.
    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      persistWorkspaceUiState({ widgetbarWidth: nextWidth(upEvent) });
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
    const nextSplit = (moveEvent: PointerEvent) =>
      clampWatchlistSplit((moveEvent.clientY - bounds.top) / Math.max(bounds.height, 1));
    const onMove = (moveEvent: PointerEvent) => {
      setWatchlistSplit(nextSplit(moveEvent));
    };
    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      persistWorkspaceUiState({ watchlistSplit: nextSplit(upEvent) });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /**
   * Drag a divider in the watchlist column header (DESIGN.md § Column resizer).
   * Numeric dividers resize their left column while the last visible column
   * absorbs the delta. The Symbol divider uses the first visible numeric column
   * and its live content width as a floor, closing the usable gap without moving
   * or overlapping the columns to its right.
   */
  const beginWatchlistColumnResize = (
    event: ReactPointerEvent<HTMLElement>,
    {
      column,
      counterweightColumn,
      counterweightMinWidth,
      widths,
      onResize,
    }: WatchlistColumnResizeOptions
  ) => {
    if (column === counterweightColumn) return;
    event.preventDefault();
    const startX = event.clientX;
    const start = { ...widths };
    setWatchlistResizingColumn(column);

    const nextWidths = (moveEvent: PointerEvent) =>
      resizeWatchlistColumns(
        start,
        column,
        counterweightColumn,
        moveEvent.clientX - startX,
        counterweightMinWidth
      );

    const onMove = (moveEvent: PointerEvent) => onResize(nextWidths(moveEvent), 'move');
    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setWatchlistResizingColumn(null);
      onResize(nextWidths(upEvent), 'end');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return {
    watchlistSplit,
    watchlistResizingColumn,
    widgetbarWidth,
    widgetbarPagesRef,
    beginWatchlistColumnResize,
    handleWidgetbarResizeDrag,
    handleWatchlistSplitDrag,
  };
};
