import {
  createClient,
  processLock,
  type Session,
  type SupabaseClient,
} from '@supabase/supabase-js';

import {
  NATIVE_OAUTH_CALLBACK_URL,
  NATIVE_OAUTH_STATE_PATTERN,
} from '../../../../procharts/features/auth/lib/native-oauth-contract.ts';
import type { MobileOAuthProvider } from '../types/auth.ts';
import { createAuthFetch } from './auth-fetch.ts';

export class NativeOAuthError extends Error {}

interface BrowserResult {
  type: string;
  url?: string;
}

interface OAuthOptions {
  mainClient: SupabaseClient;
  websiteOrigin: string;
  provider: MobileOAuthProvider;
  signal: AbortSignal;
  createClient: (state: string, signal: AbortSignal) => SupabaseClient;
  randomBytes: () => Promise<Uint8Array>;
  sha256Base64: (value: string) => Promise<string>;
  openBrowser: (url: string, callback: string) => Promise<BrowserResult>;
  dismissBrowser: () => void;
  timeoutMs?: number;
}

/** Keep OAuth verifiers in one attempt's memory, independent of email and persisted sessions. */
export function createMobileOAuthClient(
  origin: string,
  publishableKey: string,
  state: string,
  signal: AbortSignal,
  fetchRequest = globalThis.fetch,
): SupabaseClient {
  const authFetch = createAuthFetch(origin, fetchRequest);
  const client = createClient(origin, publishableKey, {
    auth: {
      storageKey: `mobile-oauth-${state}`,
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: 'pkce',
      lock: processLock,
    },
    global: { fetch: (input, init) => authFetch(input, { ...init, signal }) },
  });
  return client;
}

/** Accept only the active browser attempt's one-time result at our exact app callback. */
export function readOAuthCallback(value: string, pendingState: string): string {
  const callback = new URL(value);
  if (
    callback.protocol !== 'procharting:' ||
    callback.hostname !== 'auth' ||
    callback.pathname !== '/callback' ||
    callback.username ||
    callback.password ||
    callback.port ||
    callback.hash ||
    !NATIVE_OAUTH_STATE_PATTERN.test(pendingState) ||
    callback.searchParams.get('state') !== pendingState
  ) {
    throw new NativeOAuthError('The sign-in callback could not be verified. Try again.');
  }
  for (const key of callback.searchParams.keys()) {
    if (!['state', 'code', 'error'].includes(key) || callback.searchParams.getAll(key).length !== 1)
      throw new NativeOAuthError('The sign-in callback could not be verified. Try again.');
  }
  const code = callback.searchParams.get('code');
  const error = callback.searchParams.get('error');
  if (error && code === null && /^[A-Za-z0-9_-]{1,128}$/.test(error)) {
    throw new NativeOAuthError('The provider did not complete sign-in. Try again.');
  }
  if (!code || error !== null || !/^[A-Za-z0-9._~-]{1,2048}$/.test(code)) {
    throw new NativeOAuthError('The sign-in callback could not be verified. Try again.');
  }
  return code;
}

/** Upgrade the SDK's native plain fallback before the authorization URL leaves this process. */
export async function secureOAuthUrl(
  value: string,
  origin: string,
  provider: MobileOAuthProvider,
  redirectTo: string,
  sha256Base64: OAuthOptions['sha256Base64'],
): Promise<string> {
  const url = new URL(value);
  if (
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    url.pathname !== '/auth/v1/authorize' ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.get('provider') !== provider ||
    url.searchParams.get('redirect_to') !== redirectTo
  )
    throw new NativeOAuthError('Secure provider sign-in is unavailable. Try again.');
  for (const key of url.searchParams.keys()) {
    if (
      !['provider', 'redirect_to', 'code_challenge', 'code_challenge_method'].includes(key) ||
      url.searchParams.getAll(key).length !== 1
    )
      throw new NativeOAuthError('Secure provider sign-in is unavailable. Try again.');
  }
  let challenge = url.searchParams.get('code_challenge') ?? '';
  const method = url.searchParams.get('code_challenge_method');
  if (method === 'plain' && /^[A-Za-z0-9._~-]{43,128}$/.test(challenge)) {
    challenge = (await sha256Base64(challenge))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 's256');
  }
  if (
    url.searchParams.get('code_challenge_method') !== 's256' ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge)
  )
    throw new NativeOAuthError('Secure provider sign-in is unavailable. Try again.');
  return url.toString();
}

