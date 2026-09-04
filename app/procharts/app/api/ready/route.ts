import { NextResponse } from 'next/server';

import { readSupabasePublicConfig } from '@/features/auth/lib/supabasePublicConfig';
import { getBuildInfo } from '@/lib/build-info';
import type { ReleaseContractResolution } from '@/lib/release-contract';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEPENDENCY_TIMEOUT_MS = Number(process.env.READINESS_TIMEOUT_MS || 3000);

const trimUrl = (value: string | undefined) => value?.replace(/\/+$/, '') || undefined;

type DependencyCheck = {
  readonly headers?: HeadersInit;
  readonly name: string;
  readonly url: string | undefined;
};

type DependencyResult = {
  readonly name: string;
  readonly status: 'ok' | 'unconfigured' | 'unreachable';
  readonly detail?: string;
};

/**
 * An unconfigured optional dependency is skipped: the app already degrades gracefully without
 * `MARKET_DATA_URL`/`SCANNER_URL` (see `lib/market-data.ts`). Supabase public configuration is a
 * separate required browser contract and is checked explicitly by GET below.
 */
/**
 * Reduce a fetch rejection to a stable category. The raw `error.message` embeds the target
 * host and port (`connect ECONNREFUSED 10.0.0.4:8000`), and `/api/ready` is reachable from
 * the public Ingress, so echoing it would disclose internal topology to anonymous callers.
 * The categories stay specific enough for the blue-green deploy gate to diagnose a failure.
 */
function classifyProbeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
  const cause = error.cause;
  const code =
    cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : undefined;
  switch (code) {
    case 'ECONNREFUSED':
      return 'connection refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'dns lookup failed';
    case 'ECONNRESET':
      return 'connection reset';
    case 'CERT_HAS_EXPIRED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      return 'tls verification failed';
    default:
      return 'request failed';
  }
}

async function probe({ headers, name, url }: DependencyCheck): Promise<DependencyResult> {
  if (!url) {
    return { name, status: 'unconfigured' };
  }

  try {
    const response = await fetch(url, {
      cache: 'no-store',
      headers,
      signal: AbortSignal.timeout(DEPENDENCY_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { name, status: 'unreachable', detail: `HTTP ${response.status}` };
    }
    return { name, status: 'ok' };
  } catch (error) {
    return { name, status: 'unreachable', detail: classifyProbeFailure(error) };
  }
}

/**
 * Readiness: the blue-green deploy gate. A new container must pass this
 * repeatedly before Caddy is pointed at it, so anything checked here must be
 * genuinely required to serve product traffic.
 */
async function createReadinessResponse(buildInfo: ReleaseContractResolution) {
  if (!buildInfo.ok) {
    return NextResponse.json(
      {
        dependencies: [],
        releaseContract: buildInfo.reason,
        status: 'not-ready',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // The release contract is derived from `.next/routes-manifest.json` after the
  // build, so this probe cannot be redirected by mutable runtime environment.
  const supabaseGateway = buildInfo.contract.supabaseProxyTarget;
  const supabaseConfig = readSupabasePublicConfig();
  const supabaseResult = supabaseConfig
    ? probe({
        headers: { apikey: supabaseConfig.publishableKey },
        name: 'supabase',
        url: appendPath(supabaseGateway, '/auth/v1/health'),
      })
    : Promise.resolve<DependencyResult>({
        detail: 'public configuration is missing',
        name: 'supabase',
        status: 'unconfigured',
      });

  const results = await Promise.all([
    probe({
      name: 'market-data',
      url: appendPath(trimUrl(process.env.MARKET_DATA_URL), '/health'),
    }),
    probe({ name: 'scanner', url: appendPath(trimUrl(process.env.SCANNER_URL), '/health') }),
    supabaseResult,
  ]);

  const ready = Boolean(supabaseConfig) && results.every((result) => result.status !== 'unreachable');

  return NextResponse.json(
    {
      status: ready ? 'ready' : 'not-ready',
      sha: buildInfo.contract.gitSha,
      dependencies: results,
    },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET() {
  return createReadinessResponse(getBuildInfo());
}

function appendPath(base: string | undefined, path: string) {
  return base ? `${base}${path}` : undefined;
}
