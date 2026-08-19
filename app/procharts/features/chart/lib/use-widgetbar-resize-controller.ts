'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export const useWidgetbarResizeController = () => {
  // Fraction of the widget page height occupied by the watchlist (rest is details),
  // mirroring TV's draggable widget handle between the two stacked widgets.
  const [watchlistSplit, setWatchlistSplit] = useState(0.5);
  const [widgetbarWidth, setWidgetbarWidth] = useState(302);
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

  return {
    watchlistSplit,
    widgetbarWidth,
    widgetbarPagesRef,
    handleWidgetbarResizeDrag,
    handleWatchlistSplitDrag,
  };
};
