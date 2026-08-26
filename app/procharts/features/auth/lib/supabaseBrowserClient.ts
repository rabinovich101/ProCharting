import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  SUPABASE_PUBLIC_CONFIG_GLOBAL,
  type SupabasePublicConfig,
} from '@/features/auth/lib/supabasePublicConfig';

let browserClient: SupabaseClient | null = null;

/**
 * Read the values the server published into the page, falling back to whatever
 * the build inlined.
 *
 * Read lazily rather than at module scope so the lookup cannot race the inline
 * script, and so a deployment that wires Supabase up later does not need the
 * bundle rebuilt. The fallback keeps local dev, the e2e harness and the Docker
 * evaluation image working unchanged — all three supply `NEXT_PUBLIC_*`.
 */
const readPublicConfig = (): SupabasePublicConfig | null => {
  const injected = (window as unknown as Record<string, unknown>)[
    SUPABASE_PUBLIC_CONFIG_GLOBAL
  ] as SupabasePublicConfig | undefined;

  if (injected?.url && injected.publishableKey) {
    return injected;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  return url && publishableKey ? { url, publishableKey } : null;
};

/**
 * One GoTrue client per tab. The chart page, the scanner and the auth dialog all
 * read the same session, and creating a second client makes Supabase warn about
 * duplicate storage listeners, so the instance is memoized at module scope.
 *
 * Returns null when the deployment has no Supabase env wired up — callers show
 * "Accounts are not connected on this deployment yet." instead of throwing.
 */
export const getSupabaseBrowserClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  if (browserClient !== null) {
    return browserClient;
  }

  const config = readPublicConfig();
  if (!config) {
    return null;
  }

  browserClient = createClient(config.url, config.publishableKey);
  return browserClient;
};
