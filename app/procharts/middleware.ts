import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { isAuthLoopbackHostname, readCanonicalAuthOrigin } from '@/features/auth/lib/authOrigins';
import { telemetryRoute } from '@/lib/telemetry-event';
import { getPasswordSecurityReport } from '@/features/auth/lib/passwordSecurity';

const MAX_PUBLIC_AUTH_BODY_BYTES = 16 * 1024;
const MAX_AUTH_PATH_DECODE_PASSES = 8;
const POLICY_AUTH_PATHS = new Set([
  '/auth/v1/recover',
  '/auth/v1/signup',
  '/auth/v1/user',
  '/auth/v1/verify',
]);

const configuredSupabaseOrigin = readCanonicalAuthOrigin(
  process.env.NODE_ENV === 'production'
    ? process.env.PROCHARTS_PUBLIC_ORIGIN
    : (process.env.SUPABASE_PUBLIC_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL),
  { allowLoopbackHttp: true },
);

const authConnectSources = [
  "'self'",
  configuredSupabaseOrigin,
  ...(process.env.NODE_ENV === 'development' ? ['ws://localhost:*', 'ws://127.0.0.1:*'] : []),
].filter((source): source is string => Boolean(source));

const AUTH_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'none'",
  `connect-src ${authConnectSources.join(' ')}`,
  "font-src 'self' data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "object-src 'none'",
  // Next hydration and the request-time public Supabase config currently use
  // inline scripts. Keep this scoped to /auth/* and treat it as defense in
  // depth, not as a complete XSS boundary, until the app adopts CSP nonces.
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
].join('; ');

/**
 * The headers that are safe on every route. Applied app-wide.
 *
 * Deliberately excludes three things from the /auth/* set:
 *   - Content-Security-Policy. AUTH_CONTENT_SECURITY_POLICY is `default-src 'self'` with a
 *     Supabase-only connect-src. The chart opens direct WebSockets to stream.binance.com,
 *     fstream/dstream.binance.com and stream.bybit.com (features/chart/lib/crypto-websocket-
 *     coordinator.ts) and loads googletagmanager.com, so that policy would break the live
 *     chart and analytics on contact. A product-wide CSP needs its own allowlist -- see
 *     todo.md.
 *   - Cache-Control/Pragma/Expires. `no-store` on every product page and static response
 *     would remove caching wholesale; it stays scoped to /admin/* and /auth/*.
 *   - Cross-Origin-Opener-Policy/Cross-Origin-Resource-Policy. Both change cross-window and
 *     cross-origin embedding behaviour and want their own verification pass.
 *
 * What remains closes the clickjacking hole (security.md 2), which previously left every
 * product page and all 34 API routes with no X-Frame-Options at all.
 */
const applyBaselineSecurityHeaders = (response: NextResponse) => {
  response.headers.set(
    'Permissions-Policy',
    'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  );
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  }
  return response;
};

const applyAuthSecurityHeaders = (response: NextResponse) => {
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Content-Security-Policy', AUTH_CONTENT_SECURITY_POLICY);
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  response.headers.set('Expires', '0');
  response.headers.set(
    'Permissions-Policy',
    'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  );
  response.headers.set('Pragma', 'no-cache');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  }
  return response;
};

const authPolicyError = (status: number, code: string, message: string) => {
  const response = NextResponse.json({ code, message }, { status });
  return applyAuthSecurityHeaders(response);
};

const readLocalDevelopmentRequestOrigin = (request: NextRequest) => {
  if (process.env.NODE_ENV !== 'development') return null;

  const host = request.headers.get('host');
  const candidates = [host ? `${request.nextUrl.protocol}//${host}` : null, request.nextUrl.origin];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const origin = readCanonicalAuthOrigin(candidate, { allowLoopbackHttp: true });
    if (origin && isAuthLoopbackHostname(new URL(origin).hostname)) return origin;
  }
  return null;
};

const rejectNonCanonicalAuthPolicyPath = (request: NextRequest) => {
  const pathname = request.nextUrl.pathname;
  let decodedPathname = pathname;
  let fullyDecoded = false;

  try {
    for (let pass = 0; pass < MAX_AUTH_PATH_DECODE_PASSES; pass += 1) {
      const nextPathname = decodeURIComponent(decodedPathname);
      if (nextPathname === decodedPathname) {
        fullyDecoded = true;
        break;
      }
      decodedPathname = nextPathname;
    }
  } catch {
    return pathname.startsWith('/auth/v1/')
      ? authPolicyError(400, 'invalid_auth_path', 'Authentication endpoint is invalid.')
      : null;
  }

  if (!fullyDecoded) {
    return pathname.startsWith('/auth/v1/')
      ? authPolicyError(400, 'invalid_auth_path', 'Authentication endpoint is invalid.')
      : null;
  }

  const normalizedPathname = decodedPathname
    .replace(/\\/gu, '/')
    .replace(/\/{2,}/gu, '/')
    .replace(/\/+$/u, '');
  const canonicalPathname = normalizedPathname || '/';

  return POLICY_AUTH_PATHS.has(canonicalPathname) && pathname !== canonicalPathname
    ? authPolicyError(400, 'invalid_auth_path', 'Authentication endpoint is invalid.')
    : null;
};

