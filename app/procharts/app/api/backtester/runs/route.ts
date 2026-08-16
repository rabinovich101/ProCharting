import { isIP } from 'node:net';

import {
  backtesterBearerToken,
  backtesterErrorResponse,
  verifyBacktesterToken,
} from '@/lib/backtester-auth';
import { BACKTESTER_CREATE_MAX_BODY_BYTES, proxyBacktesterService } from '@/lib/backtester-service';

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

let activeCreates = 0;
const activeCreateUsers = new Set<string>();
const activeCreateIps = new Map<string, number>();
const createUserAttempts = new Map<string, number[]>();
const createIpAttempts = new Map<string, number[]>();
let createGlobalAttempts: number[] = [];
let activeAuthentications = 0;
const activeAuthenticationIps = new Map<string, number>();
const authenticationIpAttempts = new Map<string, number[]>();
let authenticationGlobalAttempts: number[] = [];

const errorResponse = backtesterErrorResponse;

const discardRequestBody = (request: Request): void => {
  void request.body?.cancel().catch(() => {});
};

const clientAddress = (request: Request): string => {
  const trustedHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!trustedHeader || !/^[a-z0-9-]+$/.test(trustedHeader)) return 'unknown';
  const address = request.headers.get(trustedHeader)?.trim() ?? '';
  return isIP(address) ? address : 'unknown';
};

const pruneAttempts = (attempts: Map<string, number[]>, now: number, windowMs: number) => {
  for (const [key, timestamps] of attempts) {
    const recent = timestamps.filter((timestamp) => timestamp > now - windowMs);
    if (recent.length > 0) attempts.set(key, recent);
    else attempts.delete(key);
  }
};

const reserveAuthentication = (ip: string): (() => void) | null => {
  const now = Date.now();
  pruneAttempts(authenticationIpAttempts, now, AUTH_RATE_WINDOW_MS);
  authenticationGlobalAttempts = authenticationGlobalAttempts.filter(
    (timestamp) => timestamp > now - AUTH_RATE_WINDOW_MS,
  );
  const ipAttempts = authenticationIpAttempts.get(ip) ?? [];
  if (
    activeAuthentications >= MAX_CONCURRENT_AUTHS ||
    (activeAuthenticationIps.get(ip) ?? 0) >= MAX_CONCURRENT_AUTHS_PER_IP ||
    ipAttempts.length >= MAX_AUTH_ATTEMPTS_PER_IP_WINDOW ||
    authenticationGlobalAttempts.length >= MAX_AUTH_ATTEMPTS_GLOBAL_WINDOW
  ) {
    return null;
  }

  authenticationIpAttempts.set(ip, [...ipAttempts, now]);
  authenticationGlobalAttempts.push(now);
  activeAuthentications += 1;
  activeAuthenticationIps.set(ip, (activeAuthenticationIps.get(ip) ?? 0) + 1);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeAuthentications = Math.max(0, activeAuthentications - 1);
    const activeForIp = (activeAuthenticationIps.get(ip) ?? 1) - 1;
    if (activeForIp > 0) activeAuthenticationIps.set(ip, activeForIp);
    else activeAuthenticationIps.delete(ip);
  };
};

const reserveCreate = (userId: string, ip: string): (() => void) | null => {
  const now = Date.now();
  pruneAttempts(createUserAttempts, now, CREATE_RATE_WINDOW_MS);
  pruneAttempts(createIpAttempts, now, CREATE_RATE_WINDOW_MS);
  createGlobalAttempts = createGlobalAttempts.filter(
    (timestamp) => timestamp > now - CREATE_RATE_WINDOW_MS,
  );
  const userAttempts = createUserAttempts.get(userId) ?? [];
  const ipAttempts = createIpAttempts.get(ip) ?? [];
  if (
    activeCreateUsers.has(userId) ||
    activeCreates >= MAX_CONCURRENT_CREATES ||
    (activeCreateIps.get(ip) ?? 0) >= MAX_CONCURRENT_CREATES_PER_IP ||
    userAttempts.length >= MAX_CREATES_PER_USER_WINDOW ||
    ipAttempts.length >= MAX_CREATES_PER_IP_WINDOW ||
    createGlobalAttempts.length >= MAX_CREATES_GLOBAL_WINDOW
  ) {
    return null;
  }

  createUserAttempts.set(userId, [...userAttempts, now]);
  createIpAttempts.set(ip, [...ipAttempts, now]);
  createGlobalAttempts.push(now);
  activeCreateUsers.add(userId);
  activeCreates += 1;
  activeCreateIps.set(ip, (activeCreateIps.get(ip) ?? 0) + 1);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeCreateUsers.delete(userId);
    activeCreates = Math.max(0, activeCreates - 1);
    const activeForIp = (activeCreateIps.get(ip) ?? 1) - 1;
    if (activeForIp > 0) activeCreateIps.set(ip, activeForIp);
    else activeCreateIps.delete(ip);
  };
};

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

  const ip = clientAddress(request);
  const releaseAuthentication = reserveAuthentication(ip);
  if (!releaseAuthentication) {
    discardRequestBody(request);
    return errorResponse(
      'Backtest authentication limit reached. Wait a minute and try again.',
      429,
      {
        'retry-after': '60',
      },
    );
  }

  let authentication: Awaited<ReturnType<typeof verifyBacktesterToken>>;
  try {
    authentication = await verifyBacktesterToken(
      request,
      token,
      'procharting-backtester-create',
    );
  } finally {
    releaseAuthentication();
  }
  if (authentication.response || !authentication.userId) {
    discardRequestBody(request);
    return authentication.response ?? errorResponse('Log in to create a backtest run.', 401);
  }

  const release = reserveCreate(authentication.userId, ip);
  if (!release) {
    discardRequestBody(request);
    return errorResponse('Backtest creation limit reached. Wait a minute and try again.', 429, {
      'retry-after': '60',
    });
  }

  try {
    return await proxyBacktesterService({ method: 'POST', path: '/backtests', request });
  } finally {
    release();
  }
}
