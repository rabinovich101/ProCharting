import { isPublicSupabaseKey } from '../../../../procharts/features/auth/lib/public-auth-key.ts';

export const DEFAULT_AUTH_API_ORIGIN = 'https://procharts.thefiscalwire.com';

export interface MobileAuthConfig {
  url: string;
  publishableKey: string;
}

export function getAuthApiOrigin(configured: unknown = process.env.EXPO_PUBLIC_API_URL): string {
  if (configured !== undefined && typeof configured !== 'string')
    throw new Error('Invalid account server origin.');
  const url = new URL(configured || DEFAULT_AUTH_API_ORIGIN);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('The account server must be a secure website origin.');
  }
  return url.origin;
}

export function validateAuthConfig(value: unknown, apiOrigin: string): MobileAuthConfig {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('url' in value) ||
    !('publishableKey' in value)
  ) {
    throw new Error('The account server returned invalid public configuration.');
  }
  if (
    typeof value.url !== 'string' ||
    getAuthApiOrigin(value.url) !== apiOrigin ||
    !isPublicSupabaseKey(value.publishableKey)
  ) {
    throw new Error('The account server returned invalid public configuration.');
  }
  return { url: apiOrigin, publishableKey: value.publishableKey };
}
