'use client';

import { ChevronLeft, ChevronRight, CircleHelp, LogOut, Settings2 } from 'lucide-react';
import { useEffect, useRef } from 'react';

interface AccountMenuProps {
  userLabel: string;
  signOutPending: boolean;
  signOutError: string;
  onClose: () => void;
  onSettings: () => void;
  onSignOut: () => Promise<void>;
}

/** Native modality keeps the chart inert; cleanup restores the trigger after unmount. */
export function AccountMenu({
  userLabel,
  signOutPending,
  signOutError,
  onClose,
  onSettings,
  onSignOut,
}: AccountMenuProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="account-menu"
      aria-label="Account menu"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href]',
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <div className="account-screen-header">
        <button type="button" className="account-back" onClick={onClose}>
          <ChevronLeft size={22} aria-hidden="true" />
          <span>Back</span>
        </button>
      </div>
      <div className="account-menu-body">
        <div className="account-identity">
          <span className="account-avatar" aria-hidden="true">
            {userLabel[0]?.toUpperCase()}
          </span>
          <div>
            <h2>{userLabel}</h2>
            <p>Account</p>
          </div>
        </div>
        <button type="button" className="account-row" onClick={onSettings}>
          <Settings2 size={22} aria-hidden="true" />
          <span>Chart settings</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        <a className="account-row" href="/docs">
          <CircleHelp size={22} aria-hidden="true" />
          <span>Help center</span>
          <ChevronRight size={18} aria-hidden="true" />
        </a>
        <button
          type="button"
          className="account-row"
          disabled={signOutPending}
          onClick={() => void onSignOut()}
        >
          <LogOut size={22} aria-hidden="true" />
          <span>{signOutPending ? 'Logging out…' : 'Log out'}</span>
        </button>
        {signOutError ? (
          <p className="account-error" role="alert">
            {signOutError}
          </p>
        ) : null}
      </div>
    </dialog>
  );
}
