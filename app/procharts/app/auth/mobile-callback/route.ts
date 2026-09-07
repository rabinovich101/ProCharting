import { createNativeOAuthCallback } from '@/features/auth/lib/native-oauth-contract';

export const dynamic = 'force-dynamic';

/** The existing website OAuth redirect returns an opaque PKCE code to the native app. */
export function GET(request: Request): Response {
  const callback = createNativeOAuthCallback(new URL(request.url).searchParams);
  const headers = {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
  if (!callback) {
    return Response.json(
      { error: 'This app sign-in link is invalid. Start sign-in again in ProCharting.' },
      { status: 400, headers },
    );
  }
  return new Response(null, { status: 302, headers: { ...headers, Location: callback } });
}