const readBoundedJsonBody = async (request: NextRequest) => {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.startsWith('application/json')) {
    return {
      response: authPolicyError(
        415,
        'unsupported_media_type',
        'Public authentication requests must use JSON.',
      ),
    } as const;
  }

  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    if (!/^\d+$/u.test(declaredLength)) {
      return {
        response: authPolicyError(
          400,
          'invalid_content_length',
          'Authentication request is invalid.',
        ),
      } as const;
    }
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength > MAX_PUBLIC_AUTH_BODY_BYTES) {
      return {
        response: authPolicyError(413, 'request_too_large', 'Authentication request is too large.'),
      } as const;
    }
  }

  try {
    const body = request.clone().body;
    const reader = body?.getReader();
    const decoder = new TextDecoder();
    let byteLength = 0;
    let text = '';

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        byteLength += value.byteLength;
        if (byteLength > MAX_PUBLIC_AUTH_BODY_BYTES) {
          void reader.cancel().catch(() => undefined);
          return {
            response: authPolicyError(
              413,
              'request_too_large',
              'Authentication request is too large.',
            ),
          } as const;
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }

    const parsedBody = JSON.parse(text) as unknown;
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      throw new Error('invalid body');
    }
    return { body: parsedBody as Record<string, unknown> } as const;
  } catch {
    return {
      response: authPolicyError(400, 'invalid_json', 'Authentication request is invalid.'),
    } as const;
  }
};

const readJwtEmailWithoutTrustingIt = (authorization: string | null) => {
  const token = authorization?.replace(/^Bearer\s+/i, '') ?? '';
  const payload = token.split('.')[1] ?? '';
  if (!payload || payload.length > 4096) return '';

  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = JSON.parse(globalThis.atob(padded)) as Record<string, unknown>;
    return typeof decoded.email === 'string' ? decoded.email : '';
  } catch {
    return '';
  }
};

const enforcePublicPasswordPolicy = async (request: NextRequest) => {
  const isSignup = request.method === 'POST' && request.nextUrl.pathname === '/auth/v1/signup';
  const isUserUpdate = request.method === 'PUT' && request.nextUrl.pathname === '/auth/v1/user';
  if (!isSignup && !isUserUpdate) return null;

  const parsed = await readBoundedJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const password = parsed.body.password;
  if (typeof password !== 'string') return null;

  const metadata =
    parsed.body.data && typeof parsed.body.data === 'object' && !Array.isArray(parsed.body.data)
      ? (parsed.body.data as Record<string, unknown>)
      : null;
  const email =
    typeof parsed.body.email === 'string'
      ? parsed.body.email
      : readJwtEmailWithoutTrustingIt(request.headers.get('authorization'));
  const displayName = typeof metadata?.display_name === 'string' ? metadata.display_name : '';
  const report = getPasswordSecurityReport(password, { displayName, email });

  return report.isValid
    ? null
    : authPolicyError(
        422,
        'weak_password',
        'Choose a stronger password that meets the published security standard.',
      );
};

const enforceRecoveryRedirect = (request: NextRequest) => {
  const isRecoveryRequest =
    request.method === 'POST' && request.nextUrl.pathname === '/auth/v1/recover';
  const isRecoveryVerification =
    request.method === 'GET' &&
    request.nextUrl.pathname === '/auth/v1/verify' &&
    request.nextUrl.searchParams.get('type') === 'recovery';
  if (!isRecoveryRequest && !isRecoveryVerification) return null;

  // Local Docker and browser tests run a production build on loopback HTTP. A
  // non-loopback configured origin must always be HTTPS.
  const configuredApplicationOrigin = readCanonicalAuthOrigin(process.env.PROCHARTS_PUBLIC_ORIGIN, {
    allowLoopbackHttp: true,
  });
  const localDevelopmentOrigin = readLocalDevelopmentRequestOrigin(request);
  const applicationOrigin = configuredApplicationOrigin ?? localDevelopmentOrigin;
  if (!applicationOrigin) {
    return authPolicyError(
      503,
      'recovery_not_configured',
      'Account recovery is not configured on this deployment.',
    );
  }

  const expectedRedirect = new URL('/auth/reset-password', applicationOrigin).toString();
  return request.nextUrl.searchParams.get('redirect_to') === expectedRedirect
    ? null
    : authPolicyError(400, 'invalid_recovery_redirect', 'Recovery destination is not allowed.');
};

export async function middleware(request: NextRequest) {
  const canonicalPathResponse = rejectNonCanonicalAuthPolicyPath(request);
  if (canonicalPathResponse) return canonicalPathResponse;

  const passwordPolicyResponse = await enforcePublicPasswordPolicy(request);
  if (passwordPolicyResponse) return passwordPolicyResponse;

  const recoveryRedirectResponse = enforceRecoveryRedirect(request);
  if (recoveryRedirectResponse) return recoveryRedirectResponse;

  const requestId = crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);
  requestHeaders.set('x-procharts-route', telemetryRoute(request.nextUrl.pathname));
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('x-request-id', requestId);
  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith('/auth/')) {
    return applyAuthSecurityHeaders(response);
  }

  // Authenticated surfaces stay uncacheable; the rest of the app keeps normal caching.
  if (pathname.startsWith('/admin')) {
    response.headers.set('Cache-Control', 'no-store');
  }

  return applyBaselineSecurityHeaders(response);
}

export const config = {
  // Everything except Next's build output, the image optimizer, and static files served
  // from public/. Those need no security headers and would only pay the middleware cost.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.[^/]+$).*)'],
};
