import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { readSupabasePublicConfig } from '../features/auth/lib/supabasePublicConfig.ts';

const trackedEnvironment = [
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NODE_ENV',
  'PROCHARTS_PUBLIC_ORIGIN',
  'SUPABASE_PUBLIC_URL',
  'SUPABASE_PUBLISHABLE_KEY',
] as const;
const originalEnvironment = Object.fromEntries(
  trackedEnvironment.map((name) => [name, process.env[name]]),
);

after(() => {
  for (const name of trackedEnvironment) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test('publishes only the explicit same-origin Auth gateway in production', () => {
  process.env.NODE_ENV = 'production';
  process.env.PROCHARTS_PUBLIC_ORIGIN = 'https://charts.example.test';
  process.env.SUPABASE_PUBLIC_URL = 'https://supabase.internal.example.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

  assert.deepEqual(readSupabasePublicConfig(), {
    publishableKey: 'sb_publishable_test',
    url: 'https://charts.example.test',
  });
});

test('fails closed when production has no canonical app origin', () => {
  process.env.NODE_ENV = 'production';
  delete process.env.PROCHARTS_PUBLIC_ORIGIN;
  process.env.SUPABASE_PUBLIC_URL = 'https://supabase.example.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

  assert.equal(readSupabasePublicConfig(), null);

  process.env.PROCHARTS_PUBLIC_ORIGIN = 'http://public.example.test';
  assert.equal(readSupabasePublicConfig(), null);
});

test('keeps direct Supabase origins available to development', () => {
  process.env.NODE_ENV = 'development';
  delete process.env.PROCHARTS_PUBLIC_ORIGIN;
  process.env.SUPABASE_PUBLIC_URL = 'http://127.0.0.1:8000';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

  assert.deepEqual(readSupabasePublicConfig(), {
    publishableKey: 'sb_publishable_test',
    url: 'http://127.0.0.1:8000',
  });
});
