import { getAuthApiOrigin, validateAuthConfig, type MobileAuthConfig } from '../lib/auth-config.ts';

interface ConfigOptions {
  apiOrigin?: string;
  publishableKey?: string;
  web?: boolean;
  signal?: AbortSignal;
}

function getBuildPublicKey(): string | undefined {
  const value: unknown = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (value === undefined || typeof value === 'string') return value;
  throw new Error('Invalid public account configuration.');
}

export async function fetchAuthConfig({
  apiOrigin = getAuthApiOrigin(),
  publishableKey = getBuildPublicKey(),
  web = false,
  signal,
}: ConfigOptions = {}): Promise<MobileAuthConfig> {
  if (signal?.aborted) throw new Error('Account connection was cancelled.');
  if (publishableKey) return validateAuthConfig({ url: apiOrigin, publishableKey }, apiOrigin);

  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 15_000);
  try {
    const response = await fetch(web ? '/api/auth/config' : `${apiOrigin}/api/auth/config`, {
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Account access is temporarily unavailable. Please retry.');
    return validateAuthConfig(await response.json(), apiOrigin);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
