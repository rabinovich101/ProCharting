import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { verifyAdminCookieValue } from '@/lib/admin-access';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin-session';
import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { healthTokenStore } from '@/lib/health-token-auth';
import { readHealthTokenMutation } from '@/lib/health-token-management';
import { isHealthTokenId, parseCreateHealthTokenInput } from '@/lib/health-token-store';
import { trustedClientAddress } from '@/lib/trusted-client-address';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const errorResponse = (error: string, status: number) =>
  apiErrorResponse(error, status, { headers: PRIVATE_HEADERS });

const authorizeManagement = async (request: Request): Promise<Response | null> => {
  const cookieStore = await cookies();
  if (!(await verifyAdminCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value))) {
    return errorResponse('Admin session required.', 401);
  }
  const admission = await distributedAdmission.acquire({
    group: 'health-token-management',
    concurrency: [],
    leaseTtlMs: 10_000,
    rates: [
      {
        scope: 'client',
        identity: trustedClientAddress(request.headers),
        limit: 60,
        windowMs: 60_000,
      },
    ],
  });
  if (admission.status === 'unavailable')
    return errorResponse('Token management is unavailable.', 503);
  if (admission.status === 'denied') {
    return apiErrorResponse('Too many token requests.', 429, {
      headers: { ...PRIVATE_HEADERS, 'Retry-After': '60', 'X-RateLimit-Limit': '60' },
    });
  }
  return null;
};

export async function GET(request: Request) {
  const denied = await authorizeManagement(request);
  if (denied) return denied;
  try {
    return NextResponse.json(
      { tokens: await healthTokenStore.list() },
      { headers: PRIVATE_HEADERS },
    );
  } catch {
    return errorResponse('Token storage is unavailable.', 503);
  }
}

export async function POST(request: Request) {
  const denied = await authorizeManagement(request);
  if (denied) return denied;
  const parsed = await readHealthTokenMutation(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const input = parseCreateHealthTokenInput(parsed.body);
  if (!input) return errorResponse('Enter a name up to 80 characters and a valid expiry.', 400);
  try {
    return NextResponse.json(await healthTokenStore.create(input), {
      status: 201,
      headers: PRIVATE_HEADERS,
    });
  } catch {
    return errorResponse('Token storage is unavailable.', 503);
  }
}

export async function DELETE(request: Request) {
  const denied = await authorizeManagement(request);
  if (denied) return denied;
  const parsed = await readHealthTokenMutation(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const id =
    parsed.body && typeof parsed.body === 'object' && 'id' in parsed.body ? parsed.body.id : null;
  if (!isHealthTokenId(id)) return errorResponse('Invalid token ID.', 400);
  try {
    const token = await healthTokenStore.revoke(id);
    return token
      ? NextResponse.json({ token }, { headers: PRIVATE_HEADERS })
      : errorResponse('Token not found.', 404);
  } catch {
    return errorResponse('Token storage is unavailable.', 503);
  }
}
