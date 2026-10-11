'use client';

import { EarningsTabSkeleton } from '@/features/financials/components/earnings-tab-skeleton';
import type { FinancialsTabBodyProps } from '@/features/financials/types';

/**
 * The Earnings tab (financials-earnings-dividends.html): key facts, then the EPS (adjusted) and
 * Revenue blocks, each a reported-and-estimate chart over its table with its own Annual |
 * Quarterly segment. Placeholder: renders its skeleton until the tab lands.
 */
export function EarningsTab(_props: FinancialsTabBodyProps) {
  return <EarningsTabSkeleton />;
}
