/** One trade price on the watchlist's tick stream (`/api/stocks/ticks`). */
export interface StockTick {
  symbol: string;
  price: number;
  /** Epoch ms of the trade, from the provider. */
  time: number;
  /** The session the provider filed the trade under; only `regular` may move Last. */
  session: 'pre' | 'regular' | 'post';
}

/**
 * Symbols `/api/stocks/snapshots` answers in one request. A tick needs a polled snapshot under it,
 * so the client polls a longer list in batches of this size.
 */
export const MAX_SNAPSHOT_SYMBOLS = 50;
/** Symbols one tick stream may ask for, and stock rows one watchlist polls. */
export const MAX_TICK_SYMBOLS = 200;
