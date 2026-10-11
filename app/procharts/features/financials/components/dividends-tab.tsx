'use client';

import { DividendsTabSkeleton } from '@/features/financials/components/dividends-tab-skeleton';
import type { FinancialsTabBodyProps } from '@/features/financials/types';

/**
 * The Dividends tab (financials-earnings-dividends.html): key facts, the annual dividend history
 * chart over its Metrics table, and the payout history; a non-payer's settled fact instead.
 * Placeholder: renders its skeleton until the tab lands.
 */
export function DividendsTab(_props: FinancialsTabBodyProps) {
  return <DividendsTabSkeleton />;
}
