'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

import { BrandMark } from '@/components/brand-logo';

import { createSupabaseRecoveryClient } from '../lib/supabaseBrowserClient';
import {
  formatPasswordSecurityMessage,
  getPasswordSecurityReport,
  getSafeAuthErrorMessage,
} from '../lib/passwordSecurity';
import {
  AUTH_CALLBACK_KEYS,
  isRecoveryCallbackPayload,
  RECOVERY_CALLBACK_GLOBAL,
  type RecoveryCallbackPayload,
} from '../lib/recoveryCallback';
import { PasswordField } from './PasswordField';

type RecoveryState =
  | 'checking'
  | 'invalid'
  | 'ready'
  | 'saving'
  | 'revoking'
  | 'signout-failed'
  | 'success';
type RecoveryStatusTone = 'error' | 'info' | 'success';

const INVALID_RECOVERY_MESSAGE =
  'This recovery link is invalid or expired. Return to the market desk and request a new link from Log in.';

const EMPTY_RECOVERY_CALLBACK: RecoveryCallbackPayload = {
  accessToken: '',
  error: '',
  refreshToken: '',
  type: '',
};
let cachedRecoveryCallback: RecoveryCallbackPayload | null = null;
let cachedRecoveryClient: SupabaseClient | null | undefined;
let cachedRecoveryValidation: {
  callback: RecoveryCallbackPayload;
  client: SupabaseClient;
  promise: ReturnType<SupabaseClient['auth']['setSession']>;
} | null = null;

const getOrCreateRecoveryClient = () => {
  if (cachedRecoveryClient !== undefined) return cachedRecoveryClient;
  cachedRecoveryClient = createSupabaseRecoveryClient();
  return cachedRecoveryClient;
};

const validateRecoverySession = (client: SupabaseClient, callback: RecoveryCallbackPayload) => {
  if (
    cachedRecoveryValidation?.client === client &&
    cachedRecoveryValidation.callback === callback
  ) {
    return cachedRecoveryValidation.promise;
  }

  const promise = client.auth.setSession({
    access_token: callback.accessToken,
    refresh_token: callback.refreshToken,
  });
  cachedRecoveryValidation = { callback, client, promise };
  return promise;
};

const clearRecoveryRuntimeCache = () => {
  cachedRecoveryClient = undefined;
  cachedRecoveryValidation = null;
};

const captureAndScrubRecoveryCallback = (): RecoveryCallbackPayload => {
  if (typeof window === 'undefined') {
    return EMPTY_RECOVERY_CALLBACK;
  }

  const recoveryWindow = window as unknown as Record<string, unknown>;
  const bootstrappedCallback = recoveryWindow[RECOVERY_CALLBACK_GLOBAL];
  if (isRecoveryCallbackPayload(bootstrappedCallback)) {
    delete recoveryWindow[RECOVERY_CALLBACK_GLOBAL];
    cachedRecoveryCallback = bootstrappedCallback;
    return bootstrappedCallback;
  }

  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const containsCallbackMaterial = AUTH_CALLBACK_KEYS.some(
    (key) => hash.has(key) || url.searchParams.has(key),
  );

  // React Strict Mode evaluates state initializers twice in development. The
  // first pass removes credentials from the URL; the second must receive that
  // same in-memory payload rather than treating the newly clean URL as invalid.
  if (!containsCallbackMaterial) {
    return cachedRecoveryCallback ?? EMPTY_RECOVERY_CALLBACK;
  }

  const payload = {
    accessToken: hash.get('access_token') ?? '',
    error:
      hash.get('error_description') ??
      hash.get('error') ??
      url.searchParams.get('error_description') ??
      url.searchParams.get('error') ??
      '',
    refreshToken: hash.get('refresh_token') ?? '',
    type: hash.get('type') ?? url.searchParams.get('type') ?? '',
  };

  // auth-js's implicit-flow cleanup assigns `location.hash = ''`, which adds a
  // browser-history entry containing the original access and refresh tokens.
  // Replace the callback entry before the shared client can inspect the URL so
  // Back cannot resurrect credentials from history.
  url.hash = '';
  for (const key of AUTH_CALLBACK_KEYS) {
    url.searchParams.delete(key);
  }
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);

  cachedRecoveryCallback = payload;
  return payload;
};

