'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { ChartShellSkeleton, WorkbenchShellSkeleton } from '@/components/app-shell-skeleton';
import { useChartTheme } from '@/features/chart/lib/use-chart-theme';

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

/** The workbench pages have their own frame — and their own polarity. */
const WORKBENCH_PATH_PREFIXES = ['/scanner', '/backtester'];

const isWorkbenchPath = (pathname: string) =>
  WORKBENCH_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );

const isScannerPath = (pathname: string) =>
  pathname === '/scanner' || pathname.startsWith('/scanner/');

/**
 * Every page but /admin, /docs and /auth/reset-password waits behind this while
 * getSession() is in flight, so the screen it shows is the first thing a refresh
 * paints. It is the destination's own frame rather than a spinner on an empty
 * canvas (design/DESIGN.md § States, "The app shell"): the reader sees the app
 * arriving, and nothing reflows when the real chrome mounts on the same geometry.
 *
 * Which is also why it reads the pathname. Painting the chart's frame in front of
 * /scanner would swap one shape for a different one a second later — a worse lie
 * than the blank it replaced.
 */
const ConfirmationGuardLoading = ({ pathname }: { pathname: string }) => {
  const chartTheme = useChartTheme();
  const workbench = isWorkbenchPath(pathname);
  // The screener follows the chart's theme; the backtester stays light.
  const workbenchTheme = isScannerPath(pathname) ? chartTheme : 'light';

  return (
    <main
      className="chart-terminal"
      data-theme={workbench ? workbenchTheme : 'dark'}
      aria-busy="true"
    >
      {workbench ? <WorkbenchShellSkeleton /> : <ChartShellSkeleton />}
      <span className="sr-only" role="status">
        Checking account confirmation
      </span>
    </main>
  );
};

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

  if (pending === undefined || !resolved) return <ConfirmationGuardLoading pathname={pathname} />;

  const isLocked = !confirmedUserUnlocks && Boolean(pending || userIsWaiting);
  if (
    (isLocked && pathname !== EMAIL_CONFIRMATION_PATH) ||
    (confirmedUserUnlocks && pathname === EMAIL_CONFIRMATION_PATH)
  ) {
    return <ConfirmationGuardLoading pathname={pathname} />;
  }

  return <>{children}</>;
}

export function EmailConfirmationGuard({ children }: EmailConfirmationGuardProps) {
  const pathname = usePathname();
  if (isExemptPath(pathname)) return <>{children}</>;
  return <WorkspaceEmailConfirmationGuard>{children}</WorkspaceEmailConfirmationGuard>;
}
