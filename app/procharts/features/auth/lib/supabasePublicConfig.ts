import { readCanonicalAuthOrigin } from '@/features/auth/lib/authOrigins';

/**
 * The Supabase values the browser needs, resolved at request time rather than
 * frozen into the bundle.
 *
 * Next inlines `NEXT_PUBLIC_*` into the client bundle during `next build`, which
 * made these a build-time input: an image built without them served a UI that
 * reported "accounts are not connected" while the build itself stayed green.
 * The server now reads them per request and hands them to the browser, so
 * `/etc/procharts/app.env` is the single source of truth and rotating the key
 * no longer needs a rebuild.
 */
export const SUPABASE_PUBLIC_CONFIG_GLOBAL = '__PROCHARTS_SUPABASE_PUBLIC_CONFIG__';

export interface SupabasePublicConfig {
  readonly url: string;
  readonly publishableKey: string;
}

/**
 * Server-side read. Production deliberately publishes the explicit app origin,
 * so browser Auth traffic must traverse the same-origin middleware proxy. The
 * configured Supabase URL remains available to development, where a direct
 * local gateway is useful and the production trust boundary is not active.
 */
export const readSupabasePublicConfig = (): SupabasePublicConfig | null => {
  const configuredUrl = firstNonEmpty(
    process.env.SUPABASE_PUBLIC_URL,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
  const publishableKey = firstNonEmpty(
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );

  const url =
    process.env.NODE_ENV === 'production'
      ? readCanonicalAuthOrigin(process.env.PROCHARTS_PUBLIC_ORIGIN, {
          allowLoopbackHttp: true,
        })
      : configuredUrl;

  return url && publishableKey ? { url, publishableKey } : null;
};

const firstNonEmpty = (...values: readonly (string | undefined)[]) =>
  values.find((value) => typeof value === 'string' && value.length > 0);
