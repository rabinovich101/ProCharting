import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchAuthConfig } from '../features/auth/api/auth-config-api.ts';
import { createAuthFetch } from '../features/auth/lib/auth-fetch.ts';
import { getAuthApiOrigin, validateAuthConfig } from '../features/auth/lib/auth-config.ts';

const origin = 'https://procharts.thefiscalwire.com';
const publicKey = 'sb_publishable_native_test';
const jwt = (role: string) =>
  ['header', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'signature'].join('.');

test('only secure canonical API origins and public project keys are accepted', () => {
  assert.equal(getAuthApiOrigin(''), origin);
  assert.equal(getAuthApiOrigin('http://127.0.0.1:8081/'), 'http://127.0.0.1:8081');
  for (const invalid of [
    'http://untrusted.test',
    'https://user:secret@example.com',
    `${origin}/auth`,
    `${origin}?key=value`,
  ]) {
    assert.throws(() => getAuthApiOrigin(invalid));
  }
  for (const publishableKey of [publicKey, jwt('anon')]) {
    assert.deepEqual(validateAuthConfig({ url: origin, publishableKey }, origin), {
      url: origin,
      publishableKey,
    });
  }
  for (const publishableKey of [
    jwt('service_role'),
    jwt('authenticated'),
    'sb_secret_private',
    'not-a-key',
    null,
  ]) {
    assert.throws(() => validateAuthConfig({ url: origin, publishableKey }, origin));
  }
  assert.throws(() =>
    validateAuthConfig({ url: 'https://other-project.test', publishableKey: publicKey }, origin),
  );
});

test('public build override validates without contacting any server', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch');
  assert.deepEqual(await fetchAuthConfig({ apiOrigin: origin, publishableKey: publicKey }), {
    url: origin,
    publishableKey: publicKey,
  });
  await assert.rejects(fetchAuthConfig({ apiOrigin: origin, publishableKey: jwt('service_role') }));
  assert.equal(requests.mock.callCount(), 0);
});

test('config discovery stays on the expected native or preview gateway and never sends credentials', async (t) => {
  const calls: Array<{ input: unknown; init: RequestInit | undefined }> = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    calls.push({ input, init });
    return Response.json({ url: origin, publishableKey: publicKey, serviceRoleKey: 'ignored' });
  });
  const native = await fetchAuthConfig({ apiOrigin: origin, publishableKey: '' });
  const web = await fetchAuthConfig({ apiOrigin: origin, publishableKey: '', web: true });
  assert.deepEqual(native, { url: origin, publishableKey: publicKey });
  assert.deepEqual(web, native);
  assert.deepEqual(
    calls.map(({ input }) => input),
    [`${origin}/api/auth/config`, '/api/auth/config'],
  );
  assert.ok(
    calls.every(
      ({ init }) => init?.credentials === 'omit' && init.redirect === 'error' && !init.headers,
    ),
  );
});

test('config service failures, unsafe responses and cancellation do not become a client', async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 503 }),
  );
  await assert.rejects(fetchAuthConfig({ apiOrigin: origin, publishableKey: '' }));
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ url: origin, publishableKey: jwt('service_role') }),
  );
  await assert.rejects(fetchAuthConfig({ apiOrigin: origin, publishableKey: '' }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fetchAuthConfig({ apiOrigin: origin, publishableKey: '', signal: controller.signal }),
  );
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('auth fetch refuses credential requests outside the configured gateway and forbids redirects', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const authFetch = createAuthFetch(origin);
  await assert.rejects(authFetch('https://other-project.test/auth/v1/token'));
  await assert.rejects(authFetch(`${origin}/rest/v1/users`));
  assert.equal(requests.mock.callCount(), 0);
  await authFetch(`${origin}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { authorization: 'Bearer public-test' },
    body: '{"password":"test-only"}',
  });
  const options = requests.mock.calls[0]?.arguments[1] as RequestInit;
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.body, '{"password":"test-only"}');
});

test('auth requests abort on both caller cancellation and the bounded request timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals: AbortSignal[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    assert.ok(init?.signal);
    const signal = init.signal;
    signals.push(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
        once: true,
      });
    });
  };
  const authFetch = createAuthFetch(origin, fakeFetch);
  const timeout = authFetch(`${origin}/auth/v1/user`);
  t.mock.timers.tick(15_000);
  await assert.rejects(timeout, { name: 'AbortError' });
  const controller = new AbortController();
  const cancellation = authFetch(`${origin}/auth/v1/user`, { signal: controller.signal });
  controller.abort();
  await assert.rejects(cancellation, { name: 'AbortError' });
  assert.ok(signals.every((signal) => signal.aborted));
});
