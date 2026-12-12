import { NextResponse, type NextRequest } from 'next/server';

import { getAdminSupabaseConfig } from '@/lib/admin-supabase-config';
import { readUnsubscribeParams, unsubscribeChartAlert } from '@/lib/chart-alert-unsubscribe';

export const dynamic = 'force-dynamic';

/**
 * A link opened from an email. Mail scanners fetch links before people do, so GET changes
 * nothing: it sends the browser to the confirm page, whose button POSTs back here. The redirect
 * is relative: behind the proxy the app sees its own address (`0.0.0.0:3000`), not the one the
 * link was opened on, and the browser resolves a relative one against the address it opened.
 */
export function GET(request: NextRequest) {
  const query = new URLSearchParams();
  for (const key of ['alert', 'token']) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) query.set(key, value);
  }
  return new NextResponse(null, {
    status: 303,
    headers: { Location: `/alerts/unsubscribe?${query.toString()}`, 'Cache-Control': 'no-store' },
  });
}

/** One-click unsubscribe (RFC 8058, `List-Unsubscribe-Post`) and the confirm page's button. */
export async function POST(request: NextRequest) {
  const { serviceRoleKey, supabaseUrl } = getAdminSupabaseConfig();
  const result = await unsubscribeChartAlert(await readUnsubscribeParams(request), {
    secret: process.env.ALERTS_UNSUBSCRIBE_SECRET?.trim() || null,
    supabaseUrl,
    serviceRoleKey,
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { 'Cache-Control': 'no-store' },
  });
}
