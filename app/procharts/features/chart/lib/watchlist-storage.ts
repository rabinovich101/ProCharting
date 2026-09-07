import { parseSavedWatchlists, type SavedWatchlists } from '../../../types/saved-watchlists';

export interface WatchlistStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface WatchlistCache {
  snapshot: SavedWatchlists;
  pending: boolean;
}

const LEGACY_OWNER_KEY = 'procharting:watchlists:legacy-owner:v1';
const LEGACY_DONE_KEY = 'procharting:watchlists:legacy-done:v1';
const cacheKey = (userId: string | null) =>
  `procharting:watchlists:v2:${userId === null ? 'guest' : `user:${encodeURIComponent(userId)}`}`;

export const getWatchlistStorage = (): WatchlistStorage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const readWatchlistCache = (
  storage: WatchlistStorage | null,
  userId: string | null,
): WatchlistCache | null => {
  try {
    const raw = storage?.getItem(cacheKey(userId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as Record<string, unknown>;
    const snapshot = parseSavedWatchlists(candidate.snapshot);
    return snapshot ? { snapshot, pending: candidate.pending === true } : null;
  } catch {
    return null;
  }
};

export const writeWatchlistCache = (
  storage: WatchlistStorage | null,
  userId: string | null,
  value: WatchlistCache,
): void => {
  try {
    storage?.setItem(cacheKey(userId), JSON.stringify(value));
  } catch {
    // Database persistence remains available when browser storage is disabled.
  }
};

/** Bind the old browser-wide data to its first resolved account, before asynchronous reads. */
export const readLegacyWatchlists = (
  storage: WatchlistStorage | null,
  userId: string | null,
): SavedWatchlists | null => {
  try {
    if (!storage || storage.getItem(LEGACY_DONE_KEY)) return null;
    const owner = storage.getItem(LEGACY_OWNER_KEY);
    if (owner !== null && owner !== userId) return null;
    if (userId !== null && owner === null) {
      storage.setItem(LEGACY_OWNER_KEY, userId);
      if (storage.getItem(LEGACY_OWNER_KEY) !== userId) return null;
    }
    const raw = storage.getItem('procharting:watchlist-lists:v1');
    return raw === null
      ? null
      : parseSavedWatchlists({
          lists: JSON.parse(raw),
          activeId: storage.getItem('procharting:watchlist-active:v1'),
        });
  } catch {
    return null;
  }
};

export const finishLegacyWatchlistMigration = (
  storage: WatchlistStorage | null,
  userId: string,
): void => {
  try {
    if (storage?.getItem(LEGACY_OWNER_KEY) === userId) {
      storage.setItem(LEGACY_DONE_KEY, userId);
    }
  } catch {
    // An existing database row still prevents repeat migration without browser storage.
  }
};
