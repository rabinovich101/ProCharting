import type { AssetDetails } from '@/lib/assetDetails';
import type { Venue } from '@/features/chart/lib/symbol-venue';
import type { MetricsEntry } from '../types';
import { isFundListing } from '../../../../../packages/scanner-core/src/financials/identity.ts';

/** TradingView types that carry statements: a company, a depositary receipt, a closed-end fund. */
const FINANCIALS_TYPES: ReadonlySet<string> = new Set(['stock', 'dr', 'fund']);

/**
 * What the details header's Metrics menu offers for the charted symbol (design/DESIGN.md
 * § Financials view → Entry and mount), or `null` for a disabled button.
 *
 * The venue decides first and synchronously: only stocks call /api/asset-details, so waiting for an
 * `instrument` on any other venue would leave the button undecided forever. A stock whose
 * instrument is absent (details loading, the provider failing, an untyped or missing directory row)
 * gets Financials, and the answer settles it: the view and its header follow the answer's
 * `viewKind`, so an ETF opened this way becomes a Profile. Funds follow the scanner's own rule
 * (`isFundListing`), so the menu and the stored documents never disagree on what a fund is.
 */
export const getMetricsEntry = (
  venue: Venue,
  instrument: AssetDetails['instrument'] | null | undefined,
): MetricsEntry | null => {
  if (venue !== 'stocks') return null;
  if (!instrument) return 'financials';
  if (isFundListing(instrument.type, instrument.typespecs)) return 'profile';
  return FINANCIALS_TYPES.has(instrument.type) ? 'financials' : null;
};
