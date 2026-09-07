import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { SavedWatchlists } from '../../../../procharts/types/saved-watchlists';
import { fetchAccountWatchlists } from '../api/account-watchlists-api';

const EMPTY: SavedWatchlists = { lists: [], activeId: null };
const SYNC_ERROR = 'Could not sync watchlists. Check your connection and refresh.';

/** Mount per account; cancel in-flight reads on logout, owner changes and backgrounding. */
export function useAccountWatchlists(userId: string | null): SavedWatchlists & {
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => void;
} {
  const [saved, setSaved] = useState(EMPTY);
  const [loading, setLoading] = useState(userId !== null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let active = AppState.currentState === 'active' || AppState.currentState === null;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
      try {
        const result = await fetchAccountWatchlists(userId, controller.signal);
        if (disposed || controller.signal.aborted) return;
        setSaved((previous) =>
          JSON.stringify(previous) === JSON.stringify(result) ? previous : result,
        );
        setError(null);
      } catch {
        if (!disposed && !controller.signal.aborted) setError(SYNC_ERROR);
      } finally {
        if (!disposed && request === controller) {
          request = undefined;
          setLoading(false);
          setRefreshing(false);
          if (active) timer = setTimeout((): void => void load(), 15_000);
        }
      }
    };
    refreshRef.current = (): void => void load();
    void load();
    const subscription = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (active) void load();
      else {
        stop();
        setRefreshing(false);
      }
    });
    return (): void => {
      disposed = true;
      stop();
      subscription.remove();
      refreshRef.current = (): void => undefined;
    };
  }, [userId]);

  return { ...saved, loading, refreshing, error, refresh };
}
