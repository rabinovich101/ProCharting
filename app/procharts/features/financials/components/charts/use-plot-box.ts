'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * The plot box's width in CSS px, kept current by a ResizeObserver; 0 until measured. The charts
 * draw their SVG at one unit per px from it, so the axis text never scales.
 */
export const usePlotBoxWidth = (boxRef: RefObject<Element | null>): number => {
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setWidth(box.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, [boxRef]);

  return width;
};
