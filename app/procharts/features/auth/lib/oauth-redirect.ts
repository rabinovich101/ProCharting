/**
 * What GoTrue adds to `redirect_to` when an OAuth sign-in fails. auth-js lets the
 * query override the fragment, so while any of these is in the query it rejects the
 * session a later, successful redirect delivers in the fragment.
 */
const OAUTH_ERROR_KEYS = ['error', 'error_code', 'error_description'] as const;

const hasOAuthError = (params: URLSearchParams) =>
  OAUTH_ERROR_KEYS.some((key) => params.has(key));

/**
 * `href` without the error a failed OAuth redirect left on it, or null when it has
 * none. GoTrue writes the error to the query and repeats it as the whole fragment
 * (plus its `sb` marker), so a fragment that carries one is dropped.
 */
export const stripOAuthError = (href: string): string | null => {
  const url = new URL(href);
  const queryHasError = hasOAuthError(url.searchParams);
  const fragmentHasError = hasOAuthError(new URLSearchParams(url.hash.slice(1)));
  if (!queryHasError && !fragmentHasError) return null;

  // Deleting re-encodes the whole query, so it is only touched when it changes.
  if (queryHasError) {
    for (const key of OAUTH_ERROR_KEYS) url.searchParams.delete(key);
  }
  if (fragmentHasError) url.hash = '';
  return url.toString();
};

/** Where an OAuth sign-in started on `href` returns to: the same page, minus an earlier failure. */
export const buildOAuthReturnUrl = (href: string): string => {
  const url = new URL(stripOAuthError(href) ?? href);
  return `${url.origin}${url.pathname}${url.search}`;
};
