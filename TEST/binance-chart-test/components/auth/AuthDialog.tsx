'use client';

import { useState } from 'react';

import { getSupabaseBrowserClient } from '../../lib/auth/supabaseBrowserClient';
import {
  AUTH_OAUTH_PROVIDERS,
  type AuthMode,
  type AuthOAuthProvider,
} from '../../lib/auth/authProviders';

interface AuthDialogProps {
  mode: AuthMode;
  /** Feature that triggered the gate, e.g. "indicators" → "Sign up to use indicators." */
  actionLabel?: string;
  onClose: () => void;
  /**
   * Fired the moment the OAuth handshake leaves the browser (and again with null
   * if it fails) so the host page can attribute its analytics event to the
   * session that arrives on the next auth state change.
   */
  onTrackingIntent?: (event: 'sign_in' | null) => void;
}

const NOT_CONNECTED_MESSAGE = 'Accounts are not connected on this deployment yet.';

/**
 * Accounts are OAuth-only — Google or GitHub, no email/password form. Both
 * modes run the same handshake; `mode` only decides the wording.
 */
export function AuthDialog({ mode, actionLabel = '', onClose, onTrackingIntent }: AuthDialogProps) {
  const supabase = getSupabaseBrowserClient();
  const [message, setMessage] = useState(supabase ? '' : NOT_CONNECTED_MESSAGE);
  const [loading, setLoading] = useState(false);

  const handleOAuthSignIn = async (provider: AuthOAuthProvider) => {
    if (!supabase) {
      setMessage(NOT_CONNECTED_MESSAGE);
      return;
    }

    setLoading(true);
    setMessage('');

    try {
      onTrackingIntent?.('sign_in');
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: window.location.origin,
        },
      });

      if (error) {
        onTrackingIntent?.(null);
        setMessage(error.message);
      }
    } catch (error) {
      onTrackingIntent?.(null);
      setMessage(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="header-modal-backdrop" onMouseDown={onClose}>
      <div
        className="header-modal auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'signup' ? 'Sign up' : 'Log in'}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title auth-dialog-title">
          <div className="auth-dialog-title-copy">
            <span>{mode === 'signup' ? 'Start trading workspace' : 'Return to workspace'}</span>
            <strong>{mode === 'signup' ? 'Create your account' : 'Log in'}</strong>
            <small>Continue with Google or GitHub — no password to remember.</small>
          </div>
          <button type="button" aria-label="Close menu" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="auth-dialog-body">
          {actionLabel && (
            <span className="auth-dialog-copy">
              {mode === 'signup' ? 'Sign up' : 'Log in'} to use {actionLabel}.
            </span>
          )}
          <div className="auth-provider-list" aria-label="Sign in options">
            {AUTH_OAUTH_PROVIDERS.map((option) => (
              <button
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
          {message && <span className="auth-dialog-status">{message}</span>}
          <span className="auth-dialog-copy auth-dialog-fineprint">
            Signing in creates your ProCharting account if you do not have one yet.
          </span>
        </div>
      </div>
    </div>
  );
}
