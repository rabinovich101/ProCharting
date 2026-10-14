import { useCallback, useEffect, useRef, useState } from 'react';
import { getWatchlistStorage } from './watchlist-storage';
import {
  readRecentWatchlistIds,
  recordWatchlistActivation,
  removeRecentWatchlistId,
  watchlistRecentsStorageKey,
  writeRecentWatchlistIds,
} from './watchlist-recents';

/**
 * The ids behind the Watchlist menu's "Recently used" block, kept per account in browser storage.
 * Read in an effect, not during render: the server has no storage and the menu is closed on first paint.
 * Storage is the source of truth at write time and a `storage` event refreshes the copy shown, so a
 * second tab on the same account adds to this tab's history instead of overwriting it.
 */
export const useRecentWatchlistIds = (userId: string | null) => {
  const [recentIds, setRecentIds] = useState<readonly string[]>([]);
  const latest = useRef<readonly string[]>(recentIds);

  useEffect(() => {
    const stored = readRecentWatchlistIds(getWatchlistStorage(), userId);
    // Nothing stored and nothing shown: skip the state update, which would re-render the workspace.
    if (stored.length === 0 && latest.current.length === 0) return;
    latest.current = stored;
    setRecentIds(stored);
  }, [userId]);

  useEffect(() => {
    const key = watchlistRecentsStorageKey(userId);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      const stored = readRecentWatchlistIds(getWatchlistStorage(), userId);
      latest.current = stored;
      setRecentIds(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [userId]);

  /** What is stored now; the in-memory copy only stands in when the browser gives no storage. */
  const current = useCallback(() => {
    const stored = readRecentWatchlistIds(getWatchlistStorage(), userId);
    return stored.length > 0 ? stored : latest.current;
  }, [userId]);

  const store = useCallback(
    (next: string[]) => {
      latest.current = next;
      setRecentIds(next);
      writeRecentWatchlistIds(getWatchlistStorage(), userId, next);
    },
    [userId],
  );

  /** Call only when a user action opens a list, never on hydration. */
  const recordActivation = useCallback(
    (nextId: string, previousId: string | null, existingIds?: ReadonlySet<string>) =>
      store(recordWatchlistActivation(current(), nextId, previousId, existingIds)),
    [current, store],
  );

  const forget = useCallback(
    (id: string) => store(removeRecentWatchlistId(current(), id)),
    [current, store],
  );

  return { recentIds, recordActivation, forget };
};
