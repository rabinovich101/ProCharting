'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { PHONE_WINDOW_MAX_WIDTH } from '@/features/financials/hooks/use-phone-window';
import { isRevenueConversionFolded } from '@/features/financials/lib/overview/overview-sec';

/**
 * Whether Revenue to profit conversion draws TradingView's five columns: by the window on a phone
 * window, by the analysis area (the card's `.fin-view`) on a desktop one. Read before the first
 * paint; a resize renders only when the answer flips.
 */
export const useRevenueConversionFold = (cardRef: RefObject<HTMLElement | null>): boolean => {
  const [isFolded, setIsFolded] = useState(false);

  useLayoutEffect(() => {
    const view = cardRef.current?.closest('.fin-view');
    if (!view) return undefined;
    const readFold = () =>
      setIsFolded(
        isRevenueConversionFolded({
          isPhoneWindow: window.innerWidth <= PHONE_WINDOW_MAX_WIDTH,
          windowWidth: window.innerWidth,
          areaWidth: view.getBoundingClientRect().width,
        }),
      );
    readFold();
    // The area follows the window beside the fixed widget bar, so its resizes cover both widths.
    const observer = new ResizeObserver(readFold);
    observer.observe(view);
    return () => observer.disconnect();
  }, [cardRef]);

  return isFolded;
};
