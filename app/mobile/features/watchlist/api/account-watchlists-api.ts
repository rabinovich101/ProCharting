import {
  parseSavedWatchlists,
  type SavedWatchlists,
} from '../../../../procharts/types/saved-watchlists';
import { getMobileAuthClient } from '../../auth/lib/mobile-auth-client';

/** Read only this signed-in owner's library through the shared gateway and database RLS. */
export async function fetchAccountWatchlists(
  userId: string,
  signal: AbortSignal,
): Promise<SavedWatchlists> {
  const { supabase } = await getMobileAuthClient();
  if (signal.aborted) throw new Error('Watchlist request cancelled.');
  const { data, error } = await supabase
    .from('user_watchlists')
    .select('lists,active_id')
    .eq('user_id', userId)
    .abortSignal(signal)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { lists: [], activeId: null };
  const row: unknown = data;
  if (typeof row !== 'object' || row === null || !('lists' in row) || !('active_id' in row))
    throw new Error('Invalid account watchlist response.');
  const saved = parseSavedWatchlists({ lists: row.lists, activeId: row.active_id });
  if (!saved) throw new Error('Invalid account watchlist response.');
  return saved;
}
