export interface StockQuoteSnapshot {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  previousClose: number;
  previousCloseTime: number;
  quoteTime: number;
  exchangeTimezoneName: string;
  instrumentType: string;
}

export interface QuoteAuditOptions {
  snapshotUrl: string;
  symbols: readonly string[];
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * When the snapshot route reports that a symbol has no quote at all, hold the symbol this long
   * (its `quote-hold:stocks:<SYM>` lease row) so per-series audits skip it. Unset: no hold.
   */
  notQuotedCooldownMs?: number;
}

export interface QuoteAuditLease {
  name: string;
  symbol: string;
  expiresAt: string;
}

export interface QuoteAuditSummary {
  checked: number;
  healthy: number;
  mismatched: number;
  unavailable: number;
}

export interface QuoteReference {
  sessionDate: string;
  previousSessionDate: string;
  previousClose: number;
}

export interface QuoteAssessment {
  status: 'healthy' | 'mismatch' | 'unavailable';
  details: Record<string, unknown>;
}
