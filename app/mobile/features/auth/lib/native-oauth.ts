import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import type { MobileOAuthProvider } from '../types/auth';
import type { MobileAuthClient } from './mobile-auth-client';
import { NativeOAuthError, runMobileOAuth } from './oauth-flow';

export async function loginWithNativeProvider(
  initialized: MobileAuthClient,
  provider: MobileOAuthProvider,
  signal: AbortSignal,
): Promise<void> {
  if (Platform.OS === 'web')
    throw new NativeOAuthError(
      'Google and GitHub sign-in are available in the installed ProCharting app. Use the website to sign in from a browser.',
    );
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient)
    throw new NativeOAuthError(
      'Google and GitHub sign-in require the installed ProCharting app or a development build. Expo Go does not support this callback.',
    );
  // The SDK must never reach its Math.random verifier fallback on a native runtime.
  if (typeof globalThis.crypto === 'undefined') {
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: Crypto.getRandomValues },
      configurable: true,
    });
  } else if (typeof globalThis.crypto.getRandomValues !== 'function') {
    Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: Crypto.getRandomValues });
  }
  await runMobileOAuth({
    mainClient: initialized.supabase,
    websiteOrigin: initialized.websiteOrigin,
    provider,
    signal,
    createClient: initialized.createOAuthClient,
    randomBytes: () => Crypto.getRandomBytesAsync(32),
    sha256Base64: (value) =>
      Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value, {
        encoding: Crypto.CryptoEncoding.BASE64,
      }),
    openBrowser: WebBrowser.openAuthSessionAsync,
    dismissBrowser: WebBrowser.dismissAuthSession,
  });
}
