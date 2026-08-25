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
