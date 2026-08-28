export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Real aggressor buy volume when the upstream feed exposes it. */
  takerBuyVolume?: number;
}

export type BinanceKline = [number, string, string, string, string, string, ...unknown[]];

export interface MarketCandleRequest {
  limit: number;
  endTime?: number;
  /** Ask cache-first stock routes to await an authoritative tail refresh. */
  requireConfirmation?: boolean;
  signal?: AbortSignal;
}

export type SymbolSearchCategory =
  | 'all'
  | 'stocks'
  | 'funds'
  | 'futures'
  | 'forex'
  | 'crypto'
  | 'indices'
  | 'bonds'
  | 'economy'
  | 'options';

/**
 * What picking a result means. The same dialog serves the toolbar and quick-action
 * palette (`chart` — swap the charted symbol and close) and the watchlist's "+"
 * (`watchlist` — append to the active list and stay open for the next one).
 */
export type SymbolSearchMode = 'chart' | 'watchlist';

export interface SymbolSearchOption {
  symbol: string;
  base: string;
  quote: string;
  name: string;
  exchange: string;
  tags: string[];
  categories: SymbolSearchCategory[];
  color: string;
  iconUrl?: string;
  /**
   * Relevance weight used only to break ties inside a search match tier. Log-scaled so one number
   * compares across asset classes: `log10(marketCap)` for stocks, a curated weight in the same band
   * for the crypto majors. Absent means "unranked", which sorts last.
   */
  popularity?: number;
}
