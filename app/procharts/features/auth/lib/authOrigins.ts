const AUTH_LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export const isAuthLoopbackHostname = (hostname: string) =>
  AUTH_LOOPBACK_HOSTS.has(hostname.toLowerCase());

export const readCanonicalAuthOrigin = (
  configuredUrl: string | undefined,
  { allowLoopbackHttp = false }: { allowLoopbackHttp?: boolean } = {},
) => {
  if (!configuredUrl) return null;

  try {
    const url = new URL(configuredUrl);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    if (url.protocol === 'https:') return url.origin;
    if (allowLoopbackHttp && url.protocol === 'http:' && isAuthLoopbackHostname(url.hostname)) {
      return url.origin;
    }
  } catch {
    return null;
  }
  return null;
};
