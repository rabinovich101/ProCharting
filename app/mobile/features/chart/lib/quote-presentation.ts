import { getQuoteRequest } from '../../watchlist/api/watchlist-api.ts';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import type { Candle, CandleDirection } from '../types/chart';

/** Longest first, so USDT is not read as a BTC-quoted pair ending in T. */
const CRYPTO_QUOTES = ['FDUSD', 'USDT', 'USDC', 'BUSD', 'TUSD', 'USD1', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY', 'JPY', 'BRL'];

const CATEGORY_LABELS: Readonly<Record<WatchlistAsset['category'], string>> = {
  index: 'Index',
  stock: 'Stock',
  etf: 'ETF',
  crypto: 'Crypto',
};

/** The unit beside the hero price: a pair's quote asset, otherwise the dollar the lake quotes in. */
export function quoteUnit(asset: WatchlistAsset): string {
  if (asset.unit) return asset.unit;
  if (asset.category !== 'crypto') return 'USD';
  const symbol = (asset.displaySymbol ?? asset.symbol).toUpperCase();
  return CRYPTO_QUOTES.find((quote) => symbol.endsWith(quote) && symbol.length > quote.length) ?? '';
}

/** Binance's change is a rolling 24 hours, not a session, and the label says so. */
export function changeSuffix(asset: WatchlistAsset): string {
  return getQuoteRequest(asset)?.venue === 'binance' ? '24h' : 'today';
}

/** The listing line: the exchange when search supplied one, otherwise the asset's kind. */
export function listingLabel(asset: WatchlistAsset): string {
  return asset.exchange ?? CATEGORY_LABELS[asset.category];
}

/**
 * @returns Whether the market is trading now — a pair always is; a stock only in its
 *   regular session — or null when the quote carries no session at all.
 */
export function marketOpen(asset: WatchlistAsset): boolean | null {
  if (asset.category === 'crypto') return asset.price === null ? null : true;
  if (asset.marketSession === undefined) return null;
  return asset.marketSession === 'regular';
}

/** The close the quote's change is measured from; the dashed rule on the symbol page. */
export function previousClose(asset: WatchlistAsset): number | null {
  if (asset.price === null || asset.change === null) return null;
  const close = asset.price - asset.change;
  return Number.isFinite(close) && close > 0 ? close : null;
}

export type RangeReturn = { change: number; percent: number; direction: CandleDirection };

/** First open to last close of the drawn series; null with fewer than two bars. */
export function rangeReturn(candles: readonly Candle[]): RangeReturn | null {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last || candles.length < 2 || first.open <= 0) return null;
  const change = last.close - first.open;
  return { change, percent: (change / first.open) * 100, direction: change < 0 ? 'down' : 'up' };
}

export function signedNumber(value: number, decimals: number): string {
  const sign = value < 0 ? '−' : '+';
  return `${sign}${Math.abs(value).toFixed(decimals)}`;
}

/** Quote precision for a searched pair once its price is known; the seed catalog fixes its own. */
export function inferDecimals(price: number): number {
  if (price >= 1000) return 2;
  if (price >= 1) return 3;
  if (price >= 0.01) return 5;
  return 8;
}
