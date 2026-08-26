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
 * Server-side read. The unprefixed names are listed first and are what
 * production should set: Next never rewrites them, so they are unambiguously
 * run-time. The `NEXT_PUBLIC_*` names stay supported because local dev, the e2e
 * harness and the Docker evaluation compose file all already set them.
 */
export const readSupabasePublicConfig = (): SupabasePublicConfig | null => {
  const url = firstNonEmpty(
    process.env.SUPABASE_PUBLIC_URL,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
  const publishableKey = firstNonEmpty(
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );

  return url && publishableKey ? { url, publishableKey } : null;
};

const firstNonEmpty = (...values: readonly (string | undefined)[]) =>
  values.find((value) => typeof value === 'string' && value.length > 0);
