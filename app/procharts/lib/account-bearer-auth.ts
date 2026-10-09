import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';

/**
 * Supabase access-token verification for routes that take `Authorization: Bearer <token>`
 * instead of a cookie session: the backtester, telemetry and financials.
 *
 * It answers who the caller is, not what they may do, and builds no response: each route words
 * its own 401 and 503 messages. Kept free of `server-only` and `@/` imports because the
 * backtester tests load it under plain Node with only a handful of aliases.
 */

const AUTH_TIMEOUT_MS = 5_000;

export type AccountBearerVerification =
  | { status: 'authenticated'; userId: string }
  /** GoTrue rejected the token: expired, revoked or forged. */
  | { status: 'unauthenticated' }
  /** No Supabase URL or publishable key on this deployment. */
  | { status: 'unconfigured' }
  /** GoTrue did not answer, or answered with a server error. */
  | { status: 'unavailable' };

/** Read per call, not at module scope: tests and the standalone server set them after import. */
const readFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

export const readBearerToken = (request: Request): string | null => {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization?.toLowerCase().startsWith('bearer ')) return null;
  return authorization.slice('bearer '.length).trim() || null;
};

/**
 * Asks GoTrue who owns `token`. `clientInfo` goes out as `X-Client-Info` so the auth logs tell
 * the calling routes apart. The lookup stops when the caller disconnects or after 5 s.
 */
export const verifyAccountBearerToken = async (
  request: Request,
  token: string,
  clientInfo: string,
): Promise<AccountBearerVerification> => {
  const supabaseUrl = readFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const publishableKey = readFirstEnv(
    'SUPABASE_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  );
  if (!supabaseUrl || !publishableKey) return { status: 'unconfigured' };

  try {
    const supabase = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: (input, init) => {
          const signals = [request.signal, AbortSignal.timeout(AUTH_TIMEOUT_MS)];
          if (init?.signal) signals.push(init.signal);
          return globalThis.fetch(input, { ...init, signal: AbortSignal.any(signals) });
        },
        headers: { 'X-Client-Info': clientInfo },
      },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      const serverFailure =
        isAuthRetryableFetchError(error) ||
        (typeof error?.status === 'number' && (error.status === 0 || error.status >= 500));
      return { status: serverFailure ? 'unavailable' : 'unauthenticated' };
    }
    return { status: 'authenticated', userId: data.user.id };
  } catch {
    return { status: 'unavailable' };
  }
};
