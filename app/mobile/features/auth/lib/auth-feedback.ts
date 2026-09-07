import { getSafeAuthErrorMessage } from '../../../../procharts/features/auth/lib/passwordSecurity.ts';

/** The website redirects this case; the native interface keeps the account form open. */
export function getMobileLoginErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = 'code' in error ? error.code : undefined;
    const message = 'message' in error ? error.message : undefined;
    if (
      code === 'email_not_confirmed' ||
      (typeof message === 'string' && message.toLowerCase().includes('email not confirmed'))
    ) {
      return 'Confirm your email using the link we sent, then log in here.';
    }
  }
  return getSafeAuthErrorMessage(error, 'login');
}
