import assert from 'node:assert/strict';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import test from 'node:test';
import { createClient, processLock } from '@supabase/supabase-js';

import {
  createMobileOAuthClient,
  readOAuthCallback,
  runMobileOAuth,
  secureOAuthUrl,
} from '../features/auth/lib/oauth-flow.ts';

const origin = 'https://procharts.thefiscalwire.com';
const state = 'ab'.repeat(32);
const sha256 = async (value: string): Promise<string> =>
  createHash('sha256').update(value).digest('base64');
const callback = (attemptState = state, code = 'single-use-code'): string =>
  `procharting://auth/callback?state=${attemptState}&code=${code}`;
const user = {
  id: '00000000-0000-4000-8000-000000000012',
  aud: 'authenticated',
  email: 'oauth-test@example.com',
  app_metadata: {},
  user_metadata: { full_name: 'Shared Website Account' },
  created_at: '2026-01-01T00:00:00Z',
};
const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const accessToken = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
  sub: user.id,
  exp: Math.floor(Date.now() / 1000) + 3600,
})}.test-signature`;
const session = {
  access_token: accessToken,
  refresh_token: 'private-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function setup(provider: 'google' | 'github' = 'google') {
  const storage = new Map<string, string>();
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const browserUrls: URL[] = [];
  const controller = new AbortController();
  const opened = deferred<void>();
  let dismissals = 0;
  let exchangeFailure = false;
  let userFailure = false;
  let storageFailure = false;
  let exchangeGate: Promise<void> | null = null;
  let browserResult: { type: string; url?: string } | null = null;
  let browserGate: Promise<{ type: string; url?: string }> | null = null;
  const upstream: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    requests.push({ url, body });
    if (url.includes('grant_type=pkce')) {
      await exchangeGate;
      const expected = createHash('sha256').update(body.code_verifier).digest('base64url');
      assert.equal(browserUrls.at(-1)?.searchParams.get('code_challenge'), expected);
      assert.equal(body.auth_code, 'single-use-code');
      return exchangeFailure
        ? Response.json(
            { message: 'Code expired', error_code: 'flow_state_expired' },
            { status: 400 },
          )
        : Response.json(session);
    }
    if (url.includes('/user'))
      return userFailure
        ? Response.json({ message: 'Invalid session' }, { status: 401 })
        : Response.json(user);
    return Response.json({});
  };
  const mainClient = createClient(origin, 'sb_publishable_oauth_test', {
    auth: {
      storageKey: `test-main-${provider}-${randomBytes(4).toString('hex')}`,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => {
          if (storageFailure) throw new Error('Secure storage unavailable');
          storage.set(key, value);
        },
        removeItem: (key) => {
          storage.delete(key);
        },
      },
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      lock: processLock,
    },
    global: { fetch: upstream },
  });
  const options = {
    mainClient,
    websiteOrigin: origin,
    provider,
    signal: controller.signal,
    createClient: (attemptState: string, signal: AbortSignal) =>
      createMobileOAuthClient(origin, 'sb_publishable_oauth_test', attemptState, signal, upstream),
    randomBytes: async () => new Uint8Array(randomBytes(32)),
    sha256Base64: sha256,
    openBrowser: async (value: string, redirect: string) => {
      const url = new URL(value);
      browserUrls.push(url);
      assert.equal(redirect, 'procharting://auth/callback');
      assert.equal(url.searchParams.get('code_challenge_method'), 's256');
      assert.match(url.searchParams.get('code_challenge') ?? '', /^[A-Za-z0-9_-]{43}$/);
      assert.equal(storage.size, 0, 'the verifier never reaches persistent storage');
      opened.resolve();
      return (
        browserGate ??
        browserResult ?? {
          type: 'success',
          url: callback(new URL(url.searchParams.get('redirect_to')!).searchParams.get('state')!),
        }
      );
    },
    dismissBrowser: () => {
      dismissals += 1;
    },
  };
  return {
    options,
    mainClient,
    storage,
    requests,
    browserUrls,
    controller,
    opened,
    get dismissals() {
      return dismissals;
    },
    setBrowserResult: (value: typeof browserResult) => {
      browserResult = value;
    },
    setBrowserGate: (value: NonNullable<typeof browserGate>) => {
      browserGate = value;
    },
    setExchangeGate: (value: Promise<void>) => {
      exchangeGate = value;
    },
    failExchange: () => {
      exchangeFailure = true;
    },
    failUser: () => {
      userFailure = true;
    },
    failStorage: () => {
      storageFailure = true;
    },
  };
}

for (const provider of ['google', 'github'] as const) {
  test(`${provider} exchanges the SDK verifier and adopts the same website user in persistent native auth`, async () => {
    const fixture = setup(provider);
    const result = await runMobileOAuth(fixture.options);
    assert.equal(result?.user.id, user.id);
    assert.equal(fixture.browserUrls[0]?.searchParams.get('provider'), provider);
    assert.equal((await fixture.mainClient.auth.getSession()).data.session?.user.id, user.id);
    assert.equal(fixture.requests.filter(({ url }) => url.includes('grant_type=pkce')).length, 1);
    assert.ok(
      [...fixture.storage.values()].some((value) => value.includes('private-refresh-token')),
    );
    assert.equal(fixture.dismissals, 0);
    await fixture.mainClient.auth.stopAutoRefresh();
  });
}

test('native SDK fallback is upgraded to S256 and never uses Math.random', async (context) => {
  const fixture = setup();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
  });
  context.mock.method(Math, 'random', () => {
    throw new Error('Insecure randomness is forbidden');
  });
  context.mock.method(console, 'warn', () => {});
  try {
    assert.equal((await runMobileOAuth(fixture.options))?.user.id, user.id);
    assert.equal(fixture.browserUrls[0]?.searchParams.get('code_challenge_method'), 's256');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    await fixture.mainClient.auth.stopAutoRefresh();
  }
});

test('callback validation rejects foreign destinations, tokens, duplicates, mismatched states and malformed results', () => {
  assert.equal(readOAuthCallback(callback(), state), 'single-use-code');
  for (const invalid of [
    callback().replace('procharting:', 'https:'),
    callback().replace('//auth/', '//other/'),
    callback().replace('/callback?', '/other?'),
    callback().replace('//auth/', '//user@auth/'),
    callback().replace('//auth/', '//auth:443/'),
    `${callback()}#access_token=private`,
    `${callback()}&access_token=private`,
    `${callback()}&refresh_token=private`,
    `${callback()}&code=second`,
    `${callback()}&state=${state}`,
    `${callback()}&error=denied`,
    callback('cd'.repeat(32)),
    callback('', 'single-use-code'),
    callback(state, ''),
    `procharting://auth/callback?state=${state}`,
    `${callback()}&unknown=value`,
  ])
    assert.throws(() => readOAuthCallback(invalid, state));
  assert.throws(() => readOAuthCallback(callback(), ''), /could not be verified/);
  assert.throws(
    () =>
      readOAuthCallback(`procharting://auth/callback?state=${state}&error=access_denied`, state),
    /provider did not complete/,
  );
});

