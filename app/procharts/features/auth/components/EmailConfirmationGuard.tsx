'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import {
  EMAIL_CONFIRMATION_PATH,
  PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
  clearPendingEmailConfirmation,
  doesConfirmedUserMatchPendingEmail,
  hasUserConfirmedEmail,
  isUserWaitingForEmailConfirmation,
  persistPendingEmailConfirmation,
  readPendingEmailConfirmation,
  type PendingEmailConfirmation,
} from '../lib/pendingEmailConfirmation';
import { useSupabaseAuthUser } from '../lib/useSupabaseAuthUser';

interface EmailConfirmationGuardProps {
  children: ReactNode;
}

const EXEMPT_PATH_PREFIXES = ['/admin', '/docs', '/auth/reset-password'];

const isExemptPath = (pathname: string) =>
  EXEMPT_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const ConfirmationGuardLoading = () => (
  <main className="chart-terminal email-confirmation-loading" data-theme="dark">
    <span className="auth-recovery-spinner" aria-hidden="true" />
    <span className="sr-only" role="status">
      Checking account confirmation
    </span>
  </main>
);

function WorkspaceEmailConfirmationGuard({ children }: EmailConfirmationGuardProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolved, user } = useSupabaseAuthUser();
  const [pending, setPending] = useState<PendingEmailConfirmation | null | undefined>(undefined);
  const userIsWaiting = isUserWaitingForEmailConfirmation(user);
  const userIsConfirmed = hasUserConfirmedEmail(user);
  const confirmedUserUnlocks =
    userIsConfirmed && (!pending || doesConfirmedUserMatchPendingEmail(user, pending));

  useEffect(() => {
    setPending(readPendingEmailConfirmation());

    const handleStorage = (event: StorageEvent) => {
      if (event.key === PENDING_EMAIL_CONFIRMATION_STORAGE_KEY) {
        setPending(readPendingEmailConfirmation());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  useEffect(() => {
    if (pending === undefined || !resolved) return;

    if (confirmedUserUnlocks) {
      if (pending) {
        clearPendingEmailConfirmation();
        setPending(null);
      }
      if (pathname === EMAIL_CONFIRMATION_PATH) {
        router.replace('/');
      }
      return;
    }

    let nextPending = pending;
    if (userIsWaiting && user?.email && !pending) {
      nextPending = persistPendingEmailConfirmation(user.email);
      if (nextPending) setPending(nextPending);
    }

    if ((nextPending || userIsWaiting) && pathname !== EMAIL_CONFIRMATION_PATH) {
      router.replace(EMAIL_CONFIRMATION_PATH);
    }
  }, [confirmedUserUnlocks, pathname, pending, resolved, router, user?.email, userIsWaiting]);

  if (pending === undefined || !resolved) return <ConfirmationGuardLoading />;

  const isLocked = !confirmedUserUnlocks && Boolean(pending || userIsWaiting);
  if (
    (isLocked && pathname !== EMAIL_CONFIRMATION_PATH) ||
    (confirmedUserUnlocks && pathname === EMAIL_CONFIRMATION_PATH)
  ) {
    return <ConfirmationGuardLoading />;
  }

  return <>{children}</>;
}

export function EmailConfirmationGuard({ children }: EmailConfirmationGuardProps) {
  const pathname = usePathname();
  if (isExemptPath(pathname)) return <>{children}</>;
  return <WorkspaceEmailConfirmationGuard>{children}</WorkspaceEmailConfirmationGuard>;
}
