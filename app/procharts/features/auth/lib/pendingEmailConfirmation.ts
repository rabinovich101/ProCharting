import type { User } from '@supabase/supabase-js';

export const EMAIL_CONFIRMATION_PATH = '/auth/confirm-email';
export const PENDING_EMAIL_CONFIRMATION_STORAGE_KEY = 'procharting:pending-email-confirmation:v1';

const PENDING_EMAIL_CONFIRMATION_VERSION = 1;
const MAX_EMAIL_LENGTH = 320;

export interface PendingEmailConfirmation {
  email: string;
  version: typeof PENDING_EMAIL_CONFIRMATION_VERSION;
}

const normalizeEmail = (email: string): string | null => {
  const normalized = email.trim().toLowerCase();
  const separatorIndex = normalized.indexOf('@');
  if (
    normalized.length === 0 ||
    normalized.length > MAX_EMAIL_LENGTH ||
    /\s/.test(normalized) ||
    separatorIndex <= 0 ||
    separatorIndex !== normalized.lastIndexOf('@') ||
    separatorIndex === normalized.length - 1
  ) {
    return null;
  }
  return normalized;
};

const parsePendingEmailConfirmation = (value: string | null): PendingEmailConfirmation | null => {
  if (!value) return null;

  try {
    const candidate = JSON.parse(value) as Record<string, unknown>;
    const email = typeof candidate.email === 'string' ? normalizeEmail(candidate.email) : null;
    if (candidate.version !== PENDING_EMAIL_CONFIRMATION_VERSION || !email) return null;
    return { email, version: PENDING_EMAIL_CONFIRMATION_VERSION };
  } catch {
    return null;
  }
};

export const readPendingEmailConfirmation = (): PendingEmailConfirmation | null => {
  if (typeof window === 'undefined') return null;

  try {
    const serialized = window.localStorage.getItem(PENDING_EMAIL_CONFIRMATION_STORAGE_KEY);
    const pending = parsePendingEmailConfirmation(serialized);
    if (serialized && !pending) {
      window.localStorage.removeItem(PENDING_EMAIL_CONFIRMATION_STORAGE_KEY);
    }
    return pending;
  } catch {
    return null;
  }
};

export const persistPendingEmailConfirmation = (email: string): PendingEmailConfirmation | null => {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;

  const pending: PendingEmailConfirmation = {
    email: normalizedEmail,
    version: PENDING_EMAIL_CONFIRMATION_VERSION,
  };

  try {
    window.localStorage.setItem(PENDING_EMAIL_CONFIRMATION_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // The route still explains the confirmation requirement when storage is unavailable.
  }
  return pending;
};

export const clearPendingEmailConfirmation = () => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_EMAIL_CONFIRMATION_STORAGE_KEY);
  } catch {
    // A confirmed Supabase user is authoritative even when browser storage is unavailable.
  }
};

const usesEmailProvider = (user: User) => {
  const provider = user.app_metadata.provider;
  const providers = user.app_metadata.providers;
  return (
    provider === 'email' ||
    (Array.isArray(providers) && providers.some((candidate) => candidate === 'email'))
  );
};

export const isUserWaitingForEmailConfirmation = (user: User | null): boolean =>
  Boolean(user?.email && usesEmailProvider(user) && !user.email_confirmed_at);

export const hasUserConfirmedEmail = (user: User | null): boolean =>
  Boolean(user?.email && user.email_confirmed_at);

export const doesConfirmedUserMatchPendingEmail = (
  user: User | null,
  pending: PendingEmailConfirmation,
): boolean =>
  hasUserConfirmedEmail(user) &&
  typeof user?.email === 'string' &&
  normalizeEmail(user.email) === pending.email;

export const isEmailConfirmationRequiredError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : '';
  const message = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
  return code.includes('email_not_confirmed') || message.includes('email not confirmed');
};
