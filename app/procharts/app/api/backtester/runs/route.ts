import {
  backtesterBearerToken,
  backtesterErrorResponse,
  verifyBacktesterToken,
} from '@/lib/backtester-auth';
import { BACKTESTER_CREATE_MAX_BODY_BYTES, proxyBacktesterService } from '@/lib/backtester-service';
import { distributedAdmission, type AdmissionResult } from '@/lib/distributed-admission';
import { trustedClientAddress } from '@/lib/trusted-client-address';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CREATE_RATE_WINDOW_MS = 5 * 60 * 1_000;
const MAX_CREATES_PER_USER_WINDOW = 8;
const MAX_CREATES_PER_IP_WINDOW = 30;
const MAX_CREATES_GLOBAL_WINDOW = 120;
const MAX_CONCURRENT_CREATES = 4;
const MAX_CONCURRENT_CREATES_PER_IP = 2;
const AUTH_RATE_WINDOW_MS = 60_000;
const MAX_AUTH_ATTEMPTS_PER_IP_WINDOW = 20;
const MAX_AUTH_ATTEMPTS_GLOBAL_WINDOW = 100;
const MAX_CONCURRENT_AUTHS = 8;
const MAX_CONCURRENT_AUTHS_PER_IP = 2;

const errorResponse = backtesterErrorResponse;

const discardRequestBody = (request: Request): void => {
  void request.body?.cancel().catch(() => {});
};

const admissionError = (result: AdmissionResult, operation: string, retryAfter: string) =>
  result.status === 'unavailable'
    ? errorResponse(`${operation} protection is temporarily unavailable.`, 503, {
        'retry-after': retryAfter,
      })
    : errorResponse(`${operation} limit reached. Wait a minute and try again.`, 429, {
        'retry-after': retryAfter,
      });

export async function POST(request: Request) {
  const declaredLength = request.headers.get('content-length');
  if (
    declaredLength !== null &&
    /^\d+$/.test(declaredLength) &&
    BigInt(declaredLength) > BACKTESTER_CREATE_MAX_BODY_BYTES
  ) {
    discardRequestBody(request);
    return errorResponse(
      `Backtest requests are limited to ${BACKTESTER_CREATE_MAX_BODY_BYTES.toLocaleString('en-US')} bytes.`,
      413,
    );
  }

  const token = backtesterBearerToken(request);
  if (!token) {
    discardRequestBody(request);
    return errorResponse('Log in to create a backtest run.', 401);
  }

  const ip = trustedClientAddress(request.headers);
  const authenticationAdmission = await distributedAdmission.acquire({
    group: 'backtester-auth',
    leaseTtlMs: 30_000,
    rates: [
      {
        identity: ip,
        limit: MAX_AUTH_ATTEMPTS_PER_IP_WINDOW,
        scope: 'ip',
        windowMs: AUTH_RATE_WINDOW_MS,
      },
      {
        identity: 'global',
        limit: MAX_AUTH_ATTEMPTS_GLOBAL_WINDOW,
        scope: 'global',
        windowMs: AUTH_RATE_WINDOW_MS,
      },
    ],
    concurrency: [
      { identity: ip, limit: MAX_CONCURRENT_AUTHS_PER_IP, scope: 'ip' },
      { identity: 'global', limit: MAX_CONCURRENT_AUTHS, scope: 'global' },
    ],
  });
  if (authenticationAdmission.status !== 'acquired') {
    discardRequestBody(request);
    return admissionError(authenticationAdmission, 'Backtest authentication', '60');
  }

  let authentication: Awaited<ReturnType<typeof verifyBacktesterToken>>;
  try {
    authentication = await verifyBacktesterToken(request, token, 'procharting-backtester-create');
  } finally {
    await authenticationAdmission.release();
  }
  if (authentication.response || !authentication.userId) {
    discardRequestBody(request);
    return authentication.response ?? errorResponse('Log in to create a backtest run.', 401);
  }

  const createAdmission = await distributedAdmission.acquire({
    group: 'backtester-create',
    leaseTtlMs: 60_000,
    rates: [
      {
        identity: authentication.userId,
        limit: MAX_CREATES_PER_USER_WINDOW,
        scope: 'user',
        windowMs: CREATE_RATE_WINDOW_MS,
      },
      {
        identity: ip,
        limit: MAX_CREATES_PER_IP_WINDOW,
        scope: 'ip',
        windowMs: CREATE_RATE_WINDOW_MS,
      },
      {
        identity: 'global',
        limit: MAX_CREATES_GLOBAL_WINDOW,
        scope: 'global',
        windowMs: CREATE_RATE_WINDOW_MS,
      },
    ],
    concurrency: [
      { identity: authentication.userId, limit: 1, scope: 'user' },
      { identity: ip, limit: MAX_CONCURRENT_CREATES_PER_IP, scope: 'ip' },
      { identity: 'global', limit: MAX_CONCURRENT_CREATES, scope: 'global' },
    ],
  });
  if (createAdmission.status !== 'acquired') {
    discardRequestBody(request);
    return admissionError(createAdmission, 'Backtest creation', '60');
  }

  try {
    return await proxyBacktesterService({ method: 'POST', path: '/backtests', request });
  } finally {
    await createAdmission.release();
  }
}
