'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type RefObject,
} from 'react';

/** The overlay thumb keeps 2px off each end of its track. */
const THUMB_INSET = 2;
const MIN_THUMB_WIDTH = 24;
/** The outset ring of a focused period link (`.fin-period a.name:focus-visible` in globals.css). */
const FOCUS_RING_WIDTH = 2;

export interface SyncedTableScroll {
  /** The table block: carries the seam class (`is-scrolled`). */
  blockRef: RefObject<HTMLDivElement | null>;
  headRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  trackRef: RefObject<HTMLDivElement | null>;
  thumbRef: RefObject<HTMLSpanElement | null>;
  /** The header container's `onScroll`. */
  handleHeadScroll: () => void;
  /** The body container's `onScroll`. */
  handleScrollChromeSync: () => void;
  /** Spread on the thumb: drag to scroll. */
  thumbHandlers: {
    onPointerDown: (event: PointerEvent<HTMLSpanElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLSpanElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLSpanElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLSpanElement>) => void;
  };
}

/**
 * The scroll chrome of a financials table split into a sticky header container and a horizontally
 * scrolling body container (design/DESIGN.md § Financials view, Statement table). The body's native
 * bar is hidden; its position is mirrored to the header, to the drawn 4px thumb and to the seam
 * class by direct DOM writes, so no scroll renders. The table opens at its newest columns, and
 * again whenever `resetKey` changes (a statement, a period mode, a column count).
 */
export function useSyncedTableScroll(resetKey: string): SyncedTableScroll {
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const blockRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startScrollLeft: number; ratio: number } | null>(null);
  /** The header position this hook last wrote, to tell its echo from a focus scroll. */
  const syncedHeadScrollLeftRef = useRef(0);

  const handleScrollChromeSync = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const { scrollLeft, scrollWidth, clientWidth } = body;
    const head = headRef.current;
    if (head) {
      head.scrollLeft = scrollLeft;
      syncedHeadScrollLeftRef.current = head.scrollLeft;
    }
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (track && thumb) {
      const maxScroll = scrollWidth - clientWidth;
      const usable = track.clientWidth - 2 * THUMB_INSET;
      if (maxScroll <= 0 || usable <= 0) {
        thumb.style.display = 'none';
      } else {
        const thumbWidth = Math.max((usable * clientWidth) / scrollWidth, MIN_THUMB_WIDTH);
        const left = THUMB_INSET + (scrollLeft / maxScroll) * (usable - thumbWidth);
        thumb.style.display = '';
        thumb.style.width = `${thumbWidth}px`;
        thumb.style.transform = `translateX(${left}px)`;
      }
    }
    // The seam shows at every position but the oldest end (TradingView hides it at scrollLeft 0).
    // A class toggle, not state: React never sets this class, so it cannot overwrite it.
    blockRef.current?.classList.toggle('is-scrolled', scrollLeft > 0);
  }, []);

  // Tabbing to an off-screen period link scrolls the header container by itself; the body follows.
  // The header's scroll event also fires, a frame later, for every position written above: that
  // echo is ignored, or it would drag the body back mid-scroll.
  const handleHeadScroll = () => {
    const head = headRef.current;
    const body = bodyRef.current;
    if (!head || !body) return;
    if (Math.abs(head.scrollLeft - syncedHeadScrollLeftRef.current) < 1) return;
    body.scrollLeft = head.scrollLeft;
  };

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollLeft = body.scrollWidth - body.clientWidth;
    handleScrollChromeSync();
  }, [resetKey, handleScrollChromeSync]);

  useEffect(() => {
    const block = blockRef.current;
    const body = bodyRef.current;
    const head = headRef.current;
    if (!block || !body || !head) return;
    const observer = new ResizeObserver(handleScrollChromeSync);
    observer.observe(body);
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    // The header hides its overflow, so a sideways wheel over it would go nowhere.
    const handleHeadWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) body.scrollLeft += event.deltaX;
    };
    // A period-cell control that takes keyboard focus under the frozen label cell (Shift+Tab back
    // along the header's filing links) scrolls clear of it, ring included (WCAG 2.4.11). Chromium
    // scrolls a focused element sideways only when none of it is inside the scrollport, and the
    // label cell covers the scrollport's first 370px (200 at phone width); scroll-margin and
    // scroll-padding cannot change that. A pointer focus stays put: moving the link before the
    // release loses the click.
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.matches(':focus-visible')) return;
      const lead = target.closest('tr')?.querySelector('.lead');
      const scroller = target.closest('.fin-table-head, .fin-table-body');
      if (!lead || !scroller || lead.contains(target)) return;
      const overlap =
        lead.getBoundingClientRect().right + FOCUS_RING_WIDTH - target.getBoundingClientRect().left;
      if (overlap <= 0) return;
      // From the target's own container: Chromium's focus scroll, run before this event, may have
      // just moved the header, which the body follows only on the header's next scroll event.
      body.scrollLeft = scroller.scrollLeft - Math.ceil(overlap);
      handleScrollChromeSync();
    };
    head.addEventListener('wheel', handleHeadWheel, { passive: true });
    block.addEventListener('focusin', handleFocusIn);
    return () => {
      observer.disconnect();
      head.removeEventListener('wheel', handleHeadWheel);
      block.removeEventListener('focusin', handleFocusIn);
    };
  }, [handleScrollChromeSync]);

  const handleThumbPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    const body = bodyRef.current;
    const track = trackRef.current;
    if (!body || !track || event.button !== 0) return;
    const maxScroll = body.scrollWidth - body.clientWidth;
    const travel = track.clientWidth - 2 * THUMB_INSET - event.currentTarget.offsetWidth;
    if (maxScroll <= 0 || travel <= 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startScrollLeft: body.scrollLeft,
      ratio: maxScroll / travel,
    };
  };

  const handleThumbPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    const body = bodyRef.current;
    if (!drag || !body) return;
    body.scrollLeft = drag.startScrollLeft + (event.clientX - drag.startX) * drag.ratio;
  };

  const handleThumbPointerEnd = (event: PointerEvent<HTMLSpanElement>) => {
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return {
    blockRef,
    headRef,
    bodyRef,
    trackRef,
    thumbRef,
    handleHeadScroll,
    handleScrollChromeSync,
    thumbHandlers: {
      onPointerDown: handleThumbPointerDown,
      onPointerMove: handleThumbPointerMove,
      onPointerUp: handleThumbPointerEnd,
      onPointerCancel: handleThumbPointerEnd,
    },
  };
}