export function PasswordResetClient() {
  const [recoveryCallback] = useState(captureAndScrubRecoveryCallback);
  // The callback initializer above must run first so no auth client or third-
  // party code gets an opportunity to observe recovery credentials in the URL.
  const [supabase] = useState(getOrCreateRecoveryClient);
  const [state, setState] = useState<RecoveryState>('checking');
  const [accountEmail, setAccountEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [message, setMessage] = useState('Validating your time-limited recovery session…');
  const [statusTone, setStatusTone] = useState<RecoveryStatusTone>('info');
  const operationInFlightRef = useRef(false);
  const recoveryAccessTokenRef = useRef('');
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const retrySignOutRef = useRef<HTMLButtonElement>(null);
  const returnLinkRef = useRef<HTMLAnchorElement>(null);
  const report = useMemo(
    () => getPasswordSecurityReport(password, { email: accountEmail }),
    [accountEmail, password],
  );
  const confirmationMismatch = confirmation.length > 0 && password !== confirmation;

  useEffect(() => {
    cachedRecoveryCallback = null;

    if (!supabase) {
      clearRecoveryRuntimeCache();
      setState('invalid');
      setStatusTone('error');
      setMessage('Account recovery is not connected on this deployment.');
      return;
    }

    if (recoveryCallback.error) {
      clearRecoveryRuntimeCache();
      setState('invalid');
      setStatusTone('error');
      setMessage(INVALID_RECOVERY_MESSAGE);
      return;
    }

    if (
      recoveryCallback.type !== 'recovery' ||
      !recoveryCallback.accessToken ||
      !recoveryCallback.refreshToken
    ) {
      clearRecoveryRuntimeCache();
      setState('invalid');
      setStatusTone('error');
      setMessage(INVALID_RECOVERY_MESSAGE);
      return;
    }

    let active = true;
    void (async () => {
      try {
        const { data, error } = await validateRecoverySession(supabase, recoveryCallback);
        if (!active) return;
        if (error || !data.session) {
          clearRecoveryRuntimeCache();
          setState('invalid');
          setStatusTone('error');
          setMessage(INVALID_RECOVERY_MESSAGE);
          return;
        }
        recoveryAccessTokenRef.current = data.session.access_token;
        setAccountEmail(data.session.user.email ?? '');
        setState('ready');
        setStatusTone('info');
        setMessage('Recovery session verified. Choose a new password for your account.');
      } catch {
        if (!active) return;
        clearRecoveryRuntimeCache();
        setState('invalid');
        setStatusTone('error');
        setMessage(INVALID_RECOVERY_MESSAGE);
      }
    })();

    return () => {
      active = false;
      recoveryAccessTokenRef.current = '';
    };
  }, [recoveryCallback, supabase]);

  useEffect(() => {
    const focusTarget =
      state === 'revoking'
        ? primaryActionRef.current
        : state === 'signout-failed'
          ? retrySignOutRef.current
          : state === 'success'
            ? returnLinkRef.current
            : null;
    if (!focusTarget) return;

    const frame = window.requestAnimationFrame(() => focusTarget.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [state]);

  const setError = (nextMessage: string) => {
    setStatusTone('error');
    setMessage(nextMessage);
  };

  const revokeRecoverySessions = async (retry = false) => {
    if (!supabase || (retry && !recoveryAccessTokenRef.current)) return false;

    try {
      if (!retry) {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) return false;
        recoveryAccessTokenRef.current = data.session.access_token;
      }
      // Failed signOut calls also clear the isolated client's session. Retry
      // with its validated JWT so a missing local session cannot imply success.
      const { error } = retry
        ? await supabase.auth.admin.signOut(recoveryAccessTokenRef.current, 'global')
        : await supabase.auth.signOut({ scope: 'global' });
      return !error;
    } catch {
      return false;
    }
  };

  const completeRecovery = () => {
    recoveryAccessTokenRef.current = '';
    clearRecoveryRuntimeCache();
    setPassword('');
    setConfirmation('');
    setState('success');
    setStatusTone('success');
    setMessage(
      'Password updated and refresh sessions revoked. Log in again with the new password.',
    );
  };

  const handleRetrySignOut = async () => {
    if (state !== 'signout-failed' || operationInFlightRef.current) return;

    operationInFlightRef.current = true;
    setState('revoking');
    setStatusTone('info');
    setMessage('Revoking active refresh sessions…');
    try {
      if (await revokeRecoverySessions(true)) {
        completeRecovery();
        return;
      }

      setState('signout-failed');
      setStatusTone('error');
      setMessage(
        'Refresh sessions are still active. Check your connection and retry secure sign-out.',
      );
    } finally {
      operationInFlightRef.current = false;
    }
  };

  const handlePasswordResetSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state !== 'ready' || !supabase || operationInFlightRef.current) return;

    if (!report.isValid) {
      setError(formatPasswordSecurityMessage(report));
      return;
    }

    if (password !== confirmation) {
      setError('Password confirmation does not match. Enter the same password in both fields.');
      return;
    }

    operationInFlightRef.current = true;
    setState('saving');
    setStatusTone('info');
    setMessage('Updating your credential and closing the recovery session…');

    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setState('ready');
        setError(getSafeAuthErrorMessage(error, 'reset-password'));
        return;
      }

      setState('revoking');
      setMessage('Password updated. Revoking active refresh sessions…');
      if (!(await revokeRecoverySessions())) {
        setPassword('');
        setConfirmation('');
        setState('signout-failed');
        setStatusTone('error');
        setMessage(
          'Password updated, but refresh sessions could not be revoked. Retry secure sign-out before leaving this page.',
        );
        return;
      }
      completeRecovery();
    } catch (error) {
      setState('ready');
      setError(getSafeAuthErrorMessage(error, 'reset-password'));
    } finally {
      operationInFlightRef.current = false;
    }
  };

  const formAvailable = state === 'ready' || state === 'saving';
  const heading =
    state === 'checking'
      ? {
          eyebrow: 'Credential control',
          title: 'Checking recovery link',
          description:
            'The time-limited link must be verified before password controls become available.',
        }
      : state === 'invalid'
        ? {
            eyebrow: 'Recovery unavailable',
            title: 'Request a new recovery link',
            description: 'This link cannot authorize a password change.',
          }
        : state === 'ready' || state === 'saving'
          ? {
              eyebrow: 'Verified reset',
              title: 'Choose a new password',
              description: accountEmail
                ? `Updating access for ${accountEmail}`
                : 'Your recovery session is ready.',
            }
          : state === 'success'
            ? {
                eyebrow: 'Credential updated',
                title: 'Password secured',
                description: 'Refresh sessions are revoked. Sign in again with your new password.',
              }
            : {
                eyebrow: 'Credential updated',
                title: 'Close active sessions',
                description: 'Finish revoking refresh access before leaving this page.',
              };

  return (
    <main className="chart-terminal auth-recovery-page" data-theme="dark">
      <section className="auth-recovery-shell" aria-labelledby="password-reset-title">
        <aside className="auth-recovery-brief">
          <a className="auth-recovery-brand" href="/" aria-label="TradingVoo market desk">
            <BrandMark className="auth-recovery-brand-mark" />
            <strong>TradingVoo</strong>
          </a>
          <div>
            <span className="auth-recovery-eyebrow">Credential control</span>
            <h2>Secure account recovery</h2>
            <p>
              Recovery is isolated from chart data and available only while the authentication
              session in your email link remains valid.
            </p>
          </div>
          <dl className="auth-recovery-proof" aria-label="Recovery safeguards">
            <div>
              <dt>Session</dt>
              <dd>Time-limited</dd>
            </div>
            <div>
              <dt>Credential</dt>
              <dd>Auth service only</dd>
            </div>
            <div>
              <dt>On completion</dt>
              <dd>Refresh revoked</dd>
            </div>
          </dl>
        </aside>

        <form
          className="header-modal auth-recovery-card"
          onSubmit={(event) => void handlePasswordResetSubmit(event)}
        >
          <div className="header-modal-title auth-dialog-title">
            <div className="auth-dialog-title-copy">
              <span>{heading.eyebrow}</span>
              <h1 id="password-reset-title">{heading.title}</h1>
              <small>{heading.description}</small>
            </div>
          </div>

          <div className="auth-dialog-body auth-recovery-card-body">
            {state === 'checking' ? (
              <div className="auth-recovery-checking" role="status">
                <span className="auth-recovery-spinner" aria-hidden="true" />
                <div>
                  <strong>Checking recovery link</strong>
                  <p>This usually takes less than a second.</p>
                </div>
              </div>
            ) : null}

            {state === 'revoking' ? (
              <div className="auth-recovery-checking" role="status">
                <span className="auth-recovery-spinner" aria-hidden="true" />
                <div>
                  <strong>Closing refresh sessions</strong>
                  <p>The password is updated; secure sign-out is still in progress.</p>
                </div>
              </div>
            ) : null}

            {formAvailable ? (
              <div className="auth-email-fields">
                <PasswordField
                  autoFocus
                  context={{ email: accountEmail }}
                  disabled={state === 'saving'}
                  id="reset-password-input"
                  label="New password"
                  mode="new"
                  report={report}
                  showGuidance
                  showTools
                  value={password}
                  onChange={setPassword}
                  onError={setError}
                />
                <PasswordField
                  describedBy={
                    confirmationMismatch ? 'reset-password-confirmation-error' : undefined
                  }
                  disabled={state === 'saving'}
                  errorMessageId="reset-password-confirmation-error"
                  id="reset-password-confirmation"
                  invalid={confirmationMismatch}
                  label="Confirm new password"
                  mode="confirmation"
                  value={confirmation}
                  onChange={setConfirmation}
                  onError={setError}
                />
                {confirmationMismatch ? (
                  <span className="auth-confirmation-hint" id="reset-password-confirmation-error">
                    Passwords do not match yet.
                  </span>
                ) : null}
              </div>
            ) : null}

            {state === 'success' ? (
              <div className="auth-recovery-confirmation auth-recovery-complete">
                <span className="auth-recovery-mark" aria-hidden="true">
                  ✓
                </span>
                <div>
                  <strong>Credential rotation complete</strong>
                  <p>Use the new password the next time you log in to TradingVoo.</p>
                </div>
              </div>
            ) : null}

            <div
              className="auth-dialog-status"
              data-tone={statusTone}
              role={statusTone === 'error' ? 'alert' : 'status'}
              aria-live={statusTone === 'error' ? 'assertive' : 'polite'}
            >
              <span className="auth-dialog-status-dot" aria-hidden="true" />
              <span>{message}</span>
            </div>
          </div>

          <div className="settings-footer auth-dialog-footer auth-recovery-footer">
            {state === 'invalid' || state === 'success' ? (
              <a ref={state === 'success' ? returnLinkRef : undefined} href="/">
                Return to market desk
              </a>
            ) : (
              <span />
            )}
            {state === 'ready' || state === 'saving' || state === 'revoking' ? (
              <button
                ref={primaryActionRef}
                type={state === 'ready' ? 'submit' : 'button'}
                className="settings-ok"
                aria-busy={state === 'saving' || state === 'revoking' || undefined}
                aria-disabled={state !== 'ready' || undefined}
              >
                {state === 'saving'
                  ? 'Securing…'
                  : state === 'revoking'
                    ? 'Revoking sessions…'
                    : 'Update password'}
              </button>
            ) : null}
            {state === 'signout-failed' ? (
              <button
                ref={retrySignOutRef}
                type="button"
                className="settings-ok"
                onClick={() => void handleRetrySignOut()}
              >
                Retry secure sign-out
              </button>
            ) : null}
          </div>
        </form>
      </section>
    </main>
  );
}
