'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { SavedWatchlist } from '../../../types/saved-watchlists';
import { WatchlistController } from '../services/watchlist-controller';
import { createWatchlistRepository } from '../services/watchlist-repository';
import { getWatchlistStorage } from './watchlist-storage';

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

interface WatchlistPersistenceOptions {
  userId: string | null;
  authResolved: boolean;
  client: SupabaseClient | null;
  isCurrentUser: () => boolean;
  createDefault: () => SavedWatchlist;
}

/** Swap the entire store on identity changes, so the previous account never flashes on screen. */
export const useWatchlistPersistence = (options: WatchlistPersistenceOptions) => {
  const callbacks = useRef(options);
  callbacks.current = options;
  const { userId, client, authResolved } = options;
  const controller = useMemo(
    () =>
      new WatchlistController({
        userId,
        repository: client ? createWatchlistRepository(client) : null,
        storage: getWatchlistStorage(),
        isCurrentUser: () =>
          callbacks.current.userId === userId && callbacks.current.isCurrentUser(),
        createDefault: () => callbacks.current.createDefault(),
      }),
    [userId, client],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useBrowserLayoutEffect(() => {
    if (!authResolved) return;
    controller.start();
    return controller.stop;
  }, [authResolved, controller]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') controller.retry();
    };
    window.addEventListener('online', controller.retry);
    window.addEventListener('focus', controller.retry);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', controller.retry);
      window.removeEventListener('focus', controller.retry);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [controller]);

  return { ...state, controller };
};