test('authorization URL rejects a foreign gateway, duplicate fields and invalid challenge', async () => {
  const redirect = `${origin}/auth/mobile-callback?state=${state}`;
  const url = new URL(`${origin}/auth/v1/authorize`);
  url.search = new URLSearchParams({
    provider: 'google',
    redirect_to: redirect,
    code_challenge: 'v'.repeat(56),
    code_challenge_method: 'plain',
  }).toString();
  const secured = new URL(await secureOAuthUrl(url.toString(), origin, 'google', redirect, sha256));
  assert.equal(
    secured.searchParams.get('code_challenge'),
    createHash('sha256').update('v'.repeat(56)).digest('base64url'),
  );
  for (const invalid of [
    url.toString().replace(origin, 'https://attacker.example'),
    `${url}&provider=github`,
    `${url}&access_token=private`,
    url.toString().replace('code_challenge_method=plain', 'code_challenge_method=unsupported'),
  ])
    await assert.rejects(secureOAuthUrl(invalid, origin, 'google', redirect, sha256));
});

for (const type of ['cancel', 'dismiss']) {
  test(`browser ${type} leaves no session and a fresh attempt can succeed`, async () => {
    const fixture = setup();
    fixture.setBrowserResult({ type });
    assert.equal(await runMobileOAuth(fixture.options), null);
    assert.equal(fixture.storage.size, 0);
    assert.equal(fixture.requests.length, 0);
    fixture.setBrowserResult(null);
    assert.equal((await runMobileOAuth(fixture.options))?.user.id, user.id);
    const states = fixture.browserUrls.map((url) =>
      new URL(url.searchParams.get('redirect_to')!).searchParams.get('state'),
    );
    assert.notEqual(states[0], states[1]);
    await fixture.mainClient.auth.stopAutoRefresh();
  });
}

