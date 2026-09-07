import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { GET } from '../app/api/auth/config/route.ts';

const keys = [
  'NODE_ENV',
  'PROCHARTS_PUBLIC_ORIGIN',
  'SUPABASE_PUBLIC_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
] as const;
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
after(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

test('public auth config exposes only the configured website gateway and publishable key', async () => {
  process.env.NODE_ENV = 'production';
  process.env.PROCHARTS_PUBLIC_ORIGIN = 'https://charts.example.test';
  process.env.SUPABASE_PUBLIC_URL = 'https://internal-auth.example.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_route_test';
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    url: 'https://charts.example.test',
    publishableKey: 'sb_publishable_route_test',
  });
});

test('a misplaced secret or service-role key is never published', async () => {
  process.env.NODE_ENV = 'production';
  process.env.PROCHARTS_PUBLIC_ORIGIN = 'https://charts.example.test';
  const serviceJwt = `header.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`;
  for (const key of ['sb_secret_private', serviceJwt]) {
    process.env.SUPABASE_PUBLISHABLE_KEY = key;
    const response = GET();
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes(key), false);
  }
});