/** A cancelled attempt cannot accept a later browser result or reuse its verifier. */
export async function runMobileOAuth(options: OAuthOptions): Promise<Session | null> {
  const controller = new AbortController();
  let pendingState: string | null = null;
  let client: SupabaseClient | null = null;
  let browserOpen = false;
  let committing = false;
  let timedOut = false;
  const abort = (): void => {
    if (!committing) controller.abort();
  };
  options.signal.addEventListener('abort', abort, { once: true });
  if (options.signal.aborted) abort();
  const timeout = setTimeout(() => {
    timedOut = true;
    abort();
  }, options.timeoutMs ?? 300_000);
  const abortError = (): NativeOAuthError =>
    new NativeOAuthError(timedOut ? 'Sign-in timed out. Try again.' : 'Sign-in was cancelled.');
  const assertActive = (): void => {
    if (controller.signal.aborted) throw abortError();
  };
  let removeAbortListener = (): void => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    const rejectAbort = (): void => reject(abortError());
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
    removeAbortListener = (): void => controller.signal.removeEventListener('abort', rejectAbort);
    if (controller.signal.aborted) rejectAbort();
  });
  const run = async (): Promise<Session | null> => {
    assertActive();
    const bytes = await options.randomBytes();
    assertActive();
    if (bytes.length !== 32) throw new NativeOAuthError('Secure provider sign-in is unavailable.');
    pendingState = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const redirectTo = `${options.websiteOrigin}/auth/mobile-callback?state=${pendingState}`;
    client = options.createClient(pendingState, controller.signal);
    const { data, error } = await client.auth.signInWithOAuth({
      provider: options.provider,
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error) throw error;
    assertActive();
    const authorizationUrl = await secureOAuthUrl(
      data.url,
      options.websiteOrigin,
      options.provider,
      redirectTo,
      options.sha256Base64,
    );
    assertActive();
    browserOpen = true;
    const result = await options.openBrowser(authorizationUrl, NATIVE_OAUTH_CALLBACK_URL);
    browserOpen = false;
    assertActive();
    if (result.type === 'cancel' || result.type === 'dismiss') return null;
    if (result.type !== 'success' || !result.url || !pendingState)
      throw new NativeOAuthError('The browser could not complete sign-in. Try again.');
    const code = readOAuthCallback(result.url, pendingState);
    pendingState = null;
    const exchanged = await client.auth.exchangeCodeForSession(
      code,
      data.flowId ? { flowId: data.flowId } : undefined,
    );
    assertActive();
    if (exchanged.error) throw exchanged.error;
    if (!exchanged.data.session) throw new NativeOAuthError('No account session was returned.');
    // Once the verified session starts its atomic adoption, browser cancellation is finished.
    committing = true;
    clearTimeout(timeout);
    const adopted = await options.mainClient.auth.setSession({
      access_token: exchanged.data.session.access_token,
      refresh_token: exchanged.data.session.refresh_token,
    });
    if (adopted.error) throw adopted.error;
    if (!adopted.data.session) throw new NativeOAuthError('No account session was returned.');
    return adopted.data.session;
  };
  try {
    return await Promise.race([run(), cancelled]);
  } finally {
    pendingState = null;
    controller.abort();
    clearTimeout(timeout);
    options.signal.removeEventListener('abort', abort);
    removeAbortListener();
    if (browserOpen) {
      try {
        options.dismissBrowser();
      } catch {
        // Some Android browsers are already closed when the app receives cancellation.
      }
    }
    const finishedClient = client as SupabaseClient | null;
    client = null;
    await finishedClient?.auth.dispose();
  }
}
