'use client';

import { ChevronLeft, Mail } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { getSupabaseBrowserClient } from '../lib/supabaseBrowserClient';
import { AUTH_OAUTH_PROVIDERS, type AuthMode, type AuthOAuthProvider } from '../lib/authProviders';
import { buildOAuthReturnUrl } from '../lib/oauth-redirect';
import {
  EMAIL_CONFIRMATION_PATH,
  isEmailConfirmationRequiredError,
  isUserWaitingForEmailConfirmation,
  persistPendingEmailConfirmation,
} from '../lib/pendingEmailConfirmation';
import {
  formatPasswordSecurityMessage,
  getPasswordSecurityReport,
  getSafeAuthErrorMessage,
  isRecoveryIdentityMiss,
} from '../lib/passwordSecurity';
import { PasswordField } from './PasswordField';

interface AuthDialogProps {
  mode: AuthMode;
  presentation?: 'dialog' | 'menu';
  notice?: string;
  /** Feature that triggered the gate, e.g. "indicators" → "Sign up to use indicators." */
  actionLabel?: string;
  initialEmail?: string;
  onClose: () => void;
  /**
   * Fired before a sign-in handshake and cleared on failure so the chart can
   * attribute the next Supabase SIGNED_IN event to an explicit user action.
   */
  onTrackingIntent?: (event: 'sign_in' | null) => void;
}

type AuthView = AuthMode | 'forgot-password';
type AuthStatusTone = 'error' | 'info' | 'success';

interface AuthFormState {
  displayName: string;
  email: string;
  password: string;
}

const EMPTY_AUTH_FORM: AuthFormState = {
  displayName: '',
  email: '',
  password: '',
};
const NOT_CONNECTED_MESSAGE = 'Accounts are not connected on this deployment yet.';
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const AUTH_VIEW_COPY: Record<
  AuthView,
  { eyebrow: string; title: string; description: string; dialogLabel: string }
> = {
  login: {
    eyebrow: 'Secure account access',
    title: 'Return to your workspace',
    description: 'Open saved layouts, alerts, watchlists, and account-only research tools.',
    dialogLabel: 'Log in',
  },
  signup: {
    eyebrow: 'Protected workspace setup',
    title: 'Create your trading account',
    description:
      'Keep layouts, alerts, and research tools available across your signed-in devices.',
    dialogLabel: 'Sign up',
  },
  'forgot-password': {
    eyebrow: 'Account recovery',
    title: 'Reset your password',
    description: 'We will send a time-limited recovery link to the email attached to your account.',
    dialogLabel: 'Forgot password',
  },
};

