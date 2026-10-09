import { readBearerToken, verifyAccountBearerToken } from './account-bearer-auth.ts';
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
 *
 * The Supabase lookup itself lives in `account-bearer-auth.ts`; this file keeps the
 * backtester's wording and headers.
 */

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

export const backtesterBearerToken = (request: Request): string | null => readBearerToken(request);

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
  const verification = await verifyAccountBearerToken(request, token, clientInfo);
  switch (verification.status) {
    case 'authenticated':
      return { userId: verification.userId };
    case 'unconfigured':
      return {
        response: backtesterErrorResponse(
          'Backtest authentication is not configured on this deployment.',
          503,
        ),
      };
    case 'unavailable':
      return {
        response: backtesterErrorResponse(
          'Backtest authentication is temporarily unavailable.',
          503,
          {
            'retry-after': '30',
          },
        ),
      };
    case 'unauthenticated':
      return {
        response: backtesterErrorResponse('Your session expired. Log in again to backtest.', 401),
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
