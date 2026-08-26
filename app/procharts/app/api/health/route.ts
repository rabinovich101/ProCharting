import { NextResponse } from 'next/server';

import { BUILD_SHA, STARTED_AT } from '@/lib/build-info';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Liveness. Deliberately calls nothing external: it answers "is this process
 * up and serving?" and nothing more, so a downstream outage can never make a
 * healthy container look dead and trigger a needless restart.
 *
 * The deploy reads `sha` from here to confirm the blue-green flip reached the
 * new container. Readiness — whether the app can actually serve product
 * traffic — is `/api/ready`.
 */
export function GET() {
  return NextResponse.json(
    {
      status: 'ok',
      sha: BUILD_SHA,
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round(process.uptime()),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