export function AuthDialog({
  mode,
  presentation = 'dialog',
  notice = '',
  actionLabel = '',
  initialEmail = '',
  onClose,
  onTrackingIntent,
}: AuthDialogProps) {
  const supabase = getSupabaseBrowserClient();
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const doneButtonRef = useRef<HTMLButtonElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const firstProviderRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const requestInFlightRef = useRef(false);
  onCloseRef.current = onClose;

  const [view, setView] = useState<AuthView>(mode);
  const [emailSelected, setEmailSelected] = useState(false);
  const [form, setForm] = useState<AuthFormState>(() => ({
    ...EMPTY_AUTH_FORM,
    email: initialEmail,
  }));
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(supabase ? '' : NOT_CONNECTED_MESSAGE);
  const [statusTone, setStatusTone] = useState<AuthStatusTone>('info');
  const [recoverySent, setRecoverySent] = useState(false);
  const copy = AUTH_VIEW_COPY[view];
  const isLogin = view === 'login';
  const isSignup = view === 'signup';
  const isForgotPassword = view === 'forgot-password';
  const isMenu = presentation === 'menu';
  const providerStep = isMenu && !emailSelected && !isForgotPassword;
  const passwordReport = useMemo(
    () =>
      getPasswordSecurityReport(form.password, {
        displayName: form.displayName,
        email: form.email,
      }),
    [form.displayName, form.email, form.password],
  );

  useEffect(() => {
    setView(mode);
    setForm({ ...EMPTY_AUTH_FORM, email: initialEmail });
    setLoading(false);
    setMessage(supabase ? '' : NOT_CONNECTED_MESSAGE);
    setStatusTone('info');
    setRecoverySent(false);
    setEmailSelected(false);
    requestInFlightRef.current = false;
  }, [initialEmail, mode, supabase]);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isolatedElements: Array<{
      element: HTMLElement;
      hadInert: boolean;
      previousAriaHidden: string | null;
    }> = [];
    let modalBranch: HTMLElement | null = backdropRef.current;

    // A modal can be mounted inside the chart, scanner, or account gate. Hide
    // every sibling branch up to <body> so only this dialog remains available
    // to assistive technology and pointer/keyboard navigation.
    while (modalBranch?.parentElement) {
      const parent = modalBranch.parentElement;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === modalBranch || !(sibling instanceof HTMLElement)) continue;
        isolatedElements.push({
          element: sibling,
          hadInert: sibling.hasAttribute('inert'),
          previousAriaHidden: sibling.getAttribute('aria-hidden'),
        });
        sibling.setAttribute('inert', '');
        sibling.setAttribute('aria-hidden', 'true');
      }
      if (parent === document.body) break;
      modalBranch = parent;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const activeElement = document.activeElement;
      if (!(activeElement instanceof Node) || !dialogRef.current?.contains(activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      for (const { element, hadInert, previousAriaHidden } of isolatedElements.reverse()) {
        if (!hadInert) element.removeAttribute('inert');
        // React may already have changed a sibling while unmounting the modal
        // (AuthGate removes its own hidden state in the same close commit). Do
        // not overwrite that newer owner state with this effect's snapshot.
        if (element.getAttribute('aria-hidden') === 'true') {
          if (previousAriaHidden === null) element.removeAttribute('aria-hidden');
          else element.setAttribute('aria-hidden', previousAriaHidden);
        }
      }
      previouslyFocused?.focus();
    };
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (providerStep) firstProviderRef.current?.focus();
      else if (recoverySent) doneButtonRef.current?.focus();
      else if (view === 'signup') nameInputRef.current?.focus();
      else emailInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [view, recoverySent, providerStep]);

  const setStatus = (nextMessage: string, tone: AuthStatusTone) => {
    setMessage(nextMessage);
    setStatusTone(tone);
  };

  const switchView = (nextView: AuthView) => {
    setView(nextView);
    setEmailSelected(true);
    setForm((current) => ({ ...EMPTY_AUTH_FORM, email: current.email }));
    setRecoverySent(false);
    setStatus(supabase ? '' : NOT_CONNECTED_MESSAGE, 'info');
  };

  const handleOAuthSignIn = async (provider: AuthOAuthProvider) => {
    if (requestInFlightRef.current) return;
    if (!supabase) {
      setStatus(NOT_CONNECTED_MESSAGE, 'error');
      return;
    }

    requestInFlightRef.current = true;
    setLoading(true);
    setStatus('', 'info');

    try {
      onTrackingIntent?.('sign_in');
      const returnUrl = buildOAuthReturnUrl(window.location.href);
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: { redirectTo: returnUrl },
      });

      if (error) {
        onTrackingIntent?.(null);
        setStatus(getSafeAuthErrorMessage(error, 'oauth'), 'error');
      }
    } catch (error) {
      onTrackingIntent?.(null);
      setStatus(getSafeAuthErrorMessage(error, 'oauth'), 'error');
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  };

  const handleAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (providerStep) return;
    const email = form.email.trim();

    if (!email) {
      setStatus('Enter your account email.', 'error');
      return;
    }

    if (!supabase) {
      setStatus(NOT_CONNECTED_MESSAGE, 'error');
      return;
    }

    if (isForgotPassword) {
      if (requestInFlightRef.current) return;
      requestInFlightRef.current = true;
      setLoading(true);
      setStatus('', 'info');

      try {
        const redirectTo = new URL('/auth/reset-password', window.location.origin).toString();
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
        if (error && !isRecoveryIdentityMiss(error)) {
          setStatus(getSafeAuthErrorMessage(error, 'forgot-password'), 'error');
          return;
        }

        setRecoverySent(true);
        setStatus(
          `If an account exists for ${email}, a secure reset link is on its way. Check your inbox and spam folder.`,
          'success',
        );
      } catch (error) {
        setStatus(getSafeAuthErrorMessage(error, 'forgot-password'), 'error');
      } finally {
        requestInFlightRef.current = false;
        setLoading(false);
      }
      return;
    }

    if (!form.password) {
      setStatus('Enter your email and password.', 'error');
      return;
    }

    if (isSignup && !passwordReport.isValid) {
      setStatus(formatPasswordSecurityMessage(passwordReport), 'error');
      return;
    }

    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setLoading(true);
    setStatus('', 'info');

    try {
      onTrackingIntent?.('sign_in');
      const result = isSignup
        ? await supabase.auth.signUp({
            email,
            password: form.password,
            options: {
              data: { display_name: form.displayName.trim() || undefined },
              emailRedirectTo: new URL(EMAIL_CONFIRMATION_PATH, window.location.origin).toString(),
            },
          })
        : await supabase.auth.signInWithPassword({ email, password: form.password });

      if (result.error) {
        onTrackingIntent?.(null);
        if (!isSignup && isEmailConfirmationRequiredError(result.error)) {
          persistPendingEmailConfirmation(email);
          window.location.assign(EMAIL_CONFIRMATION_PATH);
          return;
        }
        setStatus(getSafeAuthErrorMessage(result.error, isSignup ? 'signup' : 'login'), 'error');
        return;
      }

      if (
        (isSignup && !result.data.session) ||
        isUserWaitingForEmailConfirmation(result.data.user)
      ) {
        onTrackingIntent?.(null);
        persistPendingEmailConfirmation(email);
        window.location.assign(EMAIL_CONFIRMATION_PATH);
        return;
      }

      onCloseRef.current();
    } catch (error) {
      onTrackingIntent?.(null);
      setStatus(getSafeAuthErrorMessage(error, isSignup ? 'signup' : 'login'), 'error');
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div
      ref={backdropRef}
      className="header-modal-backdrop auth-dialog-backdrop"
      data-presentation={presentation}
      onMouseDown={() => onCloseRef.current()}
    >
      <form
        ref={dialogRef}
        className="header-modal auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-describedby="auth-dialog-description"
        aria-label={copy.dialogLabel}
        data-view={view}
        data-presentation={presentation}
        data-provider-step={providerStep ? 'true' : undefined}
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => void handleAuthSubmit(event)}
      >
        {isMenu ? (
          <div className="account-screen-header">
            <button
              type="button"
              className="account-back"
              disabled={loading}
              onClick={() => {
                if (providerStep) onCloseRef.current();
                else if (isForgotPassword) switchView('login');
                else {
                  setEmailSelected(false);
                  setView('login');
                  setForm((current) => ({ ...current, password: '' }));
                  setStatus(supabase ? '' : NOT_CONNECTED_MESSAGE, 'info');
                }
              }}
            >
              <ChevronLeft size={22} aria-hidden="true" />
              <span>Back</span>
            </button>
          </div>
        ) : null}
        <div className="header-modal-title auth-dialog-title">
          <div className="auth-dialog-title-copy">
            {isMenu ? <span className="account-brand" aria-hidden="true" /> : <span>{copy.eyebrow}</span>}
            <h2 id="auth-dialog-title">{providerStep ? 'Welcome to ProCharting' : copy.title}</h2>
            <small id="auth-dialog-description" hidden={providerStep}>
              {copy.description}
            </small>
          </div>
          {!isMenu ? (
            <button
              type="button"
              aria-label="Close account access"
              onClick={() => onCloseRef.current()}
            >
              ×
            </button>
          ) : null}
        </div>

        <div className="auth-dialog-body">
          {notice ? (
            <p className="auth-dialog-status" data-tone="error" role="alert">
              {notice}
            </p>
          ) : null}
          {actionLabel && !isForgotPassword ? (
            <span className="auth-dialog-context">
              Account access required <strong>{actionLabel}</strong>
            </span>
          ) : null}

          {!isForgotPassword && (!isMenu || providerStep) ? (
            <>
              <div className="auth-provider-list" aria-label="Single sign-on options">
                {AUTH_OAUTH_PROVIDERS.map((option, index) => (
                  <button
                    ref={index === 0 ? firstProviderRef : undefined}
                    key={option.provider}
                    type="button"
                    className={`auth-provider-button ${option.provider}`}
                    disabled={loading}
                    onClick={() => void handleOAuthSignIn(option.provider)}
                  >
                    <span className="auth-provider-mark" aria-hidden="true">
                      <img className="auth-provider-icon" src={option.iconSrc} alt="" />
                    </span>
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
              <span className="auth-dialog-divider" aria-hidden="true">
                <span />
                <small>{providerStep ? 'or sign in with' : 'Or continue with email'}</small>
                <span />
              </span>
            </>
          ) : null}

          {providerStep ? (
            <button
              type="button"
              className="auth-provider-button account-email-option"
              disabled={loading}
              onClick={() => setEmailSelected(true)}
            >
              <Mail size={22} aria-hidden="true" />
              <span>Email</span>
            </button>
          ) : recoverySent ? (
            <div className="auth-recovery-confirmation">
              <span className="auth-recovery-mark" aria-hidden="true">
                ✓
              </span>
              <div>
                <strong>Recovery request recorded</strong>
                <p>
                  The link is time-limited and can be used only through the secure account service.
                </p>
              </div>
            </div>
          ) : (
            <div className="auth-email-fields">
              {isSignup ? (
                <label className="header-panel-field" htmlFor="auth-name-input">
                  <span>Display name (optional)</span>
                  <input
                    ref={nameInputRef}
                    id="auth-name-input"
                    autoComplete="name"
                    disabled={loading}
                    maxLength={80}
                    placeholder="Jordan Lee"
                    value={form.displayName}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, displayName: event.target.value }))
                    }
                  />
                </label>
              ) : null}

              <label className="header-panel-field" htmlFor="auth-email-input">
                <span>{isForgotPassword ? 'Account email' : 'Email'}</span>
                <input
                  ref={emailInputRef}
                  id="auth-email-input"
                  autoComplete="email"
                  disabled={loading}
                  inputMode="email"
                  maxLength={320}
                  placeholder="you@company.com"
                  required
                  type="email"
                  value={form.email}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, email: event.target.value }))
                  }
                />
              </label>

              {!isForgotPassword ? (
                <>
                  <PasswordField
                    key={view}
                    context={{ displayName: form.displayName, email: form.email }}
                    disabled={loading}
                    id="auth-password-input"
                    label="Password"
                    mode={isSignup ? 'new' : 'current'}
                    report={passwordReport}
                    showGuidance={isSignup}
                    showTools={isSignup}
                    value={form.password}
                    onChange={(password) => setForm((current) => ({ ...current, password }))}
                    onError={(nextMessage) => setStatus(nextMessage, 'error')}
                  />
                  {isLogin ? (
                    <div className="auth-forgot-row">
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => switchView('forgot-password')}
                      >
                        Forgot password?
                      </button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          )}

          {message ? (
            <div
              className="auth-dialog-status"
              data-tone={statusTone}
              role={statusTone === 'error' ? 'alert' : 'status'}
              aria-live={statusTone === 'error' ? 'assertive' : 'polite'}
            >
              <span className="auth-dialog-status-dot" aria-hidden="true" />
              <span>{message}</span>
            </div>
          ) : null}

          {!isForgotPassword && !providerStep ? (
            <p className="auth-dialog-fineprint">
              Password and social sign-in use the same protected account. Your chart workspace stays
              connected whichever method you choose.
            </p>
          ) : null}
        </div>

        <div className="settings-footer auth-dialog-footer">
          {providerStep ? (
            <span className="account-signup-prompt">
              Don't have an account?{' '}
              <button
                type="button"
                className="account-link"
                disabled={loading}
                onClick={() => switchView('signup')}
              >
                Sign up
              </button>
            </span>
          ) : isForgotPassword ? (
            <>
              <button type="button" disabled={loading} onClick={() => switchView('login')}>
                Back to log in
              </button>
              {recoverySent ? (
                <button
                  ref={doneButtonRef}
                  type="button"
                  className="settings-ok"
                  onClick={() => onCloseRef.current()}
                >
                  Done
                </button>
              ) : (
                <button type="submit" className="settings-ok" disabled={loading}>
                  {loading ? 'Sending…' : 'Send reset link'}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={() => switchView(isSignup ? 'login' : 'signup')}
              >
                {isSignup ? 'Log in instead' : 'Create account'}
              </button>
              <button type="submit" className="settings-ok" disabled={loading}>
                {loading ? 'Working…' : isSignup ? 'Sign up' : 'Log in'}
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
