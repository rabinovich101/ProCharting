import {
  readSupabasePublicConfig,
  SUPABASE_PUBLIC_CONFIG_GLOBAL,
} from '@/features/auth/lib/supabasePublicConfig';

/**
 * Publishes the deployment's public Supabase values to the browser.
 *
 * A Server Component, so it reads `process.env` on every request. The tag is
 * emitted into the HTML ahead of the React bundle, which is what lets
 * `getSupabaseBrowserClient()` find the values on its first call without
 * waiting for hydration.
 *
 * Renders nothing when the deployment has no Supabase wired up, preserving the
 * existing signed-out behavior.
 */
export function SupabasePublicConfigScript() {
  const config = readSupabasePublicConfig();

  if (!config) {
    return null;
  }

  return (
    <script
      // Values are public by design — the publishable key is meant to reach
      // browsers. `<` is escaped so a value can never close this tag early.
      dangerouslySetInnerHTML={{
        __html: `window.${SUPABASE_PUBLIC_CONFIG_GLOBAL}=${JSON.stringify(config).replace(
          /</g,
          '\\u003c',
        )};`,
      }}
    />
  );
}
