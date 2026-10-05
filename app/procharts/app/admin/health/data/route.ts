import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { parseHealthQuery } from '@/features/health/server/health-query';
import { getHealthSnapshot } from '@/features/health/server/health-snapshot';
import { verifyAdminCookieValue } from '@/lib/admin-access';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin-session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function GET(request: Request) {
  const cookieStore = await cookies();
  if (!(await verifyAdminCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value))) {
    return NextResponse.json(
      { error: 'Admin session required.' },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }
  const query = parseHealthQuery(new URL(request.url).searchParams);
  if (!query) {
    return NextResponse.json(
      { error: 'Invalid log filters.' },
      { status: 400, headers: PRIVATE_HEADERS },
    );
  }
  return NextResponse.json(await getHealthSnapshot(query, process.env, fetch, request.signal), {
    headers: PRIVATE_HEADERS,
  });
}
