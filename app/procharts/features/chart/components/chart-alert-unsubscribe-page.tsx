'use client';

import { useRef, useState } from 'react';

import { BrandMark } from '@/components/brand-logo';

type UnsubscribeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'done'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

/**
 * The page an alert email's "Stop emails for this alert" link opens. Opening it changes nothing;
 * the button does. It reuses the account recovery page's shell and card.
 */
export function ChartAlertUnsubscribePage({
  alertId,
  token,
}: {
  alertId: string | null;
  token: string | null;
}) {
  const [state, setState] = useState<UnsubscribeState>({ kind: 'idle' });
  const statusRef = useRef<HTMLDivElement>(null);
  const linkComplete = Boolean(alertId && token);

  const handleStop = async () => {
    if (!alertId || !token || state.kind === 'sending' || state.kind === 'done') return;
    setState({ kind: 'sending' });
    let next: UnsubscribeState;
    try {
      const query = new URLSearchParams({ alert: alertId, token });
      const response = await fetch(`/api/alerts/unsubscribe?${query.toString()}`, {
        method: 'POST',
        cache: 'no-store',
      });
      const body: unknown = await response.json().catch(() => null);
      const message =
        typeof body === 'object' && body !== null && typeof (body as { message?: unknown }).message === 'string'
          ? (body as { message: string }).message
          : 'Emails could not be stopped right now. Please try again.';
      next = response.ok ? { kind: 'done', message } : { kind: 'error', message };
    } catch {
      next = { kind: 'error', message: 'Emails could not be stopped right now. Check your connection and try again.' };
    }
    setState(next);
    window.requestAnimationFrame(() => statusRef.current?.focus());
  };

  // A finished or unusable link leaves only the way back; otherwise the one action.
  const canStop = linkComplete && state.kind !== 'done';
  const status =
    state.kind === 'done' || state.kind === 'error'
      ? state
      : linkComplete
        ? null
        : ({ kind: 'error', message: 'This unsubscribe link is incomplete. Open it again from the email.' } as const);

  return (
    <main className="chart-terminal auth-recovery-page" data-theme="dark">
      <section className="auth-recovery-shell" aria-labelledby="alert-unsubscribe-title">
        <aside className="auth-recovery-brief">
          <a className="auth-recovery-brand" href="/" aria-label="TradingVoo market desk">
            <BrandMark className="auth-recovery-brand-mark" />
            <strong>TradingVoo</strong>
          </a>
          <div>
            <span className="auth-recovery-eyebrow">Alert email</span>
            <h2>One alert, one switch</h2>
            <p>
              This stops the emails for a single chart alert. The alert itself keeps running on
              your chart, and your other alerts are not affected.
            </p>
          </div>
          <dl className="auth-recovery-proof" aria-label="What changes">
            <div>
              <dt>Emails</dt>
              <dd>Off for this alert</dd>
            </div>
            <div>
              <dt>Alert</dt>
              <dd>Keeps running</dd>
            </div>
            <div>
              <dt>Undo</dt>
              <dd>Alert → Notifications</dd>
            </div>
          </dl>
        </aside>

        <section className="header-modal auth-recovery-card">
          <div className="header-modal-title auth-dialog-title">
            <div className="auth-dialog-title-copy">
              <span>Chart alert</span>
              <h1 id="alert-unsubscribe-title">Stop emails for this alert</h1>
              <small>
                You will no longer get an email when this alert triggers. To get them again, open
                the alert on the chart and turn on Send email.
              </small>
            </div>
          </div>

          {status ? (
            <div className="auth-dialog-body auth-recovery-card-body">
              <div
                ref={statusRef}
                className="auth-dialog-status"
                data-tone={status.kind === 'done' ? 'success' : 'error'}
                role={status.kind === 'done' ? 'status' : 'alert'}
                aria-live={status.kind === 'done' ? 'polite' : 'assertive'}
                tabIndex={-1}
              >
                <span className="auth-dialog-status-dot" aria-hidden="true" />
                <span>{status.message}</span>
              </div>
            </div>
          ) : null}

          <div className="settings-footer auth-dialog-footer auth-recovery-footer">
            {canStop ? (
              <>
                <span />
                <button
                  type="button"
                  className="settings-ok"
                  aria-busy={state.kind === 'sending' || undefined}
                  aria-disabled={state.kind === 'sending' || undefined}
                  onClick={() => void handleStop()}
                >
                  {state.kind === 'sending' ? 'Stopping…' : state.kind === 'error' ? 'Try again' : 'Stop emails'}
                </button>
              </>
            ) : (
              <a href="/">Return to market desk</a>
            )}
          </div>
        </section>
      </section>
    </main>
  );
}
