'use client';

import { useEffect, useRef, useState } from 'react';

import { BrandMark } from '@/components/brand-logo';

import {
  EMAIL_CONFIRMATION_PATH,
  isUserWaitingForEmailConfirmation,
  persistPendingEmailConfirmation,
  readPendingEmailConfirmation,
  type PendingEmailConfirmation,
} from '../lib/pendingEmailConfirmation';
import { useSupabaseAuthUser } from '../lib/useSupabaseAuthUser';
import { AuthDialog } from './AuthDialog';

type ConfirmationStatusTone = 'error' | 'info' | 'success';

export function EmailConfirmationPage() {
  const { resolved, supabase, user } = useSupabaseAuthUser();
  const [pending, setPending] = useState<PendingEmailConfirmation | null | undefined>(undefined);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [resending, setResending] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [message, setMessage] = useState('');
  const [statusTone, setStatusTone] = useState<ConfirmationStatusTone>('info');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const requestInFlightRef = useRef(false);
  const statusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stored = readPendingEmailConfirmation();
    if (stored) {
      setPending(stored);
      return;
    }

    setPending(
      isUserWaitingForEmailConfirmation(user) && user?.email
        ? persistPendingEmailConfirmation(user.email)
        : null,
    );
  }, [user]);

  const pendingResolved = pending !== undefined;
  useEffect(() => {
    if (!pendingResolved) return;
    const frame = window.requestAnimationFrame(() => headingRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [pendingResolved]);

  const email = pending?.email ?? user?.email ?? '';

  const setStatus = (nextMessage: string, tone: ConfirmationStatusTone) => {
    setMessage(nextMessage);
    setStatusTone(tone);
  };

  const handleConfirmationResend = async () => {
    if (requestInFlightRef.current || pending === undefined) return;
    if (!email) {
      setStatus('Open Log in and enter the email address you registered.', 'error');
      return;
    }
    if (!supabase) {
      setStatus('Email confirmation is not connected on this deployment.', 'error');
      return;
    }

    requestInFlightRef.current = true;
    setResending(true);
    setStatus('', 'info');
    try {
      const emailRedirectTo = new URL(EMAIL_CONFIRMATION_PATH, window.location.origin).toString();
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo },
      });
      if (error) {
        setStatus('Confirmation email could not be sent. Wait a moment and try again.', 'error');
        return;
      }
      setStatus(
        `If confirmation is still required for ${email}, a fresh message is on the way. Check your inbox and spam folder.`,
        'success',
      );
    } catch {
      setStatus(
        'Confirmation email could not be sent. Check your connection and try again.',
        'error',
      );
    } finally {
      requestInFlightRef.current = false;
      setResending(false);
    }
  };

  const handleSignOut = async () => {
    if (requestInFlightRef.current || !supabase) return;
    requestInFlightRef.current = true;
    setSigningOut(true);
    setStatus('', 'info');
    try {
      const { error } = await supabase.auth.signOut();
      // A failed remote logout still removes the local session, so only a remaining
      // session means this device is signed in.
      if (error && (await supabase.auth.getSession()).data.session) {
        setStatus('Sign-out could not be completed. Check your connection and try again.', 'error');
        return;
      }
      if (email) setPending(persistPendingEmailConfirmation(email));
      if (error) {
        setStatus(
          'You are logged out on this device. Other sessions could not be signed out.',
          'error',
        );
      } else {
        setStatus('Signed out. This confirmation checkpoint will remain when you return.', 'success');
      }
      window.requestAnimationFrame(() => statusRef.current?.focus());
    } catch {
      setStatus('Sign-out could not be completed. Check your connection and try again.', 'error');
    } finally {
      requestInFlightRef.current = false;
      setSigningOut(false);
    }
  };

  return (
    <main className="chart-terminal auth-recovery-page email-confirmation-page" data-theme="dark">
      <section className="auth-recovery-shell" aria-labelledby="email-confirmation-title">
        <aside className="auth-recovery-brief email-confirmation-brief">
          <div className="auth-recovery-brand" aria-label="TradingVoo">
            <BrandMark className="auth-recovery-brand-mark" />
            <strong>TradingVoo</strong>
          </div>

          <div>
            <span className="auth-recovery-eyebrow">Delivery checkpoint</span>
            <strong className="email-confirmation-brief-title">
              One click before the market desk
            </strong>
            <p>
              Confirm the address attached to your account so layouts, alerts, and research stay
              connected to the right market desk.
            </p>
          </div>

          <div className="email-confirmation-route" aria-hidden="true">
            <svg viewBox="0 0 360 176" focusable="false">
              <path
                className="email-confirmation-grid"
                d="M0 32H360M0 88H360M0 144H360M48 0V176M136 0V176M224 0V176M312 0V176"
              />
              <path
                className="email-confirmation-line"
                d="M8 137L58 119L101 128L151 78L199 95L249 47L291 65"
              />
              <circle className="email-confirmation-pulse" cx="291" cy="65" r="6" />
              <path className="email-confirmation-envelope" d="M275 55H350V111H275Z" />
              <path
                className="email-confirmation-envelope-fold"
                d="M276 57L312.5 86L349 57M276 109L301 82M349 109L324 82"
              />
            </svg>
            <span>Workspace → inbox → confirmed</span>
          </div>

          <dl className="auth-recovery-proof" aria-label="Confirmation checkpoint status">
            <div>
              <dt>Message</dt>
              <dd>Requested</dd>
            </div>
            <div>
              <dt>Access</dt>
              <dd>Paused</dd>
            </div>
            <div>
              <dt>Unlock</dt>
              <dd>One click</dd>
            </div>
          </dl>
        </aside>

        <section className="header-modal auth-recovery-card email-confirmation-card">
          <div className="header-modal-title auth-dialog-title">
            <div className="auth-dialog-title-copy">
              <span>Email confirmation required</span>
              <h1 ref={headingRef} id="email-confirmation-title" tabIndex={-1}>
                Check your inbox
              </h1>
              <small>
                If this address can be registered, confirmation instructions are on the way. Your
                workspace stays paused until the address is confirmed.
              </small>
            </div>
          </div>

          <div className="auth-dialog-body auth-recovery-card-body">
            <div className="email-confirmation-address">
              <span>Account email</span>
              <strong>{email || 'your registered email address'}</strong>
            </div>

            <ol className="email-confirmation-steps" aria-label="How to confirm your email">
              <li>
                <span aria-hidden="true">1</span>
                <div>
                  <strong>Look for a TradingVoo message</strong>
                  <p>
                    Check your inbox and spam folder. If no message arrives, log in or reset your
                    password.
                  </p>
                </div>
              </li>
              <li>
                <span aria-hidden="true">2</span>
                <div>
                  <strong>Select Confirm email</strong>
                  <p>The secure link returns here and verifies the address.</p>
                </div>
              </li>
              <li>
                <span aria-hidden="true">3</span>
                <div>
                  <strong>Continue to your workspace</strong>
                  <p>Confirm in this browser to unlock automatically, or return and log in.</p>
                </div>
              </li>
            </ol>

            {message ? (
              <div
                ref={statusRef}
                className="auth-dialog-status"
                data-tone={statusTone}
                role={statusTone === 'error' ? 'alert' : 'status'}
                aria-live={statusTone === 'error' ? 'assertive' : 'polite'}
                tabIndex={-1}
              >
                <span className="auth-dialog-status-dot" aria-hidden="true" />
                <span>{message}</span>
              </div>
            ) : null}

            {resolved && user ? (
              <button
                type="button"
                className="email-confirmation-signout"
                aria-disabled={signingOut || resending || undefined}
                onClick={() => void handleSignOut()}
              >
                {signingOut ? 'Signing out…' : `Sign out of ${user.email ?? 'this account'}`}
              </button>
            ) : null}
          </div>

          <div className="settings-footer auth-dialog-footer email-confirmation-footer">
            <button
              type="button"
              aria-disabled={resending || signingOut || pending === undefined || undefined}
              onClick={() => void handleConfirmationResend()}
            >
              {resending ? 'Sending…' : 'Resend confirmation'}
            </button>
            <button
              type="button"
              className="settings-ok"
              aria-disabled={resending || signingOut || undefined}
              onClick={() => {
                if (!resending && !signingOut) setAuthDialogOpen(true);
              }}
            >
              Log in after confirming
            </button>
          </div>
        </section>
      </section>

      {authDialogOpen ? (
        <AuthDialog mode="login" initialEmail={email} onClose={() => setAuthDialogOpen(false)} />
      ) : null}
    </main>
  );
}
