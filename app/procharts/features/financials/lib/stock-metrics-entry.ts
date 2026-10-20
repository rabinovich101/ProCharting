import type { MetricsEntry } from '../types.ts';
import { isFundListing } from '../../../../../packages/scanner-core/src/financials/identity.ts';

/** TradingView types that carry statements: a company, a depositary receipt, a closed-end fund. */
const FINANCIALS_TYPES: ReadonlySet<string> = new Set(['stock', 'dr', 'fund']);

/** `AssetDetails.instrument`, as `/api/asset-details` answers it for a stock. */
export interface StockInstrument {
  type: string;
  typespecs: readonly string[];
}

/**
 * What a stocks-venue listing offers: Financials, Profile, or `null` for neither. An absent
 * instrument (details loading, the provider failing, an untyped or missing directory row) gets
 * Financials, and the answer's `viewKind` settles it. Funds follow the scanner's own rule
 * (`isFundListing`), so the entry and the stored documents never disagree on what a fund is.
 *
 * Free of chart and `@/` imports: the native app imports it by relative path.
 */
export const getStockMetricsEntry = (
  instrument: StockInstrument | null | undefined,
): MetricsEntry | null => {
  if (!instrument) return 'financials';
  if (isFundListing(instrument.type, instrument.typespecs)) return 'profile';
  return FINANCIALS_TYPES.has(instrument.type) ? 'financials' : null;
};
