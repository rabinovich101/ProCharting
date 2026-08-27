/** Public entry modes shared by email/password and social authentication. */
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
