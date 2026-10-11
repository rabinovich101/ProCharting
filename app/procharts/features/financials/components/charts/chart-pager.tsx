'use client';

import type { ChartPagerProps } from '@/features/financials/components/charts/chart-types';

/**
 * A paged chart's frame (financials-charts.html): the "Earlier periods" pager, the plot, the
 * "Later periods" pager. Placeholder: the plot alone until the shared primitives land.
 */
export function ChartPager({ children }: ChartPagerProps) {
  return <div className="fin-paged">{children}</div>;
}
