import { PROSCRIPT_SCREEN_MAX_BODY_BYTES, proxyBacktesterService } from '@/lib/backtester-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public, read-only proxy used by the hosted MCP scanner. */
export async function POST(request: Request) {
  return proxyBacktesterService({
    bodyLabel: 'ProScript screen',
    maxBodyBytes: PROSCRIPT_SCREEN_MAX_BODY_BYTES,
    method: 'POST',
    path: '/screens/proscript',
    request,
  });
}