test('cancel and timeout close the browser and discard late callbacks without exchange', async () => {
  for (const timedOut of [false, true]) {
    const fixture = setup();
    const browser = deferred<{ type: string; url: string }>();
    fixture.setBrowserGate(browser.promise);
    const running = runMobileOAuth({ ...fixture.options, timeoutMs: timedOut ? 20 : 1000 });
    const rejected = assert.rejects(running, timedOut ? /timed out/ : /cancelled/);
    await fixture.opened.promise;
    if (!timedOut) fixture.controller.abort();
    await rejected;
    assert.equal(fixture.dismissals, 1);
    const attemptState = new URL(
      fixture.browserUrls[0]!.searchParams.get('redirect_to')!,
    ).searchParams.get('state')!;
    browser.resolve({ type: 'success', url: callback(attemptState) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.storage.size, 0);
    await fixture.mainClient.auth.stopAutoRefresh();
  }
});

test('a prior browser callback cannot be replayed into a new attempt', async () => {
  const fixture = setup();
  fixture.setBrowserResult({ type: 'cancel' });
  await runMobileOAuth(fixture.options);
  const priorState = new URL(
    fixture.browserUrls[0]!.searchParams.get('redirect_to')!,
  ).searchParams.get('state')!;
  fixture.setBrowserResult({ type: 'success', url: callback(priorState) });
  await assert.rejects(runMobileOAuth(fixture.options), /could not be verified/);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.storage.size, 0);
  await fixture.mainClient.auth.stopAutoRefresh();
});

test('provider denial and exchange, adoption and secure-storage failures do not create a session', async () => {
  for (const failure of ['provider', 'exchange', 'user', 'storage']) {
    const fixture = setup();
    if (failure === 'provider')
      fixture.options.openBrowser = async (value) => ({
        type: 'success',
        url: `procharting://auth/callback?state=${new URL(new URL(value).searchParams.get('redirect_to')!).searchParams.get('state')}&error=access_denied`,
      });
    if (failure === 'exchange') fixture.failExchange();
    if (failure === 'user') fixture.failUser();
    if (failure === 'storage') fixture.failStorage();
    await assert.rejects(runMobileOAuth(fixture.options));
    assert.equal((await fixture.mainClient.auth.getSession()).data.session, null);
    assert.equal(fixture.storage.size, 0);
    await fixture.mainClient.auth.stopAutoRefresh();
  }
});

test('aborting an in-flight code exchange prevents late session adoption', async () => {
  const fixture = setup();
  const exchange = deferred<void>();
  fixture.setExchangeGate(exchange.promise);
  const running = runMobileOAuth(fixture.options);
  const rejected = assert.rejects(running, /cancelled/);
  await fixture.opened.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.requests.length, 1);
  fixture.controller.abort();
  await rejected;
  exchange.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.storage.size, 0);
  assert.equal((await fixture.mainClient.auth.getSession()).data.session, null);
  await fixture.mainClient.auth.stopAutoRefresh();
});

test('main email confirmation and recovery stay compatible with website implicit callbacks', async () => {
  const fixture = setup();
  await runMobileOAuth(fixture.options);
  await fixture.mainClient.auth.resetPasswordForEmail(user.email, {
    redirectTo: `${origin}/auth/reset-password`,
  });
  const request = fixture.requests.find(({ url }) => url.includes('/recover'));
  assert.ok(request);
  assert.ok(request.body.code_challenge == null);
  assert.ok(request.body.code_challenge_method == null);
  await fixture.mainClient.auth.signUp({
    email: user.email,
    password: 'AlreadyExistingEmailPassword.51!',
    options: { emailRedirectTo: `${origin}/auth/confirm-email` },
  });
  const signup = fixture.requests.find(({ url }) => url.includes('/signup'));
  assert.ok(signup);
  assert.ok(signup.body.code_challenge == null);
  assert.ok(signup.body.code_challenge_method == null);
  await fixture.mainClient.auth.stopAutoRefresh();
});

test('a pre-cancelled attempt, unavailable entropy, and failed browser never start an exchange', async () => {
  for (const failure of ['cancelled', 'entropy', 'browser']) {
    const fixture = setup();
    if (failure === 'cancelled') fixture.controller.abort();
    if (failure === 'entropy')
      fixture.options.randomBytes = async () => {
        throw new Error('Native crypto unavailable');
      };
    if (failure === 'browser')
      fixture.options.openBrowser = async () => {
        throw new Error('System browser unavailable');
      };
    await assert.rejects(runMobileOAuth(fixture.options));
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.storage.size, 0);
    await fixture.mainClient.auth.stopAutoRefresh();
  }
});
