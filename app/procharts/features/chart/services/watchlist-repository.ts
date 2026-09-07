import type { SupabaseClient } from '@supabase/supabase-js';
import { parseSavedWatchlists, type SavedWatchlists } from '../../../types/saved-watchlists';

export interface WatchlistRepository {
  read: (userId: string) => Promise<SavedWatchlists | null>;
  initialize: (userId: string, snapshot: SavedWatchlists) => Promise<void>;
  write: (userId: string, snapshot: SavedWatchlists) => Promise<void>;
}

/** RLS enforces ownership in addition to every request's explicit account filter. */
export const createWatchlistRepository = (client: SupabaseClient): WatchlistRepository => ({
  async read(userId) {
    const { data, error } = await client
      .from('user_watchlists')
      .select('lists,active_id')
      .eq('user_id', userId)
      .retry(false)
      .abortSignal(AbortSignal.timeout(15_000))
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const snapshot = parseSavedWatchlists({ lists: data.lists, activeId: data.active_id });
    if (!snapshot) throw new Error('The saved watchlists could not be read.');
    return snapshot;
  },
  async initialize(userId, snapshot) {
    const { error } = await client
      .from('user_watchlists')
      .upsert(
        {
          user_id: userId,
          lists: snapshot.lists,
          active_id: snapshot.activeId,
        },
        { onConflict: 'user_id', ignoreDuplicates: true },
      )
      .retry(false)
      .abortSignal(AbortSignal.timeout(15_000));
    if (error) throw error;
  },
  async write(userId, snapshot) {
    const { error } = await client
      .from('user_watchlists')
      .upsert(
        {
          user_id: userId,
          lists: snapshot.lists,
          active_id: snapshot.activeId,
        },
        { onConflict: 'user_id' },
      )
      .retry(false)
      .abortSignal(AbortSignal.timeout(15_000));
    if (error) throw error;
  },
});
