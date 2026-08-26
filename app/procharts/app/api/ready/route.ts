import { NextResponse } from 'next/server';

import { readSupabasePublicConfig } from '@/features/auth/lib/supabasePublicConfig';
import { BUILD_SHA } from '@/lib/build-info';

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
 * An unconfigured dependency is skipped rather than failed: the app already
 * degrades gracefully without `MARKET_DATA_URL`/`SCANNER_URL` (see
 * `lib/market-data.ts`), and local runs must still report ready. A dependency
 * that IS configured but cannot answer is a genuine not-ready — that is the
 * case the deploy gate exists to catch.
 */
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
    return {
      name,
      status: 'unreachable',
      detail: error instanceof Error ? error.message : 'request failed',
    };
  }
}

/**
 * Readiness: the blue-green deploy gate. A new container must pass this
 * repeatedly before Caddy is pointed at it, so anything checked here must be
 * genuinely required to serve product traffic.
 */
export async function GET() {
  // Must match the `next.config.ts` rewrite default exactly. Probing the same
  // value the rewrites use is what turns the container-networking trap into a
  // failed deploy gate: in a container the `127.0.0.1` fallback resolves to the
  // container itself, so an unset override would otherwise break every sign-in
  // at runtime while the build stayed green.
  const supabaseGateway = trimUrl(
    process.env.PROCHARTS_SUPABASE_PROXY_TARGET ?? 'http://127.0.0.1:8000',
  );
  const supabaseConfig = readSupabasePublicConfig();

  const results = await Promise.all([
    probe({
      name: 'market-data',
      url: appendPath(trimUrl(process.env.MARKET_DATA_URL), '/health'),
    }),
    probe({ name: 'scanner', url: appendPath(trimUrl(process.env.SCANNER_URL), '/health') }),
    probe({
      headers: supabaseConfig ? { apikey: supabaseConfig.publishableKey } : undefined,
      name: 'supabase',
      url: appendPath(supabaseGateway, '/auth/v1/health'),
    }),
  ]);

  const ready = results.every((result) => result.status !== 'unreachable');

  return NextResponse.json(
    { status: ready ? 'ready' : 'not-ready', sha: BUILD_SHA, dependencies: results },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

function appendPath(base: string | undefined, path: string) {
  return base ? `${base}${path}` : undefined;
}
