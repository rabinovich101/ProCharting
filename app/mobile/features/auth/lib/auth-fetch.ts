type FetchInput = string | URL | Request;
type FetchInit = Parameters<typeof fetch>[1];

/** Auth credentials stay on the configured gateway, including when it returns a redirect. */
export function createAuthFetch(
  origin: string,
  fetchRequest = globalThis.fetch,
  timeoutMs = 15_000,
) {
  return async (input: FetchInput, init?: FetchInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : 'url' in input ? input.url : input.href,
    );
    const method = (
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (
      url.origin !== origin ||
      (!url.pathname.startsWith('/auth/v1/') &&
        !(url.pathname === '/rest/v1/user_watchlists' && method === 'GET')) ||
      url.username ||
      url.password
    ) {
      throw new Error('Authentication requests must use the configured account server.');
    }
    const upstream =
      init?.signal ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.signal : null);
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (upstream?.aborted) controller.abort();
    else upstream?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, timeoutMs);
    try {
      return await fetchRequest(typeof input !== 'string' && 'href' in input ? input.href : input, {
        ...init,
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      });
    } finally {
      clearTimeout(timeout);
      upstream?.removeEventListener('abort', abort);
    }
  };
}
