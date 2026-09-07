import 'react-native-url-polyfill/auto';

import { createClient, processLock, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { fetchAuthConfig } from '../api/auth-config-api';
import { createAuthFetch } from './auth-fetch';
import { createMobileOAuthClient } from './oauth-flow';
import { createNativeSessionStorage, createWebSessionStorage } from './session-storage';

export interface MobileAuthClient {
  supabase: SupabaseClient;
  websiteOrigin: string;
  createOAuthClient: (state: string, signal: AbortSignal) => SupabaseClient;
}

let pendingClient: Promise<MobileAuthClient> | null = null;

/** One SDK owns refresh, persisted tokens, and auth events across the native interface. */
export function getMobileAuthClient(): Promise<MobileAuthClient> {
  if (pendingClient) return pendingClient;
  pendingClient = (async (): Promise<MobileAuthClient> => {
    const web = Platform.OS === 'web';
    const config = await fetchAuthConfig({ web });
    const authOrigin = web ? window.location.origin : config.url;
    const storage = web
      ? createWebSessionStorage(() => window.localStorage)
      : createNativeSessionStorage({
          getItemAsync: SecureStore.getItemAsync,
          deleteItemAsync: SecureStore.deleteItemAsync,
          setItemAsync: (key, value) =>
            SecureStore.setItemAsync(key, value, {
              keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
            }),
        });
    const supabase = createClient(authOrigin, config.publishableKey, {
      db: { retry: false, timeout: 15_000 },
      auth: {
        storage,
        storageKey: `sb-${new URL(config.url).hostname.split('.')[0]}-auth-token`,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        lock: processLock,
      },
      global: { fetch: createAuthFetch(authOrigin) },
    });
    const { error } = await supabase.auth.getSession();
    if (error) {
      void supabase.auth.stopAutoRefresh();
      throw error;
    }
    return {
      supabase,
      websiteOrigin: config.url,
      createOAuthClient: (state, signal) =>
        createMobileOAuthClient(config.url, config.publishableKey, state, signal),
    };
  })().catch((error: unknown) => {
    pendingClient = null;
    throw error;
  });
  return pendingClient;
}
