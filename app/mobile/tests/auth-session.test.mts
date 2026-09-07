import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient, processLock } from '@supabase/supabase-js';

import { createAuthFetch } from '../features/auth/lib/auth-fetch.ts';
import {
  createNativeSessionStorage,
  createWebSessionStorage,
} from '../features/auth/lib/session-storage.ts';

test('native storage uses only secure persistence and propagates unavailable keychain operations', async () => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const storage = createNativeSessionStorage({
    getItemAsync: async (key) => {
      calls.push('get');
      return values.get(key) ?? null;
    },
    setItemAsync: async (key, value) => {
      calls.push('set');
      values.set(key, value);
    },
    deleteItemAsync: async (key) => {
      calls.push('delete');
      values.delete(key);
    },
  });
  await storage.setItem('session', 'private-token');
  assert.equal(await storage.getItem('session'), 'private-token');
  await storage.removeItem('session');
  assert.equal(await storage.getItem('session'), null);
  assert.deepEqual(calls, ['set', 'get', 'delete', 'get']);
  const unavailable = createNativeSessionStorage({
    getItemAsync: async () => {
      throw new Error('Keychain locked');
    },
    setItemAsync: async () => {
      throw new Error('Keychain locked');
    },
    deleteItemAsync: async () => {
      throw new Error('Keychain locked');
    },
  });
  await assert.rejects(unavailable.getItem('session'), /Keychain locked/);
  await assert.rejects(unavailable.setItem('session', 'token'), /Keychain locked/);
  await assert.rejects(unavailable.removeItem('session'), /Keychain locked/);
  const web = createWebSessionStorage(() => {
    throw new Error('Local storage blocked');
  });
  await assert.rejects(web.getItem('session'), /Local storage blocked/);
});

test('the real SDK persists a password session, restores it, and removes it even when remote logout fails', async () => {
  const values = new Map<string, string>();
  const storage = createNativeSessionStorage({
    getItemAsync: async (key) => values.get(key) ?? null,
    setItemAsync: async (key, value) => {
      values.set(key, value);
    },
    deleteItemAsync: async (key) => {
      values.delete(key);
    },
  });
  const origin = 'https://procharts.thefiscalwire.com';
  const requests: string[] = [];
  const user = {
    id: '00000000-0000-4000-8000-000000000012',
    aud: 'authenticated',
    email: 'native-test@example.com',
    email_confirmed_at: '2026-01-01T00:00:00Z',
    app_metadata: {},
    user_metadata: {},
    created_at: '2026-01-01T00:00:00Z',
  };
  const session = {
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    user,
  };
  const upstream: typeof fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    return url.includes('/token')
      ? Response.json(session)
      : url.includes('/logout')
        ? Response.json({ message: 'Temporarily unavailable' }, { status: 503 })
        : Response.json(user);
  };
  const makeClient = () =>
    createClient(origin, 'sb_publishable_native_test', {
      auth: {
        storage,
        storageKey: 'native-test-session',
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        lock: processLock,
      },
      global: { fetch: createAuthFetch(origin, upstream) },
    });
  const first = makeClient();
  const signedIn = await first.auth.signInWithPassword({
    email: user.email,
    password: 'existing-password',
  });
  assert.equal(signedIn.error, null);
  assert.equal((await first.auth.getSession()).data.session?.user.id, user.id);
  assert.ok(values.get('native-test-session')?.includes('test-refresh-token'));
  const restored = makeClient();
  assert.equal((await restored.auth.getSession()).data.session?.user.id, user.id);
  assert.equal(requests.filter((url) => url.includes('/token')).length, 1);
  const loggedOut = await restored.auth.signOut();
  assert.equal(loggedOut.error?.status, 503);
  assert.equal((await restored.auth.getSession()).data.session, null);
  assert.equal(values.has('native-test-session'), false);
  const afterReload = makeClient();
  assert.equal((await afterReload.auth.getSession()).data.session, null);
  await first.auth.stopAutoRefresh();
  await restored.auth.stopAutoRefresh();
  await afterReload.auth.stopAutoRefresh();
});
