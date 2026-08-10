import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let browserClient: SupabaseClient | null = null;

/**
 * One GoTrue client per tab. The chart page, the scanner and the auth dialog all
 * read the same session, and creating a second client makes Supabase warn about
 * duplicate storage listeners, so the instance is memoized at module scope.
 *
 * Returns null when the deployment has no Supabase env wired up — callers show
 * "Accounts are not connected on this deployment yet." instead of throwing.
 */
export const getSupabaseBrowserClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined' || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return null;
  }

  if (browserClient === null) {
    browserClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  }

  return browserClient;
};
