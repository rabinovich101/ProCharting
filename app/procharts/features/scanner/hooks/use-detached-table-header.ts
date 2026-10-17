'use client';

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

type ScrollContainer = 'head' | 'body';

export interface DetachedTableHeader {
  /** The sticky header container: scrolls sideways only. */
  headRef: RefObject<HTMLDivElement | null>;
  /** The header-only table: its `<col>`s take the widths. */
  headTableRef: RefObject<HTMLTableElement | null>;
  /** The rows' viewport: scrolls sideways only. */
  bodyRef: RefObject<HTMLDivElement | null>;
  /** The rows' table: its first `<thead>` row is the zero-height sizer row. */
  bodyTableRef: RefObject<HTMLTableElement | null>;
  /** The header container's `onScroll`. */
  handleHeadScroll: () => void;
  /** The rows' viewport's `onScroll`. */
  handleBodyScroll: () => void;
}

/**
 * The scanner results header is its own table above the rows' viewport, sticky under the page
 * topbar (design/DESIGN.md § Scanner pinned header). The columns are sized by their content, so
 * the rows' table keeps a zero-height sizer copy of the title row; each sizer cell's width is
 * written onto the header's `<col>`s before paint, whenever one changes. The two containers
 * follow each other sideways. Direct DOM writes, so neither a scroll nor a resize renders.
 *
 * @param columns The rendered column list. A new identity means new `<col>`s and sizer cells.
 */
export function useDetachedTableHeader(columns: readonly unknown[]): DetachedTableHeader {
  const headRef = useRef<HTMLDivElement>(null);
  const headTableRef = useRef<HTMLTableElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyTableRef = useRef<HTMLTableElement>(null);
  /** The container the reader is scrolling; the other one follows it. */
  const leaderRef = useRef<ScrollContainer>('body');
  /** The position this hook last wrote into each container, to tell its echo from a reader. */
  const writtenScrollLeftRef = useRef<Record<ScrollContainer, number>>({ head: 0, body: 0 });

  const follow = useCallback((source: ScrollContainer) => {
    const head = headRef.current;
    const body = bodyRef.current;
    if (!head || !body) return;
    const [from, to, target]: [HTMLDivElement, HTMLDivElement, ScrollContainer] =
      source === 'head' ? [head, body, 'body'] : [body, head, 'head'];
    // The scroll event for a position written below arrives a frame later. While the other
    // container leads (momentum included), that echo is ignored, or it would drag the leader
    // back. Any other scroll here means the reader moved this container: it leads now.
    if (
      leaderRef.current !== source &&
      Math.abs(from.scrollLeft - writtenScrollLeftRef.current[source]) < 1
    ) {
      return;
    }
    leaderRef.current = source;
    to.scrollLeft = from.scrollLeft;
    writtenScrollLeftRef.current[target] = to.scrollLeft;
  }, []);

  const handleHeadScroll = useCallback(() => follow('head'), [follow]);
  const handleBodyScroll = useCallback(() => follow('body'), [follow]);

  useLayoutEffect(() => {
    const headTable = headTableRef.current;
    const bodyTable = bodyTableRef.current;
    const sizerRow = bodyTable?.tHead?.rows[0];
    if (!headTable || !bodyTable || !sizerRow) return;
    const headColumns = Array.from(headTable.querySelectorAll('col'));
    const sizerCells = Array.from(sizerRow.cells);
    const mirrorColumnWidths = () => {
      sizerCells.forEach((sizerCell, index) => {
        const headColumn = headColumns[index];
        if (headColumn) headColumn.style.width = `${sizerCell.getBoundingClientRect().width}px`;
      });
      headTable.style.width = `${bodyTable.getBoundingClientRect().width}px`;
      // A narrower table can clamp the header's position; the rows' position is the truth.
      if (leaderRef.current === 'body') follow('body');
    };
    mirrorColumnWidths();
    // Rows arriving, a skeleton, the Symbol count or a web font finishing can each resize a
    // column. The observer's callback runs after layout and before paint, so no frame shows
    // the header out of line.
    const observer = new ResizeObserver(mirrorColumnWidths);
    sizerCells.forEach((sizerCell) => observer.observe(sizerCell));
    return () => observer.disconnect();
  }, [columns, follow]);

  return { headRef, headTableRef, bodyRef, bodyTableRef, handleHeadScroll, handleBodyScroll };
}
