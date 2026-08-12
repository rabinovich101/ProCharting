/**
 * Accounts are OAuth-only: there is no email/password form anywhere in the app.
 * "Log in" and "Sign up" are the same handshake — the mode only changes the copy
 * on the dialog.
 */
export type AuthMode = 'login' | 'signup';
export type AuthOAuthProvider = 'google' | 'github';

export const AUTH_OAUTH_PROVIDERS: Array<{
  provider: AuthOAuthProvider;
  label: string;
  iconSrc: string;
}> = [
  { provider: 'google', label: 'Continue with Google', iconSrc: '/auth/google.svg' },
  { provider: 'github', label: 'Continue with GitHub', iconSrc: '/auth/github.svg' },
];
