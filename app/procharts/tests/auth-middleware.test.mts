import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { NextRequest } from 'next/server';

const APP_ORIGIN = 'https://charts.example.test';
const RESET_URL = `${APP_ORIGIN}/auth/reset-password`;
const originalNodeEnv = process.env.NODE_ENV;
const originalPublicOrigin = process.env.PROCHARTS_PUBLIC_ORIGIN;

process.env.NODE_ENV = 'production';
process.env.PROCHARTS_PUBLIC_ORIGIN = APP_ORIGIN;

const { middleware } = await import(`../middleware.ts?auth-policy=${Date.now()}`);

after(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalPublicOrigin === undefined) delete process.env.PROCHARTS_PUBLIC_ORIGIN;
  else process.env.PROCHARTS_PUBLIC_ORIGIN = originalPublicOrigin;
});

const jsonRequest = (
  pathname: string,
  method: 'POST' | 'PUT',
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  new NextRequest(`${APP_ORIGIN}${pathname}`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...headers },
    method,
  });

const responseBody = async (response: Response) =>
  (await response.json()) as { code?: string; message?: string };

const assertForwarded = (response: Response) => {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-middleware-next'), '1');
};

test('rejects weak signup passwords before GoTrue', async () => {
  const response = await middleware(
    jsonRequest('/auth/v1/signup', 'POST', {
      email: 'analyst@example.com',
      password: '😀😀😀😀',
    }),
  );

  assert.equal(response.status, 422);
  assert.deepEqual(await responseBody(response), {
    code: 'weak_password',
    message: 'Choose a stronger password that meets the published security standard.',
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/u);
});

test('rejects weak authenticated password updates and forwards strong passwords', async () => {
  const weakResponse = await middleware(jsonRequest('/auth/v1/user', 'PUT', { password: 'short' }));
  assert.equal(weakResponse.status, 422);
  assert.equal((await responseBody(weakResponse)).code, 'weak_password');

  const strongResponse = await middleware(
    jsonRequest('/auth/v1/user', 'PUT', { password: 'G7!vN2@qR9#xT4$mL8%p' }),
  );
  assertForwarded(strongResponse);
});

test('allows only the exact configured recovery request redirect', async () => {
  const wrongResponse = await middleware(
    new NextRequest(
      `${APP_ORIGIN}/auth/v1/recover?redirect_to=${encodeURIComponent(`${APP_ORIGIN}/account`)}`,
      { method: 'POST' },
    ),
  );
  assert.equal(wrongResponse.status, 400);
  assert.equal((await responseBody(wrongResponse)).code, 'invalid_recovery_redirect');

  const validResponse = await middleware(
    new NextRequest(`${APP_ORIGIN}/auth/v1/recover?redirect_to=${encodeURIComponent(RESET_URL)}`, {
      method: 'POST',
    }),
  );
  assertForwarded(validResponse);
});

test('allows only the exact configured recovery verification redirect', async () => {
  const wrongResponse = await middleware(
    new NextRequest(
      `${APP_ORIGIN}/auth/v1/verify?type=recovery&redirect_to=${encodeURIComponent('http://charts.example.test/auth/reset-password')}`,
    ),
  );
  assert.equal(wrongResponse.status, 400);
  assert.equal((await responseBody(wrongResponse)).code, 'invalid_recovery_redirect');

  const validResponse = await middleware(
    new NextRequest(
      `${APP_ORIGIN}/auth/v1/verify?type=recovery&redirect_to=${encodeURIComponent(RESET_URL)}`,
    ),
  );
  assertForwarded(validResponse);
});

test('rejects non-canonical protected Auth paths before rewrites can normalize them', async () => {
  const variants = [
    '/auth/v1/signup/',
    '/auth/v1//signup',
    '/auth/v1/%73ignup',
    '/auth/v1/%2573ignup',
    '/auth/v1/user%2F',
    '/auth/v1/%72ecover',
    '/auth/v1/%76erify',
  ];

  for (const pathname of variants) {
    const response = await middleware(new NextRequest(`${APP_ORIGIN}${pathname}`));
    assert.equal(response.status, 400, pathname);
    assert.equal((await responseBody(response)).code, 'invalid_auth_path', pathname);
  }
});

test('rejects declared and streamed bodies above 16 KiB', async () => {
  const declaredResponse = await middleware(
    jsonRequest(
      '/auth/v1/signup',
      'POST',
      { email: 'analyst@example.com', password: 'short' },
      { 'content-length': String(16 * 1024 + 1) },
    ),
  );
  assert.equal(declaredResponse.status, 413);
  assert.equal((await responseBody(declaredResponse)).code, 'request_too_large');

  const oversizedBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"password":"'));
      controller.enqueue(new Uint8Array(16 * 1024));
      controller.close();
    },
  });
  const streamedRequest = new NextRequest(`${APP_ORIGIN}/auth/v1/signup`, {
    body: oversizedBody,
    // Node's Request implementation requires duplex for a streaming body.
    duplex: 'half',
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  } as RequestInit & { duplex: 'half' });
  const streamedResponse = await middleware(streamedRequest);
  assert.equal(streamedResponse.status, 413);
  assert.equal((await responseBody(streamedResponse)).code, 'request_too_large');
});

test('uses only a loopback request origin as the development fallback', async () => {
  delete process.env.PROCHARTS_PUBLIC_ORIGIN;
  process.env.NODE_ENV = 'development';
  const localReset = 'http://127.0.0.1:3100/auth/reset-password';
  const localResponse = await middleware(
    new NextRequest(
      `http://127.0.0.1:3100/auth/v1/recover?redirect_to=${encodeURIComponent(localReset)}`,
      { headers: { host: '127.0.0.1:3100' }, method: 'POST' },
    ),
  );
  assertForwarded(localResponse);

  const untrustedResponse = await middleware(
    new NextRequest(
      `https://attacker.example/auth/v1/recover?redirect_to=${encodeURIComponent('https://attacker.example/auth/reset-password')}`,
      { method: 'POST' },
    ),
  );
  assert.equal(untrustedResponse.status, 503);
  assert.equal((await responseBody(untrustedResponse)).code, 'recovery_not_configured');
});
