'use client';

import { useState, type ReactNode } from 'react';

import { WorkbenchShellSkeleton } from '@/components/app-shell-skeleton';
import type { ThemeName } from '@/features/chart/types/rendering';

import { useSupabaseAuthUser } from '../lib/useSupabaseAuthUser';
import type { AuthMode } from '../lib/authProviders';
import { AuthDialog } from './AuthDialog';

interface AuthGateProps {
  /** Reads as "Sign in to use {feature}", e.g. "the Screener". */
  feature: string;
  /** The gated page's polarity, so the wall and its loading frame never flip it. */
  theme?: ThemeName;
  children: ReactNode;
}

/**
 * Account wall for the pages outside the free tier. A signed-out visitor gets
 * the 1D chart and the drawing tools on `/`; everything else lands here.
 *
 * The gated page stays mounted behind a blur so the visitor can see what an
 * account buys them, but it is inert and hidden from assistive tech.
 */
export function AuthGate({ feature, theme = 'light', children }: AuthGateProps) {
  const { user, resolved } = useSupabaseAuthUser();
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);

  // Never flash the wall at a signed-in visitor while getSession() is settling —
  // but returning null left the page blank for as long as the session took, so the
  // wait shows the workbench's own frame instead (design/DESIGN.md § States).
  if (!resolved) {
    return (
      <div className="auth-gate-loading chart-terminal" data-theme={theme} aria-busy="true">
        <WorkbenchShellSkeleton />
        <span className="sr-only" role="status">
          Checking your account
        </span>
      </div>
    );
  }
  if (user) return <>{children}</>;

  return (
    <div className="auth-gate chart-terminal" data-theme={theme}>
      <div className="auth-gate-behind" aria-hidden="true" inert>
        {children}
      </div>
      <div
        className="auth-gate-veil"
        role={authMode ? undefined : 'dialog'}
        aria-modal={authMode ? undefined : 'true'}
        aria-hidden={authMode ? 'true' : undefined}
        inert={authMode ? true : undefined}
        aria-label={`Sign in to use ${feature}`}
      >
        <div className="auth-gate-card">
          <span className="auth-gate-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                d="M8 10V7a4 4 0 0 1 8 0v3M6.5 10h11v9h-11z"
              />
            </svg>
          </span>
          <div className="auth-gate-copy">
            <h2>Sign in to use {feature}</h2>
            <p>
              Free accounts unlock every timeframe, indicators, watchlists, the screener, and the
              backtester. Charting on the daily and drawing on it stay free.
            </p>
          </div>
          <div className="auth-gate-actions">
            <button
              type="button"
              className="auth-gate-primary"
              onClick={() => setAuthMode('login')}
            >
              Log in
            </button>
            <button type="button" className="auth-gate-ghost" onClick={() => setAuthMode('signup')}>
              Sign up
            </button>
          </div>
          <a className="auth-gate-back" href="/">
            ← Back to chart
          </a>
        </div>
      </div>
      {authMode && (
        <AuthDialog mode={authMode} actionLabel={feature} onClose={() => setAuthMode(null)} />
      )}
    </div>
  );
}
