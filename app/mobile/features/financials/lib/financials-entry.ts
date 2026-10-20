import {
  getStockMetricsEntry,
  type StockInstrument,
} from '../../../../procharts/features/financials/lib/stock-metrics-entry.ts';
import type {
  FinancialsDocumentState,
  MetricsEntry,
} from '../../../../procharts/features/financials/types.ts';

/** `/api/asset-details` for the symbol page: loading, then the instrument or `null` (absent, failed). */
export type StockInstrumentState =
  | { status: 'loading' }
  | { status: 'settled'; instrument: StockInstrument | null };

/**
 * What the symbol page offers: Financials or Profile, `pending` while the listing's kind loads, or
 * `null` for neither. The listing decides first (its instrument through the website's rule), and a
 * ready answer's `viewKind` wins once loaded, as on the website: an ETF the directory has no type
 * for opens as Financials and becomes a Profile.
 */
export function resolveFinancialsEntry(
  instrument: StockInstrumentState,
  document: FinancialsDocumentState,
): MetricsEntry | 'pending' | null {
  if (document.status === 'ready') {
    return document.response.viewKind === 'fund' ? 'profile' : 'financials';
  }
  return instrument.status === 'loading' ? 'pending' : getStockMetricsEntry(instrument.instrument);
}

/** The ADR unit note of the Statements table (`buildStatementTableModel`'s `isDepositaryReceipt`). */
export function isDepositaryReceipt(instrument: StockInstrumentState): boolean {
  return instrument.status === 'settled' && instrument.instrument?.type === 'dr';
}
