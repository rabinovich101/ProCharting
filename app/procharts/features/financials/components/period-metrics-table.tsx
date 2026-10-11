'use client';

import type {
  PeriodMetricsTableProps,
  PeriodMetricsTableSkeletonProps,
} from '@/features/financials/types';

/**
 * The table under an Earnings or Dividends chart: the Statistics table's split head and body
 * ("Metrics" / "Currency: USD", static period heads), synced horizontal scroll, charted rows with
 * their accent. Placeholder until the shared primitives land.
 */
export function PeriodMetricsTable(_props: PeriodMetricsTableProps) {
  return null;
}

/** The loading frame: real row labels and accents, skeleton heads and currency. Placeholder. */
export function PeriodMetricsTableSkeleton(_props: PeriodMetricsTableSkeletonProps) {
  return null;
}
