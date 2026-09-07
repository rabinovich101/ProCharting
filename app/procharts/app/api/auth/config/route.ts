import { isPublicSupabaseKey } from '@/features/auth/lib/public-auth-key';
import { readSupabasePublicConfig } from '@/features/auth/lib/supabasePublicConfig';

export const dynamic = 'force-dynamic';

/** Native interfaces use the same public GoTrue gateway and account project as the website. */
export function GET() {
  const config = readSupabasePublicConfig();
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (!config || !isPublicSupabaseKey(config.publishableKey)) {
    return Response.json({ error: 'Account access is not configured.' }, { status: 503, headers });
  }
  return Response.json({ url: config.url, publishableKey: config.publishableKey }, { headers });
}
