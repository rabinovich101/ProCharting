import { NextResponse } from 'next/server';

import { getBuildInfo, STARTED_AT } from '@/lib/build-info';
import type { ReleaseContractResolution } from '@/lib/release-contract';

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
function createHealthResponse(buildInfo: ReleaseContractResolution) {
  if (!buildInfo.ok) {
    return NextResponse.json(
      {
        status: 'unhealthy',
        releaseContract: buildInfo.reason,
        startedAt: STARTED_AT,
        uptimeSeconds: Math.round(process.uptime()),
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return NextResponse.json(
    {
      status: 'ok',
      sha: buildInfo.contract.gitSha,
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round(process.uptime()),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export function GET() {
  return createHealthResponse(getBuildInfo());
}
