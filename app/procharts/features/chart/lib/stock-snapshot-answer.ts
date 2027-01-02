import type { MarketSession } from '../types/market';
import type { StockSnapshot } from './stock-tick-merger';

interface StockSnapshotTicker {
  symbol: string;
  lastPrice: number;
  previousClose?: number;
  quoteTime?: number | null;
  asOf?: number;
  exchangeTimezoneName?: string | null;
  priceChange: number;
  priceChangePercent: number;
  // null when Yahoo publishes no day range or volume.
  highPrice: number | null;
  lowPrice: number | null;
  volume: number | null;
  quoteVolume: number | null;
  session?: MarketSession;
  extendedChangePercent?: number;
  extendedTime?: number;
  extendedAsOf?: number;
}

/** The body of `/api/stocks/snapshots`. */
export interface StockSnapshotAnswer {
  tickers: readonly StockSnapshotTicker[];
}

/**
 * Keys the answer by chart symbol and leaves out rows nobody asked for.
 *
 * @param hasExtended Whether the request asked for the extended-hours change.
 */
export const readStockSnapshots = (
  { tickers }: StockSnapshotAnswer,
  symbolByTicker: ReadonlyMap<string, string>,
  hasExtended: boolean,
): StockSnapshot[] =>
  tickers.flatMap((ticker) => {
    const symbol = symbolByTicker.get(ticker.symbol);
    if (!symbol) return [];
    return [
      {
        symbol,
        previousClose: ticker.previousClose ?? Number.NaN,
        quoteTime: ticker.quoteTime ?? null,
        asOf: ticker.asOf ?? null,
        hasExtended,
        extendedTime: ticker.extendedTime ?? null,
        extendedAsOf: ticker.extendedAsOf ?? ticker.asOf ?? null,
        exchangeTimeZone: ticker.exchangeTimezoneName ?? null,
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
