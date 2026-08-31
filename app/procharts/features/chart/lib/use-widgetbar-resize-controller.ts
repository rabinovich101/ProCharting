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
  /** The last visible column: it has no divider of its own and absorbs the delta. */
  elasticColumn: WatchlistColumnKey;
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
   * Drag a divider in the watchlist's column header (DESIGN.md § Column resizer).
   * TV's model, measured off the reference recording: the divider sets the width of
   * the column to its *left*, and the last visible column absorbs the delta, so the
   * columns in between never move relative to each other and the table's right edge
   * never shifts. The Symbol track is elastic, so its divider only pays the elastic
   * column — the grid gives Symbol whatever that frees up.
   */
  const beginWatchlistColumnResize = (
    event: ReactPointerEvent<HTMLElement>,
    { column, elasticColumn, widths, onResize }: WatchlistColumnResizeOptions
  ) => {
    if (column === elasticColumn) return;
    event.preventDefault();
    const startX = event.clientX;
    const start = { ...widths };
    setWatchlistResizingColumn(column);

    const nextWidths = (moveEvent: PointerEvent) =>
      resizeWatchlistColumns(start, column, elasticColumn, moveEvent.clientX - startX);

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
