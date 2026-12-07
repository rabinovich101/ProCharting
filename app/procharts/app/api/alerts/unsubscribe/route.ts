import { NextResponse, type NextRequest } from 'next/server';

import { getAdminSupabaseConfig } from '@/lib/admin-supabase-config';
import { readUnsubscribeParams, unsubscribeChartAlert } from '@/lib/chart-alert-unsubscribe';

export const dynamic = 'force-dynamic';

/**
 * A link opened from an email. Mail scanners fetch links before people do, so GET changes
 * nothing: it sends the browser to the confirm page, whose button POSTs back here.
 */
export function GET(request: NextRequest) {
  const target = new URL('/alerts/unsubscribe', request.nextUrl.origin);
  for (const key of ['alert', 'token']) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  return NextResponse.redirect(target, { status: 303, headers: { 'Cache-Control': 'no-store' } });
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
