import type { FinancialsAccessTokenReader } from '../../../../procharts/features/financials/types.ts';

interface SessionResult {
  data: { session: { access_token: string } | null };
  error: unknown;
}

/** The part of the Supabase auth client the reader uses. */
export interface FinancialsSessionSource {
  getSession: () => Promise<SessionResult>;
  refreshSession: () => Promise<SessionResult>;
}

export interface FinancialsAccessTokenOptions {
  loadSessionSource: () => Promise<FinancialsSessionSource>;
  /** Supabase's `isAuthRetryableFetchError`: the account server could not be reached. */
  isRetryableError: (error: unknown) => boolean;
}

/**
 * The Bearer for `/api/financials`. The app's client keeps `autoRefreshToken` off, so the cached
 * session is read first and refreshed only when the route refused it (`forceRefresh`, after a 401).
 *
 * @returns The access token, or `null` when the account is signed out or its refresh token was
 *   refused.
 * @throws When the account server cannot be reached: the poll fails with Retry instead of
 *   reporting a session that may still be valid as signed out.
 */
export function createFinancialsAccessTokenReader({
  loadSessionSource,
  isRetryableError,
}: FinancialsAccessTokenOptions): FinancialsAccessTokenReader {
  return async ({ forceRefresh = false } = {}) => {
    const source = await loadSessionSource();
    const { data, error } = forceRefresh
      ? await source.refreshSession()
      : await source.getSession();
    if (error && isRetryableError(error)) {
      throw new Error('The account server could not be reached.', { cause: error });
    }
    return data.session?.access_token ?? null;
  };
}
