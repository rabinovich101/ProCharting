import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { fetchWatchlistQuotes } from '../../watchlist/api/watchlist-api';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';
import { inferDecimals } from './quote-presentation';

const REFRESH_MS = 30_000;

/**
 * Quotes a symbol the active collection does not carry — one picked from search — on
 * the collection's cadence, so its symbol page and chart header read like a row's.
 * Returns the metadata immediately and the quoted asset once it lands; a failed read
 * leaves the adapter's stale or unavailable status in place.
 */
export function useSymbolQuote(asset: WatchlistAsset | null): WatchlistAsset | null {
  const [quoted, setQuoted] = useState<WatchlistAsset | null>(asset);
  const venue = asset?.quoteRequest?.venue;
  const symbol = asset?.symbol;

  useEffect(() => {
    setQuoted(asset);
    if (!asset) return;
    const controller = new AbortController();
    let disposed = false;
    const baseUrl = Platform.OS === 'web' ? '' : undefined;
    const load = async (): Promise<void> => {
      try {
        const [next] = await fetchWatchlistQuotes([asset], controller.signal, baseUrl);
        if (disposed || !next) return;
        setQuoted(
          next.category === 'crypto' && next.price !== null && asset.decimals !== inferDecimals(next.price)
            ? { ...next, decimals: inferDecimals(next.price) }
            : next,
        );
      } catch {
        // Cancelled by a symbol change or unmount; the adapter never throws otherwise.
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return (): void => {
      disposed = true;
      clearInterval(timer);
      controller.abort();
    };
    // Re-quote on identity only; the asset object itself changes with every quote.
  }, [venue, symbol]);

  // The identity switched but the effect has not run yet: answer with the metadata itself.
  return quoted && asset && quoted.symbol === asset.symbol ? quoted : asset;
}
