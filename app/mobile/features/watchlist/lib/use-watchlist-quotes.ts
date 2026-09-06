import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { fetchWatchlistQuotes } from '../api/watchlist-api';
import { DEFAULT_ASSETS } from '../data/default-watchlist';
import type { WatchlistAsset, WatchlistTab } from '../types/watchlist';
import { buildWatchlistSections } from './watchlist-selectors';

const REFRESH_INTERVAL_MS = 30_000;

/** Own one cancellable refresh loop for the active collection and stop it in the background. */
export function useWatchlistQuotes(tab: WatchlistTab): {
  assets: readonly WatchlistAsset[];
  refreshing: boolean;
  refresh: () => void;
} {
  const [assets, setAssets] = useState<readonly WatchlistAsset[]>(DEFAULT_ASSETS);
  const [refreshing, setRefreshing] = useState(false);
  const assetsRef = useRef(assets);
  const refreshRef = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    let disposed = false;
    let active = AppState.currentState === 'active' || AppState.currentState === null;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const publish = (nextAssets: readonly WatchlistAsset[]): void => {
      assetsRef.current = nextAssets;
      setAssets(nextAssets);
    };

    const markStale = (): void => {
      publish(
        assetsRef.current.map((asset) =>
          asset.quoteStatus === 'ready' ? { ...asset, quoteStatus: 'stale' } : asset,
        ),
      );
    };

    const stop = (): void => {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    };

    const load = async (): Promise<void> => {
      if (disposed || !active || request) return;
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      setRefreshing(true);
      const requestedAssets = buildWatchlistSections(assetsRef.current, tab, '', 'default').flatMap(
        (section) => section.data,
      );
      try {
        const updatedAssets = await fetchWatchlistQuotes(
          requestedAssets,
          controller.signal,
          Platform.OS === 'web' ? '' : undefined,
        );
        if (disposed || controller.signal.aborted) return;
        const updates = new Map(updatedAssets.map((asset) => [asset.symbol, asset]));
        publish(assetsRef.current.map((asset) => updates.get(asset.symbol) ?? asset));
      } catch {
        if (disposed || controller.signal.aborted) return;
        const requestedSymbols = new Set(requestedAssets.map((asset) => asset.symbol));
        publish(
          assetsRef.current.map((asset) => {
            if (!requestedSymbols.has(asset.symbol) || asset.quoteStatus === 'unsupported')
              return asset;
            return { ...asset, quoteStatus: asset.price === null ? 'unavailable' : 'stale' };
          }),
        );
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
    // A cached collection is visibly stale until its new request succeeds.
    markStale();
    setRefreshing(false);
    void load();
    const subscription = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (active) {
        void load();
      } else {
        stop();
        setRefreshing(false);
        markStale();
      }
    });

    return (): void => {
      disposed = true;
      stop();
      subscription.remove();
      refreshRef.current = (): void => undefined;
    };
  }, [tab]);

  return { assets, refreshing, refresh };
}
