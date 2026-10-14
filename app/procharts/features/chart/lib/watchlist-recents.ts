import type { SavedWatchlist } from '../../../types/saved-watchlists.ts';

/**
 * The "Watchlist" menu's "Recently used" block: the lists opened last, newest first. Anything
 * older is reached through "Open list...". Only ids are stored, so a rename follows
 * automatically and a list deleted on another device drops out when the names are resolved.
 */
export const MAX_RECENT_WATCHLISTS = 5;

interface RecentsStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** Per account, like the watchlist cache: a shared browser must not leak one account's order to another. */
export const watchlistRecentsStorageKey = (userId: string | null) =>
  `procharting:watchlist-recents:v1:${userId === null ? 'guest' : `user:${encodeURIComponent(userId)}`}`;

/** Most-recent-first, deduped, capped. */
export const addRecentWatchlistId = (ids: readonly string[], id: string): string[] =>
  [id, ...ids.filter((entry) => entry !== id)].slice(0, MAX_RECENT_WATCHLISTS);

export const removeRecentWatchlistId = (ids: readonly string[], id: string): string[] =>
  ids.filter((entry) => entry !== id);

/**
 * Record a user action that made `nextId` the open list. The first activation on an account
 * also keeps the list the user came from, so a single switch does not strand them with no way
 * back except "Open list...". `existingIds` drops recorded lists that are gone (deleted on another
 * device), so they neither hold one of the five slots nor count as history for that first rule.
 */
export const recordWatchlistActivation = (
  ids: readonly string[],
  nextId: string,
  previousId: string | null,
  existingIds?: ReadonlySet<string>,
): string[] => {
  const live = existingIds ? ids.filter((id) => existingIds.has(id)) : ids;
  return addRecentWatchlistId(
    live.length === 0 && previousId !== null && previousId !== nextId ? [previousId] : live,
    nextId,
  );
};

/** Whatever localStorage holds: keep non-empty unique strings, newest first, capped. */
export const sanitizeRecentWatchlistIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry === 'string' && entry.length > 0) unique.add(entry);
  }
  return [...unique].slice(0, MAX_RECENT_WATCHLISTS);
};

/** The recorded lists that still exist, in recorded order. A short result is not padded. */
export const resolveRecentWatchlists = (
  ids: readonly string[],
  lists: readonly SavedWatchlist[],
): SavedWatchlist[] => {
  const byId = new Map(lists.map((list) => [list.id, list] as const));
  const resolved: SavedWatchlist[] = [];
  for (const id of ids) {
    const list = byId.get(id);
    if (list) resolved.push(list);
  }
  return resolved.slice(0, MAX_RECENT_WATCHLISTS);
};

export const readRecentWatchlistIds = (
  storage: RecentsStorage | null,
  userId: string | null,
): string[] => {
  try {
    const raw = storage?.getItem(watchlistRecentsStorageKey(userId));
    return raw ? sanitizeRecentWatchlistIds(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
};

export const writeRecentWatchlistIds = (
  storage: RecentsStorage | null,
  userId: string | null,
  ids: readonly string[],
): void => {
  try {
    storage?.setItem(watchlistRecentsStorageKey(userId), JSON.stringify(ids));
  } catch {
    // The order is a convenience; the menu still works without browser storage.
  }
};
