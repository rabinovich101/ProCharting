import assert from 'node:assert/strict';
import test from 'node:test';

import { GET } from '../app/api/ready/route';

const ENV_KEYS = [
  'MARKET_DATA_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'PROCHARTS_SUPABASE_PROXY_TARGET',
  'SCANNER_URL',
  'SUPABASE_PUBLIC_URL',
  'SUPABASE_PUBLISHABLE_KEY',
] as const;

test(
  'readiness authenticates only the Supabase gateway probe with the public key',
  { concurrency: false },
  async (t) => {
    const originalFetch = globalThis.fetch;
    const originalEnv = new Map(
      ENV_KEYS.map((key) => [key, Object.hasOwn(process.env, key) ? process.env[key] : undefined]),
    );

    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const publishableKey = 'public-anon-key-for-readiness-test';
    process.env.MARKET_DATA_URL = 'http://market-data:8080';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publishableKey;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
    process.env.PROCHARTS_SUPABASE_PROXY_TARGET = 'http://kong:8000';
    process.env.SCANNER_URL = 'http://scanner:8090';
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_PUBLIC_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;

    const requests: Array<{ apiKey: string | null; authorization: string | null; url: string }> =
      [];
    globalThis.fetch = (async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        apiKey: headers.get('apikey'),
        authorization: headers.get('authorization'),
        url: String(input),
      });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const response = await GET();
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.status, 'ready');
    assert.deepEqual(requests.map(({ url }) => url).sort(), [
      'http://kong:8000/auth/v1/health',
      'http://market-data:8080/health',
      'http://scanner:8090/health',
    ]);

    const supabaseRequest = requests.find(({ url }) => url.includes('/auth/v1/health'));
    assert.equal(supabaseRequest?.apiKey, publishableKey);
    assert.equal(supabaseRequest?.authorization, null);
    for (const request of requests.filter(({ url }) => !url.includes('/auth/v1/health'))) {
      assert.equal(request.apiKey, null);
    }
    assert.equal(JSON.stringify(payload).includes(publishableKey), false);
  },
);

test(
  'readiness fails closed when Kong rejects the configured public key',
  { concurrency: false },
  async (t) => {
    const originalFetch = globalThis.fetch;
    const originalEnv = new Map(
      ENV_KEYS.map((key) => [key, Object.hasOwn(process.env, key) ? process.env[key] : undefined]),
    );

    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const publishableKey = 'rejected-public-anon-key';
    delete process.env.MARKET_DATA_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publishableKey;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
    process.env.PROCHARTS_SUPABASE_PROXY_TARGET = 'http://kong:8000';
    delete process.env.SCANNER_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_PUBLIC_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;

    let receivedApiKey: string | null = null;
    globalThis.fetch = (async (_input, init) => {
      receivedApiKey = new Headers(init?.headers).get('apikey');
      return new Response('{}', { status: 401 });
    }) as typeof fetch;

    const response = await GET();
    const payload = await response.json();

    assert.equal(receivedApiKey, publishableKey);
    assert.equal(response.status, 503);
    assert.equal(payload.status, 'not-ready');
    assert.deepEqual(payload.dependencies, [
      { name: 'market-data', status: 'unconfigured' },
      { name: 'scanner', status: 'unconfigured' },
      { detail: 'HTTP 401', name: 'supabase', status: 'unreachable' },
    ]);
    assert.equal(JSON.stringify(payload).includes(publishableKey), false);
  },
);

test(
  'readiness fails closed without the browser Supabase public configuration',
  { concurrency: false },
  async (t) => {
    const originalFetch = globalThis.fetch;
    const originalEnv = new Map(
      ENV_KEYS.map((key) => [key, Object.hasOwn(process.env, key) ? process.env[key] : undefined]),
    );

    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    delete process.env.MARKET_DATA_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.PROCHARTS_SUPABASE_PROXY_TARGET = 'http://kong:8000';
    delete process.env.SCANNER_URL;
    delete process.env.SUPABASE_PUBLIC_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const response = await GET();
    const payload = await response.json();

    assert.equal(fetchCalls, 0, 'a missing key must not send an unauthenticated gateway probe');
    assert.equal(response.status, 503);
    assert.equal(payload.status, 'not-ready');
    assert.deepEqual(payload.dependencies, [
      { name: 'market-data', status: 'unconfigured' },
      { name: 'scanner', status: 'unconfigured' },
      { detail: 'public configuration is missing', name: 'supabase', status: 'unconfigured' },
    ]);
  },
);
