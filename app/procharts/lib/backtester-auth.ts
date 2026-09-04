import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';
import { apiErrorResponse } from './api-error.ts';

/**
 * Supabase bearer verification for the backtester routes.
 *
 * Extracted from `app/api/backtester/runs/route.ts`, which was the only route
 * that checked anything: every `/api/backtester/runs/[id]/*` route tested the
 * UUID format and nothing else, so an anonymous caller holding a run id could
 * read results or cancel someone else's run.
 *
 * This is authentication, not authorization. Nothing records which user owns a
 * run — `proxyBacktesterService` never forwards the caller's identity and
 * `CreateBacktesterRunBody` has no user field — so a run id is still a
 * capability among account holders. Closing that needs a run → user record;
 * see the follow-up in `todo.md`.
 */

const AUTH_TIMEOUT_MS = 5_000;

export interface BacktesterAuthFailure {
  response: Response;
  userId?: undefined;
}

export interface BacktesterAuthSuccess {
  response?: undefined;
  userId: string;
}

export type BacktesterAuthResult = BacktesterAuthFailure | BacktesterAuthSuccess;

export const backtesterErrorResponse = (
  message: string,
  status: number,
  headers: HeadersInit = {},
) =>
  apiErrorResponse(message, status, {
    headers: {
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

export const backtesterBearerToken = (request: Request): string | null => {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization?.toLowerCase().startsWith('bearer ')) return null;
  return authorization.slice('bearer '.length).trim() || null;
};

/**
 * Verifies a Supabase access token. `clientInfo` names the caller in the
 * `X-Client-Info` header so the auth logs still distinguish a run creation from
 * a poll.
 */
export const verifyBacktesterToken = async (
  request: Request,
  token: string,
  clientInfo: string,
): Promise<BacktesterAuthResult> => {
  const supabaseUrl = getFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const publishableKey = getFirstEnv(
    'SUPABASE_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  );
  if (!supabaseUrl || !publishableKey) {
    return {
      response: backtesterErrorResponse(
        'Backtest authentication is not configured on this deployment.',
        503,
      ),
    };
  }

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
      if (
        isAuthRetryableFetchError(error) ||
        (typeof error?.status === 'number' && (error.status === 0 || error.status >= 500))
      ) {
        return {
          response: backtesterErrorResponse(
            'Backtest authentication is temporarily unavailable.',
            503,
            { 'retry-after': '30' },
          ),
        };
      }
      return {
        response: backtesterErrorResponse('Your session expired. Log in again to backtest.', 401),
      };
    }
    return { userId: data.user.id };
  } catch {
    return {
      response: backtesterErrorResponse('Backtest authentication is temporarily unavailable.', 503, {
        'retry-after': '30',
      }),
    };
  }
};

/**
 * The whole check for the run-scoped routes: a bearer token must be present and
 * must verify. `runs/route.ts` does not use this — it interleaves its own
 * concurrency reservations between the two halves — and calls the pieces above.
 */
export const authenticateBacktesterRequest = async (
  request: Request,
  clientInfo: string,
): Promise<BacktesterAuthResult> => {
  const token = backtesterBearerToken(request);
  if (!token) {
    return { response: backtesterErrorResponse('Log in to use the backtester.', 401) };
  }
  return verifyBacktesterToken(request, token, clientInfo);
};
