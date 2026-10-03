import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  SUPABASE_PUBLIC_CONFIG_GLOBAL,
  type SupabasePublicConfig,
} from '@/features/auth/lib/supabasePublicConfig';

let browserClient: SupabaseClient | null = null;
const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const RECOVERY_REQUEST_TIMEOUT_MS = 10_000;

type FetchInput = Parameters<typeof globalThis.fetch>[0];
type FetchInit = Parameters<typeof globalThis.fetch>[1];

const getRequestSignal = (input: FetchInput, init?: FetchInit) => {
  if (init?.signal) return init.signal;
  return typeof Request !== 'undefined' && input instanceof Request ? input.signal : null;
};

const fetchWithTimeout = async (input: FetchInput, init: FetchInit, timeoutMs: number) => {
  const controller = new AbortController();
  const upstreamSignal = getRequestSignal(input, init);
  const abortFromUpstream = () => controller.abort();
  if (upstreamSignal?.aborted) controller.abort();
  else upstreamSignal?.addEventListener('abort', abortFromUpstream, { once: true });
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await globalThis.fetch(input, { ...init, signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timeout);
    upstreamSignal?.removeEventListener('abort', abortFromUpstream);
  }
};

const isAuthApiRequest = (input: FetchInput) => {
  const requestUrl = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
  return requestUrl.includes('/auth/v1/');
};

const fetchWithAuthTimeout = (input: FetchInput, init?: FetchInit) =>
  isAuthApiRequest(input)
    ? fetchWithTimeout(input, init, AUTH_REQUEST_TIMEOUT_MS)
    : globalThis.fetch(input, init);

/**
 * Read the values the server published into the page, falling back to whatever
 * the build inlined only when `NODE_ENV` is not `production` (`next dev`).
 *
 * Read lazily rather than at module scope so the lookup cannot race the inline
 * script, and so a deployment that wires Supabase up later does not need the
 * bundle rebuilt. Production builds (the VM, the Docker evaluation image and
 * CI's e2e run under `next start`) never use the `NEXT_PUBLIC_*` fallback: they
 * return null unless the server published a config, whose URL comes from
 * `PROCHARTS_PUBLIC_ORIGIN`.
 */
const readPublicConfig = (): SupabasePublicConfig | null => {
  const injected = (window as unknown as Record<string, unknown>)[SUPABASE_PUBLIC_CONFIG_GLOBAL] as
    | SupabasePublicConfig
    | undefined;

  if (injected?.url && injected.publishableKey) {
    return injected;
  }

  // Production must receive the server-validated same-origin gateway config.
  // Build-time fallbacks could point around the middleware policy boundary.
  if (process.env.NODE_ENV === 'production') return null;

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

  browserClient = createClient(config.url, config.publishableKey, {
    global: { fetch: fetchWithAuthTimeout },
  });
  return browserClient;
};

/**
 * Isolated client for the password-recovery page. Recovery access and refresh
 * tokens must never replace the user's normal tab session, reach localStorage,
 * auto-refresh, or broadcast to other tabs.
 */
export const createSupabaseRecoveryClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined') return null;

  const config = readPublicConfig();
  if (!config) return null;

  return createClient(config.url, config.publishableKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      fetch: (input, init) => fetchWithTimeout(input, init, RECOVERY_REQUEST_TIMEOUT_MS),
      headers: { 'X-Client-Info': 'procharting-password-recovery' },
    },
  });
};
