import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { authenticateHealthToken } from '@/lib/health-token-auth';

const HEALTH_RATE_WINDOW_MS = 60_000;
const HEALTH_TOKEN_REQUEST_LIMIT = 60;

export const HEALTH_API_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Authorization',
};

/** Apply to transport errors as well as successful snapshots. */
export function protectHealthResponse(response: Response): Response {
  response.headers.set('Cache-Control', HEALTH_API_HEADERS['Cache-Control']);
  const vary = response.headers.get('Vary');
  response.headers.set('Vary', vary ? `${vary}, Authorization` : 'Authorization');
  return response;
}

/** Tokens authorize only this read boundary; admin cookies are deliberately not accepted. */
export async function authorizeHealthRead(request: Request): Promise<Response | null> {
  const admission = await admitAnonymousRequest(request, {
    group: 'health-token-auth',
    whenAddressUnknown: 'share-bucket',
    leaseTtlMs: HEALTH_RATE_WINDOW_MS,
    limit: 120,
    windowMs: HEALTH_RATE_WINDOW_MS,
  });
  if (admission.status === 'rejected') return protectHealthResponse(admission.response);

  try {
    const authentication = await authenticateHealthToken(request);
    if (authentication.status !== 'authenticated') {
      if (authentication.status === 'unauthorized') {
        return apiErrorResponse('A valid health access token is required.', 401, {
          headers: { ...HEALTH_API_HEADERS, 'WWW-Authenticate': 'Bearer realm="health"' },
        });
      }
      return apiErrorResponse('Token verification is temporarily unavailable.', 503, {
        headers: HEALTH_API_HEADERS,
      });
    }

    const tokenAdmission = await distributedAdmission.acquire({
      group: 'health-token-read',
      leaseTtlMs: HEALTH_RATE_WINDOW_MS,
      concurrency: [],
      rates: [
        {
          identity: authentication.tokenId,
          scope: 'token',
          limit: HEALTH_TOKEN_REQUEST_LIMIT,
          windowMs: HEALTH_RATE_WINDOW_MS,
        },
      ],
    });
    if (tokenAdmission.status === 'acquired') {
      await tokenAdmission.release();
      return null;
    }
    return apiErrorResponse(
      tokenAdmission.status === 'denied'
        ? 'Health access token rate limit reached. Retry in one minute.'
        : 'Request protection is temporarily unavailable.',
      tokenAdmission.status === 'denied' ? 429 : 503,
      {
        headers: {
          ...HEALTH_API_HEADERS,
          'Retry-After': '60',
          'X-RateLimit-Limit': String(HEALTH_TOKEN_REQUEST_LIMIT),
          'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + 60),
        },
      },
    );
  } finally {
    await admission.release();
  }
}
