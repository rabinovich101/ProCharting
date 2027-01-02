import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { startCryptoTickerStream } from '../../../../procharts/features/chart/lib/crypto-ticker-stream.ts';
import { fetchWatchlistQuotes } from '../api/watchlist-api';
import type { WatchlistAsset } from '../types/watchlist';
import { createQuoteBook, type QuoteBook } from './quote-book';

const REFRESH_INTERVAL_MS = 30_000;

/**
 * Own the active collection's quotes: one cancellable refresh loop for every row and one
 * Binance ticker socket for the crypto rows. Both stop in the background.
 */
export function useWatchlistQuotes(sourceAssets: readonly WatchlistAsset[]): {
  /** Changes with a refresh, not with a tick; a row reads its own quote with `useLiveAsset`. */
  assets: readonly WatchlistAsset[];
  /** What the list is ordered by; see `QuoteBook.getRanked`. */
  ranked: readonly WatchlistAsset[];
  book: QuoteBook;
  refreshing: boolean;
  refresh: () => void;
} {
  const book = useMemo(() => createQuoteBook(sourceAssets), [sourceAssets]);
  const assets = useSyncExternalStore(book.subscribe, book.getAssets, book.getAssets);
  const ranked = useSyncExternalStore(book.subscribe, book.getRanked, book.getRanked);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    let disposed = false;
    let active = AppState.currentState === 'active' || AppState.currentState === null;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopStream: (() => void) | undefined;

    const stop = (): void => {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
      stopStream?.();
      stopStream = undefined;
    };

    const startStream = (): void => {
      if (stopStream || book.tickers.length === 0) return;
      stopStream = startCryptoTickerStream({
        venue: 'binance-spot',
        tickers: book.tickers,
        onQuote: book.pushTick,
      });
    };

    const load = async (): Promise<void> => {
      if (disposed || !active || request) return;
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      setRefreshing(true);
      try {
        const updatedAssets = await fetchWatchlistQuotes(
          book.getLatest(),
          controller.signal,
          Platform.OS === 'web' ? '' : undefined,
        );
        if (disposed || controller.signal.aborted) return;
        book.applyPoll(updatedAssets);
      } catch {
        // Only a cancelled read throws; a failed venue answers with stale or unavailable rows.
      } finally {
        if (!disposed && request === controller) {
          request = undefined;
          setRefreshing(false);
          if (active)
            timer = setTimeout((): void => {
              void load();
            }, REFRESH_INTERVAL_MS);
        }
      }
    };

    refreshRef.current = (): void => {
      void load();
    };
    setRefreshing(false);
    void load();
    if (active) startStream();
    const subscription = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (active) {
        void load();
        startStream();
      } else {
        stop();
        setRefreshing(false);
        book.markStale();
      }
    });

    return (): void => {
      disposed = true;
      stop();
      subscription.remove();
      refreshRef.current = (): void => undefined;
    };
  }, [book]);

  return { assets, ranked, book, refreshing, refresh };
}

/** One row with its newest quote; re-renders the caller only when that row changes. */
export function useLiveAsset(book: QuoteBook, asset: WatchlistAsset): WatchlistAsset {
  const getAsset = (): WatchlistAsset | undefined => book.getAsset(asset.symbol);
  return useSyncExternalStore(book.subscribe, getAsset, getAsset) ?? asset;
}
