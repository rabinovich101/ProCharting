'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import {
  resizeWatchlistColumns,
  type WatchlistColumnKey,
} from '@/features/chart/lib/watchlist-columns';
import {
  CLOSED_WIDGETBAR_BOX_WIDTH,
  DEFAULT_WATCHLIST_SPLIT,
  DEFAULT_WIDGETBAR_WIDTH,
  clampWatchlistSplit,
  getDraggedWidgetbarWidth,
  persistWorkspaceUiState,
  readWorkspaceUiState,
} from '@/features/chart/lib/workspace-ui-state';
import type { WatchlistColumnWidths } from '@/features/chart/types/watchlist';

export type WatchlistResizableColumn = 'symbol' | WatchlistColumnKey;

export interface WidgetbarResizeDragOptions {
  /** Whether a page is open when the drag starts; closed, the drag starts from an empty box. */
  isOpen: boolean;
  /** Called when the drag crosses the close width, either way. */
  onOpenChange: (open: boolean) => void;
}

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

  // Drag the panel's left gutter to resize its width, or to open or close the bar (TV widget bar
  // resizer; see getDraggedWidgetbarWidth).
  const handleWidgetbarResizeDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    { isOpen, onOpenChange }: WidgetbarResizeDragOptions
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = isOpen ? widgetbarWidth : CLOSED_WIDGETBAR_BOX_WIDTH;
    const storedWidth = widgetbarWidth;
    let open = isOpen;
    let width = widgetbarWidth;
    const apply = (clientX: number) => {
      const next = getDraggedWidgetbarWidth(startWidth, startX - clientX);
      if (next !== null) {
        width = next;
        setWidgetbarWidth(next);
      }
      if ((next !== null) !== open) {
        open = next !== null;
        onOpenChange(open);
      }
    };
    const onMove = (moveEvent: PointerEvent) => apply(moveEvent.clientX);
    // Committed on release only, like the column-width drag: a write per pointermove
    // would hit localStorage dozens of times a second for one gesture. A drag that ends closed
    // keeps the stored width, so the rail reopens the box at it now and after a reload alike.
    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      apply(upEvent.clientX);
      if (open) persistWorkspaceUiState({ widgetbarWidth: width });
      else setWidgetbarWidth(storedWidth);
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
