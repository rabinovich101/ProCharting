import type { AssetDetails } from '@/lib/assetDetails';
import type { Venue } from '@/features/chart/lib/symbol-venue';
import type { MetricsEntry } from '../types';
import { getStockMetricsEntry } from './stock-metrics-entry.ts';

/**
 * What the details header's Metrics menu offers for the charted symbol (design/DESIGN.md
 * § Financials view → Entry and mount), or `null` for a disabled button.
 *
 * The venue decides first and synchronously: only stocks call /api/asset-details, so waiting for an
 * `instrument` on any other venue would leave the button undecided forever. A stock whose
 * instrument is absent (details loading, the provider failing, an untyped or missing directory row)
 * gets Financials, and the answer settles it: the view and its header follow the answer's
 * `viewKind`, so an ETF opened this way becomes a Profile. Funds follow the scanner's own rule
 * (`isFundListing`, in `getStockMetricsEntry`).
 */
export const getMetricsEntry = (
  venue: Venue,
  instrument: AssetDetails['instrument'] | null | undefined,
): MetricsEntry | null => (venue === 'stocks' ? getStockMetricsEntry(instrument) : null);
