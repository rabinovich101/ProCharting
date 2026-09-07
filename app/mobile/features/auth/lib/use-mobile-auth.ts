import type { SupabaseClient, User } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  formatPasswordSecurityMessage,
  getPasswordSecurityReport,
  getSafeAuthErrorMessage,
  isRecoveryIdentityMiss,
} from '../../../../procharts/features/auth/lib/passwordSecurity';
import type { MobileAuthController, MobileAuthUser, MobileOAuthProvider } from '../types/auth';
import { getMobileLoginErrorMessage } from './auth-feedback';
import { getMobileAuthClient, type MobileAuthClient } from './mobile-auth-client';
import { loginWithNativeProvider } from './native-oauth';
import { NativeOAuthError } from './oauth-flow';

function readUser(user: User | null | undefined): MobileAuthUser | null {
  if (!user) return null;
  const metadata = user.user_metadata;
  const displayName: unknown = metadata.display_name ?? metadata.full_name;
  return {
    id: user.id,
    email: user.email ?? '',
    displayName:
      typeof displayName === 'string' && displayName.trim()
        ? displayName.trim()
        : user.email?.split('@')[0] || 'Your account',
  };
}

/** Mount once in app composition and pass this controller to account screens. */
export function useMobileAuth(): MobileAuthController {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<MobileAuthUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [initialization, setInitialization] = useState(0);
  const clientRef = useRef<SupabaseClient | null>(null);
  const initializedRef = useRef<MobileAuthClient | null>(null);
  const oauthAbortRef = useRef<AbortController | null>(null);
  const websiteOriginRef = useRef('');
  const mountedRef = useRef(false);
  const inFlightRef = useRef(false);
  const signupInFlightRef = useRef(false);

  const clearFeedback = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let unsubscribe = (): void => {};
    let removeAppState = (): void => {};
    let client: SupabaseClient | null = null;
    setReady(false);
    setBusy(true);
    clearFeedback();
    void (async (): Promise<void> => {
      try {
        const initialized = await getMobileAuthClient();
        if (!active) return;
        client = initialized.supabase;
        initializedRef.current = initialized;
        clientRef.current = client;
        websiteOriginRef.current = initialized.websiteOrigin;
        const {
          data: { subscription },
        } = client.auth.onAuthStateChange((_event, session) => {
          if (active && !signupInFlightRef.current) setUser(readUser(session?.user));
        });
        unsubscribe = (): void => subscription.unsubscribe();
        const { data, error: sessionError } = await client.auth.getSession();
        if (sessionError) throw sessionError;
        if (!active) return;
        setUser(readUser(data.session?.user));
        const refresh = (state: string | null): void => {
          if (state === 'active') void client?.auth.startAutoRefresh();
          else void client?.auth.stopAutoRefresh();
        };
        refresh(AppState.currentState);
        const listener = AppState.addEventListener('change', refresh);
        removeAppState = (): void => listener.remove();
        setReady(true);
      } catch {
        if (active) {
          clientRef.current = null;
          setError('Account access is temporarily unavailable. Check your connection and retry.');
        }
      } finally {
        if (active) {
          setBusy(false);
        }
      }
    })();
    return (): void => {
      active = false;
      mountedRef.current = false;
      oauthAbortRef.current?.abort();
      initializedRef.current = null;
      unsubscribe();
      removeAppState();
      void client?.auth.stopAutoRefresh();
    };
  }, [initialization, clearFeedback]);

  const begin = (): SupabaseClient | null => {
    if (inFlightRef.current) return null;
    clearFeedback();
    const client = clientRef.current;
    if (!client) {
      setError('Account access is not connected. Retry the connection first.');
      return null;
    }
    inFlightRef.current = true;
    setBusy(true);
    return client;
  };

  const finish = (): void => {
    inFlightRef.current = false;
    if (mountedRef.current) setBusy(false);
  };

  const login = async (email: string, password: string): Promise<boolean> => {
    const client = begin();
    if (!client) return false;
    try {
      if (!email.trim() || !password) {
        setError('Enter your account email and password.');
        return false;
      }
      const { data, error: authError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authError) throw authError;
      if (!data.session) throw new Error('No account session was returned.');
      if (mountedRef.current) setUser(readUser(data.session.user));
      return true;
    } catch (authError) {
      if (mountedRef.current) setError(getMobileLoginErrorMessage(authError));
      return false;
    } finally {
      finish();
    }
  };

  const loginWithProvider = async (provider: MobileOAuthProvider): Promise<void> => {
    if (!begin()) return;
    const controller = new AbortController();
    oauthAbortRef.current = controller;
    try {
      const initialized = initializedRef.current;
      if (!initialized) throw new NativeOAuthError('Account access is not connected. Retry first.');
      await loginWithNativeProvider(initialized, provider, controller.signal);
    } catch (authError) {
      if (mountedRef.current)
        setError(
          authError instanceof NativeOAuthError
            ? authError.message
            : getMobileLoginErrorMessage(authError),
        );
    } finally {
      oauthAbortRef.current = null;
      finish();
    }
  };

  const signup = async (email: string, password: string, displayName: string): Promise<boolean> => {
    const client = begin();
    if (!client) return false;
    signupInFlightRef.current = true;
    try {
      const accountEmail = email.trim();
      if (!accountEmail) {
        setError('Enter your account email.');
        return false;
      }
      const report = getPasswordSecurityReport(password, { email: accountEmail, displayName });
      if (!report.isValid) {
        setError(formatPasswordSecurityMessage(report));
        return false;
      }
      const { data, error: authError } = await client.auth.signUp({
        email: accountEmail,
        password,
        options: {
          data: { display_name: displayName.trim().slice(0, 80) || undefined },
          emailRedirectTo: `${websiteOriginRef.current}/auth/confirm-email`,
        },
      });
      if (authError) throw authError;
      if (data.session) {
        // Auto-confirming deployments must not be mislabeled as having sent a confirmation email.
        await client.auth.signOut({ scope: 'local' });
        if (mountedRef.current) {
          setUser(null);
          setNotice('Your account is ready. Log in to continue.');
        }
        return false;
      }
      if (mountedRef.current)
        setNotice('Check your email to confirm your account, then log in here.');
      return true;
    } catch (authError) {
      if (mountedRef.current) setError(getSafeAuthErrorMessage(authError, 'signup'));
      return false;
    } finally {
      signupInFlightRef.current = false;
      finish();
    }
  };

  const recover = async (email: string): Promise<boolean> => {
    const client = begin();
    if (!client) return false;
    try {
      if (!email.trim()) {
        setError('Enter your account email.');
        return false;
      }
      const { error: authError } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${websiteOriginRef.current}/auth/reset-password`,
      });
      if (authError && !isRecoveryIdentityMiss(authError)) throw authError;
      if (mountedRef.current)
        setNotice('If an account exists for this email, a password reset link is on its way.');
      return true;
    } catch (authError) {
      if (mountedRef.current) setError(getSafeAuthErrorMessage(authError, 'forgot-password'));
      return false;
    } finally {
      finish();
    }
  };

  const logout = async (): Promise<void> => {
    const client = begin();
    if (!client) return;
    try {
      const { error: authError } = await client.auth.signOut();
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (mountedRef.current) setUser(readUser(data.session?.user));
      if (authError && mountedRef.current) {
        setError(
          data.session
            ? 'Could not log out. Please try again.'
            : 'You are logged out on this device. Other sessions could not be signed out.',
        );
      }
    } catch {
      if (mountedRef.current) setError('Could not finish logging out. Please try again.');
    } finally {
      finish();
    }
  };

  const retryInitialization = (): void => {
    if (inFlightRef.current || busy) return;
    setInitialization((value) => value + 1);
  };

  return {
    ready,
    user,
    busy,
    error,
    notice,
    login,
    loginWithProvider,
    signup,
    recover,
    logout,
    clearFeedback,
    retryInitialization,
  };
}
