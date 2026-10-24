'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { PHONE_WINDOW_MAX_WIDTH } from '@/features/financials/hooks/use-phone-window';
import {
  resolveColumnGap,
  STACKED_COLUMN_GAP,
  type ColumnGapRule,
} from '@/features/financials/lib/stacked-bars';

/**
 * A bar chart's column gap: by the window on a phone window, by the analysis area (the chart's
 * `.fin-view`) on a desktop one. Read before the first paint; a resize renders only when the gap
 * steps.
 */
export const useColumnGap = (
  chartRef: RefObject<Element | null>,
  rule: ColumnGapRule,
): number => {
  const [columnGap, setColumnGap] = useState(STACKED_COLUMN_GAP);

  useLayoutEffect(() => {
    const view = chartRef.current?.closest('.fin-view');
    if (!view) return undefined;
    const readColumnGap = () =>
      setColumnGap(
        resolveColumnGap({
          rule,
          isPhoneWindow: window.innerWidth <= PHONE_WINDOW_MAX_WIDTH,
          windowWidth: window.innerWidth,
          areaWidth: view.getBoundingClientRect().width,
        }),
      );
    readColumnGap();
    // The area follows the window beside the widget bar, so its resizes cover both widths.
    const observer = new ResizeObserver(readColumnGap);
    observer.observe(view);
    return () => observer.disconnect();
  }, [chartRef, rule]);

  return columnGap;
};
