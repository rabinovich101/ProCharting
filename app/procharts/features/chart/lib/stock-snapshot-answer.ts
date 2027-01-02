import type { MarketSession } from '../types/market';
import type { StockSnapshot } from './stock-tick-merger';

interface StockSnapshotTicker {
  symbol: string;
  lastPrice: number;
  previousClose?: number;
  quoteTime?: number | null;
  asOf?: number;
  priceChange: number;
  priceChangePercent: number;
  // null when Yahoo publishes no day range or volume.
  highPrice: number | null;
  lowPrice: number | null;
  volume: number | null;
  quoteVolume: number | null;
  session?: MarketSession;
  extendedChangePercent?: number;
}

/** The body of `/api/stocks/snapshots`. */
export interface StockSnapshotAnswer {
  tickers: readonly StockSnapshotTicker[];
}

export interface StockSnapshotRequest {
  /** Epoch ms; dates an answer of an older server, which does not date it itself. */
  requestedAt: number;
  hasExtended: boolean;
}

/** Keys the answer by chart symbol and leaves out rows nobody asked for. */
export const readStockSnapshots = (
  { tickers }: StockSnapshotAnswer,
  symbolByTicker: ReadonlyMap<string, string>,
  { requestedAt, hasExtended }: StockSnapshotRequest,
): StockSnapshot[] =>
  tickers.flatMap((ticker) => {
    const symbol = symbolByTicker.get(ticker.symbol);
    if (!symbol) return [];
    return [
      {
        symbol,
        previousClose: ticker.previousClose ?? Number.NaN,
        quoteTime: ticker.quoteTime ?? null,
        // The browser's clock can be behind: an answer is never older than the trade in it.
        asOf: ticker.asOf ?? Math.max(requestedAt, ticker.quoteTime ?? 0),
        hasExtended,
        quote: {
          last: ticker.lastPrice,
          change: ticker.priceChange,
          changePercent: ticker.priceChangePercent,
          // NaN prints as the em dash.
          high: ticker.highPrice ?? Number.NaN,
          low: ticker.lowPrice ?? Number.NaN,
          volume: ticker.volume ?? Number.NaN,
          quoteVolume: ticker.quoteVolume ?? Number.NaN,
          session: ticker.session,
          extendedChangePercent: ticker.extendedChangePercent,
        },
      },
    ];
  });
