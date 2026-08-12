import { isIP } from 'node:net';

import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';

import { BACKTESTER_CREATE_MAX_BODY_BYTES, proxyBacktesterService } from '@/lib/backtester-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CREATE_RATE_WINDOW_MS = 5 * 60 * 1_000;
const MAX_CREATES_PER_USER_WINDOW = 8;
const MAX_CREATES_PER_IP_WINDOW = 30;
const MAX_CREATES_GLOBAL_WINDOW = 120;
const MAX_CONCURRENT_CREATES = 4;
const MAX_CONCURRENT_CREATES_PER_IP = 2;
const AUTH_TIMEOUT_MS = 5_000;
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

const errorResponse = (message: string, status: number, headers: HeadersInit = {}) =>
  Response.json(
    { error: message },
    {
      headers: {
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        ...headers,
      },
      status,
    },
  );

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

const bearerToken = (request: Request): string | null => {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization?.toLowerCase().startsWith('bearer ')) return null;
  return authorization.slice('bearer '.length).trim() || null;
};

const discardRequestBody = (request: Request): void => {
  void request.body?.cancel().catch(() => {});
};

const authenticateCreate = async (
  request: Request,
  token: string,
): Promise<{ response?: Response; userId?: string }> => {
  const supabaseUrl = getFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const publishableKey = getFirstEnv(
    'SUPABASE_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  );
  if (!supabaseUrl || !publishableKey) {
    return {
      response: errorResponse('Backtest authentication is not configured on this deployment.', 503),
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
        headers: { 'X-Client-Info': 'procharting-backtester-create' },
      },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      if (
        isAuthRetryableFetchError(error) ||
        (typeof error?.status === 'number' && (error.status === 0 || error.status >= 500))
      ) {
        return {
          response: errorResponse('Backtest authentication is temporarily unavailable.', 503, {
            'retry-after': '30',
          }),
        };
      }
      return { response: errorResponse('Your session expired. Log in again to backtest.', 401) };
    }
    return { userId: data.user.id };
  } catch {
    return {
      response: errorResponse('Backtest authentication is temporarily unavailable.', 503, {
        'retry-after': '30',
      }),
    };
  }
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

  const token = bearerToken(request);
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

  let authentication: Awaited<ReturnType<typeof authenticateCreate>>;
  try {
    authentication = await authenticateCreate(request, token);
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
