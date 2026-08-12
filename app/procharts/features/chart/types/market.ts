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
