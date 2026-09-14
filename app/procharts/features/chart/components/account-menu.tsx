'use client';

import {
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Compass,
  List,
  LogIn,
  LogOut,
  Settings2,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef } from 'react';

export type MobileDestination = 'watchlist' | 'chart' | 'explore' | 'community';

/**
 * What the bottom navigation used to carry. It lives here now: at phone width the
 * chart owns every pixel below the command row (design/DESIGN.md § Responsive
 * Behavior), so the destinations are rows in the menu the ☰ opens.
 */
export const MOBILE_DESTINATIONS: ReadonlyArray<{
  id: MobileDestination;
  label: string;
  icon: LucideIcon;
}> = [
  { id: 'watchlist', label: 'Watchlist', icon: List },
  { id: 'chart', label: 'Chart', icon: ChartNoAxesCombined },
  { id: 'explore', label: 'Explore', icon: Compass },
  { id: 'community', label: 'Community', icon: Users },
];

interface AccountMenuProps {
  isAuthenticated: boolean;
  userLabel: string;
  activeDestination: MobileDestination;
  signOutPending: boolean;
  signOutError: string;
  onNavigate: (destination: MobileDestination) => void;
  onClose: () => void;
  onSettings: () => void;
  onSignOut: () => Promise<void>;
  onAuth: (mode: 'login' | 'signup') => void;
}

/** Native modality keeps the chart inert; cleanup restores the trigger after unmount. */
export function AccountMenu({
  isAuthenticated,
  userLabel,
  activeDestination,
  signOutPending,
  signOutError,
  onNavigate,
  onClose,
  onSettings,
  onSignOut,
  onAuth,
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
      aria-label="Menu"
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
        <p className="account-group">Go to</p>
        {MOBILE_DESTINATIONS.map(({ id, label, icon: Icon }) => {
          const current = id === activeDestination;
          return (
            <button
              key={id}
              type="button"
              className="account-row"
              aria-current={current ? 'page' : undefined}
              onClick={() => onNavigate(id)}
            >
              <Icon size={22} aria-hidden="true" />
              <span>{label}</span>
              {current ? null : <ChevronRight size={18} aria-hidden="true" />}
            </button>
          );
        })}
        <hr className="account-separator" />
        <p className="account-group">Account</p>
        {isAuthenticated ? (
          <div className="account-identity">
            <span className="account-avatar" aria-hidden="true">
              {userLabel[0]?.toUpperCase()}
            </span>
            <div>
              <h2>{userLabel}</h2>
              <p>Account</p>
            </div>
          </div>
        ) : null}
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
        {isAuthenticated ? (
          <button
            type="button"
            className="account-row"
            disabled={signOutPending}
            onClick={() => void onSignOut()}
          >
            <LogOut size={22} aria-hidden="true" />
            <span>{signOutPending ? 'Logging out…' : 'Log out'}</span>
          </button>
        ) : (
          <>
            <button type="button" className="account-row" onClick={() => onAuth('login')}>
              <LogIn size={22} aria-hidden="true" />
              <span>Log in</span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            <button type="button" className="account-row" onClick={() => onAuth('signup')}>
              <UserPlus size={22} aria-hidden="true" />
              <span>Sign up</span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </>
        )}
        {signOutError ? (
          <p className="account-error" role="alert">
            {signOutError}
          </p>
        ) : null}
      </div>
    </dialog>
  );
}
