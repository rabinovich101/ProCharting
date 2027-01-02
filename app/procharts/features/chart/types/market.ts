import type { TradingHours } from '../../../lib/trading-hours';

// Which session a Yahoo-backed instrument is trading in (see app/api/stocks/_lib).
// Continuously-traded venues never leave 'regular'.
export type MarketSession = 'pre' | 'regular' | 'post' | 'closed';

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
  /**
   * The request a cold pane opens with, as opposed to a repair, a history page
   * or a replay sub-bar read. Only this one is worth replaying from the inline
   * preflight tag: a repair asks for a handful of bars around the tail, so
   * recording it would leave the next load replaying a useless window.
   */
  openingLoad?: boolean;
  /**
   * `extended` reads a US stock's pre- and post-market bars as well. Callers pass the pane's
   * effective hours (`getEffectiveTradingHours`), so it is never set where the route has none.
   */
  tradingHours?: TradingHours;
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
   * for the crypto majors. Absent means "unranked" and counts as 0. Negative ranks below that:
   * market breadth rows use -1 so a real instrument matching the same way lists first.
   */
  popularity?: number;
}
