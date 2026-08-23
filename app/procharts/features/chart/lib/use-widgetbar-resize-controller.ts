'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import {
  resizeWatchlistColumns,
  type WatchlistColumnKey,
} from '@/features/chart/lib/watchlist-columns';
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
  const [watchlistSplit, setWatchlistSplit] = useState(0.5);
  const [widgetbarWidth, setWidgetbarWidth] = useState(302);
  // Which watchlist divider is mid-drag, so its guide stays lit once the pointer
  // leaves the header row (pointer capture keeps the events coming, not the hover).
  const [watchlistResizingColumn, setWatchlistResizingColumn] = useState<WatchlistResizableColumn | null>(null);
  const widgetbarPagesRef = useRef<HTMLDivElement | null>(null);

  // Drag the panel's left gutter to resize its width (TV widget bar resizer).
  const handleWidgetbarResizeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pagesEl = widgetbarPagesRef.current;
    if (!pagesEl) return;
    event.preventDefault();
    const rightEdge = pagesEl.getBoundingClientRect().right;
    const onMove = (moveEvent: PointerEvent) => {
      setWidgetbarWidth(Math.min(520, Math.max(204, Math.round(rightEdge - moveEvent.clientX))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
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
    const onMove = (moveEvent: PointerEvent) => {
      const fraction = (moveEvent.clientY - bounds.top) / Math.max(bounds.height, 1);
      setWatchlistSplit(Math.min(0.85, Math.max(0.15, fraction)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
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
