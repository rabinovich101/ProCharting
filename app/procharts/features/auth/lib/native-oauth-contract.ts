export const NATIVE_OAUTH_CALLBACK_URL = 'procharting://auth/callback';
export const NATIVE_OAUTH_STATE_PATTERN = /^[a-f0-9]{64}$/;

const codePattern = /^[A-Za-z0-9._~-]{1,2048}$/;
const errorPattern = /^[A-Za-z0-9_-]{1,128}$/;
const allowedParameters = new Set(['state', 'code', 'error', 'error_code', 'error_description']);

/** Relay only a one-time PKCE result to the fixed app destination, never session tokens. */
export function createNativeOAuthCallback(search: URLSearchParams): string | null {
  for (const key of search.keys()) {
    if (!allowedParameters.has(key) || search.getAll(key).length !== 1) return null;
  }
  const state = search.get('state');
  if (!state || !NATIVE_OAUTH_STATE_PATTERN.test(state)) return null;

  const code = search.get('code');
  const error = search.get('error') ?? search.get('error_code');
  const callback = new URL(NATIVE_OAUTH_CALLBACK_URL);
  callback.searchParams.set('state', state);
  if (code !== null) {
    if (
      !codePattern.test(code) ||
      search.has('error') ||
      search.has('error_code') ||
      search.has('error_description')
    ) {
      return null;
    }
    callback.searchParams.set('code', code);
  } else if (error && errorPattern.test(error)) {
    if (search.has('error_code') && !errorPattern.test(search.get('error_code') ?? '')) return null;
    if ((search.get('error_description')?.length ?? 0) > 2048) return null;
    callback.searchParams.set('error', error);
  } else {
    return null;
  }
  // An explicit empty fragment prevents browsers inheriting GoTrue's error fragment.
  return `${callback.toString()}#`;
}
