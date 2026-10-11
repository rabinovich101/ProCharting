'use client';

import type { ChartPagerProps } from '@/features/financials/components/charts/chart-types';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';

/**
 * A paged chart's frame (financials-charts.html): the "Earlier periods" pager, the plot, the
 * "Later periods" pager. A pager at either end of the history stays focusable (`aria-disabled`)
 * and does nothing.
 */
export function ChartPager({ pageWindow, onPageChange, children }: ChartPagerProps) {
  return (
    <div className="fin-paged">
      <button
        type="button"
        className="fin-pager"
        aria-label="Earlier periods"
        aria-disabled={!pageWindow.hasEarlier}
        onClick={() => {
          if (pageWindow.hasEarlier) onPageChange(pageWindow.page + 1);
        }}
      >
        <FinancialsIcon name="prev" />
      </button>
      {children}
      <button
        type="button"
        className="fin-pager"
        aria-label="Later periods"
        aria-disabled={!pageWindow.hasLater}
        onClick={() => {
          if (pageWindow.hasLater) onPageChange(pageWindow.page - 1);
        }}
      >
        <FinancialsIcon name="next" />
      </button>
    </div>
  );
}
